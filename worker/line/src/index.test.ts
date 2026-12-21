import { TAIWAN_TRADITIONAL_CHINESE_OUTPUT } from '../../../utils/modelOutputLanguage';
import { writeLineProvider } from './provider';
// worker/line/src/index.test.ts
// webhook＋queue 端到端（單元層級）：簽名、入隊、去重、白名單、生成、Reply/Push、寫回 outbox，
// 全部用 stub fetch（LINE API＋橘子汽水）、mock Queue 與 node:sqlite D1 adapter 跑，不碰真服務。
// 架構：webhook 只驗簽＋入隊（不碰 D1、不生成）；queue consumer 去重＋生成＋發送；
// cron 是 watchdog（本檔用 processNextPending 模擬）。
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker, {
  BURST_MAX_WAIT_MS,
  BURST_QUIET_MS,
  BURST_WINDOW_MS,
  collectBurst,
  reclaimAndRequeue,
  selectBurstChain,
} from './index';
import {
  claimInboxById, ensureSchema, getBotConfig, getInboxById, getStatusSummary, insertInboxIgnore, insertOutbox,
  putSnapshot, setBotConfigFields, setGeneratedReply,
} from './db';
import type { LineEnv, LineSnapshot, QueueMessageBatch } from './types';
import { protocolFor } from './lineImportScope';
import type { D1Database, ExecutionContext } from './types';
import type { InboxRow, SqlExecutor } from './db';
import type { ParsedLineEvent } from './line-protocol';

// node:sqlite 動態取（同 db.test.ts：vite 靜態 import 解析不到此內建模組）。
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const makeAdapter = (): SqlExecutor => {
  const db = new DatabaseSync(':memory:');
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        bind(...params: unknown[]) {
          return {
            run: async () => {
              const info = stmt.run(...(params as never[]));
              return { success: true, meta: { changes: info.changes } };
            },
            all: async <T>() => ({ results: stmt.all(...(params as never[])) as T[] }),
            first: async <T>() => (stmt.get(...(params as never[])) as T | undefined) ?? null,
          };
        },
      };
    },
    exec: async (sql: string) => { db.exec(sql); },
  };
};

const SECRET = 'test-channel-secret';
const sign = (body: string): string =>
  createHmac('sha256', SECRET).update(body).digest('base64');

const testSnapshot = (): LineSnapshot => ({
  version: 1,
  characterId: 'char-1',
  snapshotVersion: 1,
  uploadedAt: Date.now(),
  char: {
    id: 'char-1', name: '夏以晝', systemPrompt: '你是夏以晝。',
    mountedWorldbooks: [],
  },
  user: { name: 'Kess' },
  recentMessages: [],
  dialogueApi: { model: '[薄荷奶绿] gemini-3.1-pro-preview', temperature: 0.9, maxTokens: 4000 },
});

interface StubCall { url: string; body: string }
const makeEnv = (opts: {
  juziOk?: boolean; juziStatus?: number; readStatus?: number; juziText?: string;
  /** 群組顯示名稱對照（userId → displayName）；沒寫的用 `顯示名-${userId}`。 */
  profiles?: Record<string, string>;
  /** LINE 媒體下載 stub（messageId → bytes；沒寫的回 404）：圖片／影片預覽共用同一份。 */
  lineContent?: Record<string, { bytes: ArrayBuffer; contentType: string }>;
  /** 額外 fetch 路由（測試用）：連結直讀等外部抓取的 stub；比對不到才回 404。 */
  fetchRoutes?: Array<{ match: (url: string) => boolean; response: () => Response }>;
  /** 合併等待（毫秒；預設安靜期 100、上限 2000，測試不用真的等 30 秒）。
   *  傳 null 表示不設環境變數，走正式預設（30 秒規則的單元測試用）。 */
  burstQuietMs?: number | null; burstMaxWaitMs?: number | null;
} = {}): {
  env: LineEnv; calls: StubCall[]; queued: Array<{ body: unknown }>; waitUntils: Array<Promise<unknown>>;
} => {
  const calls: StubCall[] = [];
  const queued: Array<{ body: unknown }> = [];
  const waitUntils: Array<Promise<unknown>> = [];
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr = String(url);
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({ url: urlStr, body });
    if (urlStr.includes('juziqishui.org')) {
      if (typeof opts.juziStatus === 'number') {
        return new Response(opts.juziStatus === 404 ? '{"error":{"message":"Invalid URL (POST /v1beta/chat/completions)","type":"invalid_request_error"}}' : 'err', { status: opts.juziStatus });
      }
      if (opts.juziOk === false) return new Response('bad key', { status: 401 });
      return Response.json({ choices: [{ message: { content: opts.juziText ?? '嗨，在呢。' } }] });
    }
    if (urlStr.includes('/v2/bot/chat/markAsRead')) {
      // 新版已讀端點：成功 200＋空 JSON；readStatus 可模擬失敗（例如 400 token 無效）。
      if (typeof opts.readStatus === 'number') {
        return new Response('{"error":{"message":"invalid markAsReadToken"}}', { status: opts.readStatus });
      }
      return Response.json({});
    }
    if (urlStr.includes('/v2/bot/message/') && (urlStr.endsWith('/content') || urlStr.endsWith('/content/preview'))) {
      // LINE 媒體下載／預覽：lineContent 有登記才回 bytes，否則 404（下載失敗路徑）。
      const id = decodeURIComponent(urlStr.split('/v2/bot/message/')[1].split('/')[0]);
      const entry = opts.lineContent?.[id];
      if (!entry) return new Response('{"message":"not found"}', { status: 404 });
      return new Response(entry.bytes as unknown as BodyInit, {
        status: 200,
        headers: { 'Content-Type': entry.contentType, 'Content-Length': String(entry.bytes.byteLength) },
      });
    }
    if (urlStr.includes('/v2/bot/group/') || urlStr.includes('/v2/bot/room/') || urlStr.includes('/v2/bot/profile/')) {
      // 群組 speaker 顯示名稱：取 URL 最後一段當 userId。
      const userId = decodeURIComponent(urlStr.split('/').filter(Boolean).pop() || '');
      const displayName = opts.profiles?.[userId] ?? `顯示名-${userId}`;
      return Response.json({ displayName, userId });
    }
    if (urlStr.includes('/v2/bot/message/reply') || urlStr.includes('/v2/bot/message/push')) {
      return Response.json({});
    }
    for (const route of opts.fetchRoutes ?? []) {
      if (route.match(urlStr)) return route.response();
    }
    return new Response('not found', { status: 404 });
  };
  // 測試裡把全域 fetch 換成 stub（index.ts 預設用全域 fetch）。
  (globalThis as { fetch: typeof fetch }).fetch = fetchFn as typeof fetch;
  const env = {
    DB: makeAdapter() as unknown as D1Database,
    // 測試只先建一部分的表，其餘交給 Worker 補：等同擁有者開啟升級。受保護模式見 schemaGuard.test.ts。
    LINE_SCHEMA_CHANGES: 'allow',
    LINE_CHANNEL_SECRET: SECRET,
    LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
    LINE_WORKER_TOKEN: 'worker-token',
    LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org',
    LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901'),
    // 合併等待預設縮短（正式預設是 30 秒規則；傳 null 時不設，走正式預設）。
    ...(opts.burstQuietMs !== null ? { LINE_BURST_QUIET_MS: String(opts.burstQuietMs ?? 100) } : {}),
    ...(opts.burstMaxWaitMs !== null ? { LINE_BURST_MAX_WAIT_MS: String(opts.burstMaxWaitMs ?? 2000) } : {}),
    // mock Queue：只記錄入隊的訊息，deliverQueue 再餵給 worker.queue。
    LINE_QUEUE: {
      send: async (message: unknown) => { queued.push({ body: message }); },
      sendBatch: async (messages: Array<{ body: unknown }>) => { queued.push(...messages); },
    },
  } as LineEnv;
  return { env, calls, queued, waitUntils };
};

const ctx = (waitUntils: Array<Promise<unknown>>): ExecutionContext => ({
  waitUntil: (p: Promise<unknown>) => { waitUntils.push(p); },
  passThroughOnException: () => {},
});

const webhookRequest = (body: string, signature?: string): Request =>
  new Request('https://sullyos-line.test/line-webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(signature ? { 'x-line-signature': signature } : {}),
    },
    body,
  });

const webhookEvent = (overrides: Record<string, unknown> = {}): string => JSON.stringify({
  destination: 'Uxxx',
  events: [{
    type: 'message',
    mode: 'active',
    timestamp: Date.now(),
    source: { type: 'user', userId: 'U111' },
    replyToken: 'rt-1',
    webhookEventId: 'ev-1',
    message: { id: 'm1', type: 'text', text: '在嗎', markAsReadToken: 'read-token-1' },
    ...overrides,
  }],
});

/** 同時間連發多則：一次 webhook 帶多個 message 事件（LINE 會把靠很近的訊息併在同一個 webhook 呼叫裡）。 */
const webhookBurst = (texts: string[], baseTs = Date.now()): string => JSON.stringify({
  destination: 'Uxxx',
  events: texts.map((text, i) => ({
    type: 'message',
    mode: 'active',
    timestamp: baseTs + i * 1000,
    source: { type: 'user', userId: 'U111' },
    replyToken: `rt-b${i + 1}`,
    webhookEventId: `ev-b${i + 1}`,
    message: { id: `m-b${i + 1}`, type: 'text', text, markAsReadToken: `read-token-b${i + 1}` },
  })),
});

/** 群組訊息：一次 webhook 帶多個 group message 事件（source.type='group'）。 */
const webhookGroup = (
  messages: Array<{ userId: string; text: string }>,
  groupId = 'C999',
  baseTs = Date.now(),
): string => JSON.stringify({
  destination: 'Uxxx',
  events: messages.map((m, i) => ({
    type: 'message',
    mode: 'active',
    timestamp: baseTs + i * 1000,
    source: { type: 'group', groupId, userId: m.userId },
    replyToken: `rt-g${i + 1}`,
    webhookEventId: `ev-g${i + 1}`,
    message: { id: `m-g${i + 1}`, type: 'text', text: m.text, markAsReadToken: `read-token-g${i + 1}` },
  })),
});

/** 把 ctx.waitUntil 排入的 promise 全部跑完（webhook 已讀主路徑用 waitUntil，不擋 200）。 */
const flushWaitUntils = async (waitUntils: Array<Promise<unknown>>): Promise<void> => {
  const pending = waitUntils.splice(0);
  await Promise.all(pending);
};

