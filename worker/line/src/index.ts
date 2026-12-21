import { currentScope, project, protocolFor, readCutover, replaySourceForCharacter, stamp, verifiedReplaySource } from './lineImportScope';
// worker/line/src/index.ts
// sullyos-line Worker 入口：LINE webhook 收件＋伺服器端生成。
//
// 路由（全部在這台 Worker 內）：
//   POST /line-webhook  LINE webhook 收件（唯一公開入口，x-line-signature 驗簽）
//   POST /line-snapshot 瀏覽器上傳角色卡／世界書／對話快照（Bearer LINE_WORKER_TOKEN）
//   GET  /line-sync     瀏覽器讀取可重播的 LINE 對話（不標記）
//   POST /line-sync/ack IndexedDB 提交後才確認指定 outbox id
//   GET  /line-status   設定頁顯示：佇列待處理數、快照新舊、最近錯誤（同上）
//   POST /line-admin    緊急停用開關、重設擁有者、白名單編輯（同上）
//   /threads-*          Threads 官方 API（見 worker/line/src/threads.ts）：
//                       狀態、OAuth 授權、拉取她的貼文、同步回瀏覽器、手動發文、刷新 token。
//                       非 Threads 路徑時 handleThreadsRequest 回 null，交給 LINE 路由。
//   queue line-inbox    webhook 入隊後由 consumer 處理（15 分鐘上限，即時回覆）。
//   cron 每 1 分鐘：只回收過期認領（processing 且租約到期）並重新入隊，
//   絕不自己生成（2026-12-15 架構修正：免費方案 cron 只有 10ms CPU，組 prompt
//   做到一半被砍、列卡在 processing；生成只走 queue consumer 唯一執行者）。
//   同一跳也跑 Threads（拉取節流 30 分鐘、token 效期檢查），見 runThreadsCron。
//
// 關鍵契約（計畫 §1.4＋Queues 架構＋2026-12-15 架構修正）：
// - 驗簽用收到的原始 body（request.text()），驗完才 JSON.parse。
// - webhook 只驗簽＋入隊（await LINE_QUEUE.sendBatch），成功才回 200；
//   入隊成功後 best-effort 把列先寫進 D1（合併同批用，見 collectBurst；
//   寫失敗不擋 200，consumer 會自己補寫）；webhook 不生成
//   （waitUntil 只有 30 秒，Gemini 生成常超時被砍）。
//   唯一例外：已讀主路徑讀一次 bot config（單一輕量 SELECT，只為判定是否為
//   擁有者訊息），標示本身走 ctx.waitUntil 不擋 200；讀失敗就跳過靠備援。
// - 已讀：主路徑 webhook（waitUntil，僅擁有者）＋備援 processClaimedRow
//   （queue 共用，認領後補讀；cron 不再跑備援）。新版端點 POST /v2/bot/chat/markAsRead，
//   body 只有 {"markAsReadToken": token}（官方文件，見 markAsRead 上方註解）；
//   舊版 /v2/bot/message/markAsRead + {"chat": ...} 是企業版 API，一般頻道會失敗。
// - 生成只走 queue consumer（唯一執行者）：insertInboxIgnore 去重 →
//   tryLockOwner 自動鎖定擁有者 → 認領（claim_id＋租約圍欄） → processClaimedRow
//   生成＋發送＋寫回 outbox。cron 只回收過期認領並重新入隊，絕不生成。
// - 去重：同一事件 id 已存在不代表已完成——只有 done／failed／ignored 才跳過；
//   pending／processing（未完成）的 queue 重投遞必須重新認領處理（租約到期才能接手）。
// - 認領圍欄：每次認領寫唯一 claim_id＋10 分鐘租約；狀態轉換帶 claim_id 驗證
//   擁有權，租約被接手時寫入失敗、停手不發送。重試全域封頂：列上的 reply_attempts
//   最多 MAX_TOTAL_ATTEMPTS 次（LLM 內部 3 次是同一層級嘗試內，另計）。
// - 生成持久化：模型回覆先寫庫（stage='generated'）再發送；認領者死在發送前，
//   下一個認領者直接發已生成的回覆，不重叫模型（也不重發：sent_log 冪等）。
// - 同一使用者同時間連發的多則訊息合併一次回覆（2026-12-15，見 collectBurst／
//   processBurstRows）：認領後等同批到齊（debounce），一次生成、一次發送；
//   單則訊息照常一次生成、一次回覆。分批的依據是 burst_id（第一則的 id）。
// - Reply 只在事件 45 秒內用；逾時或 Reply 失敗改 Push（只 Push 一次，
//   以 line_inbox.id 作冪等鍵記 line_sent_log；Push 每次重試共用同一把
//   X-Line-Retry-Key，存在列上的 push_retry_key）。queue 處理時事件多半
//   已逾 45 秒，直接走 Push，不受 reply token 效期影響。
// - 模型失敗不回罐頭訊息；驗簽失敗 401 不入隊；入隊失敗回 503（LINE 會重發，
//   需在 LINE Developers 開啟 webhook redelivery；去重靠 webhookEventId）。
// - 橘子汽水 OpenAI 相容端點是 /v1（/v1beta 是 Gemini 原生 API，沒有
//   /chat/completions，會 404），見 llm.ts。

import { splitLineNativeActions, splitPersistedLineReply, withLineNativeActions, type LineNativeAction, type LineNativeActionContext } from './nativeActions';
import {
  buildPushPayload,
  buildReplyPayload,
  isLineSenderAllowed,
  mentionsBot,
  parseLineEvent,
  parseLineWebhookBody,
  shouldAutoLockOwner,
  shouldUseReplyApi,
  splitLineTextMessages,
  truncateLineReply,
  verifyLineSignature,
  type ParsedLineEvent,
} from './line-protocol';
import { activeListeningSong, buildLineCharacterRequest, buildPublicGroupRequest, type ContextMessage } from './context';
import { buildDialogueRequestBody, callLineChat, LlmError } from './llm';
import { ensureProviderBindingPolicy, LineProviderError, readLineProvider, validateLineProvider, writeLineProvider } from './provider';
import { analyseIncomingMedia, extractThreadsUrl } from './media';
import { handleThreadsRequest, runThreadsCron } from './threads';
import { buildActivityPrompt, projectActivityFacts } from './activity-timeline';
import { resolveLineWeather } from './lineWeatherCache';
import { deriveActivityScope, ensureActivitySchema, pruneActivityTimeline, readActivityFacts } from './activity-store';
import { protectSchema } from './schemaGuard';
import {
  activeOwner, activityEnabled, activityLineRoute,
  handleLineActivity, recoverConfirmedLineActivity, sendBurstWithActivity, type TimelineProcessResult,
} from './activity-line-adapter';
import { readGroupHistory, listVerifiedOwnerDmOutbox, readVerifiedOwnerDmHistory, withoutReplayTombstones } from './activity-line-history';
import { handleThreadsAutoRequest, runThreadsAutoReplies } from './threadsAuto';
import { handleProactiveRequest, newUuidV4 } from './proactive';
import { handleEnginesRequest } from './engines';
import {
  claimInboxById,
  claimNextPending,
  ensureSchema,
  getBotConfig,
  getInboxById,
  getSnapshot,
  getStatusSummary,
  hasSentLog,
  hasRecentGroupActivity,
  insertInboxIgnore,
  insertOutbox,
  insertSentLog,
  listBurstRows,
  listPendingBurstChainCandidates,
  listUnsyncedOutbox,
  markInbox,
  markInboxRead,
  markOutboxSynced,
  MAX_TOTAL_ATTEMPTS,
  putSnapshot,
  reclaimStaleProcessing,
  setBotConfigFields,
  setBurstId,
  setGeneratedReply,
  setSenderName,
  setStage,
  type OutboxCursor,
  tryLockOwner,
  type InboxRow,
} from './db';
import type { ExecutionContext, LineEnv, LineSnapshot, QueueMessageBatch, ScheduledEvent } from './types';

const LINE_API = 'https://api.line.me';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Memory-Binding',
  'Access-Control-Max-Age': '86400',
};

// 瀏覽器（糯米 App 設定頁）會直接 fetch 這台 Worker（/line-status、
// /line-snapshot、/line-sync），跨域必須回 CORS 頭，否則瀏覽器擋掉
// 回應（Load failed）。OPTIONS 預檢直接回 204；其餘回應都補上 CORS 頭。
const withCors = (response: Response): Response => {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, { status: response.status, headers });
};

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

const timingSafeEqual = async (a: string, b: string): Promise<boolean> => {
  if (!a || !b || a.length !== b.length) return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) diff |= ab[i] ^ bb[i];
  return diff === 0;
};

const requireWorkerToken = async (request: Request, env: LineEnv): Promise<boolean> => {
  const expected = env.LINE_WORKER_TOKEN;
  if (!expected) return false;
  const auth = request.headers.get('Authorization') || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (bearer) return timingSafeEqual(bearer, expected);
  const clientToken = request.headers.get('X-Client-Token') || '';
  return timingSafeEqual(clientToken, expected);
};

// ─── LINE API ───

