// T-01-1：LINE 上的角色自己用 App 原生功能，結果經 LINE 同步回到 App。
// Worker 只把標籤剝出來存進 outbox（worker/line/src/nativeActions.ts）；這裡收件時
// 拼回原生標籤、交給原生 chatParser 執行，跟 App 私聊走同一段程式碼：
// 加進時光契約（帶時刻的是待她確認的約定提議）、私聊留一則系統提示（標成 LINE）。
import { ADD_EVENT_WHEN_RE } from './addEventTag';
import { DB } from './db';
import { resolveCharTimeZone } from './timezone';

export interface LineNativeAction { type: 'add_event'; title: string; date: string }

const MAX_ACTIONS = 3;
const TITLE_MAX = 60;

/** Worker 回傳的 nativeActions；格式不對的單筆丟掉，整個不對就當沒有，不擋同步。 */
export function parseLineNativeActions(value: unknown): LineNativeAction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const actions = value.flatMap((item): LineNativeAction[] => {
    const a = item as Partial<LineNativeAction> | null;
    if (a?.type !== 'add_event' || typeof a.title !== 'string' || typeof a.date !== 'string') return [];
    const title = a.title.trim();
    if (!title || /[|\]\n]/.test(title) || Array.from(title).length > TITLE_MAX || !ADD_EVENT_WHEN_RE.test(a.date)) return [];
    return [{ type: 'add_event', title, date: a.date }];
  }).slice(0, MAX_ACTIONS);
  return actions.length ? actions : undefined;
}

/** 新收的回覆才執行一次（收據已存在或已刪除時呼叫方不會叫）。at＝這則回覆在 LINE 上的時間。 */
export async function applyLineNativeActions(characterId: string, actions: LineNativeAction[], at: number): Promise<void> {
  if (!actions.length) return;
  const char = (await DB.getAllCharacters()).find(c => c.id === characterId);
  if (!char) return;
  const tags = actions.map(a => `[[ACTION:ADD_EVENT|${a.title}|${a.date}]]`).join('\n');
  // chatParser 牽涉播放器、通知等，用到才載入。
  const { ChatParser } = await import('./chatParser');
  await ChatParser.parseAndExecuteActions(
    tags, characterId, char.name, () => {}, undefined, resolveCharTimeZone(char), at, { source: 'line' },
  );
}
