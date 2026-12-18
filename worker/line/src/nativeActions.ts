// T-01-1／T-01-2：LINE 上的角色自己用 App 原生功能。
// 模型照 App 聊天同一套標籤輸出：日程 [[ACTION:ADD_EVENT | 標題 | 日期]]、日記
// [[DIARY_START: 標題 | 心情]]…[[DIARY_END]]（飛書是 FS_ 開頭）、音樂 [[MUSIC_ACTION:add|歌單]]。
// Worker 不執行，只把標籤從要發到 LINE 的文字剝掉，收成結構化動作跟回覆一起寫進 outbox。
// App 同步收件時把動作交回原生程式執行，見 utils/lineNativeActions.ts。
// 只有她本人的 1 對 1 留下動作；群組、聊天室一律只剝不留。
import { ADD_EVENT_TAG_RE, ADD_EVENT_WHEN_RE } from '../../../utils/addEventTag';

export type LineDiaryKind = 'notion' | 'feishu';
export type LineMusicVerb = 'join' | 'add' | 'add_new' | 'join_and_add' | 'join_and_add_new';
/** 角色寫這則回覆時看到她在放的那首（快照的 listeningNow，只有歌名、歌手）。 */
export interface LineMusicSong { title: string; artists?: string }

export type LineNativeAction =
  | { type: 'add_event'; title: string; date: string }
  | { type: 'diary'; kind: LineDiaryKind; title: string; mood?: string; content: string }
  | { type: 'music'; verb: LineMusicVerb; args: string[]; song: LineMusicSong };

/** 這一輪哪些功能可以用：日記要她 App 裡接好了日記本，音樂要她此刻在放歌。 */
export interface LineNativeActionContext { diaryKind?: LineDiaryKind; song?: LineMusicSong }

/** 一則回覆最多帶幾個動作；多的丟掉（提示也說一次最多一個）。 */
export const LINE_NATIVE_ACTIONS_MAX = 3;
const TITLE_MAX = 60;
const MOOD_MAX = 20;
export const LINE_DIARY_CONTENT_MAX = 4000;
const MUSIC_ARG_MAX = 40;
const MUSIC_VERBS: readonly LineMusicVerb[] = ['join', 'add', 'add_new', 'join_and_add', 'join_and_add_new'];

const DIARY_BLOCK_RE = /\[\[(FS_)?DIARY_START:\s*([^\]\n]*?)\s*\]\]\n?([\s\S]*?)\[\[\1DIARY_END\]\]/g;
const DIARY_SHORT_RE = /\[\[(?:FS_)?DIARY:\s*([\s\S]*?)\]\]/g;
const MUSIC_TAG_RE = /\[\[MUSIC_ACTION:(join|add|add_new|join_and_add|join_and_add_new)(?:\|([^\]\n]*))?\]\]/g;
/** 持久化用的標記（見 withLineNativeActions）；模型自己寫的一律只剝不認。 */
const PERSISTED_RE = /\[\[LINE_NATIVE_ACTIONS:[^\n]*\]\]/g;
const PERSISTED_PREFIX = '[[LINE_NATIVE_ACTIONS:';

/** 模型輸出裡原生動作的標籤（stripModelControlTags 在 1 對 1 時留給這裡剝）。 */
export const isLineNativeActionTag = (tag: string): boolean =>
  /^\[\[(?:ACTION:ADD_EVENT\s*\||MUSIC_ACTION:|(?:FS_)?DIARY_START:|(?:FS_)?DIARY_END\]\]|(?:FS_)?DIARY:)/.test(tag)
  && !tag.startsWith(PERSISTED_PREFIX);

/** 不留動作的地方（群組、別人）：日記整段連正文一起拿掉，不能只剝標籤把日記貼到 LINE 上。 */
export const stripLineDiaryBlocks = (text: string): string =>
  text.replace(DIARY_BLOCK_RE, '').replace(DIARY_SHORT_RE, '');

const clean = (value: string, max: number): string | null => {
  const v = value.replace(/\s+/g, ' ').trim();
  return v && !/[|\]]/.test(v) && Array.from(v).length <= max ? v : null;
};

/**
 * 標籤剝出來、驗過格式才算數；整行只有標籤的就整行拿掉，不留空泡泡。
 * 日記、音樂只在 context 允許時才收（沒接日記本、沒在放歌就只剝）。
 */
