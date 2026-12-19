// 歪理辯論台：抽題 → 挑對手 → 辯三回合 → 評審宣判。進度與戰績存在本機。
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
// ── 歪理辯論台 ──
const ROUNDS = 3;
const TOPICS = [
  '泡麵加蛋算下廚', '香菜應該列入民法', '賴床五分鐘是一種投資', '沒回訊息等於已經回了', '冰箱裡最後一口歸先看到的人',
  '洗澡時想到的點子應該算加班', '貓才是房子的屋主', '珍珠奶茶算正餐', '說「隨便」的人不能嫌棄晚餐', '鬧鐘響第三次才算真的響',
  '襪子不成對也可以一起穿', '下雨天本來就不該出門', '外送備註是一種文學', '排隊時滑手機不算在排隊', '鳳梨放在披薩上是水果的自由',
  '星期日晚上應該算星期一', '充電線消失是家具的陰謀', '看完預告等於看過電影', '買書等於讀書', '螞蟻比人類更懂開會',
  '枕頭的冷面應該收費', '說「到了」的時候可以還在穿鞋', '影子應該有自己的生日', '減肥從明天開始永遠成立',
];
const state = { view: 'home', rivals: [], rival: null, topic: '', side: '贊成', gossip: false, gossipText: '', me: null, game: null, history: [], draft: '', busy: false, error: '', loaded: false };
const other = (side) => (side === '贊成' ? '反對' : '贊成');
const rivalOf = (game) => state.rivals.find((item) => item.id === game.rivalId) || { id: game.rivalId, name: game.rivalName, avatar: '' };
const canStart = () => !!state.topic.trim() && !!state.rival && !state.busy;

function drawTopic() {
  const rest = TOPICS.filter((topic) => topic !== state.topic);
  state.topic = rest[Math.floor(Math.random() * rest.length)];
  state.side = Math.random() < 0.5 ? '贊成' : '反對';
  render();
}

async function pickRival() {
  try {
    const picked = await sully.characters.pick();
    if (!picked) return;
    state.rivals = [picked, ...state.rivals.filter((item) => item.id !== picked.id)];
    chooseRival(picked);
  } catch (error) { if (error.message !== 'busy') { state.error = explain(error); render(); } }
}
function chooseRival(rival) { state.rival = rival; state.gossip = false; state.gossipText = ''; state.error = ''; render(); }

async function toggleGossip() {
  if (state.gossip) { state.gossip = false; state.gossipText = ''; render(); return; }
  const rival = state.rival;
  try {
    const text = await recentChat(rival.id, rival.name);
    if (state.rival !== rival) return;
    state.gossipText = text; state.gossip = !!text;
    state.error = text ? '' : '你們最近沒有私聊，他翻不到舊帳。';
  } catch (error) { state.error = error.message === 'denied' ? '沒有同意看聊天，他就不翻舊帳。' : explain(error); }
  render();
}

const transcript = (game) => game.lines.map((line) => (line.who === 'me' ? game.myName : game.rivalName) + '：' + line.text).join('\n');

