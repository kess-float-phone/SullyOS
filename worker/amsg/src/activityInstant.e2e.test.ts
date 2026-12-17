import { TAIWAN_TRADITIONAL_CHINESE_OUTPUT } from '../../../utils/modelOutputLanguage';
/**
 * Actual Instant Chat upstream and alarm-driven task, not a local chat replacement.
 * All endpoint traffic is stubbed. SQLite is the same D1 test adapter pattern
 * as chatBlobs.e2e.test.ts. The initiating client makes no further request
 * until AFTER the Durable Object has generated and saved the response.
 */
import { createRequire } from 'node:module';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { ReiClient } from '@rei-standard/amsg-client';
import { createD1Adapter } from '@rei-standard/amsg-server/cloudflare';
import worker, { InstantTickDO } from './index';
import { maintainInstantReceipts, readInstantReceipt } from './instantReceipt';
import { AMSG_FIRE_PACK_KEY, FIRE_PACK_VERSION, amsgStateNamespace } from '../../../utils/amsgFirePack';
import { AMSG_GLOBAL_NAMESPACE, AMSG_TOOL_CONFIG_KEY, AMSG_TOOL_PACK_KEY, buildToolConfig, buildToolPack } from '../../../utils/amsgToolPack';
import { buildActivityPrompt, type ActivityFact } from '../../line/src/activity-timeline';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');
const base = 'https://fixture-worker.example';
const charId = 'fixture-activity-role';
const now = Date.parse('2026-12-16T11:19:00+08:00');
const facts: ActivityFact[] = [
  { kind: 'retest_report', origin: 'line_group', at: Date.parse('2026-12-16T11:05:00+08:00') },
  { kind: 'shower', origin: 'line_group', at: Date.parse('2026-12-16T10:58:00+08:00') },
];
const blockedText = '剛洗完熱水澡出來。我先看眼手邊的復測報告。你慢慢說，我在聽。';
const safeText = '你慢慢說，我在聽。';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
  { name: '生成前讀時間線；正常回覆不需安全網', stubborn: false, clientBlock: false, transport: 'ok' },
  { name: '舊措辭刻意違反；攔下前後兩個矛盾且不重叫模型', stubborn: true, clientBlock: true, transport: 'ok' },
  { name: '兩台同時重送及已簽收後重送：只叫模型一次', stubborn: false, clientBlock: false, transport: 'replay' },
  { name: 'hidden→hidden：請求在 Worker 前遺失，沒有 D1 任務', stubborn: false, clientBlock: false, transport: 'drop-request' },
  { name: 'hidden→hidden：任務已落盤、202 遺失，回前景用同一 uuid 對帳', stubborn: false, clientBlock: false, transport: 'drop-response' },
])('$name', async ({ stubborn, clientBlock, transport }) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  const sqlite = new DatabaseSync(':memory:');
  const roundTrace: Array<{ point: string; at: number }> = [];
  const roundId = crypto.randomUUID();
  // Deterministic transport clock; marks come from the real app/worker/D1 boundaries.
  const mark = (point: string, offset: number) => {
    vi.setSystemTime(now + offset);
    roundTrace.push({ point, at: Date.now() });
  };
  const persist = (sql: string) => {
    if (/\bINSERT\s+INTO\s+scheduled_messages\b/i.test(sql)) {
      const row = sqlite.prepare('SELECT uuid FROM scheduled_messages WHERE uuid = ?').get(roundId);
      if (row && !roundTrace.some(event => event.point === 'd1-task-created')) mark('d1-task-created', 12);
    }
  };
  const statement = (sql: string, params: unknown[] = []): any => ({
    sql,
    execute: () => {
      if (/^\s*(SELECT|WITH)\b/i.test(sql)) {
        const results = sqlite.prepare(sql).all(...params);
        return { results, success: true, meta: {} };
      }
      const info = sqlite.prepare(sql).run(...params);
      persist(sql);
      return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
    },
    bind: (...args: unknown[]) => statement(sql, args.map(v => v ?? null)),
    first: async () => {
      const result = sqlite.prepare(sql).get(...params) ?? null;
      persist(sql);
      return result;
    },
    all: async () => {
      const results = sqlite.prepare(sql).all(...params);
      persist(sql);
      return { results, success: true, meta: {} };
    },
    run: async () => {
      const info = sqlite.prepare(sql).run(...params);
      persist(sql);
      return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
    },
  });
  const d1: any = {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: any[]) => {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(item => item.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  await createD1Adapter(d1).initSchema();
  const vapid = require_('web-push').generateVAPIDKeys();
  const userId = crypto.randomUUID();
  const credentials = [{ credId: `char:${charId}/instant`, value: { apiUrl: 'https://fixture-llm.example/v1/chat/completions', apiKey: 'synthetic-only', primaryModel: 'fixture-model' } }];
  const token = 'fixture-app-worker-token';
  const headers = { 'X-Client-Token': token, 'X-User-Id': userId, 'Content-Type': 'application/json' };
  const waiting = new Set<Promise<unknown>>();
  const kick: unknown[] = [];
  const executionCtx = { waitUntil(promise: Promise<unknown>) { waiting.add(promise); }, passThroughOnException() {} };
  const env: any = {
    AMSG_MASTER_KEY: 'e'.repeat(64), AMSG_SERVER_TOKEN: token,
    VAPID_EMAIL: 'mailto:fixture@example.com', VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
    DB: d1, INSTANT_TICK: { idFromName: (name: string) => name, get: () => ({
      fetch: async (request: unknown) => { kick.push(request); return new Response(null, { status: 204 }); },
    }) },
  };
  const receiver = createECDH('prime256v1');
  receiver.generateKeys();
  const authSecret = randomBytes(16);
  const notifications: any[] = [];
  const decryptNotification = (body: Buffer) => {
    const salt = body.subarray(0, 16);
    const sender = body.subarray(21, 21 + body[20]);
    const encrypted = body.subarray(21 + body[20]);
    const hkdf = (keySalt: Buffer, material: Buffer, info: Buffer, size: number) =>
      Buffer.from(hkdfSync('sha256', material, keySalt, info, size));
    const context = Buffer.concat([Buffer.from('WebPush: info\0'), receiver.getPublicKey(), sender]);
    const key = hkdf(authSecret, receiver.computeSecret(sender), context, 32);
    const cipher = createDecipheriv('aes-128-gcm', hkdf(salt, key, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
      hkdf(salt, key, Buffer.from('Content-Encoding: nonce\0'), 12));
    cipher.setAuthTag(encrypted.subarray(-16));
    const plain = Buffer.concat([cipher.update(encrypted.subarray(0, -16)), cipher.final()]);
    let end = plain.length - 1;
    while (plain[end] === 0) end--;
    expect(plain[end]).toBe(2);
    return JSON.parse(plain.subarray(0, end).toString('utf-8'));
  };
  const llmBodies: any[] = [];
  const requestsAfterAccept: string[] = [];
  let appSuspended = false;
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.url.startsWith(base)) {
      if (appSuspended) requestsAfterAccept.push(request.url);
      if (new URL(request.url).pathname !== '/instant-chat') return worker.fetch(request, env, executionCtx);
      if (transport === 'drop-request') {
        vi.setSystemTime(now + 42_600);
        throw new TypeError('Load failed');
      }
      mark('worker-received', 5);
      const response = await worker.fetch(request, env, executionCtx);
      expect(response.status).toBe(202); // Worker generated it; the app may not see it.
      if (transport === 'drop-response') {
        vi.setSystemTime(now + 42_600);
        throw new TypeError('Load failed');
      }
      return response;
    }
    if (request.url.startsWith('https://fixture-llm.example/')) {
      const body: any = await request.json();
      llmBodies.push(body);
      const prompt = JSON.stringify(body.messages);
      const knewPriorFacts = prompt.includes('10:58') && prompt.includes('11:05');
      return Response.json({ choices: [{ message: { role: 'assistant', content: stubborn || !knewPriorFacts ? blockedText : safeText } }] });
    }
    if (request.url.startsWith('https://fixture-push.example/')) {
      notifications.push(decryptNotification(Buffer.from(await request.arrayBuffer())));
      return new Response(null, { status: 201 });
    }
    throw new Error('Unexpected fixture request: ' + new URL(request.url).origin);
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const client = new ReiClient({ baseUrl: base, userId, serverToken: token });
    expect((await fetch(`${base}/init-tenant`, { method: 'POST', headers })).ok).toBe(true);
    await client.init();
    await client.putPushSubscription({ endpoint: 'https://fixture-push.example/inbox', keys: {
      p256dh: receiver.getPublicKey().toString('base64url'), auth: authSecret.toString('base64url'),
    } });
    const messages = [
      { role: 'system', content: '以原本的私聊口吻回覆。' },
      ...(clientBlock ? [{ role: 'system', content: buildActivityPrompt(facts, 'app_private', now, 'Asia/Taipei') }] : []),
      { role: 'user', content: '等你有空再接著聊。' },
    ];
    const pack = {
      v: FIRE_PACK_VERSION, template: '既有主動訊息模板', builtAt: now, lastUserMessageAt: now,
      tzId: 'Asia/Taipei', userTzId: 'Asia/Taipei', targetName: '使用者',
      pendingTasks: [], scene: null, selfScheduleEnabled: false,
      chat: { builtAt: now, messages, activityFacts: facts, timelyInsertAt: 1 },
    };
    const task = {
      uuid: roundId, contactName: '角色', messageType: 'instant', messageSubtype: 'instant-chat', recurrenceType: 'none', tzId: 'Asia/Taipei',
      messages: [{ role: 'user', content: 'placeholder' }], credRefs: { chat: credentials[0].credId },
      metadata: { charId, amsgMode: 'instant', amsgInstantChat: true, amsgClientTaskId: crypto.randomUUID() },
    };
    const entries = [
      { namespace: amsgStateNamespace(charId), key: AMSG_FIRE_PACK_KEY, value: JSON.stringify(pack), updatedAt: now },
      { namespace: amsgStateNamespace(charId), key: AMSG_TOOL_PACK_KEY, value: JSON.stringify(buildToolPack({ id: charId, name: '角色' } as any)), updatedAt: now },
      { namespace: AMSG_GLOBAL_NAMESPACE, key: AMSG_TOOL_CONFIG_KEY, value: JSON.stringify(buildToolConfig(undefined)), updatedAt: now },
    ];
    const encrypt = async (value: unknown) => (client as any)._encrypt(JSON.stringify(value));
    const body = JSON.stringify({
      statePayload: await encrypt({ entries }), taskPayload: await encrypt(task), credPayload: await encrypt({ credentials }),
    });
    mark('app-send-start', 0);
    const sending = fetch(`${base}/instant-chat`, { method: 'POST', headers, body });
    if (transport === 'ok' || transport === 'replay') {
      const duplicate = transport === 'replay' ? worker.fetch(new Request(`${base}/instant-chat`, { method: 'POST', headers, body }), env, executionCtx) : undefined;
      const accepted = await sending;
      const receipt: any = await accepted.json();
      expect(accepted.status, JSON.stringify(receipt)).toBe(202);
      expect(receipt.uuid).toBe(roundId);
      if (duplicate) {
        const second = await duplicate;
        expect(second.status).toBe(202);
        const other = await second.json() as { uuid: string; replay?: string };
        expect(other.uuid).toBe(roundId);
        expect([receipt.replay, other.replay].filter(Boolean)).toEqual(['pending']);
      }
      mark('app-received-202', 16);
    } else {
      await expect(sending).rejects.toThrow('Load failed');
      expect(Date.now() - now).toBe(42_600);
    }
    const expectedPoints = [
      { point: 'app-send-start', at: now },
      ...(transport === 'drop-request' ? [] : [
        { point: 'worker-received', at: now + 5 },
        { point: 'd1-task-created', at: now + 12 },
      ]),
      ...((transport === 'ok' || transport === 'replay') ? [{ point: 'app-received-202', at: now + 16 }] : []),
    ];
    expect(roundTrace).toEqual(expectedPoints);
    const stored = sqlite.prepare('SELECT uuid FROM scheduled_messages WHERE uuid = ?').get(roundId);
    if (transport === 'drop-request') {
      expect(stored).toBeUndefined();
      expect(kick).toHaveLength(0);
      expect(llmBodies).toHaveLength(0);
      return;
    }
    expect(stored?.uuid).toBe(roundId);
    if (transport === 'drop-response') {
      const lookup = await fetch(`${base}/message?id=${roundId}`, { method: 'GET', headers });
      expect(lookup.ok).toBe(true);
    }
    expect(kick).toHaveLength(1);
    expect(llmBodies).toHaveLength(0);

    appSuspended = true;
    const storage = new Map<string, unknown>([['uuid', roundId]]);
    const state = { storage: {
      get: async (name: string) => storage.get(name), put: async (name: string, value: unknown) => { storage.set(name, value); },
      delete: async (name: string) => { storage.delete(name); }, deleteAll: async () => { storage.clear(); },
      getAlarm: async () => null, setAlarm: async () => {},
    } };
    await new InstantTickDO(state as any, env).alarm();
    expect(requestsAfterAccept).toEqual([]); // no app fetch/poll/retry is needed to finish
    expect(llmBodies).toHaveLength(1);
    const sent = llmBodies[0].messages;
    expect(sent.filter((m: any) => m.role === 'system' && typeof m.content === 'string'
      && m.content.includes(TAIWAN_TRADITIONAL_CHINESE_OUTPUT))).toHaveLength(1);
    const blocks = sent.filter((message: any) => message.role === 'system'
      && typeof message.content === 'string' && message.content.includes('【角色活動時間線，生成正文前先對照】'));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].content).toContain('10:58（LINE 群組）');
    expect(blocks[0].content).toContain('11:05（LINE 群組）');
    expect(blocks[0].content).toContain('11:19');
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM message_outbox').get().n).toBeGreaterThan(0);
    expect(notifications.some(push => push.notification?.body === safeText)).toBe(true);
    expect(JSON.stringify(notifications)).not.toMatch(/剛洗完熱水澡出來|我先看眼手邊的復測報告/u);

    // Return to foreground and use the existing encrypted cloud outbox client.
    appSuspended = false;
    const outbox: any = await client.getOutbox();
    const delivered = (outbox.data?.entries ?? []).map((entry: any) => entry.payload ?? entry.push ?? entry);
    expect(delivered.some((payload: any) => payload.message === safeText)).toBe(true);
    const visible = JSON.stringify(delivered);
    expect(visible).not.toContain('剛洗完熱水澡出來');
    expect(visible).not.toContain('我先看眼手邊的復測報告');
    if (transport === 'replay') {
      expect(sqlite.prepare('SELECT uuid FROM scheduled_messages WHERE uuid = ?').get(roundId)).toBeUndefined();
      const ids = sqlite.prepare('SELECT message_id FROM message_outbox WHERE task_uuid = ?').all(roundId);
      expect(ids.length).toBeGreaterThan(0);
      await createD1Adapter(d1).ackOutboxMessages(userId, ids.map((row: any) => row.message_id), Date.now());
      const lookup = await worker.fetch(new Request(`${base}/instant-chat?receiptUuid=${roundId}`, { headers }), env, executionCtx);
      expect(lookup.headers.get('Cache-Control')).toBe('no-store');
      const lookupBody: any = await lookup.json();
      expect(lookupBody).toMatchObject({ success: true, data: { receiptHours: 48, receiptSince: expect.any(Number), serverNow: expect.any(Number), receipt: 'settled' } });
      const retryRequest = (epoch: number, originalServerNow: number | null = lookupBody.data.serverNow) => new Request(`${base}/instant-chat/retry`, {
        method: 'POST', headers, body: JSON.stringify({ ...JSON.parse(body), retryReceiptSince: epoch, ...(originalServerNow === null ? {} : { retryOriginalServerNow: originalServerNow }) }),
      });
      expect((await worker.fetch(retryRequest(lookupBody.data.receiptSince - 1000), env, executionCtx)).status).toBe(409);
      const missingClock = await worker.fetch(retryRequest(lookupBody.data.receiptSince, null), env, executionCtx);
      expect(missingClock.status).toBe(409);
      expect(await missingClock.json()).toMatchObject({ error: { code: 'INSTANT_RECEIPT_RETRY_EXPIRED' } });
      expect(sqlite.prepare('SELECT uuid FROM scheduled_messages WHERE uuid = ?').get(roundId)).toBeUndefined();
      const retried = await worker.fetch(retryRequest(lookupBody.data.receiptSince), env, executionCtx);
      expect(retried.status).toBe(202);
      expect(await retried.json()).toMatchObject({ uuid: roundId, replay: 'settled' });
      expect(kick).toHaveLength(1);
      expect(llmBodies).toHaveLength(1);
      expect(sqlite.prepare('SELECT uuid FROM scheduled_messages WHERE uuid = ?').get(roundId)).toBeUndefined();
      // Use D1's clock, not the originating device clock.
      const age = sqlite.prepare(`UPDATE sully_instant_receipts
        SET removed_at = CAST(strftime('%s','now') AS INTEGER) - ? WHERE user_id = ? AND uuid = ?`);
      age.run(48 * 3600 - 30, userId, roundId);
      expect(await readInstantReceipt(d1, userId, roundId)).toBe('settled');
      expect(await readInstantReceipt(d1, crypto.randomUUID(), roundId)).toBeNull();
      age.run(48 * 3600 + 30, userId, roundId);
      expect(await readInstantReceipt(d1, userId, roundId)).toBeNull();
      await maintainInstantReceipts(d1);
      expect(sqlite.prepare('SELECT uuid FROM sully_instant_receipts WHERE user_id = ? AND uuid = ?').get(userId, roundId)).toBeUndefined();
      const expiredAt = lookupBody.data.serverNow - 49 * 3600_000;
      sqlite.prepare('UPDATE sully_instant_receipt_epoch SET since = ? WHERE id = 1').run(expiredAt);
      const expired = await worker.fetch(retryRequest(expiredAt, expiredAt), env, executionCtx);
      expect(expired.status).toBe(409);
      expect(await expired.json()).toMatchObject({ error: { code: 'INSTANT_RECEIPT_RETRY_EXPIRED' } });
      expect(sqlite.prepare('SELECT uuid FROM scheduled_messages WHERE uuid = ?').get(roundId)).toBeUndefined();
      expect(kick).toHaveLength(1);
      expect(llmBodies).toHaveLength(1);
    }
  } finally {
    appSuspended = false;
    await Promise.allSettled(waiting);
    sqlite.close();
  }
}, 15000);