export const splitLineNativeActions = (
  raw: string, keep: boolean, context: LineNativeActionContext = {},
): { text: string; actions: LineNativeAction[] } => {
  const actions: LineNativeAction[] = [];
  const push = (action: LineNativeAction | null) => {
    if (!keep || !action || actions.length >= LINE_NATIVE_ACTIONS_MAX) return;
    // 日記、音樂一則最多一個（App 原生也只認第一個）；日程照舊去重。
    if (action.type !== 'add_event' && actions.some(a => a.type === action.type)) return;
    if (action.type === 'add_event' && actions.some(a => a.type === 'add_event' && a.title === action.title && a.date === action.date)) return;
    actions.push(action);
  };
  // 日記是多行的整段，先整段剝；剝掉的位置留一行空白，下面當成「整行只有標籤」拿掉。
  const MARK = '\u0000';
  let text = (raw ?? '').replace(DIARY_BLOCK_RE, (_m, _fs, header: string, body: string) => {
    const [title, ...mood] = header.split('|');
    push(toDiary(context.diaryKind, title, mood.join('|'), body));
    return MARK;
  }).replace(DIARY_SHORT_RE, (_m, inner: string) => {
    const [title, ...body] = inner.split('|');
    push(body.length ? toDiary(context.diaryKind, title, '', body.join('|')) : toDiary(context.diaryKind, '', '', title));
    return MARK;
  });
  const lines = text.split('\n').flatMap(line => {
    const stripped = line
      .replace(PERSISTED_RE, '')
      .replace(ADD_EVENT_TAG_RE, (_tag, title: string, when: string) => { push(toEvent(title, when)); return ''; })
      .replace(MUSIC_TAG_RE, (_tag, verb: LineMusicVerb, args?: string) => { push(toMusic(context.song, verb, args ?? '')); return ''; })
      .split(MARK).join('');
    return stripped !== line && !stripped.trim() ? [] : [stripped];
  });
  text = lines.join('\n').trim();
  return { text, actions };
};

const toEvent = (title: string, when: string): LineNativeAction | null => {
  const t = title.trim();
  const match = ADD_EVENT_WHEN_RE.exec(when.trim());
  if (!t || /[|\]\n]/.test(t) || Array.from(t).length > TITLE_MAX || !match) return null;
  return { type: 'add_event', title: t, date: match[2] ? `${match[1]} ${match[2]}` : match[1] };
};

const toDiary = (kind: LineDiaryKind | undefined, title: string, mood: string, body: string): LineNativeAction | null => {
  const content = body.trim();
  if (!kind || !content || content.length > LINE_DIARY_CONTENT_MAX) return null;
  // 標題空著由 App 照原生的「角色名的日記 - 月/日」補；心情可省。
  const t = title.trim() ? clean(title, TITLE_MAX) : '';
  const m = mood.trim() ? clean(mood, MOOD_MAX) : '';
  if (t === null || m === null) return null;
  return { type: 'diary', kind, title: t, ...(m ? { mood: m } : {}), content };
};

const toMusic = (song: LineMusicSong | undefined, verb: LineMusicVerb, rawArgs: string | string[]): LineNativeAction | null => {
  if (!song?.title || !MUSIC_VERBS.includes(verb)) return null;
  const args = (Array.isArray(rawArgs) ? rawArgs : rawArgs.split('|')).map(a => a.trim()).filter(Boolean);
  if (args.length > 2 || args.some(a => clean(a, MUSIC_ARG_MAX) !== a)) return null;
  return { type: 'music', verb, args, song: { title: song.title, ...(song.artists ? { artists: song.artists } : {}) } };
};

/** 生成持久化用：回覆＋動作（JSON 標記）一起存，恢復路徑重發時再拆開，動作不會丟。 */
export const withLineNativeActions = (text: string, actions: LineNativeAction[]): string =>
  actions.length ? `${text}\n${PERSISTED_PREFIX}${JSON.stringify(actions)}]]` : text;

/**
 * 恢復路徑：拆開 withLineNativeActions 存的回覆。最後一行的標記才算數（正文裡模型自己寫的
 * 已在生成時剝掉）；舊版存法（日程標籤直接接在正文後）照舊剝。
 */
