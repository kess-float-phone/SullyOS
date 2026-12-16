// worker/line/src/index.test.ts
// webhook＋queue 端到端（單元層級）：簽名、入隊、去重、白名單、生成、Reply/Push、寫回 outbox，
// 全部用 stub fetch（LINE API＋橘子汽水）、mock Queue 與 node:sqlite D1 adapter 跑，不碰真服務。
// 架構：webhook 只驗簽＋入隊（不碰 D1、不生成）；queue consumer 去重＋生成＋發送；
// cron 是 watchdog（本檔用 processNextPending 模擬）。
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import worker, { processNextPending } from './index';
import { ensureSchema, putSnapshot, setBotConfigFields, getStatusSummary, insertOutbox } from './db';
import type { LineEnv, LineSnapshot, QueueMessageBatch } from './types';
import type { D1Database, ExecutionContext } from './types';
import type { SqlExecutor } from './db';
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
const makeEnv = (opts: { juziOk?: boolean; juziStatus?: number; readStatus?: number } = {}): {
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
      return Response.json({ choices: [{ message: { content: '嗨，在呢。' } }] });
    }
    if (urlStr.includes('/v2/bot/chat/markAsRead')) {
      // 新版已讀端點：成功 200＋空 JSON；readStatus 可模擬失敗（例如 400 token 無效）。
      if (typeof opts.readStatus === 'number') {
        return new Response('{"error":{"message":"invalid markAsReadToken"}}', { status: opts.readStatus });
      }
      return Response.json({});
    }
    if (urlStr.includes('/v2/bot/message/reply') || urlStr.includes('/v2/bot/message/push')) {
      return Response.json({});
    }
    return new Response('not found', { status: 404 });
  };
  // 測試裡把全域 fetch 換成 stub（index.ts 預設用全域 fetch）。
  (globalThis as { fetch: typeof fetch }).fetch = fetchFn as typeof fetch;
  const env = {
    DB: makeAdapter() as unknown as D1Database,
    LINE_CHANNEL_SECRET: SECRET,
    LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
    LINE_WORKER_TOKEN: 'worker-token',
    JUZI_API_KEY: 'juzi-key',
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

  it('首則訊息：回 200、只入隊不寫 D1；queue 投遞後自動鎖定擁有者、生成 Reply、outbox 寫回兩則', async () => {
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    // webhook 只入隊：D1 還是空的，什麼都還沒生成。
    expect(queued).toHaveLength(1);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(0);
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

  it('queue：cron watchdog 可撿回 queue 失敗後留下的 pending（processNextPending）', async () => {
    // 先讓 LLM 失敗：queue 投遞後列留 pending、訊息 retry。
    const failEnv = makeEnv({ juziOk: false });
    await ensureSchema(failEnv.env.DB as unknown as SqlExecutor);
    await putSnapshot(failEnv.env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await setBotConfigFields(failEnv.env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), failEnv.env, ctx(failEnv.waitUntils));
    await deliverQueue(failEnv.env, failEnv.queued);
    expect((await getStatusSummary(failEnv.env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(1);
    // LLM 恢復後，cron（processNextPending）下一跳重試成功。
    const okEnv = makeEnv();
    (okEnv.env as { DB: unknown }).DB = failEnv.env.DB;
    const processed = await processNextPending(okEnv.env);
    expect(processed).toBe(true);
    const summary = await getStatusSummary(failEnv.env.DB as unknown as SqlExecutor, 'char-1');
    expect(summary.pending).toBe(0);
    expect(summary.failed).toBe(0);
  });
});
