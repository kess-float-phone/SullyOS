// T-01-1／T-01-2：LINE 上的角色自己用 App 原生功能，結果經 LINE 同步回到 App。
// Worker 只把標籤剝出來存進 outbox（worker/line/src/nativeActions.ts）；這裡收件時交回
// App 原生的程式執行，跟 App 私聊走同一段程式碼：
// - 日程：拼回原生標籤交給 chatParser，加進時光契約（帶時刻的是待她確認的約定提議）。
// - 日記：排進原生的待寫日記佇列（utils/pendingDiary.ts），由它寫進她的 Notion／飛書日記本。
// - 音樂：她回到 App 時還在放角色看到的那首，才拼回 MUSIC_ACTION 交給 chatParser 收歌／一起聽。
// 每個動作都在私聊留一則標成 LINE 的系統提示或卡片，重播時靠它認出已做完的。
import { ADD_EVENT_WHEN_RE } from './addEventTag';
import { DB } from './db';
import { configuredDiaryKind } from './pendingDiary';
import { resolveCharTimeZone } from './timezone';
import type { MusicActionSnapshot } from './chatParser';

export type LineMusicVerb = 'join' | 'add' | 'add_new' | 'join_and_add' | 'join_and_add_new';
export type LineNativeAction =
  | { type: 'add_event'; title: string; date: string }
  | { type: 'diary'; kind: 'notion' | 'feishu'; title: string; mood?: string; content: string }
  | { type: 'music'; verb: LineMusicVerb; args: string[]; song: { title: string; artists?: string } };

const MAX_ACTIONS = 3;
const TITLE_MAX = 60;
const MOOD_MAX = 20;
const DIARY_CONTENT_MAX = 4000;
const MUSIC_ARG_MAX = 40;
const MUSIC_VERBS: readonly string[] = ['join', 'add', 'add_new', 'join_and_add', 'join_and_add_new'];

/** 標題、心情、歌單名這類短欄位：不能帶 | ] 換行（會拆壞原生標籤），長度有上限。 */
const short = (value: unknown, max: number, allowEmpty = false): string | null => {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v) return allowEmpty ? '' : null;
  return /[|\]\n]/.test(v) || Array.from(v).length > max ? null : v;
};

const parseOne = (item: unknown): LineNativeAction | null => {
  const a = item as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') return null;
  if (a.type === 'add_event') {
    const title = short(a.title, TITLE_MAX);
    return title && typeof a.date === 'string' && ADD_EVENT_WHEN_RE.test(a.date) ? { type: 'add_event', title, date: a.date } : null;
  }
  if (a.type === 'diary') {
    const title = short(a.title, TITLE_MAX, true);
    const mood = a.mood === undefined ? '' : short(a.mood, MOOD_MAX, true);
    const content = typeof a.content === 'string' ? a.content.trim() : '';
    if ((a.kind !== 'notion' && a.kind !== 'feishu') || title === null || mood === null
      || !content || content.length > DIARY_CONTENT_MAX) return null;
    return { type: 'diary', kind: a.kind, title, ...(mood ? { mood } : {}), content };
  }
  if (a.type === 'music') {
    const song = a.song as Record<string, unknown> | null;
    const title = song && typeof song === 'object' ? short(song.title, 120) : null;
    const artists = song?.artists === undefined ? '' : short(song.artists, 80, true);
    const args = Array.isArray(a.args) ? a.args.map(x => short(x, MUSIC_ARG_MAX)) : null;
    if (typeof a.verb !== 'string' || !MUSIC_VERBS.includes(a.verb) || !title || artists === null
      || !args || args.length > 2 || args.some(x => !x)) return null;
    return { type: 'music', verb: a.verb as LineMusicVerb, args: args as string[], song: { title, ...(artists ? { artists } : {}) } };
  }
  return null;
};

/** Worker 回傳的 nativeActions；格式不對的單筆丟掉，整個不對就當沒有，不擋同步。 */
/** 本機接好的日記本（Notion 優先），快照帶給 Worker 決定要不要教角色寫日記；都沒接就不帶。 */
export function readLineDiaryKind(): 'notion' | 'feishu' | undefined {
  try {
    return configuredDiaryKind(JSON.parse(localStorage.getItem('os_realtime_config') || 'null') ?? undefined);
  } catch {
    return undefined;
  }
}

export function parseLineNativeActions(value: unknown): LineNativeAction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const actions = value.flatMap(item => { const a = parseOne(item); return a ? [a] : []; }).slice(0, MAX_ACTIONS);
  return actions.length ? actions : undefined;
}

// 重播時查最近多少則 LINE 系統提示，找已做完的動作。重播只發生在收件確認前，很快就到。
const DONE_LOOKBACK = 200;