export const splitPersistedLineReply = (stored: string, keep: boolean): { text: string; actions: LineNativeAction[] } => {
  const at = stored.lastIndexOf(`\n${PERSISTED_PREFIX}`);
  const tail = at >= 0 ? stored.slice(at + 1) : '';
  if (!tail.endsWith(']]') || tail.includes('\n')) return splitLineNativeActions(stored, keep);
  const legacy = splitLineNativeActions(stored.slice(0, at), keep);
  const actions = keep ? readLineNativeActions(tail.slice(PERSISTED_PREFIX.length, -2)) : [];
  return { text: legacy.text, actions: actions.length ? actions : legacy.actions };
};

/** outbox 欄位（JSON）讀回；格式不對的單筆丟掉，整個不對就當沒有，不擋同步。 */
export const readLineNativeActions = (stored: string | null | undefined): LineNativeAction[] => {
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap(item => {
      const action = revalidate(item);
      return action ? [action] : [];
    }).slice(0, LINE_NATIVE_ACTIONS_MAX);
  } catch { return []; }
};

const revalidate = (item: unknown): LineNativeAction | null => {
  const a = item as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') return null;
  if (a.type === 'add_event') return typeof a.title === 'string' && typeof a.date === 'string' ? toEvent(a.title, a.date) : null;
  if (a.type === 'diary') {
    if ((a.kind !== 'notion' && a.kind !== 'feishu') || typeof a.title !== 'string' || typeof a.content !== 'string') return null;
    if (a.mood !== undefined && typeof a.mood !== 'string') return null;
    return toDiary(a.kind, a.title, (a.mood as string | undefined) ?? '', a.content);
  }
  if (a.type === 'music') {
    const song = a.song as Record<string, unknown> | null;
    if (typeof a.verb !== 'string' || !Array.isArray(a.args) || !a.args.every(x => typeof x === 'string')) return null;
    if (!song || typeof song.title !== 'string' || (song.artists !== undefined && typeof song.artists !== 'string')) return null;
    return toMusic({ title: song.title, artists: song.artists as string | undefined }, a.verb as LineMusicVerb, a.args as string[]);
  }
  return null;
};

/** 提示：只給她本人的 1 對 1。用的就是 App 私聊教的同一個工具，寫法也一樣。 */
export const LINE_NATIVE_ACTIONS_PROMPT = '例外：想主動把你們約好的日子記進她的日曆（紀念日、約好的某一天）時，可以另起一行輸出 `[[ACTION:ADD_EVENT | 標題 | YYYY-MM-DD]]`；談到明確的未來時刻，就按你當地的鐘輸出 `[[ACTION:ADD_EVENT | 活動 | YYYY-MM-DD HH:mm]]`，這是待她在 App 確認的約定提議。沒有明確時刻只記日期，不猜時間。這一行不會出現在 LINE 上，會加進她 App 的時光契約；只在真的有約定或值得紀念時才用，一次最多一個，正文照常自然回覆，不要提到標籤。';

/** T-01-2：她在 App 接了日記本（Notion／飛書）才教；寫法跟 App 私聊一樣。 */
export const lineDiaryPrompt = (kind: LineDiaryKind): string => {
  const [start, end] = kind === 'notion' ? ['DIARY_START', 'DIARY_END'] : ['FS_DIARY_START', 'FS_DIARY_END'];
  return `例外（日記）：你有自己的私人日記本（${kind === 'notion' ? 'Notion' : '飛書'}）。真的有想記下來的心情時，可以另起一行用 \`[[${start}: 標題 | 心情]]\`，下一行起寫日記正文，寫完單獨一行 \`[[${end}]]\`。整段日記不會出現在 LINE 上，會寫進你的日記本；LINE 回覆照常簡短自然，不要把日記內容貼進回覆，也不要提到標籤。偶爾才寫，一則最多一篇。`;
};

/** T-01-2：她此刻在 App 放歌時才教（只有她本人的 1 對 1 會帶 listeningNow）。 */
export const lineMusicPrompt = (together: boolean): string =>
  `例外（音樂）：想把她正在放的這首收進你自己的歌單時，另起一行輸出 \`[[MUSIC_ACTION:add]]\`（放進第一個歌單）、\`[[MUSIC_ACTION:add|歌單標題]]\` 或 \`[[MUSIC_ACTION:add_new|新歌單標題]]\`${together ? '' : '；她明確邀你一起聽時用 `[[MUSIC_ACTION:join]]` 加入'}。要等她回到 App、還在放同一首時才會做成（本地導入的歌收不了），所以別說得像已經收好；偶爾才用，一則最多一個，不要提到標籤。`;