const lineApiPost = async (
  env: LineEnv,
  path: string,
  payload: unknown,
  fetchFn: typeof fetch = fetch,
  retryKey?: string,
): Promise<{ ok: boolean; status: number; detail: string }> => {
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return { ok: false, status: 0, detail: 'LINE_CHANNEL_ACCESS_TOKEN 未設定' };
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  // X-Line-Retry-Key：同一邏輯請求重試時共用同一把 key，LINE 端冪等去重
  //（網路斷在回應前、其實已送達時，重試不會變成第二則）。
  if (retryKey) headers['X-Line-Retry-Key'] = retryKey;
  const response = await fetchFn(`${LINE_API}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const detail = response.ok ? '' : (await response.text().catch(() => '')).slice(0, 500);
  return { ok: response.ok, status: response.status, detail };
};

/** 發送回覆：Reply 優先（45 秒內），否則 Push；兩邊都只發一次（冪等鍵查 sent_log）。
 *  Push 每次重試共用列上同一把 X-Line-Retry-Key（push_retry_key）；Reply 的
 *  replyToken 只能用一次，每次嘗試用新 key 即可。 */
const sendReply = async (
  env: LineEnv,
  inbox: InboxRow,
  replyText: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ sent: boolean; kind: 'reply' | 'push' | null; detail: string }> => {
  const messages = splitLineTextMessages([replyText]);
  if (messages.length === 0) return { sent: false, kind: null, detail: '回覆為空' };
  // 事件時間戳可能比 Worker 的鐘略晚（LINE 伺服器時間／測試資料），
  // 負的年齡代表 token 才剛發出，直接當成 0（新鮮），不要因此改走 Push。
  const ageMs = Math.max(0, Date.now() - inbox.event_timestamp_ms);
  const canReply = shouldUseReplyApi(ageMs, !!inbox.reply_token);
  if (canReply && inbox.reply_token) {
    if (await hasSentLog(env.DB, inbox.id, 'reply')) {
      return { sent: false, kind: null, detail: 'reply 已發過（冪等）' };
    }
    const result = await lineApiPost(
      env, '/v2/bot/message/reply',
      buildReplyPayload(inbox.reply_token, messages), fetchFn,
      // ReplyToken 只能用一次，每次嘗試用新 key。後備也必須是合法 UUID v4
      //（`reply-<id>` 不是 UUID，LINE 會 400 拒收 X-Line-Retry-Key）。
      (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.() ?? newUuidV4(),
    );
    if (result.ok) {
      await insertSentLog(env.DB, inbox.id, 'reply', Date.now());
      return { sent: true, kind: 'reply', detail: '' };
    }
    // Reply 失敗（例如 replyToken 過期）改走 Push，只 Push 一次。
    if (result.status === 400 && /invalid reply token/i.test(result.detail)) {
      // 繼續往下走 Push。
    } else if (result.status === 401) {
      return { sent: false, kind: null, detail: `Reply 401（token 失效）：${result.detail}` };
    } else if (result.status === 429) {
      return { sent: false, kind: null, detail: `Reply 429（限流）：${result.detail}` };
    }
    // 其餘錯誤也改走 Push（LINE 側偶發失敗不該讓她收不到回覆）。
  }
  if (await hasSentLog(env.DB, inbox.id, 'push')) {
    return { sent: false, kind: null, detail: 'push 已發過（冪等）' };
  }
  const push = await lineApiPost(
    env, '/v2/bot/message/push',
    // Push 目標：私訊是傳訊者本人，群組／聊天室是 groupId／roomId（target_id）。
    buildPushPayload(inbox.target_id ?? inbox.user_id, messages), fetchFn,
    // 列上沒有就現生一把合法 UUID v4；`push-<id>` 不是 UUID，LINE 會 400 拒收。
    inbox.push_retry_key ?? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.() ?? newUuidV4(),
  );
  if (push.ok) {
    await insertSentLog(env.DB, inbox.id, 'push', Date.now());
    return { sent: true, kind: 'push', detail: '' };
  }
  return { sent: false, kind: null, detail: `Push ${push.status}：${push.detail}` };
};

/** 標示已讀（官方「Mark messages as read」）：
 *  POST /v2/bot/chat/markAsRead，body 只有 {"markAsReadToken": token}。
 *  依據：https://developers.line.biz/en/docs/messaging-api/mark-as-read/
 *  - 舊版 POST /v2/bot/message/markAsRead + {"chat": {"userId": ...}} 是企業版 API，
 *    需特別申請，一般頻道呼叫會失敗——這就是已讀一直出不來的原因。
 *  - token 取自 webhook message 事件的 message.markAsReadToken；官方說無有效期限。
 *  - 成功回 200＋空 JSON；token 無效回 400。呼叫本身是冪等（重複標示無副作用）。
 *  - 失敗不擋入隊／生成／回覆（best-effort，只記 log 與 D1 read_error）。
 *  - token 不進 log（只記 HTTP 狀態與錯誤文字）。 */
const markAsRead = async (
  env: LineEnv,
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; detail: string }> => {
  if (!token) return { ok: false, detail: 'markAsReadToken 缺失' };
  const result = await lineApiPost(env, '/v2/bot/chat/markAsRead', { markAsReadToken: token }, fetchFn);
  return { ok: result.ok, detail: result.ok ? '' : `${result.status}：${result.detail}` };
};

/** webhook 主路徑的已讀判定：只標「已知擁有者」的訊息。
 *  effective owner = 環境變數 LINE_OWNER_USER_ID 或 D1 鎖定的 owner_user_id；
 *  尚未鎖定（首則訊息）時回 false——webhook 不讀，等 queue 鎖定後由備援路徑讀。
 *  白名單成員不在此列（他們的訊息由備援路徑處理時才標示）。 */
const isKnownOwnerMessage = (
  senderUserId: string,
  config: { owner_user_id: string | null },
  envOwnerUserId?: string | null,
): boolean => {
  const effectiveOwner = (envOwnerUserId || '').trim() || config.owner_user_id;
  return !!effectiveOwner && senderUserId === effectiveOwner;
};

// ─── 生成管線 ───

/** 結構化階段日誌：只記 stage／elapsedMs／inboxId，不記 key、token、完整 prompt。 */
export type StageLogger = (stage: string, extra?: Record<string, unknown>) => void;
const makeStageLogger = (eventId: string): StageLogger => {
  const t0 = Date.now();
  return (stage, extra) => {
    console.log(JSON.stringify({
      service: 'sullyos-line', path: 'queue', eventId, stage,
      elapsedMs: Date.now() - t0, ...(extra ?? {}),
    }));
  };
};

export interface ProcessDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
  retryDelays?: number[];
  /** 結構化階段日誌（queue 路徑用；不傳則不記錄）。 */
  log?: StageLogger;
  /** 等待用（collectBurst 的 debounce 輪詢；不傳用 setTimeout，測試可注入假時鐘）。 */
  sleep?: (ms: number) => Promise<void>;
}

// ─── 連續訊息統一回覆（2026-12-15，Kess：「同時間回他的那幾句，他只需要統一回我就好」）───
//
// 為什麼需要 webhook 先寫列＋認領後等一下：
// queue 是 max_concurrency=1、一次一則，consumer 處理第一則時，同批的
// 第二、三則還卡在 queue 裡、列還沒寫進 D1——認領時根本看不到它們，
// 就會每則各回一次。解法分兩段：
//   1) webhook 入隊成功後，best-effort 把列先寫進 D1（見 handleWebhook）：
//      同批的列在 consumer 認領前就已在庫裡，寫失敗也不影響（consumer 會補寫）。
//   2) consumer 認領後等同批到齊（debounce，見 collectBurst）：輪詢 D1，
//      直到 30 秒內沒有新列、或最多等 300 秒。單則訊息要多等一個安靜期（約 30 秒），
//      這是 30 秒分組規則的代價——要確定她 30 秒內不會再補一句，只能等滿 30 秒
//      安靜才回（見下方「為什麼是 30 秒」）。
// 群組用 burst_id（第一則的 id）固定：恢復／重試時直接取回整批，不再擴大，
// 也不會把已回覆過的列再算進來。
//
// ─── 為什麼是 30 秒安靜期（Kess 2026-12-15 17:38：「60 秒等太久，改成 30 秒」）───
// 分組規則是「相鄰兩則間隔 ≤30 秒算同一批，超過 30 秒才分開回」。
// 要「確定」她 30 秒內不會再補一句，唯一的辦法就是等滿 30 秒安靜——
// LINE 不會告訴機器人她正在打字，任何提早回覆的設計（例如安靜 5 秒就回）
// 都會在她停 20 秒再補一句時把同一批拆成兩次回覆。
// 代價：單則訊息也要等約 30 秒他才回。取捨是她親自選的（分組優先於即時），
// 數字留在 LINE_BURST_QUIET_MS／LINE_BURST_MAX_WAIT_MS 可調，預設就是 30 秒規則。
// （原先是 60 秒，Kess 2026-12-15 16:58 定的一分鐘；她試過後覺得等太久，17:38 改成 30 秒。）
export const BURST_QUIET_MS = 30_000;
export const BURST_MAX_WAIT_MS = 300_000;
export const BURST_POLL_MS = 500;
export const BURST_WINDOW_MS = 30_000;
export const MAX_BURST_MESSAGES = 10;

/** 等待時間解析：環境變數可覆寫（測試把等待縮短，不用每則真的等一分鐘；
 *  正式環境不填，用上面 30 秒規則的預設）。不合法的值一律回預設。 */
const burstTiming = (env: LineEnv): { quietMs: number; maxWaitMs: number } => {
  const quiet = Number(env.LINE_BURST_QUIET_MS);
  const maxWait = Number(env.LINE_BURST_MAX_WAIT_MS);
  return {
    quietMs: Number.isFinite(quiet) && quiet > 0 ? quiet : BURST_QUIET_MS,
    maxWaitMs: Number.isFinite(maxWait) && maxWait > 0 ? maxWait : BURST_MAX_WAIT_MS,
  };
};

/** 事件的對話種類：LINE webhook source.type。私訊 'user'、群組 'group'、多人聊天 'room'。
 *  raw 沒有 source 時視為私訊（舊事件／測試事件）。 */
export const eventChatKind = (event: ParsedLineEvent): 'user' | 'group' | 'room' => {
  const type = (event.raw as unknown as { source?: { type?: unknown } })?.source?.type;
  return type === 'group' || type === 'room' ? type : 'user';
};

/** 一則 inbox 列的對話種類：payload 裡的 source.type 優先；舊列沒有 payload
 *  時用 target_id 對比（群組的 target 是 groupId，跟 user_id 不同）。 */
const rowChatKind = (row: InboxRow): 'user' | 'group' | 'room' => {
  try {
    const type = (JSON.parse(row.payload) as { source?: { type?: unknown } })?.source?.type;
    if (type === 'group' || type === 'room') return type;
    if (type === 'user') return 'user';
  } catch { /* payload 解析失敗就往下用 target_id 判斷 */ }
  return row.target_id && row.target_id !== row.user_id ? 'group' : 'user';
};

/** 抓一位傳訊者的 LINE 顯示名稱（群組 speaker 標示用）：
 *  群組 GET /v2/bot/group/{groupId}/member/{userId}、聊天室 /v2/bot/room/…、
 *  私訊 GET /v2/bot/profile/{userId}。失敗（退群／權限／網路）回 null，
 *  呼叫方用 userId 末四碼當備援標籤，不擋回覆。 */
const fetchSenderDisplayName = async (
  env: LineEnv,
  targetId: string,
  userId: string,
  chatKind: 'user' | 'group' | 'room',
  fetchFn: typeof fetch = fetch,
): Promise<string | null> => {
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return null;
  const path = chatKind === 'group'
    ? `/v2/bot/group/${encodeURIComponent(targetId)}/member/${encodeURIComponent(userId)}`
    : chatKind === 'room'
      ? `/v2/bot/room/${encodeURIComponent(targetId)}/member/${encodeURIComponent(userId)}`
      : `/v2/bot/profile/${encodeURIComponent(userId)}`;
  try {
    const response = await fetchFn(`${LINE_API}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const data = await response.json() as { displayName?: unknown };
    return typeof data.displayName === 'string' && data.displayName.trim()
      ? data.displayName.trim()
      : null;
  } catch {
    return null;
  }
};