/** 跟 LINE 快照的 listeningNow 同一套清理（utils/lineListeningNow.ts），才比得起來。 */
const clip = (text: string | undefined, max: number) => (text || '').replace(/\s+/g, ' ').trim().slice(0, max);
const sameSong = (live: MusicActionSnapshot, song: { title: string; artists?: string }) =>
  clip(live.name, 120) === song.title && clip(live.artists, 80) === (song.artists ?? '');

/**
 * 執行一則 LINE 回覆帶的原生動作；重播同一則時可重複呼叫。at＝這則回覆在 LINE 上的時間，
 * delivery＝這則回覆的穩定編號。每個動作用 `${delivery}:${序號}` 當 lineAction：
 * 日程用它當穩定 ID 只插入，日記用它當待寫佇列的固定編號，系統提示／卡片帶著它；
 * 已在就算做完，整個跳過。日程存了、提示沒存就中斷的，重播時日程不重加、補上提示。
 */
export async function applyLineNativeActions(characterId: string, actions: LineNativeAction[], at: number, delivery: string): Promise<void> {
  if (!actions.length) return;
  const char = (await DB.getAllCharacters()).find(c => c.id === characterId);
  if (!char) return;
  const done = new Set((await DB.getRecentMessagesByCharIdAndSource(characterId, 'line', DONE_LOOKBACK))
    .map(m => m.metadata?.lineAction));
  // chatParser 牽涉播放器、通知等，用到才載入。
  const { ChatParser } = await import('./chatParser');
  let diaryQueued = false;
  for (const [index, a] of actions.entries()) {
    const lineAction = `${delivery}:${index}`;
    if (done.has(lineAction)) continue;
    const meta = { source: 'line', lineAction };
    if (a.type === 'add_event') {
      await ChatParser.parseAndExecuteActions(
        `[[ACTION:ADD_EVENT|${a.title}|${a.date}]]`, characterId, char.name, () => {}, undefined,
        resolveCharTimeZone(char), at, meta,
      );
    } else if (a.type === 'diary') {
      // 先落進原生待寫佇列（localStorage 同步落盤），收件就算安全交接；寫進日記本由佇列負責，
      // 網路失敗留著回前台補打，跟 App 私聊、雲端回覆的日記同一條路。
      const { enqueuePendingDiary, isPendingDiaryQueued } = await import('./pendingDiary');
      const day = new Date(at);
      const id = enqueuePendingDiary({
        id: `line-${lineAction}`, kind: a.kind, charId: characterId, charName: char.name,
        title: a.title || `${char.name}的日记 - ${day.getMonth() + 1}/${day.getDate()}`,
        content: a.content, ...(a.mood ? { mood: a.mood } : {}), meta,
      });
      // 存儲滿了之類寫不進去時佇列只留 log；這裡要丟錯，不確認收件，日記才不會無聲丟掉。
      if (!isPendingDiaryQueued(id)) throw new Error('LINE 角色的日記沒排進待寫佇列');
      diaryQueued = true;
    } else {
      const { loadMusicHooks } = await import('../context/MusicContext');
      const { noteMusicActionMiss } = await import('./listenTogether');
      const hooks = loadMusicHooks();
      const label = a.verb.startsWith('join') ? '加入一起聽' : '收進歌單';
      if (!hooks) {
        console.warn('[LINE] 播放器還沒準備好，LINE 上的音樂動作沒做:', { characterId, verb: a.verb });
        noteMusicActionMiss(characterId, label, '你在 LINE 上說的，App 的播放器當時用不了');
        continue;
      }
      // 只認角色寫這則回覆時看到的那首：她已經換歌、停了，就不能把別首收進歌單。
      const live = hooks.getListeningSnapshot();
      if (!live || !sameSong(live, a.song)) {
        noteMusicActionMiss(characterId, label, '你在 LINE 上說的，她回到 App 時已經沒在放那首');
        continue;
      }
      await ChatParser.parseAndExecuteActions(
        `[[MUSIC_ACTION:${a.verb}${a.args.length ? `|${a.args.join('|')}` : ''}]]`, characterId, char.name, () => {},
        hooks, resolveCharTimeZone(char), at, meta, undefined, undefined, { allowSearchPlaylist: false, currentSong: live },
      );
    }
  }
  // 原生規矩：頁面看得見才寫日記本（背景易被打斷），看不見就留在佇列等回前台補打。
  if (diaryQueued && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
    const [{ drainPendingDiaries }, { loadRealtimeConfigFromLocalStorage }] = await Promise.all([
      import('./pendingDiary'), import('./activeMsgRuntime'),
    ]);
    void drainPendingDiaries(loadRealtimeConfigFromLocalStorage());
  }
}
