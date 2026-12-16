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
//   cron 每 1 分鐘：重試＋回收 processing 超 10 分鐘的任務（watchdog／恢復機制）；
//   同一跳也跑 Threads（拉取節流 30 分鐘、token 效期檢查），見 runThreadsCron。
//
// 關鍵契約（計畫 §1.4＋Queues 架構）：
// - 驗簽用收到的原始 body（request.text()），驗完才 JSON.parse。
// - webhook 只驗簽＋入隊（await LINE_QUEUE.sendBatch），成功才回 200；
//   webhook 不生成（waitUntil 只有 30 秒，Gemini 生成常超時被砍）。
//   唯一例外：已讀主路徑讀一次 bot config（單一輕量 SELECT，只為判定是否為
//   擁有者訊息），標示本身走 ctx.waitUntil 不擋 200；讀失敗就跳過靠備援。
// - 已讀：主路徑 webhook（waitUntil，僅擁有者）＋備援 processClaimedRow
//   （queue／cron 共用，認領後補讀）。新版端點 POST /v2/bot/chat/markAsRead，
//   body 只有 {"markAsReadToken": token}（官方文件，見 markAsRead 上方註解）；
//   舊版 /v2/bot/message/markAsRead + {"chat": ...} 是企業版 API，一般頻道會失敗。
// - consumer（queue）與 cron 共用同一套處理：insertInboxIgnore 去重 →
//   tryLockOwner 自動鎖定擁有者 → 認領 → processInboxRow 生成＋發送＋寫回 outbox。
// - 同一使用者多則訊息按 event_timestamp_ms 順序處理，一次一則。
// - Reply 只在事件 45 秒內用；逾時或 Reply 失敗改 Push（只 Push 一次，
//   以 line_inbox.id 作冪等鍵記 line_sent_log）。queue／cron 處理時事件多半
//   已逾 45 秒，直接走 Push，不受 reply token 效期影響。
// - 模型失敗不回罐頭訊息；驗簽失敗 401 不入隊；入隊失敗回 503（LINE 會重發，
//   需在 LINE Developers 開啟 webhook redelivery；去重靠 webhookEventId）。
// - 橘子汽水 OpenAI 相容端點是 /v1（/v1beta 是 Gemini 原生 API，沒有
//   /chat/completions，會 404），見 llm.ts。

import {
  buildPushPayload,
  buildReplyPayload,
  isLineSenderAllowed,
  parseLineEvent,
  parseLineWebhookBody,
  shouldAutoLockOwner,
  shouldUseReplyApi,
  splitLineTextMessages,
  verifyLineSignature,
  type ParsedLineEvent,
} from './line-protocol';
import { buildLineCharacterRequest, type ContextMessage } from './context';
import { buildDialogueRequestBody, callJuziChat, LlmError } from './llm';
import { analyseIncomingMedia, extractThreadsUrl } from './media';
import { handleThreadsRequest, runThreadsCron } from './threads';
import {
  claimInboxById,
  claimNextPending,
  ensureSchema,
  getBotConfig,
  getInboxById,
  getSnapshot,
  getStatusSummary,
  hasSentLog,
  insertInboxIgnore,
  insertOutbox,
  insertSentLog,
  listUnsyncedOutbox,
  markInbox,
  markInboxRead,
  markOutboxSynced,
  putSnapshot,
  reclaimStaleProcessing,
  setBotConfigFields,
  tryLockOwner,
  type InboxRow,
  type OutboxCursor,
} from './db';
import type { ExecutionContext, LineEnv, LineSnapshot, QueueMessageBatch, ScheduledEvent } from './types';

