import { writeLineProvider } from './src/provider';
// worker/line/proactive.test.ts
// 主動訊息＋記憶互通真 SQL 測試：node:sqlite 當 D1 adapter。
// 驗記憶 delta-only upsert／修正／刪除、台北安靜時段、每日上限、
// dry-run 只決策不發送（不碰 api.line.me）、決策解析失敗→skip。
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
    ensureProactiveSchema,
    extractJsonObject,
    getProactiveConfig,
    handleProactiveRequest,
    isQuietHoursTaipei,
    listMemoryItems,
    parseProactiveDecision,
    requestLinePush,
    runProactive,
    sendProactivePush,
    setProactiveDailyCap,
    setProactiveEnabled,
    setProactiveQuietHours,
    upsertMemoryItems,
    type ProactiveEnv,
} from './src/proactive';
import { putSnapshot, setBotConfigFields, listUnsyncedOutbox, type SqlExecutor } from './src/db';
import type { LineSnapshot } from './src/types';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const makeDb = (): { db: InstanceType<typeof DatabaseSync>; adapter: SqlExecutor } => {
    const db = new DatabaseSync(':memory:');
    // threads.ts 的 ensureThreadsSchema 用模組級 once 旗標：第一個 DB 建完表後，
    // 後面的新 DB 會跳過建表——測試先手動建好 line_threads_state 和 threads_posts（主動決策會讀她的貼文），免得被跳過。
    db.exec(`CREATE TABLE IF NOT EXISTS line_threads_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS threads_posts (id TEXT PRIMARY KEY, account TEXT NOT NULL, username TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', media_type TEXT, media_url TEXT, permalink TEXT NOT NULL DEFAULT '', posted_at INTEGER NOT NULL, replied INTEGER NOT NULL DEFAULT 0, reply_id TEXT, created_at INTEGER NOT NULL)`);
    const adapter: SqlExecutor = {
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
    return { db, adapter };
};

// 台北 2026-12-16 10:00（UTC+8）：不在安靜時段。
const NOW_DAY = new Date('2026-12-16T10:00:00+08:00').getTime();
// 台北 2026-12-16 02:30：安靜時段內。
const NOW_QUIET = new Date('2026-12-16T02:30:00+08:00').getTime();
// 跨午夜時段測試用：23:30、03:00 在 23–7 內，12:00 不在。
const NOW_2330 = new Date('2026-12-16T23:30:00+08:00').getTime();
const NOW_0300 = new Date('2026-12-16T03:00:00+08:00').getTime();
const NOW_NOON = new Date('2026-12-16T12:00:00+08:00').getTime();
const NOW_1030 = new Date('2026-12-16T10:30:00+08:00').getTime();

// UUID v4（LINE 的 X-Line-Retry-Key 只接受這個格式；版本位必須是 4、變體位 8/9/a/b）。
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const snapshot = (model = '[热红酒]gemini-3.1-pro-preview'): LineSnapshot => ({
    version: 1,
    characterId: 'char-xia',
    snapshotVersion: 1,
    uploadedAt: NOW_DAY,
    char: {
        id: 'char-xia',
        name: '夏以晝',
        systemPrompt: '你是夏以晝，遠空艦隊執艦官。',
        mountedWorldbooks: [],
    } as unknown as LineSnapshot['char'],
    user: { name: '用户', bio: '' },
    recentMessages: [],
    dialogueApi: { model, temperature: 0.7, maxTokens: 1000 },
});

const seedOwner = async (adapter: SqlExecutor) => {
    await ensureProactiveSchema(adapter);
    await setBotConfigFields(adapter, { owner_user_id: 'U123', character_id: 'char-xia' }, NOW_DAY);
};

/** 假 LINE Push：只攔 api.line.me，記下請求內容，不真的發送。 */
const pushFetch = (counter: { line: number; lastReq: { url: string; headers: Record<string, string>; body: string } | null }) =>
    (async (url: string | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.includes('api.line.me')) {
            counter.line += 1;
            counter.lastReq = { url: u, headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? '') };
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' } as unknown as Response;
        }
        throw new Error(`unexpected fetch: ${u}`);
    }) as unknown as typeof fetch;

