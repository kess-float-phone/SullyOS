/**
 * `[[ACTION:ADD_EVENT | 標題 | YYYY-MM-DD]]`／`[[ACTION:ADD_EVENT | 活動 | YYYY-MM-DD HH:mm]]`：
 * 角色把日子加進她的時光契約。App 聊天（chatParser）和 LINE Worker 共用這一份，
 * Worker 收下的標籤 App 一定認得。
 * 雲端 classifier 保留 date 餘下的整段文本，舊 Worker 也能回放帶時刻的提議。
 */
export const ADD_EVENT_TAG_RE = /\[\[ACTION:ADD_EVENT\s*\|\s*([^|\]\n]+?)\s*\|\s*([^\]\n]+?)\]\]/g;
/** 日期，或日期＋時刻（分隔可以是空白、T 或 |）。 */
export const ADD_EVENT_WHEN_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T|]+(\d{2}:\d{2}))?$/;
