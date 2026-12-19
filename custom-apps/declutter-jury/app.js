// 斷捨離陪審團：角色們投票決定一件東西的去留，可上訴一次，留著的東西 30 天後再審。
// ── 共用小工具 ──
const CSS = `
  html, body { background: #f6f5fb; }
  .app { padding: 16px 16px 40px; color: #22232a; font-size: 15px; line-height: 1.6; }
  h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -0.3px; word-break: break-word; }
  h2 { margin: 24px 0 8px; font-size: 13px; font-weight: 600; color: #7c779a; }
  p { margin: 0; }
  .muted { color: #7c779a; font-size: 13px; }
  .card { background: #fff; border-radius: 18px; padding: 14px; margin-top: 12px; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06); }
  .row { display: flex; align-items: center; gap: 10px; }
  .grow { flex: 1; min-width: 0; }
  .clip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button { font: inherit; border: 0; cursor: pointer; min-height: 44px; padding: 0 16px; border-radius: 14px; background: #ebe9f5; color: #55516f; }
  button:disabled { opacity: 0.45; }
  .main { width: 100%; margin-top: 16px; background: #807c9d; color: #fff; font-weight: 600; min-height: 50px; }
  .plain { background: transparent; color: #7c779a; padding: 0 8px; }
  .on { background: #807c9d; color: #fff; }
  .seg { display: flex; gap: 8px; }
  .seg button { flex: 1; padding: 0 8px; }
  input, textarea { display: block; width: 100%; font: inherit; font-size: 16px; color: #22232a; padding: 11px 12px; border: 1px solid #dedbe9; border-radius: 12px; background: #fff; }
  input:focus, textarea:focus { outline: 2px solid #a7a1c4; outline-offset: -1px; }
  textarea { resize: none; }
  .line { display: flex; align-items: center; gap: 10px; width: 100%; margin-top: 6px; padding: 6px 12px; background: transparent; text-align: left; color: #22232a; }
  .line.card { background: #fff; margin-top: 12px; padding: 10px 14px; }
  .line.picked { background: #ebe9f5; }
  .face { width: 32px; height: 32px; font-size: 13px; border-radius: 50%; object-fit: cover; background: #e0d9f0; color: #807c9d; display: flex; align-items: center; justify-content: center; font-weight: 600; flex-shrink: 0; overflow: hidden; }
  .note { margin-top: 12px; padding: 10px 12px; border-radius: 12px; background: #fdf0ee; color: #9a4a3f; font-size: 14px; }
`;

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'onclick' || key === 'oninput') el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value') el.value = value;
    else if (key === 'disabled') el.disabled = true;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false || child === '') continue;
    el.append(typeof child === 'object' ? child : document.createTextNode(String(child)));
  }
  return el;
}

function face(person) {
  if (person && person.avatar) return h('img', { class: 'face', src: person.avatar, alt: '' });
  return h('span', { class: 'face' }, Array.from((person && person.name) || '？')[0]);
}

const MODEL_ERRORS = {
  denied: '這次沒有同意，所以沒有送出。',
  limit_reached: '已經到次數上限，晚點再試。',
  no_api: '還沒設定可以用的對話 API。',
  busy: '上一個還沒回來，等一下。',
  model_failed: '模型沒有好好回答，再試一次。',
  not_user_triggered: '再按一次就好。',
  input_too_long: '內容太長了，縮短一點再試。',
  character_not_granted: '這位角色已經不在名單裡，重新挑一位。',
};
const explain = (error) => MODEL_ERRORS[error.message] || '出了點狀況，再試一次（' + error.message + '）';

// 模型有時會在 JSON 前後多講話，抓最外層的大括號。
function readJson(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  if (from < 0 || to <= from) return null;
  try { return JSON.parse(text.slice(from, to + 1)); } catch { return null; }
}
const clean = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

async function save(key, value) {
  try { await sully.storage.set(key, value); } catch (error) { state.error = '沒存成功（' + error.message + '），先別關掉。'; render(); }
}