describe('POST /line-push（她叫他用 LINE 發一則訊息）', () => {
    it('文字缺／空／空白／非字串／過長 → 400，不叫 LINE；1000 字整可接受', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        const counter = { line: 0, lastReq: null as { url: string; headers: Record<string, string>; body: string } | null };
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123', LINE_CHANNEL_ACCESS_TOKEN: 'chan-token' } as unknown as ProactiveEnv;
        for (const bad of [{}, { text: '' }, { text: '   ' }, { text: 123 }, { text: 'x'.repeat(1001) }]) {
            const r = await requestLinePush(env, bad, { fetchFn: pushFetch(counter), now: () => NOW_DAY });
            expect(r.ok).toBe(false);
            expect(r.status).toBe(400);
            expect(r.code).toBe('bad_text');
        }
        expect(counter.line).toBe(0);
        const ok = await requestLinePush(env, { text: 'x'.repeat(1000) }, { fetchFn: pushFetch(counter), now: () => NOW_DAY });
        expect(ok.ok).toBe(true);
        expect(counter.line).toBe(1);
    });

    it('HTTP：沒 token／錯 token → 401；空文字走 HTTP 也回 400（路由有接上）', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123', LINE_CHANNEL_ACCESS_TOKEN: 'chan-token' } as unknown as ProactiveEnv;
        const noAuth = await handleProactiveRequest(
            new Request('https://w/line-push', { method: 'POST', body: JSON.stringify({ text: 'hi' }) }), env);
        expect(noAuth?.status).toBe(401);
        const wrong = await handleProactiveRequest(
            new Request('https://w/line-push', { method: 'POST', headers: { Authorization: 'Bearer wrong' }, body: JSON.stringify({ text: 'hi' }) }), env);
        expect(wrong?.status).toBe(401);
        const badText = await handleProactiveRequest(
            new Request('https://w/line-push', { method: 'POST', headers: { Authorization: 'Bearer tok-123' }, body: JSON.stringify({ text: '' }) }), env);
        expect(badText?.status).toBe(400);
        const badBody = await badText!.json() as { error: { code: string } };
        expect(badBody.error.code).toBe('bad_text');
    });

    it('有效請求：Push 內容正確（只發給擁有者）、寫 outbox、回 messageId；同一把 key 重送不重發', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        const counter = { line: 0, lastReq: null as { url: string; headers: Record<string, string>; body: string } | null };
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123', LINE_CHANNEL_ACCESS_TOKEN: 'chan-token' } as unknown as ProactiveEnv;
        const r1 = await requestLinePush(env, { text: '記得喝水', idempotencyKey: 'key-1' }, { fetchFn: pushFetch(counter), now: () => NOW_DAY });
        expect(r1.ok).toBe(true);
        expect(r1.messageId).toMatch(/^lp_/);
        expect(counter.line).toBe(1);
        expect(counter.lastReq!.url).toBe('https://api.line.me/v2/bot/message/push');
        expect(counter.lastReq!.headers.Authorization).toBe('Bearer chan-token');
        // X-Line-Retry-Key 必須是合法 UUID v4，絕對不能是 idempotency key 本身：
        // 舊版把 'key-1' 直傳過去，LINE 會 400「X-Line-Retry-Key 參數無效」。
        expect(counter.lastReq!.headers['X-Line-Retry-Key']).toMatch(UUID_V4_RE);
        expect(counter.lastReq!.headers['X-Line-Retry-Key']).not.toBe('key-1');
        const payload = JSON.parse(counter.lastReq!.body);
        expect(payload.to).toBe('U123');
        expect(payload.messages[0].text).toBe('記得喝水');
        // outbox：App 拉回對話時看得到他發的這則。
        const rows = await listUnsyncedOutbox(adapter, 'char-xia', 0);
        expect(rows).toHaveLength(1);
        expect(rows[0].role).toBe('assistant');
        expect(rows[0].content).toBe('記得喝水');
        expect(rows[0].source).toBe('line');
        // 同一把 key 重送：不重發、回同一個 messageId。
        const r2 = await requestLinePush(env, { text: '記得喝水', idempotencyKey: 'key-1' }, { fetchFn: pushFetch(counter), now: () => NOW_DAY + 1000 });
        expect(r2.ok).toBe(true);
        expect(r2.messageId).toBe(r1.messageId);
        expect(r2.deduplicated).toBe(true);
        expect(counter.line).toBe(1);
    });

    it('節流：60 秒內第二則 → 429（帶 retryAfterMs）；61 秒後可再發', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        const counter = { line: 0, lastReq: null as { url: string; headers: Record<string, string>; body: string } | null };
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123', LINE_CHANNEL_ACCESS_TOKEN: 'chan-token' } as unknown as ProactiveEnv;
        const fetchFn = pushFetch(counter);
        const r1 = await requestLinePush(env, { text: '第一則' }, { fetchFn, now: () => NOW_DAY });
        expect(r1.ok).toBe(true);
        const r2 = await requestLinePush(env, { text: '第二則' }, { fetchFn, now: () => NOW_DAY + 30_000 });
        expect(r2.ok).toBe(false);
        expect(r2.status).toBe(429);
        expect(r2.code).toBe('rate_limited');
        expect(r2.retryAfterMs).toBe(30_000);
        expect(counter.line).toBe(1);
        const r3 = await requestLinePush(env, { text: '第三則' }, { fetchFn, now: () => NOW_DAY + 61_000 });
        expect(r3.ok).toBe(true);
        expect(counter.line).toBe(2);
    });

    it('節流：每天 20 則滿了 → 429（直接寫滿 20 筆 log，不真的發 20 次）', async () => {
        const { db, adapter } = makeDb();
        await ensureProactiveSchema(adapter);
        await setBotConfigFields(adapter, { owner_user_id: 'U123', character_id: 'char-xia' }, NOW_DAY);
        const twoHoursAgo = NOW_DAY - 2 * 60 * 60 * 1000;
        for (let i = 0; i < 20; i++) {
            db.exec(`INSERT INTO line_push_log (id, owner_user_id, idempotency_key, text, created_at) VALUES ('lp_seed_${i}', 'U123', 'seed-${i}', 'seed', ${twoHoursAgo})`);
        }
        const counter = { line: 0, lastReq: null as { url: string; headers: Record<string, string>; body: string } | null };
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123', LINE_CHANNEL_ACCESS_TOKEN: 'chan-token' } as unknown as ProactiveEnv;
        const r = await requestLinePush(env, { text: '超額' }, { fetchFn: pushFetch(counter), now: () => NOW_DAY });
        expect(r.ok).toBe(false);
        expect(r.status).toBe(429);
        expect(r.code).toBe('rate_limited');
        expect(counter.line).toBe(0);
    });
});