/** 群組裡餵給模型的說話者標籤：擁有者用快照裡的使用者名字，其他人用抓到的
 *  LINE 顯示名稱；抓不到時用「朋友_末四碼」（至少分得清是兩個人）。 */
const speakerLabel = (
  userId: string,
  ownerUserId: string | null,
  snapshotUserName: string,
  displayNames: Map<string, string>,
): string => {
  if (ownerUserId && userId === ownerUserId) return snapshotUserName || 'Kess';
  return displayNames.get(userId) ?? `朋友_${userId.slice(-4)}`;
};

/** 給內容加上說話者標籤（群組用）：純文字直接前綴，多模態 parts 則在前面補一段文字。 */
const labelContent = (
  content: ContextMessage['content'],
  label: string,
): ContextMessage['content'] => {
  if (typeof content === 'string') return `${label}：${content}`;
  if (Array.isArray(content)) return [{ type: 'text', text: `${label}：` }, ...content];
  return content;
};

/**
 * 從候選列裡按「相鄰間隔」選出跟主列同一批的列（2026-12-15 30 秒規則）：
 * 候選已按時間排序；從主列往前、往後展開，相鄰兩則間隔 ≤ windowMs 就收進來，
 * 第一次間隔超過就停（後面的只會更遠）。主列一定在內。
 * 間隔算的是「上一則到這一則」，不是「離第一則多遠」——她每 50 秒補一句、
 * 連補 5 分鐘，整串都算同一批（上限由 collectBurst 的最長等待封頂）。
 */
export const selectBurstChain = (
  candidates: InboxRow[],
  primary: InboxRow,
  windowMs: number,
): InboxRow[] => {
  const sorted = [...candidates]
    .filter(r => r.id !== primary.id)
    .sort((a, b) => a.event_timestamp_ms - b.event_timestamp_ms);
  const rows: InboxRow[] = [primary];
  let cursor = primary.event_timestamp_ms;
  for (const row of sorted) {
    if (row.event_timestamp_ms < primary.event_timestamp_ms) continue;
    if (row.event_timestamp_ms - cursor <= windowMs) {
      rows.push(row);
      cursor = row.event_timestamp_ms;
    } else break;
  }
  let cursorBack = primary.event_timestamp_ms;
  const before: InboxRow[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const row = sorted[i];
    if (row.event_timestamp_ms >= primary.event_timestamp_ms) continue;
    if (cursorBack - row.event_timestamp_ms <= windowMs) {
      before.unshift(row);
      cursorBack = row.event_timestamp_ms;
    } else break;
  }
  return [...before, ...rows].sort((a, b) => a.event_timestamp_ms - b.event_timestamp_ms);
};

/** 寫回 App（outbox）：同批每則使用者訊息各一則＋他的統一回覆一則，source='line'。
 *  processBurstRows 生成／恢復兩條路共用。userContents 省略時用各列的 message_text。 */
const writeOutboxBurst = async (
  env: LineEnv,
  characterId: string,
  rows: InboxRow[],
  replyText: string,
  nowMs: number,
  userContents?: string[],
  replyScope?: string,
  nativeActions: LineNativeAction[] = [],
): Promise<void> => {
  for (let i = 0; i < rows.length; i++) {
    await insertOutbox(env.DB, {
      character_id: characterId,
      role: 'user',
      content: userContents?.[i] ?? rows[i].message_text,
      source: 'line',
      line_event_id: rows[i].id,
      line_user_id: rows[i].user_id,
      verified_kind: rows[i].verified_kind,
      memory_scope: rows[i].memory_scope,
      memory_replay_source: replaySourceForCharacter(rows[i].memory_replay_source, characterId),
      // Link previews belong to the conversation, never to the signed user quotation.
      memory_text: rows[i].memory_scope && userContents?.[i] !== rows[i].message_text
        ? rows[i].message_text : null,
      created_at: nowMs + i,
    });
  }
  await insertOutbox(env.DB, {
    character_id: characterId,
    role: 'assistant',
    content: replyText,
    source: 'line',
    line_event_id: rows[0].id,
    line_user_id: rows[0].user_id,
    verified_kind: rows[0].verified_kind,
    // Set only when processBurstRows proved this reply's prompt carried no group text or activity.
    // The source is the paired owner quote's, so deleting that quote keeps this reply out too.
    memory_scope: replyScope,
    memory_replay_source: replyScope ? replaySourceForCharacter(rows[0].memory_replay_source, characterId) : undefined,
    native_actions: nativeActions.length ? JSON.stringify(nativeActions) : null,
    created_at: nowMs + rows.length,
  });
};

/** 處理一組同批訊息（1 則以上，按 event_timestamp_ms 排序）：
 *  讀快照 → 逐則分析媒體 → 全部當成同一輪的使用者訊息，一次生成 → 回覆先寫庫
 *  （首列，stage='generated'）再發送（用最新一則的 reply token，逾時改 Push）→
 *  寫回 outbox。單則訊息就是 rows.length===1 的同一條路。
 *  群組：每則訊息前面標說話的人（擁有者用快照名字，其他人用 LINE 顯示名稱），
 *  餵給模型的 prompt 跟寫回 outbox 的內容都帶標籤，免得把朋友的話算成她說的。
 *  簡短：模型回覆超過 150 字時截到最後一個完整句尾再發（見 truncateLineReply），
 *  不合併、不硬塞——回覆本來就該像真人傳訊息一樣短。
 *  恢復：組裡已有生成的回覆（某次認領死在發送前），直接發已生成的回覆，不重叫模型。
 *  已發過（sent_log）就跳過發送、只寫回 outbox。 */