/** 把 mock queue 裡的訊息餵給 worker.queue，模擬 consumer 投遞；回傳 ack／retry 的下標。 */
const deliverQueue = async (env: LineEnv, queued: Array<{ body: unknown }>): Promise<{ acked: number[]; retried: number[] }> => {
  const acked: number[] = [];
  const retried: number[] = [];
  const messages = queued.map((q, i) => ({
    id: `qmsg-${i}`,
    timestamp: new Date(),
    body: q.body as ParsedLineEvent,
    ack: () => { acked.push(i); },
    retry: () => { retried.push(i); },
  }));
  const batch = {
    queue: 'line-inbox',
    messages,
    ackAll: () => {},
    retryAll: () => {},
  } as unknown as QueueMessageBatch<ParsedLineEvent>;
  await worker.queue(batch, env);
  queued.length = 0;
  return { acked, retried };
};

describe('sullyos-line webhook', () => {
  let env: LineEnv;
  let calls: StubCall[];
  let queued: Array<{ body: unknown }>;
  let waitUntils: Array<Promise<unknown>>;

  beforeEach(async () => {
    ({ env, calls, queued, waitUntils } = makeEnv());
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
  });

  it('簽名錯誤回 401，不入隊、不寫佇列', async () => {
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, 'bad-signature'), env, ctx(waitUntils));
    expect(res.status).toBe(401);
    expect(queued).toHaveLength(0);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(0);
  });

  it('(a) 已讀主路徑：擁有者訊息 webhook 回 200 後用新端點＋token 標示已讀，事件照常入隊', async () => {
    // 擁有者已鎖定：webhook 才能判定這是擁有者的訊息。
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { owner_user_id: 'U111' }, Date.now());
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(1);
    // 已讀走 waitUntil，不擋 200：flush 後才發出。
    await flushWaitUntils(waitUntils);
    const read = calls.find(c => c.url.includes('/v2/bot/chat/markAsRead'));
    expect(read).toBeDefined();
    expect(JSON.parse(read!.body)).toEqual({ markAsReadToken: 'read-token-1' });
    // 舊版企業版端點絕對不能再呼叫。
    expect(calls.some(c => c.url.includes('/v2/bot/message/markAsRead'))).toBe(false);
  });

  it('(b) 已讀主路徑：非擁有者訊息 webhook 不標示已讀', async () => {
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { owner_user_id: 'U111' }, Date.now());
    const body = webhookEvent({ source: { type: 'user', userId: 'U999' }, webhookEventId: 'ev-2', replyToken: 'rt-2' });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(1);
    await flushWaitUntils(waitUntils);
    expect(calls.filter(c => c.url.includes('/v2/bot/'))).toHaveLength(0);
  });

  it('(c) 已讀主路徑：markAsRead 回 400，webhook 照樣回 200、事件照常入隊', async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({ readStatus: 400 }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1', owner_user_id: 'U111' }, Date.now());
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(1);
    // waitUntil 裡的失敗被接住，不會讓 webhook 掛掉。
    await flushWaitUntils(waitUntils);
    expect(queued).toHaveLength(1);
  });

  it('(d) 已讀備援：webhook 當下尚未鎖定擁有者不讀，queue 認領後備援補讀', async () => {
    // 擁有者尚未鎖定：webhook 無法判定，跳過主路徑。
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    await flushWaitUntils(waitUntils);
    expect(calls.filter(c => c.url.includes('/v2/bot/chat/markAsRead'))).toHaveLength(0);
    // queue 認領（同時鎖定擁有者）後，備援補讀同一 token。
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    const read = calls.find(c => c.url.includes('/v2/bot/chat/markAsRead'));
    expect(read).toBeDefined();
    expect(JSON.parse(read!.body)).toEqual({ markAsReadToken: 'read-token-1' });
  });

  it('首則訊息：回 200、入隊＋寫列；queue 投遞後自動鎖定擁有者、生成 Reply、outbox 寫回兩則', async () => {
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    // webhook 入隊＋best-effort 寫列（合併同批用）：D1 已有一則 pending，但什麼都還沒生成。
    expect(queued).toHaveLength(1);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(1);
    // queue consumer 投遞：去重＋鎖定擁有者＋生成＋Reply＋寫回 outbox。
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(delivery.retried).toHaveLength(0);
    const summary = await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1');
    expect(summary.pending).toBe(0);
    expect(summary.failed).toBe(0);
    const reply = calls.find(c => c.url.includes('/v2/bot/message/reply'));
    expect(reply).toBeDefined();
    expect(JSON.parse(reply!.body).replyToken).toBe('rt-1');
    expect(JSON.parse(reply!.body).messages[0].text).toBe('嗨，在呢。');
    // outbox：她的訊息＋他的回覆。
    const sync = await worker.fetch(new Request('https://sullyos-line.test/line-sync?characterId=char-1&since=0', {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    const syncJson = await sync.json() as { messages: Array<{ outboxId: number; role: string; content: string; source: string }> };
    expect(syncJson.messages).toHaveLength(2);
    expect(syncJson.messages[0]).toMatchObject({ role: 'user', content: '在嗎', source: 'line' });
    expect(syncJson.messages[1]).toMatchObject({ role: 'assistant', content: '嗨，在呢。', source: 'line' });
    // A lost response or failed local commit is recoverable: GET does not acknowledge.
    const fetchAgain = () => worker.fetch(new Request('https://sullyos-line.test/line-sync?characterId=char-1&since=0', {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    expect(await (await fetchAgain()).json()).toEqual(syncJson);
    const ids = syncJson.messages.map(row => row.outboxId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every(id => Number.isSafeInteger(id) && id > 0)).toBe(true);
    const ack = (body: unknown, authorized = true) => worker.fetch(new Request('https://sullyos-line.test/line-sync/ack', {
      method: 'POST',
      headers: authorized ? { Authorization: 'Bearer worker-token' } : {},
      body: JSON.stringify(body),
    }), env, ctx(waitUntils));
    expect((await ack({ characterId: 'char-1', ids }, false)).status).toBe(401);
    expect((await ack({ characterId: 'char-2', ids })).status).toBe(403);
    for (const invalid of [[], [0], [-1], [1.5], ['1'], [Number.MAX_SAFE_INTEGER + 1], Array(101).fill(ids[0])]) {
      expect((await ack({ characterId: 'char-1', ids: invalid })).status).toBe(400);
    }
    expect(await (await fetchAgain()).json()).toEqual(syncJson);
    expect((await ack({ characterId: 'char-1', ids: [...ids, ...Array.from({ length: 98 }, (_, i) => i + 1000)] })).status).toBe(200);
    expect((await ack({ characterId: 'char-1', ids })).status).toBe(200);
    expect(((await (await fetchAgain()).json()) as { messages: unknown[] }).messages).toHaveLength(0);
  });

  it('cursor 同毫秒跨頁，未確認的首末頁可重播，舊 since 行為不變', async () => {
    const createdAt = 1765800000000;
    for (let i = 1; i <= 105; i++) {
      await insertOutbox(env.DB, { character_id: 'char-1', role: 'user', source: 'line',
        content: String(i), line_event_id: 'event-' + i, line_user_id: 'U111', created_at: createdAt });
    }
    const read = async (query = '') => {
      const res = await worker.fetch(new Request('https://sullyos-line.test/line-sync?characterId=char-1' + query,
        { headers: { Authorization: 'Bearer worker-token' } }), env, ctx(waitUntils));
      return { status: res.status, body: await res.json() as {
        nextCursor: string | null; error?: string; messages: { outboxId: number; content: string }[];
      } };
    };
    const first = await read();
    expect(first.status).toBe(200);
    expect(first.body.messages).toHaveLength(100);
    expect(first.body.nextCursor).toBe(createdAt + ':100');
    expect(await read()).toEqual(first);
    expect((await read('&since=' + createdAt)).body.messages).toHaveLength(0);
    const nextQuery = '&cursor=' + encodeURIComponent(first.body.nextCursor!) + '&since=' + (createdAt + 1);
    const next = await read(nextQuery);
    expect(next.body.messages.map(row => row.content)).toEqual(['101', '102', '103', '104', '105']);
    expect(new Set([...first.body.messages, ...next.body.messages].map(row => row.outboxId)).size).toBe(105);
    expect(next.body.nextCursor).toBeNull();
    expect(await read(nextQuery)).toEqual(next);
    for (const bad of ['', '1:', ':1', ' :1', '1e0:1', '1:2:3', '1:x', '-1:2', '1.5:2', '1:9007199254740992']) {
      const invalid = await read('&cursor=' + encodeURIComponent(bad));
      expect(invalid.status).toBe(400);
      expect(invalid.body.error).toBe('invalid cursor');
    }
    const confirm = (messages: { outboxId: number }[]) => worker.fetch(
      new Request('https://sullyos-line.test/line-sync/ack', {
        method: 'POST', headers: { Authorization: 'Bearer worker-token' },
        body: JSON.stringify({ characterId: 'char-1', ids: messages.map(row => row.outboxId) }),
      }), env, ctx(waitUntils));
    expect((await confirm(first.body.messages)).status).toBe(200);
    expect((await read()).body.messages).toEqual(next.body.messages);
    expect((await confirm(next.body.messages)).status).toBe(200);
    expect((await read()).body).toMatchObject({ messages: [], nextCursor: null });
  });

  it('L6 去重：LINE 重發同一事件，queue 兩次投遞只回一次', async () => {
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    const res2 = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res2.status).toBe(200);
    // webhook 不去重：兩次都入隊，去重在 consumer（insertInboxIgnore）。
    expect(queued).toHaveLength(2);
    await deliverQueue(env, queued);
    const replies = calls.filter(c => c.url.includes('/v2/bot/message/reply'));
    expect(replies).toHaveLength(1);
  });

  it('L12 非白名單：鎖定後其他人傳訊息，不回覆、留 ignored', async () => {
    const first = webhookEvent();
    await worker.fetch(webhookRequest(first, sign(first)), env, ctx(waitUntils));
    await deliverQueue(env, queued);
    calls.length = 0;
    const body = webhookEvent({ source: { type: 'user', userId: 'U999' }, webhookEventId: 'ev-2', replyToken: 'rt-2' });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    await deliverQueue(env, queued);
    expect(calls.filter(c => c.url.includes('/v2/bot/'))).toHaveLength(0);
  });

  it('follow 事件：記錄但不主動發訊息', async () => {
    const body = JSON.stringify({
      destination: 'Uxxx',
      events: [{
        type: 'follow', mode: 'active', timestamp: Date.now(),
        source: { type: 'user', userId: 'U111' }, replyToken: 'rt-follow', webhookEventId: 'ev-follow',
      }],
    });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('/v2/bot/'))).toHaveLength(0);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).failed).toBe(0);
  });

  it('模型授權失敗：不回罐頭訊息，queue retry、佇列留 pending 待 cron 重試（401 不重試、不燒額度）', async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({ juziOk: false }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(0);
    expect(delivery.retried).toHaveLength(1);
    // 模型失敗也不回罐頭訊息：唯一 LINE API 呼叫是備援的 markAsRead（已讀），沒有 reply／push。
    const readCalls = calls.filter(c => c.url.includes('/v2/bot/chat/markAsRead'));
    expect(readCalls).toHaveLength(1);
    expect(JSON.parse(readCalls[0].body)).toEqual({ markAsReadToken: 'read-token-1' });
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply') || c.url.includes('/v2/bot/message/push'))).toHaveLength(0);
    const summary = await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1');
    expect(summary.pending).toBe(1);
  });

  it('快照／狀態／停用開關：未授權 401；停用後收件不處理', async () => {
    const noAuth = await worker.fetch(new Request('https://sullyos-line.test/line-status', {
      headers: { Authorization: 'Bearer wrong' },
    }), env, ctx(waitUntils));
    expect(noAuth.status).toBe(401);

    const status = await worker.fetch(new Request('https://sullyos-line.test/line-status', {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    expect(status.status).toBe(200);
    const statusJson = await status.json() as { enabled: boolean; characterId: string };
    expect(statusJson.enabled).toBe(true);
    expect(statusJson.characterId).toBe('char-1');

    const admin = await worker.fetch(new Request('https://sullyos-line.test/line-admin', {
      method: 'POST',
      headers: { Authorization: 'Bearer worker-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    }), env, ctx(waitUntils));
    expect(admin.status).toBe(200);
    calls.length = 0;
    const body = webhookEvent({ webhookEventId: 'ev-disabled', replyToken: 'rt-d' });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('/v2/bot/'))).toHaveLength(0);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(1);
  });
});

describe('sullyos-line queue consumer', () => {
  let env: LineEnv;
  let calls: StubCall[];
  let queued: Array<{ body: unknown }>;
  let waitUntils: Array<Promise<unknown>>;

  beforeEach(async () => {
    ({ env, calls, queued, waitUntils } = makeEnv());
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
  });

  it('queue：event 已逾時（>45 秒）走 Push，不用 Reply', async () => {
    // 事件是一分鐘前發的：reply token 已過期，queue／cron 處理時必須走 Push。
    const body = webhookEvent({ timestamp: Date.now() - 60_000 });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply'))).toHaveLength(0);
    const push = calls.find(c => c.url.includes('/v2/bot/message/push'));
    expect(push).toBeDefined();
    expect(JSON.parse(push!.body).to).toBe('U111');
    expect(JSON.parse(push!.body).messages[0].text).toBe('嗨，在呢。');
  });

  it('queue：LLM 404（端點錯誤）→ 錯誤記錄、retry 被呼叫、列留 pending', async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({ juziStatus: 404 }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(0);
    expect(delivery.retried).toHaveLength(1);
    // 模型失敗不回覆：唯一 LINE API 呼叫是備援的 markAsRead（已讀），沒有 reply／push。
    const readCalls = calls.filter(c => c.url.includes('/v2/bot/chat/markAsRead'));
    expect(readCalls).toHaveLength(1);
    expect(JSON.parse(readCalls[0].body)).toEqual({ markAsReadToken: 'read-token-1' });
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply') || c.url.includes('/v2/bot/message/push'))).toHaveLength(0);
    const summary = await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1');
    expect(summary.pending).toBe(1);
    expect(summary.failed).toBe(0);
  });

  it('queue：LINE_QUEUE 未綁定時 webhook 回 503（不丟訊息，等建好 queue 再收）', async () => {
    const envNoQueue = { ...env };
    delete (envNoQueue as Partial<LineEnv>).LINE_QUEUE;
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, sign(body)), envNoQueue as LineEnv, ctx(waitUntils));
    expect(res.status).toBe(503);
  });

  it('架構：cron 只回收＋重新入隊、不生成；queue 接手後完成回覆', async () => {
    const db = env.DB as unknown as SqlExecutor;
    // 造一則卡住的 processing：認領後死掉（租約到期），模擬免費方案 CPU 被砍。
    const rawEvent = JSON.parse(webhookEvent({ webhookEventId: 'ev-stuck', replyToken: 'rt-stuck' })).events[0];
    const nowMs = Date.now();
    await insertInboxIgnore(db, {
      id: 'ev-stuck', user_id: 'U111', reply_token: 'rt-stuck', event_type: 'message',
      message_type: 'text', message_text: '在嗎', media_id: null, share_url: null,
      event_timestamp_ms: nowMs, status: 'pending', payload: JSON.stringify(rawEvent),
      reply_attempts: 0, result_note: null, mark_as_read_token: 'read-token-1',
      read_at: null, read_attempts: 0, read_error: null, claim_id: null,
      claim_expires_at: null, generated_reply: null, stage: 'pending',
      push_retry_key: 'push-ev-stuck', burst_id: null, created_at: nowMs, updated_at: nowMs,
    } as InboxRow);
    await claimInboxById(db, 'ev-stuck', nowMs, 'claim-dead');
    await db.prepare(
      `UPDATE line_inbox SET claim_expires_at = ?, updated_at = ? WHERE id = 'ev-stuck'`,
    ).bind(nowMs - 11 * 60 * 1000, nowMs - 11 * 60 * 1000).run();
    expect((await getInboxById(db, 'ev-stuck'))?.status).toBe('processing');

    // cron 一跳：不生成（沒有任何 LLM／Reply／Push 呼叫），只回收＋重新入隊。
    calls.length = 0;
    const cronCtx = ctx(waitUntils);
    await worker.scheduled({ scheduledTime: Date.now(), cron: '*/1 * * * *' } as never, env, cronCtx);
    await flushWaitUntils(waitUntils);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(0);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply') || c.url.includes('/v2/bot/message/push'))).toHaveLength(0);
    expect((await getInboxById(db, 'ev-stuck'))?.status).toBe('pending');
    expect(queued).toHaveLength(1);
    expect((queued[0].body as ParsedLineEvent).id).toBe('ev-stuck');

    // queue consumer 接手重新入隊的事件：生成＋回覆，完成。
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(1);
    const reply = calls.find(c => c.url.includes('/v2/bot/message/reply'));
    expect(reply).toBeDefined();
    expect((await getStatusSummary(db, 'char-1')).pending).toBe(0);
    expect((await getStatusSummary(db, 'char-1')).failed).toBe(0);
  });

  it('架構：reclaimAndRequeue 匯出函式——只回收＋重新入隊，不碰 pending', async () => {
    const db = env.DB as unknown as SqlExecutor;
    const result = await reclaimAndRequeue(env);
    expect(result).toEqual({ failed: 0, requeued: 0, enqueued: 0 });
    expect(queued).toHaveLength(0);
  });

  it('氣泡分開：模型回兩段，Reply payload 有兩則訊息（兩個氣泡）', async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({ juziText: '在呢，收到信號了。\n\n看樣子測試順利通過了？' }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    const reply = calls.find(c => c.url.includes('/v2/bot/message/reply'));
    expect(reply).toBeDefined();
    const messages = JSON.parse(reply!.body).messages as Array<{ type: string; text: string }>;
    expect(messages).toEqual([
      { type: 'text', text: '在呢，收到信號了。' },
      { type: 'text', text: '看樣子測試順利通過了？' },
    ]);
  });

  it('恢復路徑：認領者死在發送前（回覆已生成），下一個認領者直接發、不重叫模型', async () => {
    const db = env.DB as unknown as SqlExecutor;
    // 手動建一列（webhook 只入隊不寫 D1，這裡直接寫列，模擬已經入隊的事件）。
    const rawEvent = JSON.parse(webhookEvent()).events[0];
    const nowMs = Date.now();
    await insertInboxIgnore(db, {
      id: 'ev-1', user_id: 'U111', reply_token: 'rt-1', event_type: 'message',
      message_type: 'text', message_text: '在嗎', media_id: null, share_url: null,
      event_timestamp_ms: nowMs, status: 'pending', payload: JSON.stringify(rawEvent),
      reply_attempts: 0, result_note: null, mark_as_read_token: 'read-token-1',
      read_at: null, read_attempts: 0, read_error: null, claim_id: null,
      claim_expires_at: null, generated_reply: null, stage: 'pending',
      push_retry_key: 'push-ev-1', burst_id: null, created_at: nowMs, updated_at: nowMs,
    } as InboxRow);
    // 手動認領並寫入已生成的回覆，模擬「生成完、發送前死掉」。
    const claimed = await claimInboxById(db, 'ev-1', nowMs, 'claim-dead');
    expect(claimed?.status).toBe('processing');
    expect(await setGeneratedReply(db, 'ev-1', 'claim-dead', '第一段。\n\n第二段。', nowMs)).toBe(true);
    // 租約到期 → cron 回收＋重新入隊（不重叫模型）。
    await db.prepare(
      `UPDATE line_inbox SET claim_expires_at = ?, updated_at = ? WHERE id = 'ev-1'`,
    ).bind(nowMs - 11 * 60 * 1000, nowMs - 11 * 60 * 1000).run();
    const reclaimed = await reclaimAndRequeue(env);
    expect(reclaimed.requeued).toBe(1);
    expect(reclaimed.enqueued).toBe(1);
    expect((await getInboxById(db, 'ev-1'))?.stage).toBe('generated');
    // queue 接手：不叫模型，直接發已生成的回覆（兩段＝兩個氣泡）。
    calls.length = 0;
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(0);
    const reply = calls.find(c => c.url.includes('/v2/bot/message/reply'));
    expect(reply).toBeDefined();
    const messages = JSON.parse(reply!.body).messages as Array<{ type: string; text: string }>;
    expect(messages).toEqual([
      { type: 'text', text: '第一段。' },
      { type: 'text', text: '第二段。' },
    ]);
    expect((await getStatusSummary(db, 'char-1')).pending).toBe(0);
  });

  it('全域重試上限：同一事件重複投遞，耗盡後不再認領、直接 ack', async () => {
    const db = env.DB as unknown as SqlExecutor;
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    // 手動把嘗試數寫滿（模擬已重試耗盡），再投遞一次。
    const first = await deliverQueue(env, queued);
    expect(first.acked).toHaveLength(1);
    // 把列改回 pending 但嘗試已滿，再投遞同一事件。
    await db.prepare(
      `UPDATE line_inbox SET status = 'pending', reply_attempts = 3, claim_id = NULL, claim_expires_at = NULL WHERE id = 'ev-1'`,
    ).bind().run();
    calls.length = 0;
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    const second = await deliverQueue(env, queued);
    expect(second.acked).toHaveLength(1);
    expect(second.retried).toHaveLength(0);
    // 耗盡後不認領、不叫模型。
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(0);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply') || c.url.includes('/v2/bot/message/push'))).toHaveLength(0);
  });

  it('連續訊息統一回覆：同時間連發 3 則，只叫一次模型、只發一次回覆、三列都 done', async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({ juziText: '三句都收到了，一次回你。\n\n先說第一句的答案。' }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
    const db = env.DB as unknown as SqlExecutor;
    const body = webhookBurst(['第一句', '第二句', '第三句']);
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(3);
    // webhook 已把三列寫進 D1（合併同批用），還沒生成。
    expect((await getStatusSummary(db, 'char-1')).pending).toBe(3);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(3);
    expect(delivery.retried).toHaveLength(0);
    // 只叫一次模型，且 prompt 裡三句都在（同一輪的三則使用者訊息），
    // 系統訊息裡有統一回覆的教法。
    const juzi = calls.filter(c => c.url.includes('juziqishui.org'));
    expect(juzi).toHaveLength(1);
    const llmBody = JSON.parse(juzi[0].body) as { messages: Array<{ role: string; content: unknown }> };
    expect(llmBody.messages.filter(m => m.role === 'user').map(m => String(m.content))).toEqual(['第一句', '第二句', '第三句']);
    expect(String(llmBody.messages[0].content)).toContain('一次連發了好幾則訊息');
    expect(String(llmBody.messages[0].content).split(TAIWAN_TRADITIONAL_CHINESE_OUTPUT)).toHaveLength(2);
    // 只發一次回覆（用最新一則的 reply token），兩段＝兩個氣泡。
    const replies = calls.filter(c => c.url.includes('/v2/bot/message/reply'));
    expect(replies).toHaveLength(1);
    expect(JSON.parse(replies[0].body).replyToken).toBe('rt-b3');
    const messages = JSON.parse(replies[0].body).messages as Array<{ type: string; text: string }>;
    expect(messages).toEqual([
      { type: 'text', text: '三句都收到了，一次回你。' },
      { type: 'text', text: '先說第一句的答案。' },
    ]);
    // 三列都 done，沒有 pending／failed。
    const summary = await getStatusSummary(db, 'char-1');
    expect(summary.pending).toBe(0);
    expect(summary.failed).toBe(0);
    // outbox：三則她的訊息＋一則他的統一回覆（不是三則回覆）。
    const sync = await worker.fetch(new Request('https://sullyos-line.test/line-sync?characterId=char-1&since=0', {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    const syncJson = await sync.json() as { messages: Array<{ role: string; content: string }> };
    expect(syncJson.messages).toHaveLength(4);
    expect(syncJson.messages.map(m => [m.role, m.content])).toEqual([
      ['user', '第一句'], ['user', '第二句'], ['user', '第三句'],
      ['assistant', '三句都收到了，一次回你。\n\n先說第一句的答案。'],
    ]);
  }, 15000);

  it('相隔超過窗口的訊息不合併：各回各的（兩次模型、兩次發送）', async () => {
    const db = env.DB as unknown as SqlExecutor;
    const nowMs = Date.now();
    const body1 = webhookEvent({ timestamp: nowMs });
    await worker.fetch(webhookRequest(body1, sign(body1)), env, ctx(waitUntils));
    const first = await deliverQueue(env, queued);
    expect(first.acked).toHaveLength(1);
    // 第二則晚 61 秒才來（超過 30 秒窗口），不合併。
    const body2 = webhookEvent({
      timestamp: nowMs + 61_000, webhookEventId: 'ev-2', replyToken: 'rt-2',
      message: { id: 'm2', type: 'text', text: '第二則', markAsReadToken: 'read-token-2' },
    });
    await worker.fetch(webhookRequest(body2, sign(body2)), env, ctx(waitUntils));
    const second = await deliverQueue(env, queued);
    expect(second.acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(2);
    // 兩次發送（第二則的事件時間在未來，reply token 視為逾時、改走 Push，也算一次）。
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply') || c.url.includes('/v2/bot/message/push'))).toHaveLength(2);
    expect((await getStatusSummary(db, 'char-1')).pending).toBe(0);
  }, 15000);

  it('恢復路徑（同批）：認領者死在發送前（回覆已生成），下一輪直接發、不重叫模型、三列都 done', async () => {
    const db = env.DB as unknown as SqlExecutor;
    // 手動建同批三列：burst_id 都是 ev-b1，首列已有生成的回覆，全部 processing 且租約到期。
    const baseTs = Date.now() - 30_000;
    const rawEvents = JSON.parse(webhookBurst(['第一句', '第二句', '第三句'], baseTs)).events as Array<Record<string, unknown>>;
    for (let i = 0; i < 3; i++) {
      const id = `ev-b${i + 1}`;
      await insertInboxIgnore(db, {
        id, user_id: 'U111', reply_token: `rt-b${i + 1}`, event_type: 'message',
        message_type: 'text', message_text: ['第一句', '第二句', '第三句'][i],
        media_id: null, share_url: null,
        event_timestamp_ms: baseTs + i * 1000, status: 'processing', payload: JSON.stringify(rawEvents[i]),
        reply_attempts: 0, result_note: null, mark_as_read_token: `read-token-b${i + 1}`,
        read_at: null, read_attempts: 0, read_error: null, claim_id: 'claim-dead',
        claim_expires_at: baseTs - 11 * 60 * 1000,
        generated_reply: i === 0 ? '第一段。\n\n第二段。' : null,
        stage: i === 0 ? 'generated' : 'processing',
        push_retry_key: `push-${id}`, burst_id: 'ev-b1', created_at: baseTs, updated_at: baseTs,
      } as InboxRow);
    }
    // cron 回收＋重新入隊（不重叫模型）。
    const reclaimed = await reclaimAndRequeue(env);
    expect(reclaimed.requeued).toBe(3);
    expect(reclaimed.enqueued).toBe(3);
    expect((await getInboxById(db, 'ev-b1'))?.stage).toBe('generated');
    // queue 接手：不叫模型，直接發已生成的回覆（兩段＝兩個氣泡），三列都 done。
    calls.length = 0;
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(3);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(0);
    const replies = calls.filter(c => c.url.includes('/v2/bot/message/reply'));
    expect(replies).toHaveLength(1);
    const messages = JSON.parse(replies[0].body).messages as Array<{ type: string; text: string }>;
    expect(messages).toEqual([
      { type: 'text', text: '第一段。' },
      { type: 'text', text: '第二段。' },
    ]);
    const summary = await getStatusSummary(db, 'char-1');
    expect(summary.pending).toBe(0);
    expect(summary.failed).toBe(0);
  }, 15000);
});

describe('30 秒分組規則（collectBurst 假時鐘單元測試）', () => {
  let env: LineEnv;
  let calls: StubCall[];
  let queued: Array<{ body: unknown }>;
  let waitUntils: Array<Promise<unknown>>;

  beforeEach(async () => {
    // 不設環境變數，走正式預設（安靜期 30 秒、上限 300 秒）。
    ({ env, calls, queued, waitUntils } = makeEnv({ burstQuietMs: null, burstMaxWaitMs: null }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
  });

  const makeFakeClock = (startMs: number) => {
    let t = startMs;
    return {
      now: () => t,
      sleep: async (ms: number) => { t += ms; },
      elapsed: () => t - startMs,
    };
  };

  const insertRow = async (id: string, ts: number, userId = 'U111', targetId?: string): Promise<void> => {
    const db = env.DB as unknown as SqlExecutor;
    await insertInboxIgnore(db, {
      id, user_id: userId, reply_token: `rt-${id}`, event_type: 'message',
      message_type: 'text', message_text: `訊息 ${id}`, media_id: null, share_url: null,
      event_timestamp_ms: ts, status: 'pending', payload: JSON.stringify({ source: { type: 'user', userId } }),
      reply_attempts: 0, result_note: null, mark_as_read_token: `read-${id}`,
      read_at: null, read_attempts: 0, read_error: null, claim_id: null,
      claim_expires_at: null, generated_reply: null, stage: 'pending',
      push_retry_key: `push-${id}`, burst_id: null, target_id: targetId ?? userId,
      sender_name: null, created_at: ts, updated_at: ts,
    } as InboxRow);
  };

  it('預設值就是 30 秒規則', () => {
    expect(BURST_QUIET_MS).toBe(30_000);
    expect(BURST_MAX_WAIT_MS).toBe(300_000);
    expect(BURST_WINDOW_MS).toBe(30_000);
  });

  it('間隔 30 秒內的訊息算同一批（29 秒、29 秒都併進來），等滿 30 秒安靜才收', async () => {
    const db = env.DB as unknown as SqlExecutor;
    const base = Date.now();
    await insertRow('ev-1', base);
    await insertRow('ev-2', base + 29_000);
    await insertRow('ev-3', base + 58_000);
    const primary = await claimInboxById(db, 'ev-1', base, 'claim-test');
    expect(primary).not.toBeNull();
    const clock = makeFakeClock(base);
    const rows = await collectBurst(env, primary!, { now: clock.now, sleep: clock.sleep });
    expect(rows.map(r => r.id)).toEqual(['ev-1', 'ev-2', 'ev-3']);
    // 安靜期等滿 30 秒才收（單則訊息也要等這麼久——30 秒規則的代價）。
    expect(clock.elapsed()).toBe(30_000);
  });

  it('間隔超過 30 秒分開：31 秒後那則不併進來，留在 pending 等自己的認領', async () => {
    const db = env.DB as unknown as SqlExecutor;
    const base = Date.now();
    await insertRow('ev-1', base);
    await insertRow('ev-2', base + 29_000);
    await insertRow('ev-3', base + 60_000);
    const primary = await claimInboxById(db, 'ev-1', base, 'claim-test');
    const clock = makeFakeClock(base);
    const rows = await collectBurst(env, primary!, { now: clock.now, sleep: clock.sleep });
    expect(rows.map(r => r.id)).toEqual(['ev-1', 'ev-2']);
    expect((await getInboxById(db, 'ev-3'))?.status).toBe('pending');
  });

  it('單則訊息：只回自己一則，但也要等滿 30 秒安靜', async () => {
    const db = env.DB as unknown as SqlExecutor;
    const base = Date.now();
    await insertRow('ev-1', base);
    const primary = await claimInboxById(db, 'ev-1', base, 'claim-test');
    const clock = makeFakeClock(base);
    const rows = await collectBurst(env, primary!, { now: clock.now, sleep: clock.sleep });
    expect(rows.map(r => r.id)).toEqual(['ev-1']);
    expect(clock.elapsed()).toBe(30_000);
  });

  it('selectBurstChain：每 25 秒補一句、連補 75 秒，整串都算同一批（間隔算相鄰，不算離第一則）', () => {
    const base = Date.now();
    const row = (id: string, ts: number): InboxRow => ({
      id, user_id: 'U111', reply_token: null, event_type: 'message', message_type: 'text',
      message_text: id, media_id: null, share_url: null, event_timestamp_ms: ts,
      status: 'pending', payload: '{}', reply_attempts: 0, result_note: null,
      mark_as_read_token: null, read_at: null, read_attempts: 0, read_error: null,
      claim_id: null, claim_expires_at: null, generated_reply: null, stage: 'pending',
      push_retry_key: null, burst_id: null, target_id: 'U111', sender_name: null,
      created_at: ts, updated_at: ts,
    });
    const primary = row('ev-1', base);
    const candidates = [row('ev-2', base + 25_000), row('ev-3', base + 50_000), row('ev-4', base + 75_000)];
    expect(selectBurstChain(candidates, primary, 30_000).map(r => r.id))
      .toEqual(['ev-1', 'ev-2', 'ev-3', 'ev-4']);
    // 中間斷一次（25 秒 → 56 秒，間隔 31 秒），後面的都不算同一批。
    const broken = [row('ev-2', base + 25_000), row('ev-3', base + 56_000), row('ev-4', base + 70_000)];
    expect(selectBurstChain(broken, primary, 30_000).map(r => r.id)).toEqual(['ev-1', 'ev-2']);
  });
});

describe('sullyos-line 群組', () => {
  let env: LineEnv;
  let calls: StubCall[];
  let queued: Array<{ body: unknown }>;
  let waitUntils: Array<Promise<unknown>>;

  beforeEach(async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({ profiles: { U999: '阿明' } }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1', owner_user_id: 'U111' }, Date.now());
  });

  const llmBody = (): { messages: Array<{ role: string; content: unknown }> } => {
    const juzi = calls.filter(c => c.url.includes('juziqishui.org'));
    expect(juzi).toHaveLength(1);
    return JSON.parse(juzi[0].body) as { messages: Array<{ role: string; content: unknown }> };
  };

  it('沒點名不回：群組閒聊不入隊、不叫模型、不留 pending', async () => {
    const body = webhookGroup([{ userId: 'U999', text: '今天天氣真好' }]);
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(0);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(0);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(0);
  });

  it('用 LINE 的 @ 選了 bot（官方 mention isSelf），沒打名字也算叫他；@ 別人不算', async () => {
    const mentionOf = (isSelf: boolean, id: string) => JSON.stringify({
      destination: 'Uxxx',
      events: [{
        type: 'message', mode: 'active', timestamp: Date.now(),
        source: { type: 'group', groupId: 'C999', userId: 'U999' },
        replyToken: `rt-${id}`, webhookEventId: `ev-${id}`,
        message: { id: `m-${id}`, type: 'text', text: '@小助理 你覺得呢',
          mention: { mentionees: [{ index: 0, length: 4, type: 'user', userId: 'Ubot', isSelf }] } },
      }],
    });
    const other = mentionOf(false, 'other');
    await worker.fetch(webhookRequest(other, sign(other)), env, ctx(waitUntils));
    expect(queued).toHaveLength(0);
    const self = mentionOf(true, 'self');
    await worker.fetch(webhookRequest(self, sign(self)), env, ctx(waitUntils));
    expect(queued).toHaveLength(1);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply'))).toHaveLength(1);
  });

  it('朋友點名就回一次：prompt 帶說話者標籤（阿明），回覆只發一次', async () => {
    const body = webhookGroup([{ userId: 'U999', text: '以晝你看這個好不好笑' }]);
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(1);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    const messages = llmBody().messages;
    expect(String(messages[0].content)).toContain('LINE 群组');
    expect(messages.filter(m => m.role === 'user').map(m => String(m.content)))
      .toEqual(['阿明：以晝你看這個好不好笑']);
    const replies = calls.filter(c => c.url.includes('/v2/bot/message/reply'));
    expect(replies).toHaveLength(1);
    expect(JSON.parse(replies[0].body).replyToken).toBe('rt-g1');
    // outbox：朋友的話帶名字寫回，不會被算成她說的。
    const sync = await worker.fetch(new Request('https://sullyos-line.test/line-sync?characterId=char-1&since=0', {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    const syncJson = await sync.json() as { messages: Array<{ role: string; content: string }> };
    expect(syncJson.messages[0]).toMatchObject({ role: 'user', content: '阿明：以晝你看這個好不好笑' });
  });

  it('群組合併：她點名＋朋友點名，30 秒內算同一批、一次回覆、兩邊都標名字', async () => {
    const body = webhookGroup([
      { userId: 'U111', text: '以晝你在嗎' },
      { userId: 'U999', text: '以晝你也看看我這個' },
    ]);
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(2);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(2);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(1);
    expect(llmBody().messages.filter(m => m.role === 'user').map(m => String(m.content)))
      .toEqual(['Kess：以晝你在嗎', '阿明：以晝你也看看我這個']);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply'))).toHaveLength(1);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(0);
  });

  it('擁有者續聊：她點名後沒點名的下一句，同一批一起回（朋友沒點名的閒聊不算）', async () => {
    const body = webhookGroup([
      { userId: 'U111', text: '以晝你在嗎' },
      { userId: 'U111', text: '超好笑的吧' },
    ]);
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(queued).toHaveLength(2);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(2);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(1);
    expect(llmBody().messages.filter(m => m.role === 'user').map(m => String(m.content)))
      .toEqual(['Kess：以晝你在嗎', 'Kess：超好笑的吧']);
    // 朋友的閒聊：點名後沒點名的下一句不併進來、不回。
    ({ env, calls, queued, waitUntils } = makeEnv({ profiles: { U999: '阿明' } }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1', owner_user_id: 'U111' }, Date.now());
    const body2 = webhookGroup([
      { userId: 'U999', text: '以晝你看' },
      { userId: 'U999', text: '超好笑' },
    ]);
    await worker.fetch(webhookRequest(body2, sign(body2)), env, ctx(waitUntils));
    expect(queued).toHaveLength(1);
    await deliverQueue(env, queued);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(1);
    expect(llmBody().messages.filter(m => m.role === 'user').map(m => String(m.content)))
      .toEqual(['阿明：以晝你看']);
  });

  it('群組 Push 發到群組（不是發給傳訊者本人）：reply token 逾時改走 Push，to 是 groupId', async () => {
    const body = webhookGroup([{ userId: 'U999', text: '以晝在嗎' }], 'C999', Date.now() - 60_000);
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply'))).toHaveLength(0);
    const push = calls.find(c => c.url.includes('/v2/bot/message/push'));
    expect(push).toBeDefined();
    expect(JSON.parse(push!.body).to).toBe('C999');
  });

  it('朋友叫他不會被鎖成擁有者：群組點名後擁有者還是空，她私訊後才鎖她', async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({ profiles: { U999: '阿明' } }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
    const body = webhookGroup([{ userId: 'U999', text: '以晝你看這個' }]);
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect((await getBotConfig(env.DB as unknown as SqlExecutor)).owner_user_id).toBeNull();
    // 她私訊：鎖定她。
    const dm = webhookEvent();
    await worker.fetch(webhookRequest(dm, sign(dm)), env, ctx(waitUntils));
    await deliverQueue(env, queued);
    expect((await getBotConfig(env.DB as unknown as SqlExecutor)).owner_user_id).toBe('U111');
  });
});

describe('sullyos-line 簡短回覆', () => {
  let env: LineEnv;
  let calls: StubCall[];
  let queued: Array<{ body: unknown }>;
  let waitUntils: Array<Promise<unknown>>;

  // 模型寫了七顆長氣泡（約 176 字）：截圖裡那則的翻版（~170 字、七個氣泡）。
  const LONG_REPLY = [
    '第一句很長的回覆內容，寫了很多很多的話，完全停不下來。',
    '第二句也很長，繼續寫了很多很多的話，越寫越起勁。',
    '第三句還是很長，沒完沒了地寫下去，根本沒有要結束。',
    '第四句繼續寫，根本停不下來，越寫越多越寫越長。',
    '第五句還在寫，寫到這裡已經超過一百五十個字了。',
    '第六句依然很長，完全沒有要結束的意思，還在繼續。',
    '第七句終於要結束了，但還是寫了一大堆有的沒的。',
  ].join('\n');

  const syncOutbox = async (): Promise<Array<{ role: string; content: string }>> => {
    const sync = await worker.fetch(new Request('https://sullyos-line.test/line-sync?characterId=char-1&since=0', {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    return ((await sync.json()) as { messages: Array<{ role: string; content: string }> }).messages;
  };

  beforeEach(async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({ juziText: LONG_REPLY }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
  });

  it('長回覆截到 150 字內的完整句尾發出：不超過上限、不斷句、氣泡不超過 5 顆', async () => {
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    const outbox = await syncOutbox();
    const assistant = outbox.find(m => m.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant!.content.length).toBeLessThanOrEqual(150);
    expect(assistant!.content.endsWith('。')).toBe(true);
    // prompt 裡有教簡短（主因），硬上限是兜底。
    const juzi = calls.find(c => c.url.includes('juziqishui.org'));
    expect(String(JSON.parse(juzi!.body).messages[0].content)).toContain('回覆要像真人传讯息一样短');
    const reply = calls.find(c => c.url.includes('/v2/bot/message/reply'));
    const messages = JSON.parse(reply!.body).messages as Array<{ type: string; text: string }>;
    expect(messages.length).toBeLessThanOrEqual(5);
  });

  it('截圖案例：她三句短訊息（~15 字），模型寫七顆長氣泡 → 只回 150 字內的完整句子', async () => {
    const body = webhookBurst(['好啦好啦', '愛哥哥', '這樣以後就方便了']);
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(queued).toHaveLength(3);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(3);
    // 三句只叫一次模型、只發一次回覆（合併還在）。
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/reply'))).toHaveLength(1);
    const outbox = await syncOutbox();
    const assistant = outbox.find(m => m.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant!.content.length).toBeLessThanOrEqual(150);
    expect(assistant!.content.endsWith('。')).toBe(true);
    expect(assistant!.content.length).toBeLessThan(170);
  });
});

describe('媒體：圖片／影片／連結（2026-12-15 筆照片事件）', () => {
  let env: LineEnv;
  let calls: StubCall[];
  let queued: Array<{ body: unknown }>;
  let waitUntils: Array<Promise<unknown>>;

  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]).buffer;
  const XHS_HTML = `<html><body>${'x'.repeat(600)}`
    + `"title":"一支很好寫的筆","desc":"這支筆寫起來很滑順，筆尖很穩。","nickName":"文具控",`
    + `"likedCount":"123","commentCount":"4"</body></html>`;

  beforeEach(async () => {
    ({ env, calls, queued, waitUntils } = makeEnv({
      lineContent: {
        'm-img': { bytes: JPEG, contentType: 'image/jpeg' },
        'm-vid': { bytes: JPEG, contentType: 'image/jpeg' },
      },
      fetchRoutes: [{
        match: (url) => url.includes('xiaohongshu.com'),
        response: () => new Response(XHS_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }),
      }],
    }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
  });

  const llmUserMessages = (): Array<{ role: string; content: unknown }> => {
    const juzi = calls.filter(c => c.url.includes('juziqishui.org'));
    expect(juzi).toHaveLength(1);
    const body = JSON.parse(juzi[0].body) as { messages: Array<{ role: string; content: unknown }> };
    return body.messages.filter(m => m.role === 'user');
  };

  it('圖片事件：模型拿到 image_url part（走 api-data 下載），回覆照常發出', async () => {
    const body = webhookEvent({
      webhookEventId: 'ev-img', replyToken: 'rt-img',
      message: { id: 'm-img', type: 'image', contentProvider: { type: 'line' } },
    });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(1);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    // 下載走 api-data host；舊 host 的 content 端點絕對沒出現。
    expect(calls.some(c => c.url === 'https://api-data.line.me/v2/bot/message/m-img/content')).toBe(true);
    expect(calls.some(c => c.url === 'https://api.line.me/v2/bot/message/m-img/content')).toBe(false);
    // 模型收到的使用者訊息含 image_url part（base64 data URL）。
    const users = llmUserMessages();
    expect(users).toHaveLength(1);
    const parts = users[0].content as Array<{ type: string; image_url?: { url: string } }>;
    expect(Array.isArray(parts)).toBe(true);
    expect(parts.some(p => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/jpeg;base64,'))).toBe(true);
    // 回覆發出、列 done。
    expect(calls.some(c => c.url.includes('/v2/bot/message/reply') || c.url.includes('/v2/bot/message/push'))).toBe(true);
    const summary = await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1');
    expect(summary.pending).toBe(0);
    expect(summary.failed).toBe(0);
  });

  it('圖片下載失敗：模型拿到明說「下載失敗、看不到」的文字（不是空文字），照常回覆、不卡住', async () => {
    // m-missing 沒有登記 lineContent → 404，下載失敗。
    const body = webhookEvent({
      webhookEventId: 'ev-img-fail', replyToken: 'rt-img-fail',
      message: { id: 'm-missing', type: 'image', contentProvider: { type: 'line' } },
    });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    const users = llmUserMessages();
    expect(users).toHaveLength(1);
    // 關鍵：不是空文字、不是一句 bare 佔位描述——是明說看不到的文字。
    expect(typeof users[0].content).toBe('string');
    expect(users[0].content as string).toContain('下載失敗');
    expect(users[0].content as string).toContain('看不到');
    expect(users[0].content as string).toContain('不要憑空猜');
    expect(users[0].content as string).not.toBe('[對方發來一張圖片]');
    // 回覆照常發出、不進 failed（2026-12-15 那則就是在這裡編出「滿螢幕都是紅字」）。
    const summary = await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1');
    expect(summary.failed).toBe(0);
    expect(summary.pending).toBe(0);
  });

  it('影片事件：預覽圖當封面餵模型，不下載整段影片', async () => {
    const body = webhookEvent({
      webhookEventId: 'ev-vid', replyToken: 'rt-vid',
      message: { id: 'm-vid', type: 'video', duration: 5000, contentProvider: { type: 'line' } },
    });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    expect(calls.some(c => c.url === 'https://api-data.line.me/v2/bot/message/m-vid/content/preview')).toBe(true);
    expect(calls.some(c => c.url === 'https://api-data.line.me/v2/bot/message/m-vid/content')).toBe(false);
    const users = llmUserMessages();
    const parts = users[0].content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(parts.some(p => p.type === 'image_url')).toBe(true);
    expect(JSON.stringify(parts)).toContain('不要編造台詞');
  });

  it('文字裡的小紅書連結：直讀後餵給模型（標題＋正文＋作者）', async () => {
    const body = webhookEvent({
      message: { id: 'm1', type: 'text', text: '你看這個 https://www.xiaohongshu.com/explore/abc123', markAsReadToken: 'read-token-1' },
    });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    const delivery = await deliverQueue(env, queued);
    expect(delivery.acked).toHaveLength(1);
    const users = llmUserMessages();
    expect(users).toHaveLength(1);
    const text = JSON.stringify(users[0].content);
    expect(text).toContain('一支很好寫的筆');
    expect(text).toContain('寫起來很滑順');
    expect(text).toContain('文具控');
    expect(text).toContain('附帶連結已讀到');
  });
});

describe('LINE provider BYOK endpoint and routing', () => {
  it('snapshot rebinding clears the prior provider and strips legacy and nested credentials', async () => {
    const { env, waitUntils } = makeEnv();
    await ensureSchema(env.DB);
    await putSnapshot(env.DB, testSnapshot(), Date.now());
    await setBotConfigFields(env.DB, { character_id: 'char-1' }, Date.now());
    await writeLineProvider(env,'char-1',{baseUrl:'https://juziqishui.org/v1',apiKey:'redact-this',model:'mock-model'});
    const fixture = testSnapshot();
    const snapshot = {
      ...fixture,
      characterId: 'new-char',
      dialogueApi: { ...fixture.dialogueApi, apiKey: 'fake-legacy-snapshot-key' },
      char: {
        ...fixture.char,
        id: 'new-char',
        dialogueApi: { ...fixture.char.dialogueApi, apiKey: 'fake-legacy-character-key' },
        rogue: { api_key: 'must-not-persist', notes: 'retain-normal-field' },
      },
    };
    const req = new Request('https://line.example/line-snapshot',{method:'POST', headers:{
      Authorization:'Bearer worker-token','Content-Type':'application/json',
    },body:JSON.stringify(snapshot)});
    expect((await worker.fetch(req,env,ctx(waitUntils))).status).toBe(200);
    const { readLineProvider } = await import('./provider');
    expect(await readLineProvider(env,'char-1')).toBeNull();
    const storedSnapshot = await env.DB.prepare('SELECT snapshot_json FROM line_context_snapshots WHERE character_id=?')
      .bind('new-char').first<{snapshot_json:string}>();
    expect(storedSnapshot?.snapshot_json).not.toContain('fake-legacy-snapshot-key');
    expect(storedSnapshot?.snapshot_json).not.toContain('fake-legacy-character-key');
    expect(storedSnapshot?.snapshot_json).not.toContain('must-not-persist');
    expect(storedSnapshot?.snapshot_json).toContain('retain-normal-field');
    const stored = JSON.parse(storedSnapshot!.snapshot_json);
    expect(stored.dialogueApi).not.toHaveProperty('apiKey');
    expect(stored.char.dialogueApi).not.toHaveProperty('apiKey');
    expect(fixture.dialogueApi?.model).toBeTruthy();
    expect(stored.dialogueApi.model).toBe(fixture.dialogueApi?.model);
  });

  it('requires bearer and matching bound role; stores a sealed secret, replaces model and destination, revokes without legacy fallback', async () => {
    const { env, waitUntils } = makeEnv();
    await ensureSchema(env.DB);
    await putSnapshot(env.DB, testSnapshot(), Date.now());
    await setBotConfigFields(env.DB, { character_id: 'char-1' }, Date.now());
    env.LINE_PROVIDER_ALLOWED_ORIGINS = 'https://provider.example';
    const { callLineChat, buildDialogueRequestBody } = await import('./llm');
    const { readLineProvider } = await import('./provider');
    const makeRequest = (provider: unknown, characterId='char-1', token='worker-token') => new Request('https://line.example/line-provider', {
      method:'POST',headers:{Authorization:'Bearer '+token, 'Content-Type':'application/json'},
      body:JSON.stringify({characterId,provider}),
    });
    const provider = {baseUrl:'https://provider.example/custom/v1/', apiKey:'fixture-never-in-d1', model:'custom-model'};
    expect((await worker.fetch(makeRequest(provider,'char-1','wrong'),env,ctx(waitUntils))).status).toBe(401);
    expect((await worker.fetch(makeRequest(provider,'not-mine'),env,ctx(waitUntils))).status).toBe(409);
    // BYOK：許可清單已拿掉，任何公開 HTTPS 位址都可做 provider（清單內容不再影響結果）。
    expect((await worker.fetch(makeRequest({...provider,baseUrl:'https://provider.example.evil.example/v1'}),env,ctx(waitUntils))).status).toBe(200);
    env.LINE_PROVIDER_ALLOWED_ORIGINS = '';
    expect((await worker.fetch(makeRequest(provider),env,ctx(waitUntils))).status).toBe(200);
    // SSRF 形狀檢查仍在：非 https／localhost／內網 IP 照樣拒絕（400）。
    expect((await worker.fetch(makeRequest({...provider,baseUrl:'http://provider.example/v1'}),env,ctx(waitUntils))).status).toBe(400);
    expect((await worker.fetch(makeRequest({...provider,baseUrl:'https://localhost:8080/v1'}),env,ctx(waitUntils))).status).toBe(400);
    expect((await worker.fetch(makeRequest({...provider,baseUrl:'https://192.168.1.10/v1'}),env,ctx(waitUntils))).status).toBe(400);
    env.LINE_PROVIDER_ALLOWED_ORIGINS = 'https://provider.example';
    const write = await worker.fetch(makeRequest(provider),env,ctx(waitUntils));
    expect(await write.json()).toEqual({ok:true,configured:true});
    const stored = await env.DB.prepare('SELECT sealed FROM line_provider_sealed_v1 WHERE character_id = ?').bind('char-1').first<{sealed:string}>();
    expect(stored?.sealed).toMatch(/^v1\./);
    expect(stored?.sealed).not.toContain(provider.apiKey);
    expect(stored?.sealed).not.toContain(provider.baseUrl);
    expect(await readLineProvider(env,'char-1')).toEqual({...provider,baseUrl:'https://provider.example/custom/v1'});
    const statusRequest = () => new Request('https://line.example/line-status',{headers:{Authorization:'Bearer worker-token'}});
    const status = await worker.fetch(statusRequest(),env,ctx(waitUntils));
    const statusText = await status.text();
    expect(JSON.parse(statusText).providerStatus).toBe('configured');
    expect(statusText).not.toContain(provider.apiKey);
    const changeRole = (characterId: string) => worker.fetch(new Request('https://line.example/line-admin', {
      method:'POST', headers:{Authorization:'Bearer worker-token','Content-Type':'application/json'},
      body:JSON.stringify({characterId}),
    }),env,ctx(waitUntils));
    expect((await changeRole('different-role')).status).toBe(200);
    expect(await readLineProvider(env,'char-1')).toBeNull();
    expect((await changeRole('char-1')).status).toBe(200);
    expect(await readLineProvider(env,'char-1')).toBeNull();
    expect((await worker.fetch(makeRequest(provider),env,ctx(waitUntils))).status).toBe(200);
    let emitted=0;
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      emitted++;
      expect(String(url)).toBe('https://provider.example/custom/v1/chat/completions');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+provider.apiKey);
      expect(JSON.parse(String(init?.body)).model).toBe('custom-model');
      expect(init?.redirect).toBe('error');
      return Response.json({choices:[{message:{content:'fixture response'}}]});
    }) as typeof fetch;
    const body = (model:string) => buildDialogueRequestBody({model},false,[]);
    await callLineChat(env,'char-1',body,fake,{retryDelays:[]});
    await expect(callLineChat(env,'char-1',body,fake,{publicThreads:true})).rejects.toMatchObject({message:'threads_provider_not_authorized'});
    env.LINE_PROVIDER_ENCRYPTION_KEY = btoa('11111111111111111111111111111111');
    await expect(callLineChat(env,'char-1',body,fake,{retryDelays:[]})).rejects.toMatchObject({message:'line_provider_unavailable'});
    expect(await (await worker.fetch(makeRequest(null),env,ctx(waitUntils))).json()).toEqual({ok:true,configured:false});
    Object.assign(env,{JUZI_API_KEY:'legacy-must-be-ignored',JUZI_BASE_URL:'https://legacy.example/v1'});
    await expect(callLineChat(env,'char-1',body,fake,{retryDelays:[]})).rejects.toMatchObject({message:'line_provider_not_configured'});
    expect(emitted).toBe(1);
  });
});

describe('T-01-1：LINE 角色自主用原生功能（時光契約）', () => {
  const TAG = '[[ACTION:ADD_EVENT | 一起看海 | 2027-01-09]]';
  let env: LineEnv;
  let calls: StubCall[];
  let queued: Array<{ body: unknown }>;
  let waitUntils: Array<Promise<unknown>>;

  const setup = async (juziText: string) => {
    ({ env, calls, queued, waitUntils } = makeEnv({ juziText, profiles: { U999: '阿明' } }));
    const db = env.DB as unknown as SqlExecutor;
    await ensureSchema(db);
    await putSnapshot(db, testSnapshot(), Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(db, { character_id: 'char-1', owner_user_id: 'U111' }, Date.now());
  };
  const llmSystem = (): string => {
    const juzi = calls.filter(c => c.url.includes('juziqishui.org'));
    expect(juzi).toHaveLength(1);
    return String((JSON.parse(juzi[0].body) as { messages: Array<{ content: unknown }> }).messages[0].content);
  };
  const replyTexts = (): string[] => {
    const reply = calls.find(c => c.url.includes('/v2/bot/message/reply'));
    expect(reply).toBeDefined();
    return (JSON.parse(reply!.body).messages as Array<{ text: string }>).map(m => m.text);
  };
  const synced = async () => {
    // App 只讀有 scope 的回應（記憶協定）；舊的無 scope 回應 App 不收，也就不帶動作。
    env.LINE_MEMORY_GENERATION = 'gen-1';
    const res = await worker.fetch(new Request(`https://sullyos-line.test/line-sync?characterId=char-1&since=0&memory=${protocolFor(env)}`, {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    return (await res.json() as { messages: Array<{ role: string; nativeActions?: unknown }> }).messages;
  };
  const storedActions = async () => (await (env.DB as unknown as SqlExecutor)
    .prepare(`SELECT role, native_actions FROM line_sync_outbox ORDER BY id`).bind().all<{ role: string; native_actions: string | null }>()).results;

  it('她本人 1 對 1：提示教標籤；LINE 上不出現標籤；動作進 outbox，同步帶給 App', async () => {
    await setup(`好，那天我們去看海。\n${TAG}`);
    const body = webhookEvent({ message: { id: 'm1', type: 'text', text: '下個月九號一起去看海好不好', markAsReadToken: 'rt' } });
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect((await deliverQueue(env, queued)).acked).toHaveLength(1);
    expect(llmSystem()).toContain('[[ACTION:ADD_EVENT | 標題 | YYYY-MM-DD]]');
    expect(replyTexts()).toEqual(['好，那天我們去看海。']);
    const action = { type: 'add_event', title: '一起看海', date: '2027-01-09' };
    expect((await storedActions()).find(r => r.role === 'assistant')?.native_actions).toBe(JSON.stringify([action]));
    const assistant = (await synced()).find(m => m.role === 'assistant');
    expect(assistant?.nativeActions).toEqual([action]);
  });

  it('群組：不教標籤；模型硬寫了也只剝不留', async () => {
    await setup(`好喔。\n${TAG}`);
    const body = webhookGroup([{ userId: 'U111', text: '以晝下個月九號去看海' }]);
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect((await deliverQueue(env, queued)).acked).toHaveLength(1);
    expect(llmSystem()).not.toContain('ACTION:ADD_EVENT');
    expect(replyTexts()).toEqual(['好喔。']);
    expect((await storedActions()).every(r => r.native_actions === null)).toBe(true);
    expect((await synced()).some(m => 'nativeActions' in m)).toBe(false);
  });

  it('恢復路徑：持久化的回覆帶標籤，重發時剝掉、動作照樣寫進 outbox', async () => {
    await setup('不該被叫到');
    const db = env.DB as unknown as SqlExecutor;
    const rawEvent = JSON.parse(webhookEvent()).events[0];
    const nowMs = Date.now();
    await insertInboxIgnore(db, {
      id: 'ev-1', user_id: 'U111', reply_token: 'rt-1', event_type: 'message',
      message_type: 'text', message_text: '在嗎', media_id: null, share_url: null,
      event_timestamp_ms: nowMs, status: 'pending', payload: JSON.stringify(rawEvent),
      reply_attempts: 0, result_note: null, mark_as_read_token: 'read-token-1',
      read_at: null, read_attempts: 0, read_error: null, claim_id: null,
      claim_expires_at: null, generated_reply: null, stage: 'pending',
      push_retry_key: 'push-ev-1', burst_id: null, created_at: nowMs, updated_at: nowMs,
    } as InboxRow);
    await claimInboxById(db, 'ev-1', nowMs, 'claim-dead');
    expect(await setGeneratedReply(db, 'ev-1', 'claim-dead', `記下了。\n${TAG}`, nowMs)).toBe(true);
    await db.prepare(`UPDATE line_inbox SET claim_expires_at = ?, updated_at = ? WHERE id = 'ev-1'`)
      .bind(nowMs - 11 * 60 * 1000, nowMs - 11 * 60 * 1000).run();
    await reclaimAndRequeue(env);
    calls.length = 0;
    expect((await deliverQueue(env, queued)).acked).toHaveLength(1);
    expect(calls.filter(c => c.url.includes('juziqishui.org'))).toHaveLength(0);
    expect(replyTexts()).toEqual(['記下了。']);
    expect((await storedActions()).find(r => r.role === 'assistant')?.native_actions)
      .toBe(JSON.stringify([{ type: 'add_event', title: '一起看海', date: '2027-01-09' }]));
  });
});

describe('T-01-2：LINE 角色自主寫日記、收歌', () => {
  let env: LineEnv;
  let calls: StubCall[];
  let queued: Array<{ body: unknown }>;
  let waitUntils: Array<Promise<unknown>>;
  const song = { title: '晴天', artists: '周杰倫' };

  const setup = async (juziText: string, extra: Partial<LineSnapshot>) => {
    ({ env, calls, queued, waitUntils } = makeEnv({ juziText, profiles: { U999: '阿明' } }));
    const db = env.DB as unknown as SqlExecutor;
    await ensureSchema(db);
    await putSnapshot(db, { ...testSnapshot(), ...extra }, Date.now());
    await writeLineProvider(env, testSnapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:testSnapshot().dialogueApi!.model! });
    await setBotConfigFields(db, { character_id: 'char-1', owner_user_id: 'U111' }, Date.now());
  };
  const llmSystem = (): string => {
    const juzi = calls.filter(c => c.url.includes('juziqishui.org'));
    expect(juzi).toHaveLength(1);
    return String((JSON.parse(juzi[0].body) as { messages: Array<{ content: unknown }> }).messages[0].content);
  };
  const replyTexts = (): string[] => {
    const reply = calls.find(c => c.url.includes('/v2/bot/message/reply'));
    expect(reply).toBeDefined();
    return (JSON.parse(reply!.body).messages as Array<{ text: string }>).map(m => m.text);
  };
  const synced = async () => {
    env.LINE_MEMORY_GENERATION = 'gen-1';
    const res = await worker.fetch(new Request(`https://sullyos-line.test/line-sync?characterId=char-1&since=0&memory=${protocolFor(env)}`, {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    return (await res.json() as { messages: Array<{ role: string; nativeActions?: unknown }> }).messages;
  };
  const storedActions = async () => (await (env.DB as unknown as SqlExecutor)
    .prepare(`SELECT role, native_actions FROM line_sync_outbox ORDER BY id`).bind().all<{ role: string; native_actions: string | null }>()).results;
  const playing = () => ({ ...song, together: false, startedAt: Date.now() - 60_000, endsAt: Date.now() + 120_000 });
  const ownerSays = async (text: string) => {
    const body = webhookEvent({ message: { id: 'm1', type: 'text', text, markAsReadToken: 'rt' } });
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect((await deliverQueue(env, queued)).acked).toHaveLength(1);
  };

  it('接了日記本：提示教日記；整段日記不上 LINE，動作帶到 App', async () => {
    await setup('今天謝謝你。\n[[DIARY_START: 海邊 | 開心]]\n她今天笑了很多次。\n[[DIARY_END]]', { diaryKind: 'notion' });
    await ownerSays('今天好開心');
    expect(llmSystem()).toContain('[[DIARY_START: 標題 | 心情]]');
    expect(llmSystem()).not.toContain('MUSIC_ACTION:add');
    expect(replyTexts()).toEqual(['今天謝謝你。']);
    const action = { type: 'diary', kind: 'notion', title: '海邊', mood: '開心', content: '她今天笑了很多次。' };
    expect((await storedActions()).find(r => r.role === 'assistant')?.native_actions).toBe(JSON.stringify([action]));
    expect((await synced()).find(m => m.role === 'assistant')?.nativeActions).toEqual([action]);
  });

  it('沒接日記本：不教日記；模型硬寫了整段拿掉、不留動作', async () => {
    await setup('好。\n[[DIARY_START: 秘密 | 難過]]\n不能讓人看到\n[[DIARY_END]]', {});
    await ownerSays('在嗎');
    expect(llmSystem()).not.toContain('DIARY_START');
    expect(replyTexts()).toEqual(['好。']);
    expect((await storedActions()).every(r => r.native_actions === null)).toBe(true);
  });

  it('她在放歌：提示教收歌；動作帶上角色看到的那首', async () => {
    await setup('這首我也喜歡。\n[[MUSIC_ACTION:add_new|下雨天]]', { listeningNow: playing() });
    await ownerSays('你聽這首');
    expect(llmSystem()).toContain('[[MUSIC_ACTION:add_new|新歌單標題]]');
    expect(replyTexts()).toEqual(['這首我也喜歡。']);
    const action = { type: 'music', verb: 'add_new', args: ['下雨天'], song };
    expect((await synced()).find(m => m.role === 'assistant')?.nativeActions).toEqual([action]);
  });

  it('昨天在 App 一起聽過的歌：她今天在 LINE 問歌名，提示詞裡有那首（實機回報 2026-12-21）', async () => {
    const yesterday = Date.now() - 13 * 3_600_000;
    await setup('是《晴天》啊。', { recentListening: [{ title: '晴天', artists: '周杰倫', at: yesterday, together: true }] });
    await ownerSays('你還記得我們昨天聽的歌叫什麼嗎');
    expect(llmSystem()).toContain('约 13 小时前，和你一起听《晴天》（周杰倫）');
    expect(llmSystem()).not.toContain('🎧'); // 現在沒在放：不當成正在聽
  });

  it('沒在放歌：不教收歌，標籤只剝不留', async () => {
    await setup('好聽。\n[[MUSIC_ACTION:add]]', { listeningNow: { ...playing(), startedAt: Date.now() - 3_600_000, endsAt: Date.now() - 3_000_000 } });
    await ownerSays('剛剛那首');
    expect(llmSystem()).not.toContain('MUSIC_ACTION:add');
    expect(replyTexts()).toEqual(['好聽。']);
    expect((await storedActions()).every(r => r.native_actions === null)).toBe(true);
  });

  it('群組：日記整段連正文拿掉，音樂只剝，都不教', async () => {
    await setup('好喔。\n[[DIARY: 小記 | 不能給群組看]]\n[[MUSIC_ACTION:add]]', { diaryKind: 'notion', listeningNow: playing() });
    const body = webhookGroup([{ userId: 'U111', text: '以晝在幹嘛' }]);
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect((await deliverQueue(env, queued)).acked).toHaveLength(1);
    expect(llmSystem()).not.toContain('DIARY_START');
    expect(llmSystem()).not.toContain('MUSIC_ACTION:add');
    expect(replyTexts()).toEqual(['好喔。']);
    expect((await storedActions()).every(r => r.native_actions === null)).toBe(true);
  });

  // T-58：App 算好的天氣只進她本人的 1 對 1，過期不提，群組不帶。
  const weather = (fetchedAgoMs: number) => {
    const fetchedAt = Date.now() - fetchedAgoMs;
    return { text: '🌤️ 【台北实时天气】\n现在外面: 小雨，气温 18°C', fetchedAt, expiresAt: fetchedAt + 2 * 3_600_000 };
  };

  it('T-58：她本人的 1 對 1 帶天氣與讀數時間', async () => {
    await setup('會冷嗎', { weatherText: weather(5 * 60_000) });
    await ownerSays('外面怎樣');
    expect(llmSystem()).toContain('【台北实时天气】');
    expect(llmSystem()).toContain('约 5 分钟前取得的天气读数');
  });

  it('T-58：讀數過期或沒有天氣欄位都不提', async () => {
    await setup('嗯', { weatherText: weather(3 * 3_600_000) });
    await ownerSays('外面怎樣');
    expect(llmSystem()).not.toContain('实时天气');
    await setup('嗯', {});
    await ownerSays('外面怎樣');
    expect(llmSystem()).not.toContain('实时天气');
  });

  it('T-58：群組即使快照有天氣也不帶', async () => {
    await setup('好喔', { weatherText: weather(60_000) });
    const body = webhookGroup([{ userId: 'U111', text: '以晝在幹嘛' }]);
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect((await deliverQueue(env, queued)).acked).toHaveLength(1);
    expect(llmSystem()).not.toContain('实时天气');
  });

  it('T-58 補強：App 的讀數過期後 Worker 自己用原生免費源取天氣，只進 1 對 1；群組不取', async () => {
    const weatherCalls: string[] = [];
    const setupWithWeather = async () => {
      await setup('好喔', { weatherText: weather(3 * 3_600_000), weatherSource: { city: '台北', freeSource: 'wttr' } });
      const realFetch = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (!url.startsWith('https://wttr.in/')) return realFetch(input, init);
        weatherCalls.push(url);
        return Response.json({ current_condition: [{ temp_C: '17', FeelsLikeC: '16', humidity: '80', weatherCode: '296' }] });
      });
    };
    try {
      await setupWithWeather();
      const body = webhookGroup([{ userId: 'U111', text: '以晝在幹嘛' }]);
      await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
      expect((await deliverQueue(env, queued)).acked).toHaveLength(1);
      expect(llmSystem()).not.toContain('实时天气');
      expect(weatherCalls).toEqual([]);
      vi.unstubAllGlobals();
      await setupWithWeather();
      await ownerSays('外面怎樣');
      expect(weatherCalls).toHaveLength(1);
      expect(llmSystem()).toContain('台北');
      expect(llmSystem()).toContain('气温 17°C');
      expect(llmSystem()).toContain('不到 1 分钟前取得的天气读数');
    } finally { vi.unstubAllGlobals(); }
  });

  // T-59／T-61：快照存 D1，位置不能搭快照；沒有不留存的單次路徑，LINE 照常回覆、不帶位置。
  const PLACE = 'SYNTHETIC-PLACE-台南中西區';
  it('T-59：/line-snapshot 收到位置欄位不寫進 D1，私訊照常回覆、提示詞沒有位置', async () => {
    await setup('在家嗎', {});
    const fixture = testSnapshot();
    const upload = {
      ...fixture, snapshotVersion: 2,
      locationContext: `\n### Kess当前的位置\nKess现在的定位在${PLACE}\n`,
      userLocation: { latitude: 22.99, longitude: 120.2 },
      char: { ...fixture.char, coords: { latitude: 22.99, longitude: 120.2 } },
    };
    const res = await worker.fetch(new Request('https://line.example/line-snapshot', { method: 'POST',
      headers: { Authorization: 'Bearer worker-token', 'Content-Type': 'application/json' }, body: JSON.stringify(upload) }), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    const stored = await (env.DB as unknown as SqlExecutor).prepare('SELECT snapshot_json FROM line_context_snapshots WHERE character_id = ?')
      .bind('char-1').first<{ snapshot_json: string }>();
    expect(stored?.snapshot_json).toContain('"snapshotVersion":2');
    expect(stored?.snapshot_json).not.toMatch(/SYNTHETIC-PLACE|22\.99|120\.2|locationContext|latitude/);
    await ownerSays('你猜我在哪');
    expect(llmSystem()).not.toContain('SYNTHETIC-PLACE');
    expect(replyTexts()).toEqual(['在家嗎']);
  });

  it('T-59：D1 裡舊版快照留的位置文字，私訊讀不到', async () => {
    await setup('嗯嗯', { locationContext: PLACE } as Partial<LineSnapshot>);
    await ownerSays('我在哪');
    expect(llmSystem()).not.toContain('SYNTHETIC-PLACE');
    expect(replyTexts()).toEqual(['嗯嗯']);
  });

  it('T-59：D1 裡舊版快照留的位置文字，群組也讀不到', async () => {
    await setup('好喔', { locationContext: PLACE } as Partial<LineSnapshot>);
    const body = webhookGroup([{ userId: 'U111', text: '以晝她在哪' }]);
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect((await deliverQueue(env, queued)).acked).toHaveLength(1);
    expect(llmSystem()).not.toContain('SYNTHETIC-PLACE');
  });
});