describe('X-Line-Retry-Key 必須是合法 UUID v4（2026-12-16 07:16 真發送被 LINE 400 拒收的根因）', () => {
    const env = (adapter: SqlExecutor) =>
        ({ DB: adapter, LINE_WORKER_TOKEN: 'tok-123', LINE_CHANNEL_ACCESS_TOKEN: 'chan-token' }) as unknown as ProactiveEnv;

    it('sendProactivePush：每次都新生成一把 UUID v4，兩次不一樣', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        const counter = { line: 0, lastReq: null as { url: string; headers: Record<string, string>; body: string } | null };
        const fetchFn = pushFetch(counter);
        const s1 = await sendProactivePush(env(adapter), '第一則', fetchFn);
        expect(s1.ok).toBe(true);
        expect(s1.retryKey).toMatch(UUID_V4_RE);
        const key1 = counter.lastReq!.headers['X-Line-Retry-Key'];
        expect(key1).toBe(s1.retryKey);
        const s2 = await sendProactivePush(env(adapter), '第二則', fetchFn);
        expect(s2.ok).toBe(true);
        expect(s2.retryKey).toMatch(UUID_V4_RE);
        expect(s2.retryKey).not.toBe(s1.retryKey);
        expect(counter.lastReq!.headers['X-Line-Retry-Key']).toBe(s2.retryKey);
        expect(counter.line).toBe(2);
    });

    it('/line-push：不帶 idempotencyKey 也一樣是 UUID v4；連續兩則 key 不同', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        const counter = { line: 0, lastReq: null as { url: string; headers: Record<string, string>; body: string } | null };
        const fetchFn = pushFetch(counter);
        const r1 = await requestLinePush(env(adapter), { text: '第一則' }, { fetchFn, now: () => NOW_DAY });
        expect(r1.ok).toBe(true);
        const key1 = counter.lastReq!.headers['X-Line-Retry-Key'];
        expect(key1).toMatch(UUID_V4_RE);
        expect(key1).not.toMatch(/^lp-/);
        const r2 = await requestLinePush(env(adapter), { text: '第二則' }, { fetchFn, now: () => NOW_DAY + 61_000 });
        expect(r2.ok).toBe(true);
        const key2 = counter.lastReq!.headers['X-Line-Retry-Key'];
        expect(key2).toMatch(UUID_V4_RE);
        expect(key2).not.toBe(key1);
    });
});

const seedSnapshot = async (adapter: SqlExecutor) => {
    await ensureProactiveSchema(adapter);
    await setBotConfigFields(adapter, { character_id: 'char-xia' }, NOW_DAY);
    await putSnapshot(adapter, snapshot(), NOW_DAY);
    await writeLineProvider({ DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') }, snapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:snapshot().dialogueApi!.model! });
};

/** 假模型：回固定決策 JSON；同時計數，不真的調橘子汽水。 */
const modelFetch = (decisionJson: string, counter: { juzi: number; line: number }) =>
    (async (url: string | URL) => {
        const u = String(url);
        if (u.includes('juziqishui.org')) {
            counter.juzi += 1;
            return {
                ok: true, status: 200,
                headers: { get: () => null },
                json: async () => ({ choices: [{ message: { content: decisionJson } }] }),
                text: async () => '',
            } as unknown as Response;
        }
        if (u.includes('api.line.me')) {
            counter.line += 1;
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' } as unknown as Response;
        }
        throw new Error(`unexpected fetch: ${u}`);
    }) as unknown as typeof fetch;

const SEND_JSON = JSON.stringify({ decision: 'send', kind: 'morning', draft: '早安，今天天氣不錯。', reason: '早上打招呼' });
const SKIP_JSON = JSON.stringify({ decision: 'skip', kind: 'none', draft: '', reason: '沒什麼好說的' });
const JSON_WITH_BACKTICKS = JSON.stringify({
    decision: 'send', kind: 'checkin', draft: '保留 ```json 和 ``` 文字。', reason: '測試',
});
const wrapJsonDecision = (json: string) => '```json\n' + json + '\n```';


/** 假模型回 send，但 LINE Push 回 500：驗證發送失敗不寫 outbox。 */
const failingPushFetch = (counter: { juzi: number; line: number }) =>
    (async (url: string | URL) => {
        const u = String(url);
        if (u.includes('juziqishui.org')) {
            counter.juzi += 1;
            return {
                ok: true, status: 200,
                headers: { get: () => null },
                json: async () => ({ choices: [{ message: { content: SEND_JSON } }] }),
                text: async () => '',
            } as unknown as Response;
        }
        if (u.includes('api.line.me')) {
            counter.line += 1;
            return { ok: false, status: 500, headers: { get: () => null }, json: async () => ({}), text: async () => 'internal error' } as unknown as Response;
        }
        throw new Error(`unexpected fetch: ${u}`);
    }) as unknown as typeof fetch;

describe('記憶互通 delta-only upsert', () => {
    it('新記憶 upserted、重複 skipped、修正 updated、刪除標記', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        const item = { id: 'mem-1', kind: 'fact', source: 'line', content: '她喜歡蘋果' };
        const r1 = await upsertMemoryItems(adapter, [item], NOW_DAY);
        expect(r1.upserted).toBe(1);
        const r2 = await upsertMemoryItems(adapter, [item], NOW_DAY + 1000);
        expect(r2.skipped).toBe(1);
        const r3 = await upsertMemoryItems(adapter, [{ ...item, content: '她喜歡蘋果，不喜歡香蕉' }], NOW_DAY + 2000);
        expect(r3.updated).toBe(1);
        const rows = await listMemoryItems(adapter, 0);
        expect(rows).toHaveLength(1);
        expect(rows[0].content).toBe('她喜歡蘋果，不喜歡香蕉');
        const r4 = await upsertMemoryItems(adapter, [{ ...item, status: 'deleted' }], NOW_DAY + 3000);
        expect(r4.deleted).toBe(1);
        expect(await listMemoryItems(adapter, 0)).toHaveLength(0);
    });

    it('kind／source 不合法進 errors；拉取只拿 since 之後的', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        const r = await upsertMemoryItems(adapter, [
            { id: 'm-a', kind: 'fact', source: 'line', content: '第一條' },
            { id: 'm-b', kind: 'verbatim', source: 'line', content: '逐字對話不該進來' },
            { id: 'm-c', kind: 'fact', source: 'wechat', content: '來源不在清單' },
            { id: 'm-d', kind: 'fact', source: 'threads', content: '' },
        ], NOW_DAY);
        expect(r.upserted).toBe(1);
        expect(r.errors).toHaveLength(3);
        expect(await listMemoryItems(adapter, NOW_DAY + 1)).toHaveLength(0);
        expect(await listMemoryItems(adapter, NOW_DAY - 1)).toHaveLength(1);
    });

    it('群組朋友的話帶 speaker 標示、照樣存（背景 only）', async () => {
        const { adapter } = makeDb();
        await seedOwner(adapter);
        await upsertMemoryItems(adapter, [
            { id: 'm-g', kind: 'fact', source: 'line', content: '林曵說艦隊週五演習', speaker: '林曵' },
        ], NOW_DAY);
        const rows = await listMemoryItems(adapter, 0);
        expect(rows[0].speaker).toBe('林曵');
    });
});