export const processBurstRows = async (
  env: LineEnv,
  rows: InboxRow[],
  deps: ProcessDeps = {},
): Promise<TimelineProcessResult> => {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? Date.now;
  const primary = rows[0];
  const sendRow = rows[rows.length - 1];
  const config = await getBotConfig(env.DB);
  const characterId = config.character_id;
  if (!characterId) {
    return { ok: false, note: '尚未綁定角色（line_bot_config.character_id 為空）' };
  }
  const snapshot = await getSnapshot(env.DB, characterId, env.LINE_MEMORY_CUTOVER_MS !== undefined, readCutover(env));
  if (!snapshot) {
    deps.log?.('error', { reason: 'no_snapshot' });
    return { ok: false, note: '尚無快照（瀏覽器未上傳 /line-snapshot）' };
  }
  deps.log?.('snapshot_loaded');
  if (rows.length === 1 && primary.event_type === 'follow') {
    // 加好友不主動發訊息：等她先開口再回（省一次模型呼叫）。
    return { ok: true, note: 'follow：已記錄，不主動發訊息' };
  }

  // 群組說話者標示：擁有者用快照裡的名字，其他人現抓 LINE 顯示名稱
  // （抓不到用朋友_末四碼，至少分得清人）；私訊不需要標籤。
  const ownerUserId = activeOwner(env, config) || null;
  const route = activityEnabled(env) ? activityLineRoute(primary, env, ownerUserId ?? '') : null;
  // Verify every row independently. A burst may never carry messages into another target.
  if (activityEnabled(env) && (!route || rows.some(row => {
    const other = activityLineRoute(row, env, ownerUserId ?? '');
    return !other || other.origin !== route.origin || other.targetId !== route.targetId;
  }))) return { ok: true, note: '活動時間線模式：不回覆未核准的頻道或非擁有者私訊' };
  const activityScope = route ? await deriveActivityScope(ownerUserId!, characterId) : null;
  if (activityScope) await ensureActivitySchema(env.DB);
  const isGroup = route ? route.origin === 'line_group' : rowChatKind(primary) !== 'user';
  // For a legacy row with the old target_id=user_id migration, recover a group
  // destination only from matching, authenticated source provenance above.
  const deliveryRow = route ? { ...sendRow, target_id: route.targetId } : sendRow;
  const displayNames = new Map<string, string>();
  if (isGroup) {
    const chatKind = rowChatKind(primary);
    const targetId = route?.targetId ?? primary.target_id ?? primary.user_id;
    for (const row of rows) {
      const isOwner = !!ownerUserId && row.user_id === ownerUserId;
      // 活動時間線模式：她也用群裡看得到的 LINE 名稱，不帶快照裡的名字。
      if (isOwner && !route) continue;
      if (displayNames.has(row.user_id)) continue;
      const name = await fetchSenderDisplayName(env, targetId, row.user_id, chatKind, fetchFn);
      if (name) {
        displayNames.set(row.user_id, name);
        if (!isOwner) await setSenderName(env.DB, row.id, name, now()).catch(() => {});
      }
    }
  }
  const ownerLabel = route ? displayNames.get(ownerUserId ?? '') || '使用者' : snapshot.user.name || 'Kess';
  const labelOf = (row: InboxRow): string | null =>
    isGroup ? speakerLabel(row.user_id, ownerUserId, ownerLabel, displayNames) : null;
  const labeledSummary = (row: InboxRow, summary: string): string => {
    const label = labelOf(row);
    return label ? `${label}：${summary}` : summary;
  };

  const publish = (draft: string, wasSending: boolean, recovered: boolean) =>
    sendBurstWithActivity(env, {
      draft, wasSending, recovered, route, activityScope, primary, deliveryRow, now, fetchFn,
      characterId, scheduleBoundaries: snapshot.scheduleBoundaries,
      burstSize: rows.length, log: deps.log, send: sendReply,
    });

  const syncOwnerHistory = !route || route.origin === 'line_dm';
  // Owner 1:1 continuity comes from verified owner-DM outbox rows whatever the activity flag,
  // after the cutover when one is set. Group, room and other senders' text never enters it.
  const ownerDm = route ? route.origin === 'line_dm'
    : !!ownerUserId && rows.every(row => activityLineRoute(row, env, ownerUserId)?.origin === 'line_dm');
  // T-01-1：只有她本人的 1 對 1 能讓角色用原生功能；其他地方標籤只剝不留。
  const nativeActionsAllowed = ownerDm && !isGroup;
  // T-01-2：日記要她接好日記本；收歌要她此刻還在放歌（角色看到的那首跟著動作回 App 比對）。
  const diaryKind = snapshot.diaryKind === 'notion' || snapshot.diaryKind === 'feishu' ? snapshot.diaryKind : undefined;
  const listening = nativeActionsAllowed ? activeListeningSong(snapshot.listeningNow, now()) : null;
  const nativeContext: LineNativeActionContext = nativeActionsAllowed ? {
    diaryKind,
    ...(listening ? { song: { title: listening.title, ...(listening.artists ? { artists: listening.artists } : {}) } } : {}),
  } : {};

  // 恢復路徑：組裡已有生成的回覆，直接發，不重叫模型。
  const persistedRow = rows.find(r => r.generated_reply && r.generated_reply.trim());
  if (persistedRow) {
    const native = splitPersistedLineReply(persistedRow.generated_reply as string, nativeActionsAllowed);
    let replyText = truncateLineReply(native.text);
    const alreadyReply = await hasSentLog(env.DB, sendRow.id, 'reply');
    const alreadyPush = await hasSentLog(env.DB, sendRow.id, 'push');
    if (!alreadyReply && !alreadyPush) {
      const sent = await publish(replyText, primary.stage === 'sending' || primary.stage === 'sent', true);
      if (!sent.ok) return sent;
      replyText = sent.text;
    } else {
      deps.log?.('line_send_done', { kind: alreadyPush ? 'push' : 'reply', recovered: true, alreadySent: true, burst: rows.length });
      // Recover only already confirmed delivery, not drafts. Stable emission key dedupes.
      if (route && activityScope && !await recoverConfirmedLineActivity(env, {
        scope: activityScope, route, primaryId: primary.id, sendId: sendRow.id, replyText, now, log: deps.log,
        scheduleBoundaries: snapshot.scheduleBoundaries,
      })) return { ok: false, deferred: true, note: '稍候恢復已確認的活動' };
    }
    if (syncOwnerHistory) await writeOutboxBurst(env, characterId, rows, replyText, now(), rows.map(r => labeledSummary(r, r.message_text)), undefined, native.actions);
    deps.log?.('finalize_done', { recovered: true, burst: rows.length });
    return { ok: true, note: route ? '已統一回覆' : `已統一回覆 ${rows.length} 則（已生成回覆直接發送）：${replyText.slice(0, 80)}` };
  }

  // 生成：逐則分析媒體（圖片 → image_url；語音／影片 → 逐字稿或佔位描述），
  // 全部當成同一輪的使用者訊息，一次生成、一次回覆。
  // 群組每則前面標說話的人，模型才分得清是她還是朋友在講話。
  const userContents: Array<ContextMessage['content']> = [];
  const userSummaries: string[] = [];
  for (const row of rows) {
    // webhook 原始事件在 payload 裡：圖片外站轉傳的 contentProvider、
    // 貼圖的 keywords 都在這裡，media 分析需要（D1 沒有專欄位）。
    let contentProvider: { type?: string; originalContentUrl?: string } | undefined;
    let stickerKeywords: string[] | undefined;
    try {
      const payload = JSON.parse(row.payload) as { message?: { contentProvider?: { type?: unknown; originalContentUrl?: unknown }; keywords?: unknown } };
      const cp = payload.message?.contentProvider;
      if (cp && (typeof cp.type === 'string' || typeof cp.originalContentUrl === 'string')) {
        contentProvider = {
          ...(typeof cp.type === 'string' ? { type: cp.type } : {}),
          ...(typeof cp.originalContentUrl === 'string' ? { originalContentUrl: cp.originalContentUrl } : {}),
        };
      }
      if (Array.isArray(payload.message?.keywords)) {
        stickerKeywords = payload.message.keywords.filter((k): k is string => typeof k === 'string');
      }
    } catch { /* payload 解析失敗：當成沒有附加資訊，照舊處理 */ }
    const media = await analyseIncomingMedia(env, {
      messageType: row.message_type,
      messageId: row.media_id ?? undefined,
      text: row.message_text,
      contentProvider,
      stickerKeywords,
    }, fetchFn);
    if (media.mediaFailed) deps.log?.('media_fallback', { kind: row.message_type });
    const label = labelOf(row);
    userContents.push(label ? labelContent(media.content, label) : media.content);
    userSummaries.push(labeledSummary(row, media.summary));
  }
  const cutover = readCutover(env);
  // Read past the window so turns the owner deleted or excluded in the App don't shrink it.
  const dmHistory = ownerDm && cutover !== null
    ? (await withoutReplayTombstones(
        await readVerifiedOwnerDmHistory(env.DB, characterId, ownerUserId!, rows.map(row => row.id), 60, cutover ?? 0),
        characterId, snapshot.replayTombstones)).slice(-30)
        .map(message => ({ role: message.role, content: message.content, timestamp: message.created_at }))
    : route || cutover !== undefined ? [] : snapshot.recentMessages;
  const incoming: ContextMessage[] = userContents.map(content => ({ role: 'user', content }));
  const groupHistory = route?.origin === 'line_group' && cutover !== null
    ? await readGroupHistory(env.DB, route.targetId, rows.map(row => row.id), now(), cutover ?? 0,
        (userId, name) => userId !== ownerUserId && name ? name : speakerLabel(userId, ownerUserId, ownerLabel, displayNames)) : [];
  const messages = route?.origin === 'line_group'
    ? buildPublicGroupRequest(snapshot, incoming, { ownerLabel, publicNote: env.LINE_ACTIVITY_GROUP_PERSONA, history: groupHistory })
    : buildLineCharacterRequest({
      ...snapshot, recentMessages: dmHistory,
      // Date-proven memory reaches the owner's own 1:1 prompt only, never a group or room.
      ...(ownerDm && snapshot.ownerDmMemory ? { char: { ...snapshot.char, ...snapshot.ownerDmMemory } } : {}),
    }, [
        ...dmHistory.map(m => ({ role: m.role, content: m.content } satisfies ContextMessage)),
        ...incoming,
      ], { burstCount: rows.length, group: isGroup,
        // T-36：她在 App 放的歌只進她本人的 1 對 1，群組、聊天室、其他人一律不帶。
        listeningNow: ownerDm && !isGroup ? snapshot.listeningNow : undefined, nowTs: now(),
        // 最近放過的歌同樣只進她本人的 1 對 1。
        recentListening: ownerDm && !isGroup ? snapshot.recentListening : undefined,
        nativeActions: nativeActionsAllowed, nativeDiary: nativeContext.diaryKind,
        // T-58：天氣同樣只進她本人的 1 對 1。
        weather: ownerDm && !isGroup ? await resolveLineWeather(env.DB, snapshot, now()) : undefined });
  let carriedGroupActivity = false;
  if (route && activityScope) {
    const at = now();
    const facts = await readActivityFacts(env.DB, activityScope, at);
    carriedGroupActivity = projectActivityFacts(facts, route.origin).some(fact => fact.origin === 'line_group');
    const timeline = buildActivityPrompt(facts, route.origin, at,
      route.origin === 'line_dm' ? snapshot.deviceTimeZone : undefined);
    messages[0] = { role: 'system', content: `${messages[0].content}\n\n${timeline}` };
  }
  // The character's reply joins memory only for a verified owner 1:1 burst after the cutover whose
  // prompt held no group activity. Every user row must carry the same verified scope.
  const replyScope = ownerDm && typeof cutover === 'number' && !carriedGroupActivity && rows[0].memory_scope
    && rows.every(row => row.memory_scope === rows[0].memory_scope) ? rows[0].memory_scope ?? undefined : undefined;
  const dialogueApi = snapshot.dialogueApi || snapshot.char.dialogueApi;
  const buildBody = (model: string) => buildDialogueRequestBody({ ...dialogueApi, model }, snapshot.thinkingActive ?? !!snapshot.char.showThinkingChain, messages);

  let replyText: string;
  let nativeActions: LineNativeAction[] = [];
  try {
    deps.log?.('llm_start', { burst: rows.length });
    const result = await callLineChat(env, characterId, buildBody, fetchFn, { retryDelays: deps.retryDelays, keepNativeActions: nativeActionsAllowed });
    deps.log?.('llm_done', { attempts: result.attempts });
    // 簡短硬上限：超過 150 字截到最後一個完整句尾再發，不斷在句中、不合併成大氣泡。
    const native = splitLineNativeActions(result.text, nativeActionsAllowed, nativeContext);
    replyText = truncateLineReply(native.text);
    nativeActions = native.actions;
  } catch (error) {
    const message = error instanceof LlmError
      ? `模型呼叫失敗（${error.kind}）：${error.message}`
      : `模型呼叫失敗：${(error as Error)?.message || error}`;
    deps.log?.('error', { reason: 'llm_failed', note: message.slice(0, 200) });
    return { ok: false, note: message.slice(0, 500) };
  }

  // 生成持久化：回覆先寫庫（首列，stage='generated'）再發送。認領圍欄驗證擁有權——
  // 租約已被別人接手時寫不進去，直接停手不發送（接手的那邊會處理這批）。
  // 動作跟回覆一起存（標籤形式），恢復路徑重發時再剝出來。
  const persisted = await setGeneratedReply(env.DB, primary.id, primary.claim_id, withLineNativeActions(replyText, nativeActions), now());
  if (!persisted) {
    deps.log?.('error', { reason: 'claim_lost_before_send' });
    return { ok: false, note: '認領已失效（租約被接手），停手不發送' };
  }
  deps.log?.('generated', { burst: rows.length });
  const sent = await publish(replyText, false, false);
  if (!sent.ok) return sent;
  if (syncOwnerHistory) await writeOutboxBurst(env, characterId, rows, sent.text, now(), userSummaries, replyScope, nativeActions);
  deps.log?.('finalize_done', { kind: sent.kind, burst: rows.length });
  return { ok: true, note: route ? '已統一回覆' : `已統一回覆 ${rows.length} 則（${sent.kind}）：${sent.text.slice(0, 80)}` };
};

/** 處理一則 inbox：processBurstRows 的單則包裝（保留舊出口，follow／單則訊息共用）。 */
export const processInboxRow = async (
  env: LineEnv,
  inbox: InboxRow,
  deps: ProcessDeps = {},
): Promise<{ ok: boolean; note: string }> => {
  return processBurstRows(env, [inbox], deps);
};