const LINE_API = 'https://api.line.me';
const MAX_REPLY_ATTEMPTS = 3;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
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
): Promise<{ ok: boolean; status: number; detail: string }> => {
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return { ok: false, status: 0, detail: 'LINE_CHANNEL_ACCESS_TOKEN 未設定' };
  const response = await fetchFn(`${LINE_API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const detail = response.ok ? '' : (await response.text().catch(() => '')).slice(0, 500);
  return { ok: response.ok, status: response.status, detail };
};

/** 發送回覆：Reply 優先（45 秒內），否則 Push；兩邊都只發一次（冪等鍵查 sent_log）。 */
const sendReply = async (
  env: LineEnv,
  inbox: InboxRow,
  replyText: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ sent: boolean; kind: 'reply' | 'push' | null; detail: string }> => {
  const messages = splitLineTextMessages([replyText]);
  if (messages.length === 0) return { sent: false, kind: null, detail: '回覆為空' };
  const ageMs = Date.now() - inbox.event_timestamp_ms;
  const canReply = shouldUseReplyApi(ageMs, !!inbox.reply_token);
  if (canReply && inbox.reply_token) {
    if (await hasSentLog(env.DB, inbox.id, 'reply')) {
      return { sent: false, kind: null, detail: 'reply 已發過（冪等）' };
    }
    const result = await lineApiPost(
      env, '/v2/bot/message/reply',
      buildReplyPayload(inbox.reply_token, messages), fetchFn,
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
    buildPushPayload(inbox.user_id, messages), fetchFn,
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
}

/** 處理一則 inbox：讀快照 → 組 prompt → 調模型 → Reply/Push → 寫回 outbox。 */
export const processInboxRow = async (
  env: LineEnv,
  inbox: InboxRow,
  deps: ProcessDeps = {},
): Promise<{ ok: boolean; note: string }> => {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? Date.now;
  const config = await getBotConfig(env.DB);
  const characterId = config.character_id;
  if (!characterId) {
    return { ok: false, note: '尚未綁定角色（line_bot_config.character_id 為空）' };
  }
  const snapshot = await getSnapshot(env.DB, characterId);
  if (!snapshot) {
    deps.log?.('error', { reason: 'no_snapshot' });
    return { ok: false, note: '尚無快照（瀏覽器未上傳 /line-snapshot）' };
  }
  deps.log?.('snapshot_loaded');
  if (inbox.event_type === 'follow') {
    // 加好友不主動發訊息：等她先開口再回（省一次模型呼叫）。
    return { ok: true, note: 'follow：已記錄，不主動發訊息' };
  }

  // 媒體轉換（圖片 → image_url；語音／影片 → 逐字稿或佔位描述）。
  const media = await analyseIncomingMedia(env, {
    messageType: inbox.message_type,
    messageId: inbox.media_id ?? undefined,
    text: inbox.message_text,
  }, fetchFn);

  const history: ContextMessage[] = [
    ...snapshot.recentMessages.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: media.content },
  ];
  const messages = buildLineCharacterRequest(snapshot, history);
  const dialogueApi = snapshot.dialogueApi || snapshot.char.dialogueApi;
  const body = buildDialogueRequestBody(dialogueApi, snapshot.thinkingActive ?? !!snapshot.char.showThinkingChain, messages);

  let replyText: string;
  try {
    deps.log?.('llm_start');
    const result = await callJuziChat(env, body, fetchFn, { retryDelays: deps.retryDelays });
    deps.log?.('llm_done', { attempts: result.attempts });
    replyText = result.text;
  } catch (error) {
    const message = error instanceof LlmError
      ? `模型呼叫失敗（${error.kind}）：${error.message}`
      : `模型呼叫失敗：${(error as Error)?.message || error}`;
    deps.log?.('error', { reason: 'llm_failed', note: message.slice(0, 200) });
    return { ok: false, note: message.slice(0, 500) };
  }

  deps.log?.('line_send_start');
  const sent = await sendReply(env, inbox, replyText, fetchFn);
  if (!sent.sent) {
    deps.log?.('error', { reason: 'line_send_failed', note: sent.detail.slice(0, 200) });
    return { ok: false, note: `發送失敗：${sent.detail}`.slice(0, 500) };
  }
  deps.log?.('line_send_done', { kind: sent.kind });

  // 寫回 App：她的訊息（分析結果文字）＋他的回覆，source='line'。
  const createdAt = now();
  await insertOutbox(env.DB, {
    character_id: characterId,
    role: 'user',
    content: media.summary,
    source: 'line',
    line_event_id: inbox.id,
    line_user_id: inbox.user_id,
    created_at: createdAt,
  });
  await insertOutbox(env.DB, {
    character_id: characterId,
    role: 'assistant',
    content: replyText,
    source: 'line',
    line_event_id: inbox.id,
    line_user_id: inbox.user_id,
    created_at: createdAt + 1,
  });
  deps.log?.('finalize_done', { kind: sent.kind });
  return { ok: true, note: `已回覆（${sent.kind}）：${replyText.slice(0, 80)}` };
};

/** 處理一則已認領（processing）的 row：生成＋發送＋寫回，並依結果標記
 *  done／failed（滿 3 次）／pending（待重試）。cron 與 queue 共用。 */
const processClaimedRow = async (
  env: LineEnv,
  inbox: InboxRow,
  deps: ProcessDeps = {},
): Promise<{ ok: boolean; note: string }> => {
  const now = deps.now ?? Date.now;
  // 已讀備援（queue＋cron 共用）：webhook 主路徑沒讀到時在這裡補讀——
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
  try {
    const result = await processInboxRow(env, inbox, deps);
    if (result.ok) {
      await markInbox(env.DB, inbox.id, 'done', result.note, now());
    } else if (inbox.reply_attempts + 1 >= MAX_REPLY_ATTEMPTS) {
      await markInbox(env.DB, inbox.id, 'failed', result.note, now(), true);
    } else {
      await markInbox(env.DB, inbox.id, 'pending', result.note, now(), true);
    }
    return result;
  } catch (error) {
    const note = `處理例外：${(error as Error)?.message || error}`.slice(0, 500);
    deps.log?.('error', { reason: 'process_exception', note: note.slice(0, 200) });
    if (inbox.reply_attempts + 1 >= MAX_REPLY_ATTEMPTS) {
      await markInbox(env.DB, inbox.id, 'failed', note, now(), true);
    } else {
      await markInbox(env.DB, inbox.id, 'pending', note, now(), true);
    }
    return { ok: false, note };
  }
};

/** 領取並處理下一則 pending；回傳是否還有待處理（cron 迴圈用）。 */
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
  const { events } = parseLineWebhookBody(body);
  // 只入隊需要處理的事件（message／follow）；ignore 類（postback 等）不處理。
  const toQueue = events.filter(e => e.kind === 'message' || e.kind === 'follow');
  if (toQueue.length === 0) return json({ ok: true, received: events.length, queued: 0 });
  // webhook 不碰 D1、不生成（waitUntil 只有 30 秒，Gemini 生成常超時被砍）：
  // 先把事件寫進 durable queue，成功才回 200。入隊失敗回 503，LINE 會重發
  //（需在 LINE Developers 開啟 webhook redelivery；去重靠 webhookEventId）。
  if (!env.LINE_QUEUE) {
    console.error('[sullyos-line] webhook 入隊失敗：LINE_QUEUE 未綁定（部署前需先建 queue）');
    return json({ error: 'LINE_QUEUE 未設定' }, 503);
  }
  try {
    await env.LINE_QUEUE.sendBatch(toQueue.map(event => ({ body: event })));
  } catch (error) {
    console.error('[sullyos-line] webhook 入隊失敗:', error);
    return json({ error: 'queue unavailable' }, 503);
  }
  // 已讀（主路徑）：入隊成功後，用 waitUntil 在回 200 後標示已讀，不擋回應。
  // 只標擁有者的訊息。取捨：webhook 原則上不碰 D1（求快），但擁有者判定必須讀
  // 一次 bot config（單一輕量 SELECT）；讀失敗就跳過 webhook 已讀，靠
  // processClaimedRow 的備援補讀（token 無有效期限，晚讀也有效），不影響 200。
  // 尚未鎖定擁有者（首則訊息）時也跳過，同樣靠備援。
  try {
    const config = await getBotConfig(env.DB);
    const readEvents = toQueue.filter(
      (e): e is ParsedLineEvent & { markAsReadToken: string } =>
        e.kind === 'message' && !!e.markAsReadToken && isKnownOwnerMessage(e.userId, config, env.LINE_OWNER_USER_ID),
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
 * 與 cron 共用 processClaimedRow／processInboxRow，不重複生成／發送邏輯。
 * 回傳 ok=true 表示已處理完畢（可 ack）；ok=false 表示暫時失敗（queue retry，
 * 同時 D1 列留 pending，cron 也會撿回來重試；認領機制避免兩邊重複處理）。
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
  const allowed = isLineSenderAllowed(event.userId, {
    ownerUserId: config.owner_user_id,
    whitelist: config.whitelist,
  }, env.LINE_OWNER_USER_ID);
  if (!allowed) {
    await insertInboxIgnore(env.DB, toInboxRow(event, 'ignored', nowMs));
    log('ignored', { reason: 'not_whitelisted' });
    return { ok: true, note: '非白名單，不回覆' };
  }
  if (!config.enabled) {
    // 緊急停用：仍收件，但不處理（等重新啟用，cron 再處理）。
    await insertInboxIgnore(env.DB, toInboxRow(event, 'pending', nowMs));
    log('queued_disabled');
    return { ok: true, note: '已停用，僅收件' };
  }
  if (shouldAutoLockOwner({
    ownerUserId: config.owner_user_id,
    whitelist: config.whitelist,
  }, env.LINE_OWNER_USER_ID)) {
    await tryLockOwner(env.DB, event.userId, nowMs);
  }
  const inserted = await insertInboxIgnore(env.DB, toInboxRow(event, 'pending', nowMs));
  log('inbox_inserted', { inserted });
  if (!inserted) {
    // 已存在：看狀態決定是去重還是重試。
    const existing = await getInboxById(env.DB, event.id);
    if (existing && (existing.status === 'done' || existing.status === 'failed' || existing.status === 'ignored')) {
      log('deduped', { status: existing.status });
      return { ok: true, note: '重複事件，已處理過' };
    }
    log('reprocess', { status: existing?.status ?? 'unknown' });
  }
  log('claim');
  const claimed = await claimInboxById(env.DB, event.id, nowMs);
  if (!claimed) {
    // 已被其他路徑（cron 或另一次 queue 投遞）領走，交給那邊處理，這裡直接 ack。
    log('already_claimed');
    return { ok: true, note: '已被其他路徑領取' };
  }
  // 已讀由 processClaimedRow 的備援統一處理（queue＋cron 共用；webhook 主路徑已先讀過的，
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
    reply_attempts: 0,
    result_note: status === 'ignored' ? '非白名單，不回覆' : null,
    mark_as_read_token: event.markAsReadToken ?? null,
    read_at: null,
    read_attempts: 0,
    read_error: null,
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
  // 快照不帶 apiKey：即使瀏覽器誤傳也直接丟掉，Worker 只用自己的 Secret。
  if (snapshot.dialogueApi) delete (snapshot.dialogueApi as Record<string, unknown>).apiKey;
  if (snapshot.char.dialogueApi) delete (snapshot.char.dialogueApi as Record<string, unknown>).apiKey;
  await putSnapshot(env.DB, snapshot, Date.now());
  await setBotConfigFields(env.DB, { character_id: snapshot.characterId }, Date.now());
  return json({ ok: true, characterId: snapshot.characterId, snapshotVersion: snapshot.snapshotVersion });
};

const handleSync = async (request: Request, env: LineEnv): Promise<Response> => {
  if (!(await requireWorkerToken(request, env))) return json({ error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const characterId = url.searchParams.get('characterId') || '';
  const since = Number(url.searchParams.get('since') || '0') || 0;
  if (!characterId) return json({ error: 'characterId required' }, 400);
  const cursor = url.searchParams.get('cursor');
  let after: OutboxCursor | undefined;
  if (cursor !== null) {
    const parsed = parseOutboxCursor(cursor);
    if (!parsed) return json({ error: 'invalid cursor' }, 400);
    after = parsed;
  }
  const rows = await listUnsyncedOutbox(env.DB, characterId, since, 100, after);
  const last = rows[rows.length - 1];
  return json({
    ok: true,
    nextCursor: rows.length === 100 && last ? `${last.created_at}:${last.id}` : null,
    messages: rows.map(r => ({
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
  await markOutboxSynced(env.DB, characterId, [...new Set<number>(ids)]);
  return json({ ok: true });
};

const handleStatus = async (request: Request, env: LineEnv): Promise<Response> => {
  if (!(await requireWorkerToken(request, env))) return json({ error: 'unauthorized' }, 401);
  const config = await getBotConfig(env.DB);
  const summary = await getStatusSummary(env.DB, config.character_id);
  return json({
    ok: true,
    enabled: config.enabled,
    ownerUserId: config.owner_user_id,
    whitelist: config.whitelist,
    characterId: config.character_id,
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
    await setBotConfigFields(env.DB, { character_id: body.characterId }, nowMs);
  }
  const config = await getBotConfig(env.DB);
  return json({ ok: true, enabled: config.enabled, ownerUserId: config.owner_user_id, whitelist: config.whitelist, characterId: config.character_id });
};

const handleCron = async (env: LineEnv): Promise<void> => {
  const reclaimed = await reclaimStaleProcessing(env.DB, Date.now());
  if (reclaimed.failed > 0 || reclaimed.requeued > 0) {
    console.log(`[sullyos-line] cron 回收：failed=${reclaimed.failed} requeued=${reclaimed.requeued}`);
  }
  // 依序處理待辦（一次一則，避免順序亂掉）；上限 20 則，剩下的等下一跳。
  for (let i = 0; i < 20; i += 1) {
    const more = await processNextPending(env);
    if (!more) break;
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
      // LINE webhook：驗簽＋入隊（handleWebhook 內 await sendBatch），成功才回 200。
      // webhook 不生成（waitUntil 只有 30 秒，生成走 queue／cron）；已讀主路徑
      // 例外讀一次 bot config 判定擁有者（見 handleWebhook 內註解）。
      if (url.pathname === '/line-webhook' && request.method === 'POST') {
        return withCors(await handleWebhook(request, env, ctx));
      }
      await ensureSchema(env.DB);
      // Threads 路由（/threads-*）：非 Threads 路徑回 null，交給 LINE 的路由繼續處理。
      const threadsRes = await handleThreadsRequest(request, env);
      if (threadsRes) return withCors(threadsRes);
      if (url.pathname === '/line-snapshot' && request.method === 'POST') {
        return withCors(await handleSnapshot(request, env));
      }
      if (url.pathname === '/line-sync' && request.method === 'GET') {
        return withCors(await handleSync(request, env));
      }
      if (url.pathname === '/line-sync/ack' && request.method === 'POST') {
        return withCors(await handleSyncAck(request, env));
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

  async scheduled(_event: ScheduledEvent, env: LineEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(handleCron(env));
    // Threads 與 LINE 共用同一顆每 1 分鐘觸發；runThreadsCron 內部自己節流（拉取 30 分鐘、token 效期檢查）。
    ctx.waitUntil(runThreadsCron(env));
  },

  // Cloudflare Queues consumer：LINE webhook 入隊後在這裡處理（15 分鐘上限）。
  // 佇列設定見 wrangler.toml（line-inbox，max_concurrency=1，max_retries=3，DLQ line-inbox-dlq）。
  async queue(batch: QueueMessageBatch<ParsedLineEvent>, env: LineEnv, _ctx: ExecutionContext): Promise<void> {
    await handleQueue(batch, env);
  },
};
