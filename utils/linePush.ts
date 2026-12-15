// utils/linePush.ts
// 她在 App 裡叫他用 LINE 發一則訊息：模型按工具說明只輸出 {"tool": "line_send", "text": "..."}，
// App 在這裡攔下來驗證、調 Worker 的 POST /line-push 真的發去 LINE。
// Worker 端契約（見 worker/line/src/proactive.ts 的 requestLinePush，live 已上線）：
//   POST /line-push {text, idempotencyKey?}，Bearer LINE_WORKER_TOKEN。
//   text 非空、最多 1000 字；每分鐘 1 則、每天 20 則（429）；沒鎖定擁有者 400 no_owner_bound；
//   成功 {ok: true, messageId, deduplicated?}，同時寫一筆 outbox（assistant、source='line'），
//   App 下次同步會把他發的這則拉回來，兩邊記錄一致。
// 發送成功後，App 把這則以 metadata {source: 'line', linePush: true} 存進私聊，
// 所以他記得自己是在 LINE 上發的（地點標記那條路徑會給它 [LINE]，不會誤認成 App 裡說的）。
// 工具只在 LINE 已設定＋已開啟時才提供（提示詞那一側把關）；這裡再驗一次，沒設定絕不發。
// Token、API key 絕不進這裡的狀態或 log。
import { lineAuthHeaders, loadLineChannel, type LineChannelConfig } from './lineChannel';

/** Worker 的 /line-push 上限（跟 worker/line/src/proactive.ts 的 LINE_PUSH_MAX_CHARS 一致）。 */
export const LINE_PUSH_MAX_CHARS = 1000;

/** LINE 已設定（地址＋Token）且總開關開著：line_send 工具可以提供。 */
export function isLinePushAvailable(config: LineChannelConfig = loadLineChannel()): boolean {
  return Boolean(config.workerUrl.trim() && config.token.trim() && config.enabled);
}

/**
 * 從模型回覆裡解析 line_send 指令。只接受「整則回覆就是這一個 JSON 指令」
 *（可包一層 ```json fenced block）；正文裡夾帶指令、或指令外還有別的話都不算——
 * 那種情況不發送、原樣當一般回覆落庫，讓她看得到模型寫了什麼。
 */
export function parseLineSendCommand(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  if (!unfenced.startsWith('{') || !unfenced.endsWith('}')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(unfenced);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.tool !== 'line_send') return null;
  if (typeof record.text !== 'string' || !record.text.trim()) return null;
  if (Array.from(record.text).length > LINE_PUSH_MAX_CHARS) return null;
  return record.text.trim();
}

/**
 * 流式預覽用：回覆裡一旦出現 line_send 指令（寫完的或還在寫的），從指令開頭截掉，
 * 原始 JSON 不閃給她看。指令前的一般文字照常顯示。
 */