async function recentChat(id, name) {
  const lines = await sully.chat.recent(id, { limit: 20 });
  return lines.map((line) => (line.role === 'user' ? '使用者' : name) + '：' + line.text.slice(0, 200)).join('\n').slice(-3000);
}

const root = h('div', { class: 'app' });
// 換頁時先清空一瞬間，讓畫面回到最上面（App 沒有捲動接口）。
let shownPage = '';
function mount(page, view) {
  if (shownPage && shownPage !== page) {
    shownPage = '';
    root.replaceChildren();
    setTimeout(render, 60);
    return;
  }
  shownPage = page;
  root.replaceChildren(...view().flat().filter(Boolean));
}
// ── 斷捨離陪審團 ──
const MAX_JURORS = 3;
const DAY = 86400000;
const VOTES = { keep: '留著', give: '送人', toss: '丟掉' };
const LAST_USED = ['這個月', '半年內', '一年以上', '想不起來'];
const empty = () => ({ name: '', why: '', used: '' });
const state = { view: 'home', pool: [], jury: [], gossip: false, gossipText: {}, me: null, cases: [], openId: '', form: empty(), appeal: '', busy: false, removing: false, error: '', loaded: false };
const current = () => state.cases.find((item) => item.id === state.openId);
const jurors = () => state.jury.map((id) => state.pool.find((item) => item.id === id)).filter(Boolean);
const due = (item) => item.decision === 'keep' && item.reviewAt > 0 && item.reviewAt <= Date.now();
const day = (time) => { const d = new Date(time); return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日'; };
const ready = () => !!state.form.name.trim() && jurors().length > 0 && !state.busy;

function juryChanged() { state.gossip = false; state.gossipText = {}; state.error = ''; save('jury', state.jury); render(); }
async function addJuror() {
  try {
    const picked = await sully.characters.pick();
    if (!picked) return;
    state.pool = [picked, ...state.pool.filter((item) => item.id !== picked.id)];
    if (!state.jury.includes(picked.id)) state.jury = [...state.jury, picked.id].slice(-MAX_JURORS);
    juryChanged();
  } catch (error) { if (error.message !== 'busy') { state.error = explain(error); render(); } }
}
function toggleJuror(id) {
  if (state.jury.includes(id)) state.jury = state.jury.filter((item) => item !== id);
  else if (state.jury.length < MAX_JURORS) state.jury = [...state.jury, id];
  else { state.error = '陪審團最多 ' + MAX_JURORS + ' 位，先請一位下來。'; render(); return; }
  juryChanged();
}

async function toggleGossip() {
  if (state.gossip) { state.gossip = false; state.gossipText = {}; render(); return; }
  const found = {}, jury = state.jury;
  try {
    for (const juror of jurors()) {
      const text = await recentChat(juror.id, juror.name);
      if (text) found[juror.id] = text;
    }
    if (state.jury !== jury) return;
    state.gossipText = found; state.gossip = Object.keys(found).length > 0;
    state.error = state.gossip ? '' : '最近沒有私聊可以參考。';
  } catch (error) { state.error = error.message === 'denied' ? '沒有同意看聊天，他們就只看物品本身。' : explain(error); }
  render();
}

function rules(list, gossip) {
  return '你要同時扮演「斷捨離陪審團」的 ' + list.length + ' 位陪審員，為' + ((state.me && state.me.name) || '使用者') + '的一件東西投票。每個人照自己的個性和自己跟使用者的關係說話，口氣要分得出是誰。\n'
    + '看物品的實際狀況投票，不要一律勸丟，也不要一律心軟。涉及重要文件、藥品、別人的東西或有安全疑慮時，在 note 提醒先確認。每人說 1 到 3 句，繁體中文，不寫動作描寫，不要編造沒提供的共同回憶。\n\n'
    + list.map((juror, index) => '【陪審員 ' + (index + 1) + '：' + juror.name + '】\n' + (juror.persona || '').slice(0, 5000)
      + (gossip[juror.id] ? '\n最近和使用者的聊天（可以引用，不要整段複述）：\n' + gossip[juror.id] : '')).join('\n\n')
    + '\n\n只輸出 JSON：{"votes":[{"juror":陪審員編號,"vote":"keep 或 give 或 toss","line":"他說的話"}],"note":"一句具體的下一步，例如送去哪裡或先做什麼"}。keep＝留著，give＝送人，toss＝丟掉。每位陪審員都要有一票。';
}
const describe = (item) => '物品：' + item.name + '\n捨不得的原因：' + (item.why || '沒說') + '\n上次用到：' + (item.used || '沒說');

function readVotes(text, list) {
  const data = readJson(text);
  const raw = data && Array.isArray(data.votes) ? data.votes : [];
  const votes = list.map((juror, index) => {
    const found = raw.find((vote) => vote && Number(vote.juror) === index + 1);
    return found && VOTES[found.vote] && clean(found.line, 500) ? { id: juror.id, name: juror.name, vote: found.vote, line: clean(found.line, 500) } : null;
  });
  if (votes.some((vote) => !vote)) throw new Error('model_failed');
  const count = (kind) => votes.filter((vote) => vote.vote === kind).length;
  const top = Math.max(...Object.keys(VOTES).map(count));
  const leaders = Object.keys(VOTES).filter((kind) => count(kind) === top);
  return { votes, result: leaders.length === 1 ? leaders[0] : 'tie', note: clean(data.note, 200) };
}

async function submit() {
  if (!ready()) return;
  const list = jurors();
  const item = { id: 'c' + Date.now().toString(36), name: state.form.name.trim(), why: state.form.why.trim(), used: state.form.used, at: Date.now(), first: null, appeal: null, decision: '', reviewAt: 0 };
  state.busy = true; state.error = ''; render();
  try {
    const { text } = await sully.model.generate({ purpose: 'verdict', maxTokens: 3000, system: rules(list, state.gossip ? state.gossipText : {}), prompt: describe(item) });
    item.first = readVotes(text, list);
    state.cases = [item, ...state.cases].slice(0, 200);
    state.openId = item.id; state.view = 'case'; state.form = empty(); state.appeal = ''; state.removing = false;
    await save('cases', state.cases);
  } catch (error) { state.error = explain(error); }
  state.busy = false; render();
}

async function appeal() {
  const item = current(), reason = state.appeal.trim();
  if (!reason || state.busy) return;
  // 由原本那幾位重審；有人已經不在名單裡就由剩下的人審。
  const list = item.first.votes.map((vote) => state.pool.find((person) => person.id === vote.id)).filter(Boolean);
  if (!list.length) { state.error = MODEL_ERRORS.character_not_granted; render(); return; }
  state.busy = true; state.error = ''; render();
  try {
    const { text } = await sully.model.generate({
      purpose: 'appeal', maxTokens: 3000, system: rules(list, {}),
      prompt: describe(item) + '\n\n第一次投票：\n' + item.first.votes.map((vote) => vote.name + '投「' + VOTES[vote.vote] + '」：' + vote.line).join('\n')
        + '\n\n使用者上訴：' + reason + '\n\n請每位陪審員針對上訴理由回應並重新投票，被說服就改票，沒被說服就維持。',
    });
    item.appeal = { reason, ...readVotes(text, list) };
    state.appeal = '';
    await save('cases', state.cases);
  } catch (error) { state.error = explain(error); }
  state.busy = false; render();
}

function decide(kind) {
  const item = current();
  item.decision = kind; item.reviewAt = kind === 'keep' ? Date.now() + 30 * DAY : 0;
  save('cases', state.cases); render();
}
function reopen(item) {
  state.form = { name: item.name, why: item.why, used: '' };
  item.reviewAt = 0; save('cases', state.cases); home();
}
function open(id) { state.openId = id; state.view = 'case'; state.error = ''; state.appeal = ''; state.removing = false; render(); }
function home() { state.view = 'home'; state.openId = ''; state.error = ''; render(); }
function remove() {
  if (!state.removing) { state.removing = true; render(); return; }
  state.cases = state.cases.filter((item) => item.id !== state.openId);
  save('cases', state.cases); home();
}

function homeView() {
  const gone = state.cases.filter((item) => item.decision === 'toss' || item.decision === 'give').length;
  const waiting = state.cases.filter(due), list = jurors();
  return [
    h('h1', null, '斷捨離陪審團'),
    h('p', { class: 'muted' }, state.cases.length ? '審過 ' + state.cases.length + ' 件，送走 ' + gone + ' 件' : '捨不得丟的，交給他們投票'),
    waiting.length > 0 && h('h2', null, '30 天到了，再審一次'),
    waiting.map((item) => h('button', { class: 'line card', onclick: () => reopen(item) }, h('span', { class: 'grow clip' }, item.name), '重新開庭')),
    h('h2', null, '送審物品'),
    h('div', { class: 'card', style: 'margin-top:0' },
      h('input', { maxlength: 60, placeholder: '例如：大學的計算紙', 'aria-label': '物品', value: state.form.name, disabled: state.busy, oninput: (e) => { state.form.name = e.target.value; document.getElementById('submit').disabled = !ready(); } }),
      h('textarea', { rows: 2, maxlength: 300, style: 'margin-top:8px', placeholder: '為什麼捨不得（可不填）', 'aria-label': '為什麼捨不得', value: state.form.why, disabled: state.busy, oninput: (e) => { state.form.why = e.target.value; } }),
      h('p', { class: 'muted', style: 'margin-top:10px' }, '上次用到'),
      h('div', { class: 'chips' }, LAST_USED.map((used) => h('button', { class: state.form.used === used ? 'on' : '', 'aria-pressed': String(state.form.used === used), disabled: state.busy, onclick: () => { state.form.used = state.form.used === used ? '' : used; render(); } }, used)))),
    h('h2', null, '陪審團 ' + list.length + ' / ' + MAX_JURORS),
    h('div', { class: 'card', style: 'margin-top:0' },
      state.pool.map((person) => {
        const on = state.jury.includes(person.id);
        return h('button', { class: 'line' + (on ? ' picked' : ''), 'aria-pressed': String(on), disabled: state.busy, onclick: () => toggleJuror(person.id) }, face(person), h('span', { class: 'grow clip' }, person.name), on ? '✓' : '');
      }),
      h('button', { class: 'plain', disabled: state.busy, onclick: addJuror }, '＋ 找別的角色來')),
    list.length > 0 && h('button', { class: 'line card' + (state.gossip ? ' picked' : ''), 'aria-pressed': String(state.gossip), disabled: state.busy, onclick: toggleGossip }, h('span', { class: 'grow' }, '讓他們參考最近的聊天'), state.gossip ? '開' : '關'),
    state.error && h('p', { class: 'note' }, state.error),
    h('button', { id: 'submit', class: 'main', disabled: !ready(), onclick: submit }, state.busy ? '陪審團討論中…' : '開庭'),
    state.cases.length > 0 && h('h2', null, '判決紀錄'),
    state.cases.length > 0 && h('div', { class: 'card', style: 'margin-top:0' }, state.cases.map((item) => h('button', { class: 'line', disabled: state.busy, onclick: () => open(item.id) },
      h('span', { class: 'grow clip' }, item.name), h('span', { class: 'muted' }, item.decision ? VOTES[item.decision] : '還沒決定')))),
  ];
}

const resultText = (round) => (round.result === 'tie' ? '平手，你自己決定' : '判決：' + VOTES[round.result]);
const votesView = (round) => round.votes.map((vote) => h('div', { class: 'vote' },
  face(state.pool.find((person) => person.id === vote.id) || vote),
  h('div', { class: 'grow' }, h('p', { class: 'muted' }, vote.name + ' · ' + VOTES[vote.vote]), h('p', null, vote.line))));

function caseView() {
  const item = current(), round = item.appeal || item.first;
  return [
    h('button', { class: 'plain', style: 'margin-left:-8px', onclick: home, disabled: state.busy }, '‹ 回法庭'),
    h('h1', null, item.name),
    item.why && h('p', { class: 'muted' }, item.why),
    h('div', { class: 'card' }, h('p', { class: 'big' }, resultText(item.first)), votesView(item.first), item.first.note && !item.appeal && h('p', { class: 'next' }, item.first.note)),
    item.appeal && h('h2', null, '上訴：' + item.appeal.reason),
    item.appeal && h('div', { class: 'card', style: 'margin-top:0' }, h('p', { class: 'big' }, resultText(item.appeal)), votesView(item.appeal), item.appeal.note && h('p', { class: 'next' }, item.appeal.note)),
    state.error && h('p', { class: 'note' }, state.error),
    !item.appeal && !item.decision && h('div', { class: 'card' },
      h('textarea', { rows: 2, maxlength: 300, placeholder: '不服？說說理由，只能上訴一次', 'aria-label': '上訴理由', value: state.appeal, disabled: state.busy, oninput: (e) => { state.appeal = e.target.value; document.getElementById('appeal').disabled = !state.appeal.trim(); } }),
      h('button', { id: 'appeal', style: 'width:100%;margin-top:8px', disabled: !state.appeal.trim() || state.busy, onclick: appeal }, state.busy ? '重新討論中…' : '上訴')),
    h('h2', null, item.decision ? '你的決定' : '最後由你決定'),
    h('div', { class: 'seg' }, Object.keys(VOTES).map((kind) => h('button', {
      class: item.decision === kind ? 'on' : !item.decision && round.result === kind ? 'hint' : '',
      'aria-pressed': String(item.decision === kind), disabled: state.busy, onclick: () => decide(kind),
    }, VOTES[kind]))),
    item.decision === 'keep' && item.reviewAt > 0 && h('p', { class: 'muted', style: 'margin-top:10px' }, day(item.reviewAt) + '以後打開這裡，會請你再審一次。'),
    h('button', { class: 'plain', style: 'margin-top:16px', disabled: state.busy, onclick: remove }, state.removing ? '再按一次就刪掉' : '刪除這筆紀錄'),
  ];
}

function render() {
  if (!state.loaded) return;
  const inCase = state.view === 'case' && !!current();
  mount(inCase ? state.openId : 'home', inCase ? caseView : homeView);
}

async function boot() {
  document.head.append(h('style', null, CSS + `
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
  .chips button { padding: 0 12px; font-size: 14px; }
  .chips .on { background: #807c9d; color: #fff; }
  .big { font-size: 20px; font-weight: 600; color: #807c9d; }
  .vote { display: flex; gap: 10px; margin-top: 14px; word-break: break-word; }
  .next { margin-top: 14px; padding-top: 12px; border-top: 1px solid #f0eef7; }
  .hint { box-shadow: inset 0 0 0 2px #b3a8ce; }`));
  document.body.append(root);
  try {
    const [pool, cases, jury] = await Promise.all([sully.characters.list(), sully.storage.get('cases'), sully.storage.get('jury')]);
    state.pool = pool; state.cases = Array.isArray(cases) ? cases : [];
    const known = (Array.isArray(jury) ? jury : []).filter((id) => pool.some((person) => person.id === id));
    state.jury = known.length ? known : pool.slice(0, MAX_JURORS).map((person) => person.id);
  } catch (error) {
    root.replaceChildren(h('p', { class: 'note' }, '讀不到存檔，關掉再開一次（' + error.message + '）'));
    return;
  }
  state.loaded = true; render();
  try { state.me = await sully.user.profile(); } catch { /* 不給名字就用「使用者」 */ }
}
boot();