// 對手說一段。最後一則是使用者的就接著反駁，還沒人說話就開場。
async function rivalSpeaks() {
  const game = state.game;
  state.busy = true; state.error = ''; render();
  const round = game.lines.filter((line) => line.who === 'me').length;
  try {
    const { text } = await sully.model.generate({
      purpose: 'argue', character: game.rivalId, maxTokens: 2000,
      system: '你正在和' + game.myName + '玩「歪理辯論台」。題目：「' + game.topic + '」。你這方' + other(game.side) + '，對方' + game.side + '。\n'
        + '規則：用你自己的個性和口吻說話，歪理要歪得有邏輯，抓住對方剛剛說的話反擊，不要跳出角色、不要改變立場、不要人身攻擊。每次 2 到 4 句，繁體中文，不寫動作描寫。\n'
        + (game.gossip ? '可以拿你們最近的聊天翻舊帳當論點，只能用下面真的出現過的事：\n' + game.gossip + '\n' : '')
        + (round ? '同時評估對方剛剛那段對觀眾的說服力。只輸出 JSON：{"reply":"你的反駁","crowd":整數,"move":"對方這招的名字，六字內"}。crowd 是 -20 到 20：對方這回合說得好是正數，你說得比較好是負數。'
          : '這是開場，先丟出你的主張。只輸出 JSON：{"reply":"你的開場"}。'),
      prompt: round ? '目前的辯論：\n' + transcript(game) + '\n\n輪到你反駁最後一段。' : '辯論開始，請開場。',
    });
    const data = readJson(text);
    // 沒照格式但有說話，就當成辯詞本身；格式壞掉的半截 JSON 不顯示。
    const reply = clean(data && data.reply, 1200) || (data || text.includes('{') ? '' : clean(text, 1200));
    if (!reply) throw new Error('model_failed');
    const crowd = Number(data && data.crowd);
    const shift = round && Number.isFinite(crowd) ? Math.max(-20, Math.min(20, Math.round(crowd))) : 0;
    const last = game.lines[game.lines.length - 1];
    if (last && last.who === 'me') { last.shift = shift; last.move = clean(data && data.move, 12); }
    game.crowd = Math.max(5, Math.min(95, game.crowd + shift));
    game.lines.push({ who: 'rival', text: reply });
    await save('game', game);
  } catch (error) { state.error = explain(error); }
  state.busy = false; render();
}

async function start() {
  if (!canStart()) return;
  state.game = {
    topic: state.topic.trim(), side: state.side, rivalId: state.rival.id, rivalName: state.rival.name,
    myName: (state.me && state.me.name) || '你', gossip: state.gossip ? state.gossipText : '', lines: [], crowd: 50, verdict: null,
  };
  state.view = 'stage'; state.draft = '';
  await rivalSpeaks();
}

async function speak() {
  const text = state.draft.trim();
  if (!text || state.busy) return;
  state.game.lines.push({ who: 'me', text });
  state.draft = '';
  save('game', state.game);
  await rivalSpeaks();
}

async function judge() {
  const game = state.game;
  if (state.busy) return;
  state.busy = true; state.error = ''; render();
  try {
    const { text } = await sully.model.generate({
      purpose: 'judge', maxTokens: 2000,
      system: '你是「歪理辯論台」的評審，正經八百地評一場沒營養的辯論。只看誰的歪理比較有創意、比較能自圓其說，不偏袒任何一方。繁體中文。\n'
        + '只輸出 JSON：{"winner":"A 或 B","scoreA":0到100,"scoreB":0到100,"reason":"兩三句判決理由，用兩人的名字稱呼，不要寫 A、B","bestLine":"全場最佳歪理，從辯論原文照抄一句","title":"頒給贏家的頭銜，八字內"}',
      prompt: '題目：「' + game.topic + '」\nA＝' + game.myName + '（' + game.side + '）\nB＝' + game.rivalName + '（' + other(game.side) + '）\n現場觀眾支持 A 的比例：' + game.crowd + '%\n\n' + transcript(game),
    });
    const data = readJson(text);
    const winner = clean(data && data.winner, 1), reason = clean(data && data.reason, 600);
    if (!reason || (winner !== 'A' && winner !== 'B')) throw new Error('model_failed');
    const score = (value) => (Number.isFinite(Number(value)) && value !== null ? Math.max(0, Math.min(100, Math.round(Number(value)))) : null);
    game.verdict = { iWon: winner === 'A', mine: score(data.scoreA), theirs: score(data.scoreB), reason, bestLine: clean(data.bestLine, 200), title: clean(data.title, 16) };
    state.history = [{ topic: game.topic, rivalName: game.rivalName, iWon: game.verdict.iWon, title: game.verdict.title, at: Date.now() }, ...state.history].slice(0, 50);
    await save('game', game);
    await save('history', state.history);
  } catch (error) { state.error = explain(error); }
  state.busy = false; render();
}