describe('台北安靜時段', () => {
    it('02:30 是安靜時段、10:00 不是', () => {
        expect(isQuietHoursTaipei(NOW_QUIET)).toBe(true);
        expect(isQuietHoursTaipei(NOW_DAY)).toBe(false);
    });
});

describe('安靜時段可調（D1 設定）', () => {
    it('沒設過＝預設 0–7', async () => {
        const { adapter } = makeDb();
        const cfg = await getProactiveConfig(adapter, NOW_DAY);
        expect(cfg.quietStartHour).toBe(0);
        expect(cfg.quietEndHour).toBe(7);
    });

    it('跨午夜 23–7：23:30 和 03:00 在內、12:00 不在', () => {
        const window = { start: 23, end: 7 };
        expect(isQuietHoursTaipei(NOW_2330, window)).toBe(true);
        expect(isQuietHoursTaipei(NOW_0300, window)).toBe(true);
        expect(isQuietHoursTaipei(NOW_NOON, window)).toBe(false);
        // 不跨午夜的 10–11：10:30 在內、12:00 不在。
        expect(isQuietHoursTaipei(NOW_1030, { start: 10, end: 11 })).toBe(true);
        expect(isQuietHoursTaipei(NOW_NOON, { start: 10, end: 11 })).toBe(false);
    });

    it('設定後持久化，/proactive-status 反映新時段', async () => {
        const { adapter } = makeDb();
        await setProactiveQuietHours(adapter, 1, 8);
        const cfg = await getProactiveConfig(adapter, NOW_DAY);
        expect(cfg.quietStartHour).toBe(1);
        expect(cfg.quietEndHour).toBe(8);

        const token = { headers: { Authorization: 'Bearer tok-123', 'Content-Type': 'application/json' } };
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123' } as unknown as ProactiveEnv;
        const status = await handleProactiveRequest(
            new Request('https://w/proactive-status', { method: 'GET', headers: token.headers }), env);
        const body = await status!.json() as { proactive: { quietStartHour: number; quietEndHour: number; quietHours: string } };
        expect(body.proactive.quietStartHour).toBe(1);
        expect(body.proactive.quietEndHour).toBe(8);
        expect(body.proactive.quietHours).toBe('1:00–8:00 Asia/Taipei');
    });

    it('HTTP：部分更新只改給的那欄；非法值回 400 且不改現值', async () => {
        const { adapter } = makeDb();
        const token = { headers: { Authorization: 'Bearer tok-123', 'Content-Type': 'application/json' } };
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123' } as unknown as ProactiveEnv;
        const post = (payload: unknown) => handleProactiveRequest(
            new Request('https://w/proactive-config', { method: 'POST', headers: token.headers, body: JSON.stringify(payload) }), env);

        const set = await post({ quietStartHour: 1, quietEndHour: 8 });
        expect(set?.status).toBe(200);
        const setBody = await set!.json() as { proactive: { quietStartHour: number; quietEndHour: number } };
        expect(setBody.proactive.quietStartHour).toBe(1);
        expect(setBody.proactive.quietEndHour).toBe(8);

        // 只改 start，end 沿用 8。
        const partial = await post({ quietStartHour: 2 });
        const partialBody = await partial!.json() as { proactive: { quietStartHour: number; quietEndHour: number } };
        expect(partialBody.proactive.quietStartHour).toBe(2);
        expect(partialBody.proactive.quietEndHour).toBe(8);

        for (const bad of [{ quietStartHour: 24 }, { quietStartHour: -1 }, { quietStartHour: 1.5 }, { quietStartHour: '3' }, { quietEndHour: 24 }]) {
            const r = await post(bad);
            expect(r?.status).toBe(400);
            const errBody = await r!.json() as { error: { code: string } };
            expect(errBody.error.code).toBe('bad_quiet_hours');
        }
        // 非法嘗試後現值不變（仍是 2–8）。
        const cfg = await getProactiveConfig(adapter, NOW_DAY);
        expect(cfg.quietStartHour).toBe(2);
        expect(cfg.quietEndHour).toBe(8);
    });

    it('runProactive 遵守自訂時段：10–11 內 10:30 不叫模型', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        await setProactiveQuietHours(adapter, 10, 11);
        const counter = { juzi: 0, line: 0 };
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as ProactiveEnv;
        const r = await runProactive(env, {}, { fetchFn: modelFetch(SEND_JSON, counter), now: () => NOW_1030, retryDelays: [] });
        expect(r.reason).toBe('quiet_hours_taipei');
        expect(counter.juzi).toBe(0);
    });
});