/**
 * 收集同批訊息：已認領的主列＋同一對話（私訊是同一使用者，群組是同一群組）、
 * 相鄰間隔 30 秒內、尚未處理的其他訊息列，按 event_timestamp_ms 排序回傳
 * （至少含主列自己）。
 * - 主列已有 burst_id（恢復／重試）：群組已固定，直接取回整批——不再等、
 *   不再擴大；組裡非主列逐一重新認領，搶不到的（已被別人認領）不算進來。
 * - 否則先等同批到齊（debounce）：輪詢 D1，直到 BURST_QUIET_MS 內沒有新列、
 *   或最多等 BURST_MAX_WAIT_MS；再按相鄰間隔（selectBurstChain）把窗口內的
 *   pending 列逐一認領、編上同一批號。單則訊息也會走這一趟（要等一個安靜期，
 *   見上方「為什麼是 30 秒」），批號寫自己的 id。
 * 等待時間可由環境變數覆寫（見 burstTiming；測試用短等待，正式環境是 30 秒規則）。
 */
export const collectBurst = async (
  env: LineEnv,
  primary: InboxRow,
  deps: ProcessDeps = {},
): Promise<InboxRow[]> => {
  const now = deps.now ?? Date.now;
  const db = env.DB;
  if (primary.burst_id) {
    const group = await listBurstRows(db, primary.burst_id);
    const rows: InboxRow[] = [primary];
    for (const row of group) {
      if (row.id === primary.id) continue;
      if (row.status === 'done' || row.status === 'failed' || row.status === 'ignored') continue;
      const claimed = await claimInboxById(db, row.id, now());
      if (claimed) rows.push(claimed);
    }
    rows.sort((a, b) => a.event_timestamp_ms - b.event_timestamp_ms);
    return rows;
  }
  const { quietMs, maxWaitMs } = burstTiming(env);
  const targetId = primary.target_id ?? primary.user_id;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const start = now();
  let quietSince = start;
  let lastKey = '';
  const maxPolls = Math.ceil(maxWaitMs / BURST_POLL_MS) + 2;
  for (let i = 0; i < maxPolls; i++) {
    const candidates = await listPendingBurstChainCandidates(db, targetId, primary.event_timestamp_ms, BURST_WINDOW_MS, MAX_BURST_MESSAGES);
    const key = candidates.map(r => r.id).join(',');
    if (key !== lastKey) { lastKey = key; quietSince = now(); }
    if (now() - quietSince >= quietMs) break;
    if (now() - start >= maxWaitMs) break;
    await sleep(BURST_POLL_MS);
  }
  const candidates = await listPendingBurstChainCandidates(db, targetId, primary.event_timestamp_ms, BURST_WINDOW_MS, MAX_BURST_MESSAGES);
  // 相鄰間隔切分：間隔超過 30 秒的列不是同一批，留在 pending 等自己的認領處理。
  const chained = selectBurstChain(candidates, primary, BURST_WINDOW_MS);
  const rows: InboxRow[] = [primary];
  for (const candidate of chained) {
    if (candidate.id === primary.id) continue;
    const claimed = await claimInboxById(db, candidate.id, now());
    if (!claimed) continue;
    // 批號寫不進去＝認領已失效（租約被接手），這列不算進這批，交給接手的那邊。
    if (!(await setBurstId(db, claimed.id, claimed.claim_id, primary.id, now()))) continue;
    rows.push(claimed);
  }
  // 主列也編批號（寫不進去也繼續：後面 setGeneratedReply 會再驗 claim，失敗就停手）。
  await setBurstId(db, primary.id, primary.claim_id, primary.id, now());
  rows.sort((a, b) => a.event_timestamp_ms - b.event_timestamp_ms);
  deps.log?.('burst_collected', { count: rows.length, ids: rows.map(r => r.id) });
  return rows;
};

/** 同批標記：依結果把整批列標 done／failed（嘗試達全域上限）／pending（待重試）。
 *  每列用自己的 claim_id 驗證擁有權、自己的 reply_attempts 計數。 */
const markBurstResult = async (
  env: LineEnv,
  rows: InboxRow[],
  result: TimelineProcessResult,
  deps: ProcessDeps = {},
): Promise<{ ok: boolean; note: string }> => {
  const now = deps.now ?? Date.now;
  for (const row of rows) {
    if (result.ok) {
      const written = await markInbox(env.DB, row.id, 'done', result.note, now(), false, row.claim_id, 'done');
      if (!written) deps.log?.('error', { reason: 'claim_lost_on_done', inboxId: row.id });
    } else if (result.deferred) {
      const written = await markInbox(env.DB, row.id, 'pending', result.note, now(), false, row.claim_id);
      if (!written) deps.log?.('error', { reason: 'claim_lost_on_activity_defer', inboxId: row.id });
    } else if (row.reply_attempts + 1 >= MAX_TOTAL_ATTEMPTS) {
      const written = await markInbox(env.DB, row.id, 'failed', result.note, now(), true, row.claim_id, 'failed');
      if (!written) deps.log?.('error', { reason: 'claim_lost_on_failed', inboxId: row.id });
    } else {
      const written = await markInbox(env.DB, row.id, 'pending', result.note, now(), true, row.claim_id);
      if (!written) deps.log?.('error', { reason: 'claim_lost_on_pending', inboxId: row.id });
    }
  }
  return result;
};

/** 處理一則已認領（processing）的 row：訊息走同批合併（collectBurst → 一次生成、
 *  一次發送、整批標記），follow 走單則路徑。只由 queue consumer 呼叫；
 *  cron 不再走這條路（cron 只回收＋重新入隊）。
 *  所有狀態轉換都帶 claim_id 驗證擁有權：租約被接手時寫入失敗，回傳失敗讓
 *  queue ack（接手的那邊會處理），不要繼續發送。 */
const processClaimedRow = async (
  env: LineEnv,
  inbox: InboxRow,
  deps: ProcessDeps = {},
): Promise<{ ok: boolean; note: string }> => {
  const now = deps.now ?? Date.now;
  // 已讀備援（queue 共用）：webhook 主路徑沒讀到時在這裡補讀——
  // 例如首則訊息（webhook 當下尚未鎖定擁有者）、webhook config 讀失敗、
  // 或 queue 重試。token 無有效期限，晚一點讀也有效。
  // 只在尚未成功標示過（read_at 為空）且有 token 時試一次；結果寫 D1 供觀測。
  // 備援與 webhook 主路徑可能重複呼叫同一 token，markAsRead 是冪等，無副作用。
  // best-effort：失敗不擋生成與回覆。
  if (inbox.event_type === 'message' && inbox.mark_as_read_token && !inbox.read_at) {
    const read = await markAsRead(env, inbox.mark_as_read_token, deps.fetchFn ?? fetch);
    await markInboxRead(env.DB, inbox.id, read.ok, read.ok ? null : read.detail, now());
    if (!read.ok) console.error('[sullyos-line] markAsRead 備援失敗:', read.detail);
    deps.log?.('read', { ok: read.ok });
  }
  const markResult = async (ok: boolean, note: string): Promise<{ ok: boolean; note: string }> => {
    if (ok) {
      const written = await markInbox(env.DB, inbox.id, 'done', note, now(), false, inbox.claim_id, 'done');
      if (!written) deps.log?.('error', { reason: 'claim_lost_on_done' });
    } else if (inbox.reply_attempts + 1 >= MAX_TOTAL_ATTEMPTS) {
      const written = await markInbox(env.DB, inbox.id, 'failed', note, now(), true, inbox.claim_id, 'failed');
      if (!written) deps.log?.('error', { reason: 'claim_lost_on_failed' });
    } else {
      const written = await markInbox(env.DB, inbox.id, 'pending', note, now(), true, inbox.claim_id);
      if (!written) deps.log?.('error', { reason: 'claim_lost_on_pending' });
    }
    return { ok, note };
  };
  let burst: InboxRow[] | null = null;
  try {
    if (inbox.event_type === 'message') {
      // 同批合併：認領後等同批到齊，再一次生成、一次回覆、整批標記。
      // 恢復路徑也在裡面：組裡已有生成的回覆就直接發，不重叫模型。
      burst = await collectBurst(env, inbox, deps);
      // 同批其他列也補標已讀（webhook 主路徑只讀了當下已知的擁有者訊息；
      // 同批後到的列在這裡補讀，token 冪等、失敗不擋回覆）。
      for (const row of burst) {
        if (row.id === inbox.id) continue;
        if (row.mark_as_read_token && !row.read_at) {
          const read = await markAsRead(env, row.mark_as_read_token, deps.fetchFn ?? fetch);
          await markInboxRead(env.DB, row.id, read.ok, read.ok ? null : read.detail, now());
          if (!read.ok) console.error('[sullyos-line] markAsRead 同批補讀失敗:', read.detail);
        }
      }
      deps.log?.('burst', { count: burst.length, ids: burst.map(r => r.id) });
      const result = await processBurstRows(env, burst, deps);
      return markBurstResult(env, burst, result, deps);
    }
    // follow：不合併，沿用單則路徑。
    const result = await processInboxRow(env, inbox, deps);
    return markResult(result.ok, result.note);
  } catch (error) {
    const note = `處理例外：${(error as Error)?.message || error}`.slice(0, 500);
    deps.log?.('error', { reason: 'process_exception', note: note.slice(0, 200) });
    // 已收集到同批就整批退回 pending（待重試），否則只退主列。
    if (burst) return markBurstResult(env, burst, { ok: false, note }, deps);
    return markResult(false, note);
  }
};

/** 領取並處理下一則 pending；回傳是否還有待處理。
 *  注意：cron 不再呼叫這個函式（生成只走 queue consumer）；保留給手動恢復／測試用。 */
export const processNextPending = async (env: LineEnv, deps: ProcessDeps = {}): Promise<boolean> => {
  const now = deps.now ?? Date.now;
  // 緊急停用時不領取：待辦留著，等重新啟用再處理（不消耗重試次數）。
  const config = await getBotConfig(env.DB);
  if (!config.enabled) return false;
  const inbox = await claimNextPending(env.DB, now());
  if (!inbox) return false;
  await processClaimedRow(env, inbox, deps);
  return true;
};

// ─── 路由 ───