async function leave() {
  state.game = null; state.view = 'home'; state.error = ''; state.draft = '';
  drawTopic();
  try { await sully.storage.remove('game'); } catch { /* 下次開場會覆蓋 */ }
}

function homeView() {
  const wins = state.history.filter((item) => item.iWon).length;
  return [
    h('h1', null, '歪理辯論台'),
    h('p', { class: 'muted' }, state.history.length ? '戰績 ' + wins + ' 勝 ' + (state.history.length - wins) + ' 敗' : '三回合，看誰的歪理比較有道理'),
    h('h2', null, '題目'),
    h('div', { class: 'card', style: 'margin-top:0' },
      h('textarea', { rows: 2, maxlength: 80, placeholder: '自己出題，或抽一個', value: state.topic, 'aria-label': '題目', oninput: (e) => { state.topic = e.target.value; document.getElementById('start').disabled = !canStart(); } }),
      h('div', { class: 'seg', style: 'margin-top:10px' },
        ['贊成', '反對'].map((side) => h('button', { class: state.side === side ? 'on' : '', 'aria-pressed': String(state.side === side), onclick: () => { state.side = side; render(); } }, '我' + side)),
        h('button', { onclick: drawTopic }, '抽題'))),
    h('h2', null, '對手'),
    h('div', { class: 'card', style: 'margin-top:0' },
      state.rivals.map((rival) => {
        const on = !!state.rival && state.rival.id === rival.id;
        return h('button', { class: 'line' + (on ? ' picked' : ''), 'aria-pressed': String(on), onclick: () => chooseRival(rival) }, face(rival), h('span', { class: 'grow clip' }, rival.name), on ? '✓' : '');
      }),
      h('button', { class: 'plain', onclick: pickRival }, '＋ 挑別的角色')),
    state.rival && h('button', { class: 'line card' + (state.gossip ? ' picked' : ''), 'aria-pressed': String(state.gossip), onclick: toggleGossip },
      h('span', { class: 'grow' }, '讓他翻最近聊天的舊帳'), state.gossip ? '開' : '關'),
    state.error && h('p', { class: 'note' }, state.error),
    h('button', { id: 'start', class: 'main', disabled: !canStart(), onclick: start }, '上台'),
    state.history.length > 0 && h('h2', null, '過去的判決'),
    state.history.length > 0 && h('div', { class: 'card', style: 'margin-top:0' }, state.history.slice(0, 20).map((item) => h('div', { class: 'past' },
      h('p', null, item.topic), h('p', { class: 'muted' }, (item.iWon ? '你贏了' : '輸給') + item.rivalName + (item.title ? ' · ' + item.title : ''))))),
  ];
}