describe('主動決策解析', () => {
    it('合法 JSON 通過；垃圾／空草稿的 send 一律變 skip', () => {
        expect(parseProactiveDecision(SEND_JSON).decision).toBe('send');
        expect(parseProactiveDecision('今天天氣很好').decision).toBe('skip');
        expect(parseProactiveDecision(JSON.stringify({ decision: 'send', kind: 'morning', draft: '', reason: 'x' })).decision).toBe('skip');
        expect(parseProactiveDecision(JSON.stringify({ decision: 'explode', kind: 'none', draft: '', reason: 'x' })).decision).toBe('skip');
    });

    it('圍欄不放寬壞 JSON 與無效決策的檢查', () => {
        expect(parseProactiveDecision(wrapJsonDecision('{"decision":'))).toMatchObject({
            decision: 'skip', reason: 'decision_parse_failed',
        });
        expect(parseProactiveDecision(wrapJsonDecision('{"decision":"explode"}'))).toMatchObject({
            decision: 'skip', reason: 'decision_parse_failed',
        });
        expect(parseProactiveDecision(wrapJsonDecision('{"decision":"send","draft":""}'))).toMatchObject({
            decision: 'skip', reason: 'decision_empty_draft',
        });
    });

    it('圍欄 ```json＋字串裡的真換行也能解析（2026-12-16 線上實測到的模型輸出形狀）', () => {
        const fenced = '```json\n{"decision":"send","kind":"morning","draft":"早安。\n今天天氣不錯。","reason":"早上打招呼"}\n```';
        const parsed = parseProactiveDecision(fenced);
        expect(parsed.decision).toBe('send');
        expect(parsed.draft).toContain('早安。');
        expect(extractJsonObject('not json at all')).toBeNull();
    });
});