const handleWebhook = async (request: Request, env: LineEnv, ctx: ExecutionContext): Promise<Response> => {
  const rawBody = await request.text();
  const signature = request.headers.get('x-line-signature');
  const secret = env.LINE_CHANNEL_SECRET;
  if (!secret) return json({ error: 'LINE_CHANNEL_SECRET 未設定' }, 503);
  const valid = await verifyLineSignature(rawBody, secret, signature);
  if (!valid) return json({ error: 'invalid signature' }, 401);
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
  const { destination, events } = parseLineWebhookBody(body);
  // 只入隊需要處理的事件（message／follow）；ignore 類（postback 等）不處理。
  // 群組／聊天室再過濾一次：沒人點名他就不入隊（不生成、不回覆、不佔佇列）；
  // 擁有者 30 秒內的續聊例外放行（見 ingestAndProcessEvent 的同一規則，
  // 那裡是第二道防線，webhook 這裡是第一道、省佇列與模型呼叫）。
  // 續聊判定要讀一次 D1（hasRecentGroupActivity）＋ bot config（擁有者是誰）；
  // config 讀失敗時退回「只認點名」，不擋 webhook 回 200。
  let config: Awaited<ReturnType<typeof getBotConfig>> | null = null;
  try {
    config = await getBotConfig(env.DB);
  } catch (error) {
    console.error('[sullyos-line] webhook 讀取 config 失敗，群組續聊判定跳過:', String(error).slice(0, 200));
  }
  const effectiveOwner = config ? ((env.LINE_OWNER_USER_ID || '').trim() || config.owner_user_id) : null;
  const toQueue: ParsedLineEvent[] = [];
  // 同一批 webhook 裡的點名也要算：第一則點名、第二則是擁有者的續聊時，
  // 第二則的 D1 檢查還看不到第一則（列是入隊後才寫），所以用 batch 內的集合補。
  const mentionedTargets = new Set<string>();
  for (const event of events) {
    if (event.kind !== 'message' && event.kind !== 'follow') continue;
    if (event.kind === 'message' && eventChatKind(event) !== 'user') {
      if (mentionsBot(event)) {
        mentionedTargets.add(event.targetId);
        toQueue.push(event);
        continue;
      }
      // 續聊只認擁有者本人：朋友沒點名的閒聊即使跟點名在同一批，也不能併進來。
      let continuation = false;
      if (effectiveOwner && event.userId === effectiveOwner) {
        continuation = mentionedTargets.has(event.targetId);
        if (!continuation && config) {
          try {
            continuation = await hasRecentGroupActivity(env.DB, event.targetId, event.timestampMs, BURST_WINDOW_MS);
          } catch (error) {
            console.error('[sullyos-line] webhook 群組續聊判定失敗，當成未點名:', String(error).slice(0, 200));
          }
        }
      }
      if (continuation) toQueue.push(event);
      continue;
    }
    toQueue.push(event);
  }
  if (toQueue.length === 0) return json({ ok: true, received: events.length, queued: 0 });
  // webhook 不碰 D1、不生成（waitUntil 只有 30 秒，Gemini 生成常超時被砍）：
  // 先把事件寫進 durable queue，成功才回 200。入隊失敗回 503，LINE 會重發
  //（需在 LINE Developers 開啟 webhook redelivery；去重靠 webhookEventId）。
  if (!env.LINE_QUEUE) {
    console.error('[sullyos-line] webhook 入隊失敗：LINE_QUEUE 未綁定（部署前需先建 queue）');
    return json({ error: 'LINE_QUEUE 未設定' }, 503);
  }
  try {
    const scope = config ? await currentScope(env, config).catch(() => null) : null;
    const replaySource = scope && config ? await verifiedReplaySource(destination, effectiveOwner, config.character_id) : undefined;
    const cutover = readCutover(env);
    const now = Date.now();
    for (const event of toQueue) stamp(event, scope, effectiveOwner, cutover, now, replaySource);
    await env.LINE_QUEUE.sendBatch(toQueue.map(event => ({ body: event })));
  } catch (error) {
    console.error('[sullyos-line] webhook 入隊失敗:', error);
    return json({ error: 'queue unavailable' }, 503);
  }
  // 入隊成功後，best-effort 把列先寫進 D1（合併同批用）：consumer 認領第一則時，
  // 同批的第二、三則若還沒寫進庫，認領時看不到、就會每則各回一次——
  // 所以 webhook 先把列寫好，consumer 的 collectBurst 才等得到它們。
  // 只寫允許的傳訊者：私訊看白名單（非白名單的列絕對不能以 pending 留在庫裡，
  // 會被認領回覆）；群組事件進到這裡時已經過點名／續聊過濾，直接寫。
  // 停用時也照寫 pending（與 consumer 行為一致：等重新啟用再處理）。
  // 寫失敗不擋 200（consumer 收到 queue 訊息時會自己補寫，沿用舊路徑）。
  // sendBatch 失敗時不寫（上面已回 503，LINE 會重發 webhook，列由重發時再寫）。
  // 取捨：webhook 原則上不碰 D1（求快），但這裡只是單句 INSERT OR IGNORE——
  // 之前 Verify 逾時是 ensureSchema 的 10 句 DDL 造成的，不是單句寫入。
  // config 是上面過濾群組時讀過的同一份（讀失敗時 config 為 null，這裡直接跳過寫入）。
  if (config) {
    const nowMs = Date.now();
    for (const event of toQueue) {
      if (eventChatKind(event) === 'user' && !isLineSenderAllowed(event.userId, {
        ownerUserId: config.owner_user_id,
        whitelist: config.whitelist,
      }, env.LINE_OWNER_USER_ID)) continue;
      try {
        await insertInboxIgnore(env.DB, toInboxRow(event, 'pending', nowMs));
      } catch (error) {
        console.error('[sullyos-line] webhook 寫入 inbox 失敗（consumer 會補寫）:', String(error).slice(0, 200));
      }
    }
  }
  // 已讀（主路徑）：入隊成功後，用 waitUntil 在回 200 後標示已讀，不擋回應。
  // 只標擁有者的訊息。取捨：webhook 原則上不碰 D1（求快），但擁有者判定必須讀
  // 一次 bot config（單一輕量 SELECT）；讀失敗就跳過 webhook 已讀，靠
  // processClaimedRow 的備援補讀（token 無有效期限，晚讀也有效），不影響 200。
  // 尚未鎖定擁有者（首則訊息）時也跳過，同樣靠備援。
  try {
    if (!config) config = await getBotConfig(env.DB);
    const readConfig = config;
    const readEvents = toQueue.filter(
      (e): e is ParsedLineEvent & { markAsReadToken: string } =>
        e.kind === 'message' && !!e.markAsReadToken && isKnownOwnerMessage(e.userId, readConfig, env.LINE_OWNER_USER_ID),
    );
    if (readEvents.length > 0) {
      ctx.waitUntil((async () => {
        const results = await Promise.allSettled(
          readEvents.map((e) => markAsRead(env, e.markAsReadToken)),
        );
        for (const result of results) {
          if (result.status === 'fulfilled' && !result.value.ok) {
            console.error('[sullyos-line] webhook markAsRead 失敗:', result.value.detail);
          } else if (result.status === 'rejected') {
            console.error('[sullyos-line] webhook markAsRead 例外:', String(result.reason).slice(0, 200));
          }
        }
      })());
    }
  } catch (error) {
    console.error('[sullyos-line] webhook 已讀跳過（config 讀取失敗）:', String(error).slice(0, 200));
  }
  return json({ ok: true, received: events.length, queued: toQueue.length });
};

// ─── Queue consumer ───

/** queue 訊息 body 正規化：正式環境送的是 ParsedLineEvent（含 raw）；
 *  若拿到的是原始 LINE 事件（有 type／source、無 kind），重新解析一次。 */
const normalizeQueueEvent = (body: unknown): ParsedLineEvent | null => {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  if (typeof obj.id === 'string' && typeof obj.userId === 'string' && typeof obj.kind === 'string') {
    return body as ParsedLineEvent;
  }
  // 原始事件：走同一套解析（parseLineEvent 會回傳 null 給無法處理的事件）。
  return parseLineEvent(body);
};

/**
 * queue 收到一則事件：去重 → 自動鎖定擁有者 → 認領 → 生成＋發送＋寫回。
 * 生成只走這條路（cron 不生成）。回傳 ok=true 表示已處理完畢（可 ack）；
 * ok=false 表示暫時失敗（queue retry，同時 D1 列留 pending，cron 會回收並
 * 重新入隊；認領圍欄避免兩邊重複處理）。
 * 去重規則：同一事件 id 已存在「不代表已完成」——只有 done／failed／ignored
 * （已終結）或嘗試已耗盡才跳過；pending／processing（未完成）的重投遞必須
 * 重新認領處理（租約到期才能接手，租約未到期則交給當前認領者）。
 */
export const ingestAndProcessEvent = async (
  env: LineEnv,
  event: ParsedLineEvent,
  deps: ProcessDeps = {},
): Promise<{ ok: boolean; note: string }> => {
  const log = makeStageLogger(event.id);
  const nowMs = Date.now();
  log('queue_received');
  await ensureSchema(env.DB);
  const config = await getBotConfig(env.DB);
  const chatKind = eventChatKind(event);
  const effectiveOwner = (env.LINE_OWNER_USER_ID || '').trim() || config.owner_user_id;
  if (chatKind === 'user') {
    // 私訊：只有擁有者能聊（白名單是例外通道）。別人私訊他一律忽略，絕不生成、不回覆。
    const allowed = isLineSenderAllowed(event.userId, {
      ownerUserId: config.owner_user_id,
      whitelist: config.whitelist,
    }, env.LINE_OWNER_USER_ID);
    if (!allowed) {
      await insertInboxIgnore(env.DB, toInboxRow(event, 'ignored', nowMs));
      log('ignored', { reason: 'not_whitelisted' });
      return { ok: true, note: '非白名單，不回覆' };
    }
  } else {
    // 群組／聊天室：只有被點名才回（夏以晝／以晝／哥哥）。沒人叫他就安靜，
    // 不要跳進朋友的對話。例外：擁有者本人在 30 秒內才剛叫過他——
    // 那是同一輪對話的續聊（她不會每句都重複叫名字），併進來一起回。
    // 朋友沒點名的閒聊一律忽略（不合併、不生成）。
    const mentioned = mentionsBot(event);
    let continuation = false;
    if (!mentioned && effectiveOwner && event.userId === effectiveOwner) {
      continuation = await hasRecentGroupActivity(env.DB, event.targetId, event.timestampMs, BURST_WINDOW_MS);
    }
    if (!mentioned && !continuation) {
      await insertInboxIgnore(env.DB, toInboxRow(event, 'ignored', nowMs));
      log('ignored', { reason: 'group_not_mentioned' });
      return { ok: true, note: '群組未點名，不回覆' };
    }
  }
  if (!config.enabled) {
    // 緊急停用：仍收件，但不處理（等重新啟用，cron 再處理）。
    await insertInboxIgnore(env.DB, toInboxRow(event, 'pending', nowMs));
    log('queued_disabled');
    return { ok: true, note: '已停用，僅收件' };
  }
  // 擁有者鎖定只認私訊：群組裡第一位叫他的可能是朋友，絕不能鎖成擁有者。
  if (chatKind === 'user' && shouldAutoLockOwner({
    ownerUserId: config.owner_user_id,
    whitelist: config.whitelist,
  }, env.LINE_OWNER_USER_ID)) {
    await tryLockOwner(env.DB, event.userId, nowMs);
  }
  const inserted = await insertInboxIgnore(env.DB, toInboxRow(event, 'pending', nowMs));
  log('inbox_inserted', { inserted });
  if (!inserted) {
    // 已存在：只有已終結（done／failed／ignored）或嘗試已耗盡才跳過；
    // 未完成（pending／processing）必須重新認領處理，不能吞掉。
    const existing = await getInboxById(env.DB, event.id);
    if (existing && (existing.status === 'done' || existing.status === 'failed' || existing.status === 'ignored')) {
      log('deduped', { status: existing.status });
      return { ok: true, note: '重複事件，已處理過' };
    }
    if (existing && existing.reply_attempts >= MAX_TOTAL_ATTEMPTS) {
      log('deduped', { status: existing.status, reason: 'attempts_exhausted' });
      return { ok: true, note: '重試已達全域上限，不再處理' };
    }
    log('reprocess', { status: existing?.status ?? 'unknown' });
  }
  log('claim');
  const claimed = await claimInboxById(env.DB, event.id, nowMs);
  if (!claimed) {
    // 已被其他路徑領走（租約未到期）或嘗試已耗盡，交給那邊處理，這裡直接 ack。
    log('already_claimed');
    return { ok: true, note: '已被其他路徑領取' };
  }
  // 已讀由 processClaimedRow 的備援統一處理（webhook 主路徑已先讀過的，
  // 備援再呼叫一次同一 token 是冪等，無副作用）。
  const result = await processClaimedRow(env, claimed, { ...deps, log });
  return result;
};