export function maskLineSendCommandForPreview(text: string): string {
  // 完整的 {"tool": "line_send", ...}：從 { 截掉。
  const complete = /\{\s*"tool"\s*:\s*"line_send"/.exec(text);
  if (complete) return text.slice(0, complete.index);
  // 還在寫的指令：{"tool": "line_send 沒寫完、{"tool": "line_s…、{"tool": "…——
  // 從 { 起、值是 "line_send" 的前綴（或還沒寫到值）時也先扣住。
  const open = text.lastIndexOf('{"tool"');
  if (open < 0) return text;
  const tail = text.slice(open);
  if (/^\{\s*"tool"\s*:\s*"line_send"?$/.test(tail)) return text.slice(0, open);
  if (/^\{\s*"tool"\s*:\s*"line_s[a-z]*"?$/.test(tail)) return text.slice(0, open);
  if (/^\{\s*"tool"\s*:\s*"?$/.test(tail)) return text.slice(0, open);
  if (/^\{\s*"tool"\s*:\s*$/.test(tail)) return text.slice(0, open);
  return text;
}

/** POST /line-push 失敗的錯誤：code 讓呼叫方決定顯示什麼（404 = Worker 還沒更新）。 */
export class LinePushError extends Error {
  readonly code: 'worker_outdated' | 'rate_limited' | 'no_owner' | 'bad_text' | 'push_failed' | 'unreachable';
  readonly retryAfterMs?: number;
  constructor(
    code: LinePushError['code'],
    message: string,
    retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'LinePushError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * 調 Worker 的 POST /line-push 真的發去 LINE。成功回 {messageId, deduplicated?}。
 * 404 表示 Worker 還沒有這條路由（舊版 Worker）：呼叫方要顯示「Worker 需要更新」，
 * 而不是當成一般的發送失敗、更不能假裝發出去了。
 */
export async function sendLinePush(
  config: LineChannelConfig,
  text: string,
  idempotencyKey?: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ messageId: string; deduplicated?: boolean }> {
  const trimmed = text.trim();
  if (!trimmed) throw new LinePushError('bad_text', '要發的訊息是空的');
  if (Array.from(trimmed).length > LINE_PUSH_MAX_CHARS) {
    throw new LinePushError('bad_text', `LINE 訊息最多 ${LINE_PUSH_MAX_CHARS} 字`);
  }
  const base = config.workerUrl.trim().replace(/\/+$/, '');
  const headers = lineAuthHeaders(config);
  if (!base || !headers) throw new LinePushError('unreachable', '請先填 Worker 地址和 LINE_WORKER_TOKEN');
  let res: Response;
  try {
    res = await fetchFn(`${base}/line-push`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: trimmed,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      }),
    });
  } catch {
    throw new LinePushError('unreachable', '連不上 Worker，LINE 訊息沒有發出去');
  }
  if (res.status === 404) {
    throw new LinePushError('worker_outdated', 'Worker 還沒更新到支援 /line-push 的版本，請先更新 Worker，這則訊息沒有發出去');
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch { /* 非 JSON 回應：下面按狀態碼處理。 */ }
  if (!res.ok) {
    const code = data?.error?.code as string | undefined;
    const message = typeof data?.error?.message === 'string' && data.error.message
      ? data.error.message
      : `LINE 發送失敗（${res.status}）`;
    if (res.status === 429) {
      throw new LinePushError('rate_limited', message, typeof data?.error?.retryAfterMs === 'number' ? data.error.retryAfterMs : undefined);
    }
    if (code === 'no_owner_bound') throw new LinePushError('no_owner', '還沒鎖定擁有者，沒有可發送的對象');
    if (code === 'bad_text') throw new LinePushError('bad_text', message);
    throw new LinePushError('push_failed', message);
  }
  if (!data?.ok || typeof data?.messageId !== 'string') {
    throw new LinePushError('push_failed', 'Worker 回應看不懂，LINE 訊息可能沒有發出去');
  }
  return { messageId: data.messageId, ...(data.deduplicated === true ? { deduplicated: true } : {}) };
}

/**
 * line_send 的工具說明：只在 1:1 私聊、且 LINE 已設定＋開啟時拼進系統提示詞。
 * 只有她明確叫他用 LINE 發訊息時才用；平常回覆絕對不輸出這個指令。
 * （提示詞正文是簡體，這裡跟著用簡體；App 界面仍是繁體。）
 */
export function buildLineSendToolSpec(): string {
  return [
    '[LINE 发送工具]',
    '只有她明确让你用 LINE 发一条消息给她时（例如“用 LINE 发一条消息给我”、“在 LINE 上跟我说……”），',
    '才输出下面这一个 JSON 指令作为整条回复，不要加任何其他文字、不要用代码块包裹、不要解释：',
    '{"tool": "line_send", "text": "要发的内容"}',
    'text 里放她要你发的原话（她口述了就照她说的写；没口述就用你的口吻写一条简短的消息）；',
    '最多 1000 字。没有她明确要求时，绝对不要输出这个指令，正常在 App 里回复就好。',
    '指令发出后，App 会真的把这条消息发到她的 LINE 上，并在 App 聊天里留一条“透过 LINE 发送”的记录。',
  ].join('\n');
}