describe('runProactive', () => {
    it.each([
        ['裸 JSON', JSON_WITH_BACKTICKS],
        ['JSON 圍欄', wrapJsonDecision(JSON_WITH_BACKTICKS)],
    ])('dry-run：%s 保留草稿內的反引號，不對外發送', async (_label, modelOutput) => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const counter = { juzi: 0, line: 0 };
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as ProactiveEnv;
        const result = await runProactive(env, { dryRun: true }, {
            fetchFn: modelFetch(modelOutput, counter), now: () => NOW_DAY, retryDelays: [],
        });
        expect(result).toMatchObject({
            decision: 'send', kind: 'checkin', draft: JSON.parse(JSON_WITH_BACKTICKS).draft,
            reason: '測試 (dry run，未發送)', sent: false, dryRun: true,
        });
        expect(counter).toEqual({ juzi: 1, line: 0 });
    });

    it('dry-run：模型說 send 也不發送、不碰 LINE API、不吃上限', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const counter = { juzi: 0, line: 0 };
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as ProactiveEnv;
        const r = await runProactive(env, { dryRun: true }, {
            fetchFn: modelFetch(SEND_JSON, counter),
            now: () => NOW_DAY,
            retryDelays: [],
        });
        expect(r.decision).toBe('send');
        expect(r.draft).toBe('早安，今天天氣不錯。');
        expect(r.sent).toBe(false);
        expect(r.dryRun).toBe(true);
        expect(counter.juzi).toBe(1);
        expect(counter.line).toBe(0);
        // dry-run 不吃上限：今日已發仍是 0。
        expect((await getProactiveConfig(adapter, NOW_DAY)).todaySent).toBe(0);
    });

    it('開關關著時真跑不叫模型；安靜時段真跑不叫模型', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const counter = { juzi: 0, line: 0 };
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as ProactiveEnv;
        const r1 = await runProactive(env, {}, { fetchFn: modelFetch(SEND_JSON, counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r1.decision).toBe('skip');
        expect(r1.reason).toBe('proactive_disabled');
        expect(counter.juzi).toBe(0);

        await setProactiveEnabled(adapter, true);
        const r2 = await runProactive(env, {}, { fetchFn: modelFetch(SEND_JSON, counter), now: () => NOW_QUIET, retryDelays: [] });
        expect(r2.reason).toBe('quiet_hours_taipei');
        expect(counter.juzi).toBe(0);
    });

    it('每日上限 0 時真跑不叫模型；模型說 skip 就不發送', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        await setProactiveDailyCap(adapter, 0);
        const counter = { juzi: 0, line: 0 };
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as ProactiveEnv;
        const r1 = await runProactive(env, {}, { fetchFn: modelFetch(SEND_JSON, counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r1.reason).toMatch(/^daily_cap_reached/);
        expect(counter.juzi).toBe(0);

        await setProactiveDailyCap(adapter, 3);
        const r2 = await runProactive(env, { dryRun: true }, { fetchFn: modelFetch(SKIP_JSON, counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r2.decision).toBe('skip');
        expect(r2.sent).toBe(false);
        expect(counter.line).toBe(0);
    });
});

describe('主動發送寫回 outbox（App 才知道他發過）', () => {
    const proactiveEnv = (adapter: SqlExecutor) =>
        ({ DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901'), LINE_CHANNEL_ACCESS_TOKEN: 'chan-token', LINE_OWNER_USER_ID: 'U123' }) as unknown as ProactiveEnv;

    it('儲存半小時間隔，不回溯修改已排的時間，下一次發送使用新間隔', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        const env = { ...proactiveEnv(adapter), LINE_WORKER_TOKEN: 'tok-123' } as ProactiveEnv;
        const headers = { Authorization: 'Bearer tok-123', 'Content-Type': 'application/json' };
        const req = (path: string, body?: unknown) => handleProactiveRequest(
            new Request('https://w' + path, { headers, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) }), env);
        const counter = { juzi: 0, line: 0 };
        const run = (at: number) => runProactive(env, {}, { fetchFn: modelFetch(SEND_JSON, counter), now: () => at, retryDelays: [] });
        const hour = 3600000;
        const status = await req('/proactive-status');
        expect(await status!.json()).toMatchObject({ proactive: { minSpacingMs: hour }, limits: { minSpacingMs: hour } });
        expect((await run(NOW_DAY)).sent).toBe(true);
        for (const bad of [null, '1800000', 0, 2700000, hour * 25]) {
            expect((await req('/proactive-config', { minSpacingMs: bad, enabled: false }))?.status).toBe(400);
        }
        const updated = await req('/proactive-config', { minSpacingMs: hour / 2 });
        expect(await updated!.json()).toMatchObject({
            proactive: { enabled: true, minSpacingMs: hour / 2, nextAllowedAt: NOW_DAY + hour },
        });
        expect(await (await req('/proactive-status'))!.json()).toMatchObject({
            proactive: { minSpacingMs: hour / 2 }, limits: { minSpacingMs: hour / 2 },
        });
        expect((await run(NOW_DAY + hour - 1)).reason).toMatch(/^spacing_wait_until_/);
        expect((await run(NOW_DAY + hour)).sent).toBe(true);
        expect((await getProactiveConfig(adapter, NOW_DAY)).nextAllowedAt).toBe(NOW_DAY + hour * 1.5);
        expect(counter).toEqual({ juzi: 2, line: 2 });
        const upper = await req('/proactive-config', { minSpacingMs: hour * 24 });
        expect(await upper!.json()).toMatchObject({ proactive: { minSpacingMs: hour * 24 } });
    });

    it('同一個 HTTP 端點只有 App 的 force:true 測試才把 skip 改成發送', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        await setProactiveQuietHours(adapter, 0, 0);
        const env = { ...proactiveEnv(adapter), LINE_WORKER_TOKEN: 'tok-123' } as ProactiveEnv;
        const counter = { juzi: 0, line: 0 };
        const req = (body: unknown) => handleProactiveRequest(new Request('https://w/proactive-run', {
            method: 'POST',
            headers: { Authorization: 'Bearer tok-123', 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }), env);
        vi.stubGlobal('fetch', modelFetch(SKIP_JSON, counter));
        try {
            expect(await (await req({}))!.json()).toMatchObject({ decision: 'skip', sent: false });
            expect(await (await req({force:true}))!.json()).toMatchObject({
                decision: 'send', sent: true, draft: '這是一則 LINE 測試訊息。',
            });
            expect(counter).toEqual({ juzi: 2, line: 1 });
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('從推播成功開始算完整間隔，生成中的設定更新只影響新的發送', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        const env = { ...proactiveEnv(adapter), LINE_WORKER_TOKEN: 'tok-123' } as ProactiveEnv;
        const counter = { juzi: 0, line: 0 };
        const baseFetch = modelFetch(SEND_JSON, counter);
        let time = NOW_DAY;
        const fetchFn: typeof fetch = async (input, init) => {
            if (String(input).includes('api.line.me')) {
                time += 60_000;
                const response = await handleProactiveRequest(new Request('https://w/proactive-config', {
                    method: 'POST',
                    headers: { Authorization: 'Bearer tok-123', 'Content-Type': 'application/json' },
                    body: JSON.stringify({ minSpacingMs: 1_800_000 }),
                }), env);
                expect(response?.status).toBe(200);
            }
            return baseFetch(input, init);
        };
        expect((await runProactive(env, {}, { fetchFn, now: () => time, retryDelays: [] })).sent).toBe(true);
        expect((await getProactiveConfig(adapter, time)).nextAllowedAt).toBe(NOW_DAY + 60_000 + 1_800_000);
    });

    it.each([
        [JSON.stringify({ decision: 'wait', draft: '模型的測試草稿。' }), '模型的測試草稿。'],
        [SKIP_JSON, '這是一則 LINE 測試訊息。'],
        ['not JSON', '這是一則 LINE 測試訊息。'],
    ])('立即測試叫一次模型，無論決策都推送一次：%s', async (raw, expected) => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        await setProactiveDailyCap(adapter, 0);
        const counter = { juzi: 0, line: 0 };
        const result = await runProactive(proactiveEnv(adapter), { force: true }, {
            fetchFn: modelFetch(raw, counter), now: () => NOW_DAY, retryDelays: [],
        });
        expect(result).toMatchObject({ decision: 'send', sent: true, draft: expected });
        expect(counter).toEqual({ juzi: 1, line: 1 });
        expect((await listUnsyncedOutbox(adapter, 'char-xia', 0))[0]?.content).toBe(expected);
    });

    it('立即測試仍不略過開關及安靜時段', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const counter = { juzi: 0, line: 0 };
        const run = (at: number) => runProactive(proactiveEnv(adapter), { force: true }, {
            fetchFn: modelFetch(SEND_JSON, counter), now: () => at, retryDelays: [],
        });
        expect((await run(NOW_DAY)).reason).toBe('proactive_disabled');
        await setProactiveEnabled(adapter, true);
        expect((await run(NOW_QUIET)).reason).toBe('quiet_hours_taipei');
        await setBotConfigFields(adapter, { enabled: false }, NOW_DAY);
        expect((await run(NOW_DAY)).reason).toBe('line_disabled');
        expect(counter).toEqual({ juzi: 0, line: 0 });
    });

    it('真發送成功：寫一筆 outbox（assistant、source=line、發送的文字、messageId、擁有者）', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        const counter = { juzi: 0, line: 0 };
        const r = await runProactive(proactiveEnv(adapter), {}, { fetchFn: modelFetch(SEND_JSON, counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r.sent).toBe(true);
        expect(r.decision).toBe('send');
        expect(counter.line).toBe(1);
        const rows = await listUnsyncedOutbox(adapter, 'char-xia', 0);
        expect(rows).toHaveLength(1);
        expect(rows[0].role).toBe('assistant');
        expect(rows[0].content).toBe('早安，今天天氣不錯。');
        expect(rows[0].source).toBe('line');
        // line_event_id 是這次 Push 的 retry key：合法 UUID v4，不再是 `proactive-` 前綴。
        expect(rows[0].line_event_id).toMatch(UUID_V4_RE);
        expect(rows[0].line_user_id).toBe('U123');
        expect(rows[0].created_at).toBe(NOW_DAY);
    });

    it('模型說 skip：不發送、不寫 outbox', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        const counter = { juzi: 0, line: 0 };
        const r = await runProactive(proactiveEnv(adapter), {}, { fetchFn: modelFetch(SKIP_JSON, counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r.sent).toBe(false);
        expect(r.decision).toBe('skip');
        expect(counter.line).toBe(0);
        expect(await listUnsyncedOutbox(adapter, 'char-xia', 0)).toHaveLength(0);
    });

    it('開關關著／安靜時段：不發送、不寫 outbox', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const counter = { juzi: 0, line: 0 };
        const r1 = await runProactive(proactiveEnv(adapter), {}, { fetchFn: modelFetch(SEND_JSON, counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r1.reason).toBe('proactive_disabled');
        await setProactiveEnabled(adapter, true);
        const r2 = await runProactive(proactiveEnv(adapter), {}, { fetchFn: modelFetch(SEND_JSON, counter), now: () => NOW_QUIET, retryDelays: [] });
        expect(r2.reason).toBe('quiet_hours_taipei');
        expect(counter.line).toBe(0);
        expect(await listUnsyncedOutbox(adapter, 'char-xia', 0)).toHaveLength(0);
    });

    it('Push 失敗：不寫 outbox', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await setProactiveEnabled(adapter, true);
        const counter = { juzi: 0, line: 0 };
        const r = await runProactive(proactiveEnv(adapter), {}, { fetchFn: failingPushFetch(counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r.sent).toBe(false);
        expect(r.reason).toMatch(/^push_failed/);
        expect(counter.line).toBe(1);
        expect(await listUnsyncedOutbox(adapter, 'char-xia', 0)).toHaveLength(0);
    });
});

describe('T-52 主動訊息使用開始時的記憶綁定', () => {
    it('模型生成途中更換擁有者時，不顯示舊草稿、不送給新擁有者', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        await seedOwner(adapter);
        await setProactiveEnabled(adapter, true);
        await upsertMemoryItems(adapter, [{ id: 'old-owner', kind: 'fact', source: 'line', content: 'fixture old owner' }], NOW_DAY);
        const env = { DB: adapter, LINE_CHANNEL_ACCESS_TOKEN: 'fixture-only', LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org',
            LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as ProactiveEnv;
        const counter = { juzi: 0, line: 0 };
        const fake = modelFetch(JSON.stringify({ decision: 'send', kind: 'remember', draft: 'fixture old owner', reason: 'fixture' }), counter);
        const switchingFetch: typeof fetch = async (input, init) => {
            if (String(input).includes('juziqishui.org')) {
                expect(String(init?.body)).toContain('fixture old owner');
                await setBotConfigFields(adapter, { owner_user_id: 'U-new' }, NOW_DAY + 1);
            }
            return fake(input, init);
        };
        expect(await runProactive(env, {}, { fetchFn: switchingFetch, now: () => NOW_DAY, retryDelays: [] }))
            .toMatchObject({ reason: 'memory_binding_changed', draft: null, sent: false });
        expect(counter).toEqual({ juzi: 1, line: 0 });
    });
});

describe('HTTP 路由 /memory-sync 與 /proactive-config', () => {
    it('沒 token 回 401；有 token 可推可拉；cap 可改', async () => {
        const { adapter } = makeDb();
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as ProactiveEnv;
        const noAuth = await handleProactiveRequest(
            new Request('https://w/memory-sync', { method: 'POST', body: JSON.stringify({ items: [] }) }), env);
        expect(noAuth?.status).toBe(401);

        const token = { headers: { Authorization: 'Bearer tok-123', 'Content-Type': 'application/json' } };
        const envWithToken = { ...env, LINE_WORKER_TOKEN: 'tok-123' } as unknown as ProactiveEnv;
        await seedOwner(adapter);
        const oldRequest = await handleProactiveRequest(new Request('https://w/memory-sync', token), envWithToken);
        expect(oldRequest?.status).toBe(428);
        expect(await oldRequest!.json()).toMatchObject({ error: { code: 'binding_version_required' } });
        const metadata = await handleProactiveRequest(new Request('https://w/memory-sync/binding', token), envWithToken);
        const { bindingVersion } = await metadata!.json();
        const scoped = { headers: { ...token.headers, 'X-Memory-Binding': bindingVersion } };
        const push = await handleProactiveRequest(
            new Request('https://w/memory-sync', { method: 'POST', headers: scoped.headers, body: JSON.stringify({ items: [{ id: 'm-1', kind: 'unfinished', source: 'line', content: '答應她週末一起看電影' }] }) }), envWithToken);
        expect(push?.status).toBe(200);
        const pushed = await push!.json() as { upserted: number };
        expect(pushed.upserted).toBe(1);

        const pull = await handleProactiveRequest(
            new Request('https://w/memory-sync?since=0', { method: 'GET', headers: scoped.headers }), envWithToken);
        const pulled = await pull!.json() as { items: Array<{ content: string }> };
        expect(pulled.items).toHaveLength(1);
        expect(pulled.items[0].content).toBe('答應她週末一起看電影');

        const cfg = await handleProactiveRequest(
            new Request('https://w/proactive-config', { method: 'POST', headers: token.headers, body: JSON.stringify({ enabled: true, dailyCap: 5 }) }), envWithToken);
        const cfgBody = await cfg!.json() as { proactive: { enabled: boolean; dailyCap: number } };
        expect(cfgBody.proactive.enabled).toBe(true);
        expect(cfgBody.proactive.dailyCap).toBe(5);
    });
});

describe('社群行動併進主動決策（只在 dry-run 出草稿）', () => {
    const ENV_EXTRA = { LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') };
    const SOCIAL_JSON = JSON.stringify({ decision: 'send', kind: 'social', draft: 'https://threads.net/t/1 這兩隻貓也太像你。', reason: '想分享她的貼文' });

    const seedWithPosts = async (withPost: boolean) => {
        const { db, adapter } = makeDb();
        await seedSnapshot(adapter);
        if (withPost) {
            db.prepare(`INSERT INTO threads_posts (id, account, username, text, media_type, media_url, permalink, posted_at, replied, reply_id, created_at)
                VALUES ('p1', 'her', 'pai_miao', '今天看到兩隻貓打架，笑死', 'TEXT', NULL, 'https://threads.net/t/1', ?, 0, NULL, ?)`).run(NOW_DAY, NOW_DAY);
        }
        return { db, adapter };
    };

    /** 假模型：記下送出的提示，回固定 JSON；碰到 LINE Push 就記一次。 */
    const capturingFetch = (decisionJson: string, seen: { prompts: string[]; line: number }) =>
        (async (url: string | URL, init?: RequestInit) => {
            const u = String(url);
            if (u.includes('juziqishui.org')) {
                seen.prompts.push(String(init?.body ?? ''));
                return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ choices: [{ message: { content: decisionJson } }] }), text: async () => '' } as unknown as Response;
            }
            if (u.includes('api.line.me')) {
                seen.line += 1;
                return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' } as unknown as Response;
            }
            throw new Error(`unexpected fetch: ${u}`);
        }) as unknown as typeof fetch;

    it('dry-run：她有貼文時同一次決策就看得到貼文，可出 social 草稿；只叫一次模型、不發送', async () => {
        const { adapter } = await seedWithPosts(true);
        const seen = { prompts: [] as string[], line: 0 };
        const env = { DB: adapter, ...ENV_EXTRA } as unknown as ProactiveEnv;
        const r = await runProactive(env, { dryRun: true }, { fetchFn: capturingFetch(SOCIAL_JSON, seen), now: () => NOW_DAY, retryDelays: [] });
        expect(r).toMatchObject({ decision: 'send', kind: 'social', sent: false, dryRun: true });
        expect(r.draft).toContain('https://threads.net/t/1');
        expect(seen.prompts).toHaveLength(1);
        expect(seen.prompts[0]).toContain('今天看到兩隻貓打架');
        expect(seen.prompts[0]).toContain('\\"social\\"');
        expect(seen.line).toBe(0);
    });

    it('真跑：模型選 social 也不發送，記成 wait（social_dry_run_only），不吃上限、不佔間隔', async () => {
        const { db, adapter } = await seedWithPosts(true);
        await setProactiveEnabled(adapter, true);
        const seen = { prompts: [] as string[], line: 0 };
        const env = { DB: adapter, LINE_CHANNEL_ACCESS_TOKEN: 'chan-token', ...ENV_EXTRA } as unknown as ProactiveEnv;
        const before = await getProactiveConfig(adapter, NOW_DAY);
        const r = await runProactive(env, {}, { fetchFn: capturingFetch(SOCIAL_JSON, seen), now: () => NOW_DAY, retryDelays: [] });
        expect(r).toMatchObject({ ok: true, decision: 'wait', kind: 'social', reason: 'social_dry_run_only', sent: false, dryRun: false });
        expect(seen.line).toBe(0);
        const after = await getProactiveConfig(adapter, NOW_DAY);
        expect(after.todaySent).toBe(0);
        expect(after.nextAllowedAt).toBe(before.nextAllowedAt);
        expect(await listUnsyncedOutbox(adapter, 'char-xia', 0)).toHaveLength(0);
        const log = db.prepare(`SELECT kind, decision, reason, sent FROM proactive_log ORDER BY created_at DESC LIMIT 1`).get() as Record<string, unknown>;
        expect(log).toMatchObject({ kind: 'social', decision: 'wait', reason: 'social_dry_run_only', sent: 0 });
    });

    it('她沒有貼文時提示裡沒有貼文段、也不給 social 選項', async () => {
        const { adapter } = await seedWithPosts(false);
        const seen = { prompts: [] as string[], line: 0 };
        const env = { DB: adapter, ...ENV_EXTRA } as unknown as ProactiveEnv;
        await runProactive(env, { dryRun: true }, { fetchFn: capturingFetch(SKIP_JSON, seen), now: () => NOW_DAY, retryDelays: [] });
        expect(seen.prompts[0]).not.toContain('Threads 發的貼文');
        expect(seen.prompts[0]).not.toContain('\\"social\\"');
    });

    it('App 的立即傳送測試（force）不帶貼文段', async () => {
        const { adapter } = await seedWithPosts(true);
        await setProactiveEnabled(adapter, true);
        await setBotConfigFields(adapter, { owner_user_id: 'U123', enabled: 1 } as never, NOW_DAY);
        const seen = { prompts: [] as string[], line: 0 };
        const env = { DB: adapter, LINE_CHANNEL_ACCESS_TOKEN: 'chan-token', ...ENV_EXTRA } as unknown as ProactiveEnv;
        await runProactive(env, { force: true }, { fetchFn: capturingFetch(SEND_JSON, seen), now: () => NOW_DAY, retryDelays: [] });
        expect(seen.prompts).toHaveLength(1);
        expect(seen.prompts[0]).not.toContain('今天看到兩隻貓打架');
    });
});
