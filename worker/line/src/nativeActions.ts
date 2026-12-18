// T-01-1：LINE 上的角色自己用 App 原生功能。
// 模型照 App 聊天同一個標籤（[[ACTION:ADD_EVENT | 標題 | 日期]]）輸出；Worker 不執行，
// 只把標籤從要發到 LINE 的文字剝掉，收成結構化動作跟回覆一起寫進 outbox。
// App 同步收件時把動作交回原生 chatParser 執行（加進時光契約），見 utils/lineNativeActions.ts。
// 只有她本人的 1 對 1 留下動作；群組、聊天室一律只剝不留。
import { ADD_EVENT_TAG_RE, ADD_EVENT_WHEN_RE } from '../../../utils/addEventTag';

export interface LineNativeAction { type: 'add_event'; title: string; date: string }

/** 一則回覆最多帶幾個動作；多的丟掉（提示也說一次最多一個）。 */
export const LINE_NATIVE_ACTIONS_MAX = 3;
const TITLE_MAX = 60;

/** 標籤剝出來、驗過格式才算數；整行只有標籤的就整行拿掉，不留空泡泡。 */
export const splitLineNativeActions = (raw: string, keep: boolean): { text: string; actions: LineNativeAction[] } => {
  const actions: LineNativeAction[] = [];
  const lines = (raw ?? '').split('\n').flatMap(line => {
    const stripped = line.replace(ADD_EVENT_TAG_RE, (_tag, title: string, when: string) => {
      const action = keep ? toAction(title, when) : null;
      if (action && actions.length < LINE_NATIVE_ACTIONS_MAX
        && !actions.some(a => a.title === action.title && a.date === action.date)) actions.push(action);
      return '';
    });
    return stripped !== line && !stripped.trim() ? [] : [stripped];
  });
  return { text: lines.join('\n').trim(), actions };
};

const toAction = (title: string, when: string): LineNativeAction | null => {
  const t = title.trim();
  const match = ADD_EVENT_WHEN_RE.exec(when.trim());
  if (!t || Array.from(t).length > TITLE_MAX || !match) return null;
  return { type: 'add_event', title: t, date: match[2] ? `${match[1]} ${match[2]}` : match[1] };
};

/** 拼回原生標籤（App chatParser 認得的寫法）。 */
export const formatLineNativeActions = (actions: LineNativeAction[]): string =>
  actions.map(a => `[[ACTION:ADD_EVENT | ${a.title} | ${a.date}]]`).join('\n');

/** 生成持久化用：回覆＋標籤一起存，恢復路徑重發時再剝一次，動作不會丟。 */
export const withLineNativeActions = (text: string, actions: LineNativeAction[]): string =>
  actions.length ? `${text}\n${formatLineNativeActions(actions)}` : text;

/** outbox 欄位（JSON）讀回；格式不對就當沒有，不擋同步。 */
export const readLineNativeActions = (stored: string | null | undefined): LineNativeAction[] => {
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap(item => {
      const a = item as Partial<LineNativeAction> | null;
      const action = a?.type === 'add_event' && typeof a.title === 'string' && typeof a.date === 'string'
        ? toAction(a.title, a.date) : null;
      return action ? [action] : [];
    }).slice(0, LINE_NATIVE_ACTIONS_MAX);
  } catch { return []; }
};

/** 提示：只給她本人的 1 對 1。用的就是 App 私聊教的同一個工具，寫法也一樣。 */
export const LINE_NATIVE_ACTIONS_PROMPT = '例外：想主動把你們約好的日子記進她的日曆（紀念日、約好的某一天）時，可以另起一行輸出 `[[ACTION:ADD_EVENT | 標題 | YYYY-MM-DD]]`；談到明確的未來時刻，就按你當地的鐘輸出 `[[ACTION:ADD_EVENT | 活動 | YYYY-MM-DD HH:mm]]`，這是待她在 App 確認的約定提議。沒有明確時刻只記日期，不猜時間。這一行不會出現在 LINE 上，會加進她 App 的時光契約；只在真的有約定或值得紀念時才用，一次最多一個，正文照常自然回覆，不要提到標籤。';