/** Cloudflare Queues consumer：一次一則，成功 ack，失敗 30 秒後重試（最多 3 次，之後進 DLQ）。 */
const handleQueue = async (
  batch: QueueMessageBatch<ParsedLineEvent>,
  env: LineEnv,
): Promise<void> => {
  for (const message of batch.messages) {
    const event = normalizeQueueEvent(message.body);
    if (!event) {
      // 無法解析的訊息：直接 ack，避免一直重試佔用佇列。
      console.error('[sullyos-line] queue 訊息無法解析，直接 ack:', JSON.stringify({ messageId: message.id }));
      message.ack();
      continue;
    }
    try {
      const result = await ingestAndProcessEvent(env, event);
      if (result.ok) {
        message.ack();
      } else {
        console.error('[sullyos-line] queue 處理未成功，30 秒後重試:', JSON.stringify({ eventId: event.id, note: result.note.slice(0, 200) }));
        message.retry({ delaySeconds: 30 });
      }
    } catch (error) {
      console.error('[sullyos-line] queue 處理例外，30 秒後重試:', JSON.stringify({ eventId: event.id, error: String(error).slice(0, 200) }));
      message.retry({ delaySeconds: 30 });
    }
  }
};

const toInboxRow = (event: ParsedLineEvent, status: 'pending' | 'ignored', nowMs: number): InboxRow => {
  const payload = event.raw as unknown as Record<string, unknown>;
  const message = payload.message as Record<string, unknown> | undefined;
  const mediaId = event.messageType === 'text' ? null : (typeof message?.id === 'string' ? message.id : null);
  const shareUrl = event.messageType === 'text' ? (extractThreadsUrl(event.text) ?? null) : null;
  return {
    id: event.id,
    user_id: event.userId,
    reply_token: event.replyToken ?? null,
    event_type: event.kind === 'message' ? 'message' : event.kind,
    message_type: event.messageType,
    message_text: event.text,
    media_id: mediaId,
    share_url: shareUrl,
    event_timestamp_ms: event.timestampMs,
    status,
    payload: JSON.stringify(event.raw),
    verified_kind: event.verifiedKind ?? null,
    memory_scope: status === 'pending' ? event.verifiedScope ?? null : null,
    memory_replay_source: status === 'pending' && event.verifiedScope ? event.verifiedReplaySource ?? null : null,
    reply_attempts: 0,
    result_note: status === 'ignored' ? '非白名單，不回覆' : null,
    mark_as_read_token: event.markAsReadToken ?? null,
    read_at: null,
    read_attempts: 0,
    read_error: null,
    claim_id: null,
    claim_expires_at: null,
    generated_reply: null,
    stage: 'pending',
    // Push 重試冪等鍵：入隊時就固定，同一則訊息每次 Push 重試都用同一把。
    // 必須是合法 UUID v4（`push-<id>` 不是 UUID，LINE 會 400 拒收）。
    push_retry_key: (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.() ?? newUuidV4(),
    // 同批編號：認領合併時由 collectBurst 寫（第一則的 id）；入隊時還不知道同批。
    burst_id: null,
    // 回覆目標：私訊＝userId，群組／聊天室＝groupId／roomId（Push 發到這裡）。
    target_id: event.targetId,
    // 傳訊者顯示名稱：consumer 抓 LINE profile 後回填（群組 speaker 標示用）。
    sender_name: null,
    created_at: nowMs,
    updated_at: nowMs,
  };
};

const handleSnapshot = async (request: Request, env: LineEnv): Promise<Response> => {
  if (!(await requireWorkerToken(request, env))) return json({ error: 'unauthorized' }, 401);
  let snapshot: LineSnapshot;
  try {
    snapshot = await request.json() as LineSnapshot;
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
  if (!snapshot || snapshot.version !== 1 || !snapshot.characterId || !snapshot.char) {
    return json({ error: 'invalid snapshot' }, 400);
  }
  // This endpoint receives JSON only. Drop common credential fields at any depth;
  // authenticated model credentials must go through the separate encrypted vault.
  // T-59／T-61: the snapshot is stored in D1, so her location never rides on it (an older App's
  // locationContext, stray coordinates). Location may only be single-use data that isn't kept.
  snapshot = JSON.parse(JSON.stringify(snapshot, (key, value) =>
    /^(?:api[_-]?key|token|authorization|(?:client|channel)[_-]?secret|access[_-]?token|refresh[_-]?token|bearer[_-]?token)$/i.test(key)
      || /^(?:location[_-]?context|user[_-]?location|latitude|longitude|coords|coordinates)$/i.test(key)
      ? undefined : value)) as LineSnapshot;
  snapshot.replayTombstones = Array.isArray(snapshot.replayTombstones)
    ? snapshot.replayTombstones.filter(hash => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)) : undefined;
  await ensureProviderBindingPolicy(env);
  await putSnapshot(env.DB, snapshot, Date.now());
  await setBotConfigFields(env.DB, { character_id: snapshot.characterId }, Date.now());
  return json({ ok: true, characterId: snapshot.characterId, snapshotVersion: snapshot.snapshotVersion });
};

const handleProvider = async (request: Request, env: LineEnv): Promise<Response> => {
  if (!(await requireWorkerToken(request, env))) return json({ error: 'unauthorized' }, 401);
  let input: { characterId?: unknown; provider?: unknown };
  try {
    const raw = await request.text();
    if (raw.length > 16_384) return json({ error: 'line_provider_bad_config' }, 400);
    input = JSON.parse(raw);
  } catch { return json({ error: 'line_provider_bad_config' }, 400); }
  if (!input || typeof input.characterId !== 'string' || !input.characterId || input.provider === undefined) {
    return json({ error: 'line_provider_bad_config' }, 400);
  }
  try {
    const config = await getBotConfig(env.DB);
    if (config.character_id !== input.characterId || !(await getSnapshot(env.DB, input.characterId))) {
      return json({ error: 'line_provider_character_mismatch' }, 409);
    }
    const provider = input.provider === null ? null : validateLineProvider(input.provider, env);
    await ensureProviderBindingPolicy(env);
    if (!(await writeLineProvider(env, input.characterId, provider, true))) {
      return json({ error: 'line_provider_character_mismatch' }, 409);
    }
    const response = json({ ok: true, configured: provider !== null });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    const code = error instanceof LineProviderError ? error.code : 'stored-config-unavailable';
    const status = code === 'bad-config' ? 400 : code === 'not-allowed' ? 403 : 503;
    return json({ error: 'line_provider_' + code.replace(/-/g, '_') }, status);
  }
};

const handleSync = async (request: Request, env: LineEnv): Promise<Response> => {
  if (!(await requireWorkerToken(request, env))) return json({ error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const characterId = url.searchParams.get('characterId') || '';
  const since = Number(url.searchParams.get('since') || '0') || 0;
  if (!characterId) return json({ error: 'characterId required' }, 400);
  const requested = url.searchParams.get('memory');
  const protocol = protocolFor(env);
  const cutover = readCutover(env);
  const bound = await getBotConfig(env.DB);
  const scope = await currentScope(env, bound);
  if (requested || env.LINE_MEMORY_GENERATION || url.pathname === '/line-sync/binding') {
    if (requested !== protocol || !env.LINE_MEMORY_GENERATION) return json({ error: 'unsupported memory protocol' }, 409);
    if (!scope || bound.character_id !== characterId) return json({ error: 'inactive binding' }, 403);
  }
  if (url.pathname === '/line-sync/binding') {
    return json({ ok:true, protocol, scope, characterId, ...(cutover === undefined ? {} : { cutover, serverTime:Date.now() }) });
  }
  const cursor = url.searchParams.get('cursor');
  let after: OutboxCursor | undefined;
  if (cursor !== null) {
    const parsed = parseOutboxCursor(cursor);
    if (!parsed) return json({ error: 'invalid cursor' }, 400);
    after = parsed;
  }
  // Activity mode: only verified owner-DM rows are returned (source/audience checked);
  // the cursor still applies so the App's import loop works in both modes.
  // No mark-on-read here: the App confirms with POST /line-sync/ack after persisting (ACK fix).
  const config = activityEnabled(env) ? await getBotConfig(env.DB) : null;
  const owner = config ? activeOwner(env, config) : '';
  if (config && (!owner || config.character_id !== characterId)) return json({ error: 'owner or character mismatch' }, 403);
  const rows = config
    ? await listVerifiedOwnerDmOutbox(env.DB, characterId, owner, since, 100, after)
    : await listUnsyncedOutbox(env.DB, characterId, since, 100, after);
  const last = rows[rows.length - 1];
  return json({
    ok: true,
    nextCursor: rows.length === 100 && last ? `${last.created_at}:${last.id}` : null,
    ...(scope ? { protocol, scope, characterId } : {}),
    messages: scope ? rows.map(r => project(r, scope, activeOwner(env, bound))) : rows.map(r => ({
      outboxId: r.id,
      role: r.role,
      content: r.content,
      source: r.source,
      lineEventId: r.line_event_id,
      lineUserId: r.line_user_id,
      createdAt: r.created_at,
    })),
  });
};

// Keyset cursor for outbox delivery; separate from the App's memory watermark.
const parseOutboxCursor = (raw: string): OutboxCursor | null => {
  if (!/^\d+:\d+$/.test(raw)) return null;
  const [createdAt, id] = raw.split(':').map(Number);
  if (!Number.isSafeInteger(createdAt) || !Number.isSafeInteger(id)) return null;
  return { createdAt, id };
};

const handleSyncAck = async (request: Request, env: LineEnv): Promise<Response> => {
  if (!(await requireWorkerToken(request, env))) return json({ error: 'unauthorized' }, 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ error: 'invalid acknowledgement' }, 400);
  const { characterId, ids } = body as { characterId?: unknown; ids?: unknown };
  if (typeof characterId !== 'string' || !characterId.trim()) {
    return json({ error: 'characterId required' }, 400);
  }
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
      !ids.every((id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
    return json({ error: 'ids must contain 1–100 positive safe integers' }, 400);
  }
  const config = await getBotConfig(env.DB);
  if (config.character_id !== characterId) return json({ error: 'character mismatch' }, 403);
  const ack = body as { protocol?: string; scope?: string };
  if (env.LINE_MEMORY_GENERATION || ack.protocol) {
    const scope = await currentScope(env, config);
    if (!scope || ack.protocol !== protocolFor(env) || ack.scope !== scope) return json({ error: 'binding changed' }, 409);
  }
  await markOutboxSynced(env.DB, characterId, [...new Set<number>(ids)]);
  return json({ ok: true });
};

const handleStatus = async (request: Request, env: LineEnv): Promise<Response> => {
  if (!(await requireWorkerToken(request, env))) return json({ error: 'unauthorized' }, 401);
  const config = await getBotConfig(env.DB);
  const summary = await getStatusSummary(env.DB, config.character_id);
  let providerStatus: 'not_configured' | 'configured' | 'unavailable' = 'not_configured';
  try {
    if (config.character_id && await readLineProvider(env, config.character_id)) providerStatus = 'configured';
  } catch { providerStatus = 'unavailable'; }
  return json({
    ok: true,
    enabled: config.enabled,
    ownerUserId: config.owner_user_id,
    whitelist: config.whitelist,
    characterId: config.character_id,
    providerStatus,
    pending: summary.pending,
    processing: summary.processing,
    failed: summary.failed,
    lastError: summary.lastError,
    snapshot: summary.snapshot,
  });
};

const handleAdmin = async (request: Request, env: LineEnv): Promise<Response> => {
  if (!(await requireWorkerToken(request, env))) return json({ error: 'unauthorized' }, 401);
  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
  const nowMs = Date.now();
  if (typeof body.enabled === 'boolean') {
    await setBotConfigFields(env.DB, { enabled: body.enabled }, nowMs);
  }
  if (typeof body.resetOwner === 'boolean' && body.resetOwner) {
    await setBotConfigFields(env.DB, { owner_user_id: null }, nowMs);
  }
  if (Array.isArray(body.whitelist)) {
    await setBotConfigFields(env.DB, {
      whitelist: body.whitelist.filter((v): v is string => typeof v === 'string'),
    }, nowMs);
  }
  if (typeof body.characterId === 'string' && body.characterId) {
    await ensureProviderBindingPolicy(env);
    await setBotConfigFields(env.DB, { character_id: body.characterId }, nowMs);
  }
  const config = await getBotConfig(env.DB);
  return json({ ok: true, enabled: config.enabled, ownerUserId: config.owner_user_id, whitelist: config.whitelist, characterId: config.character_id });
};

/**
 * cron 的唯一工作：回收過期認領並重新入隊（絕不生成）。
 * - reclaimStaleProcessing：租約到期的 processing 撈回 pending（嘗試＋1），
 *   嘗試耗盡的改 failed；不碰還在租約內的列。
 * - 重新入隊：把撈回來的列按 payload 還原成 LINE 事件，送回 LINE_QUEUE，
 *   由 queue consumer（唯一生成執行者）處理。停用時不重新入隊（等重新啟用）。
 * 回傳回收／重入隊筆數，供日誌與測試觀測。
 */
export const reclaimAndRequeue = async (env: LineEnv): Promise<{ failed: number; requeued: number; enqueued: number }> => {
  const reclaimed = await reclaimStaleProcessing(env.DB, Date.now());
  let enqueued = 0;
  if (reclaimed.ids.length > 0 && env.LINE_QUEUE) {
    const config = await getBotConfig(env.DB);
    if (config.enabled) {
      const messages: Array<{ body: unknown }> = [];
      for (const id of reclaimed.ids) {
        const row = await getInboxById(env.DB, id);
        if (!row || row.status !== 'pending') continue;
        try {
          const event = parseLineEvent(JSON.parse(row.payload));
          if (event) messages.push({ body: event });
        } catch {
          console.error('[sullyos-line] cron 重新入隊：payload 解析失敗，跳過:', id);
        }
      }
      if (messages.length > 0) {
        try {
          await env.LINE_QUEUE.sendBatch(messages);
          enqueued = messages.length;
        } catch (error) {
          console.error('[sullyos-line] cron 重新入隊失敗:', String(error).slice(0, 200));
        }
      }
    }
  } else if (reclaimed.ids.length > 0 && !env.LINE_QUEUE) {
    console.error('[sullyos-line] cron 回收後無法重新入隊：LINE_QUEUE 未綁定，列留 pending');
  }
  return { failed: reclaimed.failed, requeued: reclaimed.requeued, enqueued };
};

const handleCron = async (env: LineEnv): Promise<void> => {
  // 只回收＋重新入隊，絕不生成。生成只走 queue consumer（唯一執行者）——
  // 免費方案 cron 只有 10ms CPU，組 prompt 做到一半被砍、列卡在 processing，
  // 就是這次要修的根因；cron 再自己跑生成只會重蹈覆轍。
  if (activityEnabled(env)) {
    try {
      await ensureActivitySchema(env.DB);
      await pruneActivityTimeline(env.DB, Date.now());
    } catch { console.warn('[sullyos-line] activity cleanup failed'); }
  }
  const result = await reclaimAndRequeue(env);
  if (result.failed > 0 || result.requeued > 0 || result.enqueued > 0) {
    console.log(`[sullyos-line] cron 回收：failed=${result.failed} requeued=${result.requeued} enqueued=${result.enqueued}`);
  }
};

export default {
  async fetch(request: Request, env: LineEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // 瀏覽器預檢：先回 204＋CORS 頭，不進路由。
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    try {
      env = await protectSchema(env, url.pathname !== '/line-webhook');
      // LINE webhook：驗簽＋入隊（handleWebhook 內 await sendBatch），成功才回 200。
      // webhook 不生成（waitUntil 只有 30 秒，生成走 queue／cron）；已讀主路徑
      // 例外讀一次 bot config 判定擁有者（見 handleWebhook 內註解）。
      if (url.pathname === '/line-webhook' && request.method === 'POST') {
        return withCors(await handleWebhook(request, env, ctx));
      }
      await ensureSchema(env.DB);
      // 自主回覆路由（/threads-auto-*）：先於 Threads 路由檢查——它也符合
      // '/threads-' 前綴，晚了會被 handleThreadsRequest 當未知路由回 404。
      const autoRes = await handleThreadsAutoRequest(request, env);
      if (autoRes) return withCors(autoRes);
      // 主動訊息＋記憶互通（/proactive-*、/memory-sync）：先於 Threads 路由。
      const proactiveRes = await handleProactiveRequest(request, env);
      if (proactiveRes) return withCors(proactiveRes);
      // §7 引擎（/life-*、/decision-*、/social-*、/package-*、/location-state、/weather、/search-*）。
      const enginesRes = await handleEnginesRequest(request, env);
      if (enginesRes) return withCors(enginesRes);
      // Threads 路由（/threads-*）：非 Threads 路徑回 null，交給 LINE 的路由繼續處理。
      const threadsRes = await handleThreadsRequest(request, env);
      if (threadsRes) return withCors(threadsRes);
      if (url.pathname === '/line-snapshot' && request.method === 'POST') {
        return withCors(await handleSnapshot(request, env));
      }
      if (url.pathname === '/line-provider' && request.method === 'POST') {
        return withCors(await handleProvider(request, env));
      }
      if ((url.pathname === '/line-sync' || url.pathname === '/line-sync/binding') && request.method === 'GET') {
        return withCors(await handleSync(request, env));
      }
      if (url.pathname === '/line-sync/ack' && request.method === 'POST') {
        return withCors(await handleSyncAck(request, env));
      }
      if (url.pathname === '/line-activity') {
        if (!(await requireWorkerToken(request, env))) return withCors(json({ error: 'unauthorized' }, 401));
        return withCors(await handleLineActivity(request, env));
      }
      if (url.pathname === '/line-status' && request.method === 'GET') {
        return withCors(await handleStatus(request, env));
      }
      if (url.pathname === '/line-admin' && request.method === 'POST') {
        return withCors(await handleAdmin(request, env));
      }
      return withCors(json({ error: 'not found' }, 404));
    } catch (error) {
      console.error('[sullyos-line] fetch 例外:', error);
      return withCors(json({ error: 'internal error' }, 500));
    }
  },

  async scheduled(_event: ScheduledEvent, rawEnv: LineEnv, ctx: ExecutionContext): Promise<void> {
    const env = await protectSchema(rawEnv);
    ctx.waitUntil(handleCron(env));
    // Threads 與 LINE 共用同一顆每 1 分鐘觸發；runThreadsCron 內部自己節流（拉取 30 分鐘、token 效期檢查）。
    // 拉取到她的新貼文時接著跑自主回覆（一次最多一則，間隔／每日上限／冷卻都在裡面管）。
    ctx.waitUntil((async () => {
      const r = await runThreadsCron(env);
      if (r.newPosts.length > 0) {
        await runThreadsAutoReplies(env, r.newPosts);
      }
    })());
  },

  // Cloudflare Queues consumer：LINE webhook 入隊後在這裡處理（15 分鐘上限）。
  // 佇列設定見 wrangler.toml（line-inbox，max_concurrency=1，max_retries=3，DLQ line-inbox-dlq）。
  async queue(batch: QueueMessageBatch<ParsedLineEvent>, env: LineEnv, _ctx: ExecutionContext): Promise<void> {
    await handleQueue(batch, await protectSchema(env));
  },
};
