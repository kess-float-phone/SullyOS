// worker/line/src/index.ts
// sullyos-line Worker 入口：LINE webhook 收件＋伺服器端生成。
//
// 路由（全部在這台 Worker 內）：
//   POST /line-webhook  LINE webhook 收件（唯一公開入口，x-line-signature 驗簽）
//   POST /line-snapshot 瀏覽器上傳角色卡／世界書／對話快照（Bearer LINE_WORKER_TOKEN）
//   GET  /line-sync     瀏覽器拉回 LINE 對話，寫進 IndexedDB（同上）
//   GET  /line-status   設定頁顯示：佇列待處理數、快照新舊、最近錯誤（同上）
//   POST /line-admin    緊急停用開關、重設擁有者、白名單編輯（同上）
//   /threads-*          Threads 官方 API（見 worker/line/src/threads.ts）：
//                       狀態、OAuth 授權、拉取她的貼文、同步回瀏覽器、手動發文、刷新 token。
//                       非 Threads 路徑時 handleThreadsRequest 回 null，交給 LINE 路由。
//   cron 每 5 分鐘：重試＋回收 processing 超 10 分鐘的任務；
//   同一跳也跑 Threads（拉取節流 30 分鐘、token 效期檢查），見 runThreadsCron。
//
// 關鍵契約（計畫 §1.4）：
// - 驗簽用收到的原始 body（request.text()），驗完才 JSON.parse。
// - 收到先 INSERT OR IGNORE 寫 line_inbox、立刻回 200，生成走 ctx.waitUntil。
// - 同一使用者多則訊息按 event_timestamp_ms 順序處理，一次一則。
// - Reply 只在事件 45 秒內用；逾時或 Reply 失敗改 Push（只 Push 一次，
//   以 line_inbox.id 作冪等鍵記 line_sent_log）。
// - 模型失敗不回罐頭訊息；驗簽失敗 401 不寫佇列；D1 寫不進去 503（LINE 會重發）。

import {
  buildPushPayload,
  buildReplyPayload,
  isLineSenderAllowed,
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
  markOutboxSynced,
  putSnapshot,
  reclaimStaleProcessing,
  setBotConfigFields,
  tryLockOwner,
  type InboxRow,
} from './db';
import type { ExecutionContext, LineEnv, LineSnapshot, ScheduledEvent } from './types';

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

// ─── 生成管線 ───

export interface ProcessDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
  retryDelays?: number[];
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
    return { ok: false, note: '尚無快照（瀏覽器未上傳 /line-snapshot）' };
  }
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
    const result = await callJuziChat(env, body, fetchFn, { retryDelays: deps.retryDelays });
    replyText = result.text;
  } catch (error) {
    const message = error instanceof LlmError
      ? `模型呼叫失敗（${error.kind}）：${error.message}`
      : `模型呼叫失敗：${(error as Error)?.message || error}`;
    return { ok: false, note: message.slice(0, 500) };
  }

  const sent = await sendReply(env, inbox, replyText, fetchFn);
  if (!sent.sent) {
    return { ok: false, note: `發送失敗：${sent.detail}`.slice(0, 500) };
  }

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
  return { ok: true, note: `已回覆（${sent.kind}）：${replyText.slice(0, 80)}` };
};

/** 領取並處理下一則 pending；回傳是否還有待處理（cron 迴圈用）。 */
export const processNextPending = async (env: LineEnv, deps: ProcessDeps = {}): Promise<boolean> => {
  const now = deps.now ?? Date.now;
  // 緊急停用時不領取：待辦留著，等重新啟用再處理（不消耗重試次數）。
  const config = await getBotConfig(env.DB);
  if (!config.enabled) return false;
  const inbox = await claimNextPending(env.DB, now());
  if (!inbox) return false;
  try {
    const result = await processInboxRow(env, inbox, deps);
    if (result.ok) {
      await markInbox(env.DB, inbox.id, 'done', result.note, now());
    } else if (inbox.reply_attempts + 1 >= MAX_REPLY_ATTEMPTS) {
      await markInbox(env.DB, inbox.id, 'failed', result.note, now(), true);
    } else {
      await markInbox(env.DB, inbox.id, 'pending', result.note, now(), true);
    }
  } catch (error) {
    const note = `處理例外：${(error as Error)?.message || error}`.slice(0, 500);
    if (inbox.reply_attempts + 1 >= MAX_REPLY_ATTEMPTS) {
      await markInbox(env.DB, inbox.id, 'failed', note, now(), true);
    } else {
      await markInbox(env.DB, inbox.id, 'pending', note, now(), true);
    }
  }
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
  // LINE 的 webhook 逾時很嚴（冷啟動跑 DDL 會超時，Verify 失敗、訊息也進不來）：
  // 先回 200，建表＋收件＋生成全放背景做。
  ctx.waitUntil((async () => {
    try {
      await ensureSchema(env.DB);
      const config = await getBotConfig(env.DB);
      const nowMs = Date.now();
      for (const event of events) {
        const allowed = isLineSenderAllowed(event.userId, {
          ownerUserId: config.owner_user_id,
          whitelist: config.whitelist,
        }, env.LINE_OWNER_USER_ID);
        if (!allowed) {
          await insertInboxIgnore(env.DB, toInboxRow(event, 'ignored', nowMs));
          continue;
        }
        if (!config.enabled) {
          // 緊急停用：仍收件，但不處理。
          await insertInboxIgnore(env.DB, toInboxRow(event, 'pending', nowMs));
          continue;
        }
        if (shouldAutoLockOwner({
          ownerUserId: config.owner_user_id,
          whitelist: config.whitelist,
        }, env.LINE_OWNER_USER_ID)) {
          await tryLockOwner(env.DB, event.userId, nowMs);
        }
        const inserted = await insertInboxIgnore(env.DB, toInboxRow(event, 'pending', nowMs));
        if (inserted && event.kind !== 'ignore') {
          await processNextPending(env);
        }
      }
    } catch (error) {
      console.error('[sullyos-line] webhook 背景收件失敗:', error);
    }
  })());
  return json({ ok: true, received: events.length });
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
  const rows = await listUnsyncedOutbox(env.DB, characterId, since, 100);
  await markOutboxSynced(env.DB, rows.map(r => r.id));
  return json({
    ok: true,
    messages: rows.map(r => ({
      role: r.role,
      content: r.content,
      source: r.source,
      lineEventId: r.line_event_id,
      lineUserId: r.line_user_id,
      createdAt: r.created_at,
    })),
  });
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
      // LINE webhook：先回 200，建表＋收件放背景（LINE 逾時很嚴，冷啟動跑 DDL 會超時）。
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
    // Threads 與 LINE 共用同一顆每 5 分鐘觸發；runThreadsCron 內部自己節流（拉取 30 分鐘、token 效期檢查）。
    ctx.waitUntil(runThreadsCron(env));
  },
};