function stageView() {
  const game = state.game, rival = rivalOf(game), verdict = game.verdict;
  const spoken = game.lines.filter((line) => line.who === 'me').length;
  const last = game.lines[game.lines.length - 1];
  const waitingRival = !last || last.who === 'me';
  const finished = !waitingRival && spoken >= ROUNDS;
  const round = Math.max(1, Math.min(ROUNDS, waitingRival ? spoken : spoken + 1));
  return [
    h('p', { class: 'muted' }, verdict ? '判決出爐' : finished ? '辯論結束' : '第 ' + round + ' / ' + ROUNDS + ' 回合'),
    h('h1', null, game.topic),
    h('div', { class: 'card' },
      h('div', { class: 'row' }, h('span', { class: 'grow clip' }, game.myName + ' · ' + game.side), h('span', { class: 'clip', style: 'max-width:50%' }, other(game.side) + ' · ' + game.rivalName)),
      h('div', { class: 'meter', role: 'img', 'aria-label': '觀眾支持你 ' + game.crowd + '%' }, h('div', { style: 'width:' + game.crowd + '%' })),
      h('p', { class: 'muted' }, '觀眾 ' + game.crowd + '% 站你這邊')),
    game.lines.map((line) => {
      const score = line.who === 'me' ? [line.move, line.shift ? (line.shift > 0 ? '+' : '') + line.shift : ''].filter(Boolean).join(' · ') : '';
      return h('div', { class: 'say ' + line.who }, line.who === 'rival' && face(rival),
        h('div', { class: 'bubble' }, h('p', null, line.text), score && h('p', { class: 'move' }, score)));
    }),
    state.busy && h('p', { class: 'muted wait' }, finished ? '評審正在翻法典…' : game.rivalName + '正在想歪理…'),
    state.error && h('p', { class: 'note' }, state.error),
    !state.busy && waitingRival && h('button', { class: 'main', onclick: rivalSpeaks }, '再請他說一次'),
    !state.busy && !waitingRival && !finished && h('div', { class: 'card' },
      h('textarea', { rows: 3, maxlength: 500, placeholder: '你的歪理', 'aria-label': '你的歪理', value: state.draft, oninput: (e) => { state.draft = e.target.value; document.getElementById('speak').disabled = !state.draft.trim(); } }),
      h('button', { id: 'speak', class: 'main', style: 'margin-top:10px', disabled: !state.draft.trim(), onclick: speak }, '反駁')),
    !state.busy && finished && !verdict && h('button', { class: 'main', onclick: judge }, '請評審宣判'),
    verdict && h('div', { class: 'card verdict' },
      h('p', { class: 'big' }, verdict.iWon ? '你贏了' : game.rivalName + '贏了'),
      verdict.title && h('p', null, '「' + verdict.title + '」'),
      verdict.mine !== null && verdict.theirs !== null && h('p', { class: 'muted' }, '你 ' + verdict.mine + ' 分／' + game.rivalName + ' ' + verdict.theirs + ' 分'),
      h('p', { class: 'reason' }, verdict.reason),
      verdict.bestLine && h('p', { class: 'muted' }, '全場最佳：' + verdict.bestLine)),
    verdict && h('button', { class: 'main', onclick: leave }, '再辯一場'),
    !verdict && !state.busy && h('button', { class: 'plain', style: 'margin-top:12px', onclick: leave }, '棄權，回首頁'),
  ];
}

function render() {
  if (!state.loaded) return;
  const onStage = state.view === 'stage' && !!state.game;
  mount(onStage ? 'stage' : 'home', onStage ? stageView : homeView);
}

async function boot() {
  document.head.append(h('style', null, CSS + `
  .past { padding: 8px 0; border-bottom: 1px solid #f0eef7; }
  .past:last-child { border-bottom: 0; }
  .meter { height: 8px; margin: 10px 0 6px; border-radius: 8px; background: #e6dfea; overflow: hidden; }
  .meter div { height: 100%; border-radius: 8px; background: #807c9d; transition: width 0.4s; }
  .say { display: flex; gap: 8px; margin-top: 14px; }
  .say.me { justify-content: flex-end; }
  .bubble { max-width: 80%; padding: 10px 13px; border-radius: 16px; background: #fff; white-space: pre-wrap; word-break: break-word; }
  .me .bubble { background: #807c9d; color: #fff; }
  .move { margin-top: 4px; font-size: 12px; opacity: 0.85; }
  .wait { margin-top: 14px; }
  .verdict { text-align: center; padding: 20px 16px; }
  .big { font-size: 24px; font-weight: 600; color: #807c9d; }
  .reason { margin: 10px 0; text-align: left; }`));
  document.body.append(root);
  try {
    const [rivals, game, history] = await Promise.all([sully.characters.list(), sully.storage.get('game'), sully.storage.get('history')]);
    state.rivals = rivals; state.rival = rivals[0] || null; state.history = Array.isArray(history) ? history : [];
    if (game && Array.isArray(game.lines)) { state.game = game; state.view = 'stage'; }
  } catch (error) {
    root.replaceChildren(h('p', { class: 'note' }, '讀不到存檔，關掉再開一次（' + error.message + '）'));
    return;
  }
  state.loaded = true;
  drawTopic();
  try { state.me = await sully.user.profile(); } catch { /* 不給名字就叫「你」 */ }
}
boot();
