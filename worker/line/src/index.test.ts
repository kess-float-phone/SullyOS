// worker/line/src/index.test.ts
// webhook 端到端（單元層級）：簽名、入佇、去重、白名單、生成、Reply、寫回 outbox，
// 全部用 stub fetch（LINE API＋橘子汽水）與 node:sqlite D1 adapter 跑，不碰真服務。
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import worker, { processNextPending } from './index';
import { ensureSchema, putSnapshot, setBotConfigFields, getStatusSummary } from './db';
import type { LineEnv, LineSnapshot } from './types';
import type { D1Database, ExecutionContext } from './types';
import type { SqlExecutor } from './db';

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
const makeEnv = (opts: { juziOk?: boolean } = {}): { env: LineEnv; calls: StubCall[]; waitUntils: Array<Promise<unknown>> } => {
  const calls: StubCall[] = [];
  const waitUntils: Array<Promise<unknown>> = [];
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr = String(url);
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({ url: urlStr, body });
    if (urlStr.includes('juziqishui.org')) {
      if (opts.juziOk === false) return new Response('bad key', { status: 401 });
      return Response.json({ choices: [{ message: { content: '嗨，在呢。' } }] });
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
  } as LineEnv;
  return { env, calls, waitUntils };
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
    message: { id: 'm1', type: 'text', text: '在嗎' },
    ...overrides,
  }],
});

describe('sullyos-line webhook', () => {
  let env: LineEnv;
  let calls: StubCall[];
  let waitUntils: Array<Promise<unknown>>;

  beforeEach(async () => {
    ({ env, calls, waitUntils } = makeEnv());
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
  });

  it('簽名錯誤回 401，不寫佇列', async () => {
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, 'bad-signature'), env, ctx(waitUntils));
    expect(res.status).toBe(401);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(0);
  });

  it('首則訊息：回 200、自動鎖定擁有者、webhook 只入佇、cron 生成後 Reply、outbox 寫回兩則', async () => {
    const body = webhookEvent();
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    await Promise.all(waitUntils);
    // webhook 只收件入佇，不生成（生成走 cron，避開 waitUntil 30 秒上限）。
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(1);
    // 模擬 cron：生成＋Reply＋寫回 outbox。
    await processNextPending(env);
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
    const syncJson = await sync.json() as { messages: Array<{ role: string; content: string; source: string }> };
    expect(syncJson.messages).toHaveLength(2);
    expect(syncJson.messages[0]).toMatchObject({ role: 'user', content: '在嗎', source: 'line' });
    expect(syncJson.messages[1]).toMatchObject({ role: 'assistant', content: '嗨，在呢。', source: 'line' });
    // 第二次拉取：已標記同步，不再出現。
    const sync2 = await worker.fetch(new Request('https://sullyos-line.test/line-sync?characterId=char-1&since=0', {
      headers: { Authorization: 'Bearer worker-token' },
    }), env, ctx(waitUntils));
    expect(((await sync2.json()) as { messages: unknown[] }).messages).toHaveLength(0);
  });

  it('L6 去重：LINE 重發同一事件，只回一次', async () => {
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    await Promise.all(waitUntils);
    waitUntils.length = 0;
    const res2 = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res2.status).toBe(200);
    await Promise.all(waitUntils);
    // 兩次 webhook 只入佇一則（去重），再由 cron 生成一次。
    await processNextPending(env);
    const replies = calls.filter(c => c.url.includes('/v2/bot/message/reply'));
    expect(replies).toHaveLength(1);
  });

  it('L12 非白名單：鎖定後其他人傳訊息，不回覆、留 ignored', async () => {
    const first = webhookEvent();
    await worker.fetch(webhookRequest(first, sign(first)), env, ctx(waitUntils));
    await Promise.all(waitUntils);
    calls.length = 0;
    const body = webhookEvent({ source: { type: 'user', userId: 'U999' }, webhookEventId: 'ev-2', replyToken: 'rt-2' });
    const res = await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    expect(res.status).toBe(200);
    await Promise.all(waitUntils);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/'))).toHaveLength(0);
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
    await Promise.all(waitUntils);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/'))).toHaveLength(0);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).failed).toBe(0);
  });

  it('模型授權失敗：不回罐頭訊息，佇列留 pending 待重試（401 不重試、不燒額度）', async () => {
    ({ env, calls, waitUntils } = makeEnv({ juziOk: false }));
    await ensureSchema(env.DB as unknown as SqlExecutor);
    await putSnapshot(env.DB as unknown as SqlExecutor, testSnapshot(), Date.now());
    await setBotConfigFields(env.DB as unknown as SqlExecutor, { character_id: 'char-1' }, Date.now());
    const body = webhookEvent();
    await worker.fetch(webhookRequest(body, sign(body)), env, ctx(waitUntils));
    await Promise.all(waitUntils);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/'))).toHaveLength(0);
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
    await Promise.all(waitUntils);
    expect(calls.filter(c => c.url.includes('/v2/bot/message/'))).toHaveLength(0);
    expect((await getStatusSummary(env.DB as unknown as SqlExecutor, 'char-1')).pending).toBe(1);
  });
});
