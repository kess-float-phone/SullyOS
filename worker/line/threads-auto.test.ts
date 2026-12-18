import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    autoReplyToPost,
    fetchThreadsPostMedia,
    getAutoConfig,
    handleThreadsAutoRequest,
    isSpamRestrictionError,
    parseThreadsDecision,
    runThreadsAutoReplies,
    setAutoReplyEnabled,
    THREADS_AUTO_DAILY_CAP_DEFAULT,
    THREADS_AUTO_MIN_SPACING_MS,
    type ThreadsAutoEnv,
} from './src/threadsAuto';
import { buildThreadsCharacterRequest } from './src/context';
import { stateSet } from './src/threads';
import type { LineSnapshot, D1Database } from './src/types';

// This suite exercises the existing scheduling/decision/publish machinery below
// the transport boundary. Production public BYOK refusal is tested with the
// unmocked transport in worker/line/src/index.test.ts.
vi.mock('./src/llm', async importOriginal => {
    const actual = await importOriginal<typeof import('./src/llm')>();
    return { ...actual,
        callLineChat: (...args: Parameters<typeof actual.callLineChat>) => {
            const [_env, _characterId, makeBody, fetchFn, options] = args;
            const profile = { baseUrl: 'https://juziqishui.org/v1', apiKey: 'fixture-public-key', model: 'mock-authorized-public-model' };
            return actual.callConfiguredChat(profile, makeBody(profile.model), fetchFn, options);
        },
    };
});

// ─── 記憶體假 D1：支援 threadsAuto.ts＋threads.ts 實際發出的語句形狀 ───
type Row = Record<string, any>;

class FakeStmt {
    constructor(private db: FakeD1, private sql: string) {}
    private params: unknown[] = [];
    bind(...a: unknown[]) { this.params = a; return this; }

    private insertRow(): Row {
        const cols = this.sql.match(/\(([^)]+)\)/)![1].split(',').map((s) => s.trim());
        const valuesPart = this.sql.match(/VALUES \((.+)\)/is)![1];
        const tokens = valuesPart.split(',').map((s) => s.trim());
        const row: Row = {};
        let pi = 0;
        cols.forEach((c, i) => {
            const tok = tokens[i];
            if (tok === '?') row[c] = this.params[pi++];
            else if (tok === 'NULL') row[c] = null;
            else if (/^'.*'$/.test(tok)) row[c] = tok.slice(1, -1);
            else if (/^-?\d+$/.test(tok)) row[c] = Number(tok);
            else row[c] = tok;
        });
        return row;
    }

    async run(): Promise<any> {
        const sql = this.sql;
        const p = this.params;
        if (/INSERT OR REPLACE INTO line_threads_state/i.test(sql)) {
            this.db.kv.set(String(p[0]), { value: String(p[1]), updated_at: Number(p[2]) });
            return { success: true, meta: { changes: 1 } };
        }
        if (/DELETE FROM line_threads_state/i.test(sql)) {
            this.db.kv.delete(String(p[0]));
            return { success: true, meta: { changes: 1 } };
        }
        if (/INSERT OR IGNORE INTO threads_posts/i.test(sql)) {
            const row = this.insertRow();
            if (this.db.posts.has(String(row.id))) return { success: true, meta: { changes: 0 } };
            this.db.posts.set(String(row.id), row);
            return { success: true, meta: { changes: 1 } };
        }
        if (/UPDATE threads_posts SET replied = 1/i.test(sql)) {
            const row = this.db.posts.get(String(p[1]));
            if (row) { row.reply_id = p[0]; row.replied = 1; }
            return { success: true, meta: { changes: row ? 1 : 0 } };
        }
        if (/INSERT OR IGNORE INTO threads_outbox/i.test(sql)) {
            const row = this.insertRow();
            if (this.db.outbox.has(String(row.id))) return { success: true, meta: { changes: 0 } };
            this.db.outbox.set(String(row.id), row);
            return { success: true, meta: { changes: 1 } };
        }
        if (/UPDATE threads_outbox SET/i.test(sql)) {
            const setClause = sql.match(/SET (.*?) WHERE/i)![1];
            const assignments = setClause.split(',').map((s) => s.trim());
            const id = String(p[p.length - 1]);
            const row = this.db.outbox.get(id);
            if (!row) return { success: true, meta: { changes: 0 } };
            let pi = 0;
            for (const a of assignments) {
                const m = a.match(/^(\w+) = (?:\?|'([^']*)'|(\w+) \+ 1)$/);
                if (!m) continue;
                if (m[1] === 'attempts' && m[3]) { row.attempts = (row.attempts ?? 0) + 1; continue; }
                if (m[2] !== undefined) { row[m[1]] = m[2]; continue; }
                row[m[1]] = p[pi++];
            }
            return { success: true, meta: { changes: 1 } };
        }
        if (/INSERT INTO threads_auto_log/i.test(sql)) {
            const row = this.insertRow();
            this.db.autoLog.set(String(row.id), row);
            return { success: true, meta: { changes: 1 } };
        }
        if (/UPDATE threads_auto_log SET reason = \?, published_id = \? WHERE/i.test(sql)) {
            const row = this.db.autoLog.get(String(p[2]));
            if (!row) return { success: true, meta: { changes: 0 } };
            row.reason = p[0];
            row.published_id = p[1];
            return { success: true, meta: { changes: 1 } };
        }
        if (/UPDATE threads_auto_log SET reason = \? WHERE/i.test(sql)) {
            const row = this.db.autoLog.get(String(p[1]));
            if (!row) return { success: true, meta: { changes: 0 } };
            row.reason = p[0];
            return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 0 } };
    }

    async first<T = unknown>(): Promise<T | null> {
        const sql = this.sql;
        const p = this.params;
        if (/SELECT value FROM line_threads_state/i.test(sql)) {
            const row = this.db.kv.get(String(p[0]));
            return (row ? { value: row.value } : null) as T | null;
        }
        if (/SELECT \* FROM threads_posts WHERE id/i.test(sql)) {
            return (this.db.posts.get(String(p[0])) ?? null) as T | null;
        }
        if (/SELECT replied FROM threads_posts/i.test(sql)) {
            const row = this.db.posts.get(String(p[0]));
            return (row ? { replied: row.replied } : null) as T | null;
        }
        if (/SELECT \* FROM threads_outbox WHERE id/i.test(sql)) {
            return (this.db.outbox.get(String(p[0])) ?? null) as T | null;
        }
        if (/SELECT COUNT\(\*\) AS n FROM threads_outbox/i.test(sql)) {
            let n = 0;
            for (const row of this.db.outbox.values()) {
                if (row.status === 'done' && row.created_at >= Number(p[0])) n++;
            }
            return { n } as T;
        }
        if (/SELECT COUNT\(\*\) AS n FROM threads_auto_log/i.test(sql)) {
            let n = 0;
            for (const row of this.db.autoLog.values()) {
                // dryRun 診斷不算進每日上限（與 threadsAuto.ts 的 SQL 同規則）
                if (row.action === 'reply' && row.dry_run !== 1 && row.created_at >= Number(p[0])) n++;
            }
            return { n } as T;
        }
        if (/FROM line_bot_config/i.test(sql)) {
            return (this.db.botConfig ?? null) as T | null;
        }
        if (/FROM line_context_snapshots/i.test(sql)) {
            const snap = this.db.snapshots.get(String(p[0]));
            return (snap ? { snapshot_json: snap } : null) as T | null;
        }
        return null;
    }

    async all<T = unknown>(): Promise<{ results: T[] }> {
        const sql = this.sql;
        const p = this.params;
        if (/FROM threads_auto_log ORDER BY/i.test(sql)) {
            const rows = [...this.db.autoLog.values()]
                .sort((a, b) => b.created_at - a.created_at)
                .slice(0, Number(p[0]));
            return { results: rows as T[] };
        }
        return { results: [] as T[] };
    }
}

class FakeD1 implements D1Database {
    kv = new Map<string, { value: string; updated_at: number }>();
    posts = new Map<string, Row>();
    outbox = new Map<string, Row>();
    autoLog = new Map<string, Row>();
    snapshots = new Map<string, string>();
    botConfig: Row | null = null;
    prepare(q: string) { return new FakeStmt(this, q) as any; }
    async batch(s: any[]) { return []; }
    async exec(_q: string) { return {}; }
}

// ─── 固定時間：2026-12-15 約 18:20 台北 ─────────────────────────────────
const NOW = 1797330000000;

const makeSnapshot = (overrides: Partial<LineSnapshot> = {}): LineSnapshot => ({
    version: 1,
    characterId: 'char-test',
    snapshotVersion: 1,
    uploadedAt: NOW,
    char: {
        id: 'char-test',
        name: '夏以晝',
        description: '遠空艦隊執艦官',
        systemPrompt: '你是夏以晝，遠空艦隊的執艦官。',
        mountedWorldbooks: [],
    },
    user: { name: '用户', bio: '' },
    recentMessages: [],
    dialogueApi: { baseUrl: 'https://juziqishui.org/v1', model: '[薄荷奶绿] gemini-3.8-flash', temperature: 0.85, maxTokens: 8000 },
    deviceTimeZone: 'Asia/Taipei',
    ...overrides,
} as LineSnapshot);

const seedDb = (db: FakeD1, snapshot: LineSnapshot = makeSnapshot()) => {
    db.botConfig = { owner_user_id: 'U-owner', whitelist: '[]', character_id: 'char-test', enabled: 1 };
    db.snapshots.set('char-test', JSON.stringify(snapshot));
    db.kv.set('her_username', { value: 'pai_miao', updated_at: NOW });
};

const seedHerPost = (db: FakeD1, overrides: Record<string, any> = {}) => {
    const row = {
        id: 'her-post-1', account: 'her', username: 'pai_miao',
        text: '今天天氣好好，出去走走', media_type: 'TEXT', media_url: null,
        permalink: 'https://www.threads.com/t/her-post-1',
        posted_at: NOW - 3600_000, replied: 0, reply_id: null, created_at: NOW,
        ...overrides,
    };
    db.posts.set(row.id, row);
    db.kv.set('her_username', { value: 'pai_miao', updated_at: NOW });
    return row;
};

const makeEnv = (db: FakeD1): ThreadsAutoEnv => ({
    DB: db,
    THREADS_APP_ID: 'app-123',
    THREADS_APP_SECRET: 'app-secret',
    THREADS_USER_TOKEN_HER: 'her-secret-token',
    THREADS_USER_TOKEN_HIM: 'him-secret-token',
    // Threads patch (step 2) gates publishPost on THREADS_PUBLISH_ENABLED === 'true';
    // the auto-reply tests exercise the publish path, so enable it in the test env.
    THREADS_PUBLISH_ENABLED: 'true',
    LINE_WORKER_TOKEN: 'worker-token',
});

// ─── mock fetch：橘子汽水＋Threads API＋圖片下載 ────────────────────────
let calls: Array<{ url: string; init: any }> = [];
let modelReplyRaw = '{"decision":"reply","reason":"日常分享，接一句","reply":"天氣好就多走走，記得喝水"}';
let imageDownloadShouldFail = false;
let childrenResponse: any[] | 'fail' = [];
let thumbnailUrl: string | null = 'https://cdn.example.com/thumb.jpg';
let publishFailBody: { status: number; body: any } | null = null;

function installFetch() {
    calls = [];
    const fetchMock = vi.fn(async (url: string, init: any = {}) => {
        calls.push({ url, init });
        const u = new URL(url);
        // 橘子汽水：回決策 JSON
        if (u.hostname === 'juziqishui.org') {
            return new Response(JSON.stringify({ choices: [{ message: { content: modelReplyRaw } }] }));
        }
        // 圖片下載（cdninstagram／cdn.example）
        if (u.hostname.includes('cdn')) {
            if (imageDownloadShouldFail) return new Response('not found', { status: 404 });
            return new Response(new Uint8Array([1, 2, 3, 4]).buffer, { headers: { 'Content-Type': 'image/jpeg' } });
        }
        // Threads API
        const auth = init.headers?.Authorization ?? '';
        if (u.pathname === '/v1.0/me') {
            return new Response(JSON.stringify({ id: '222', username: 'caleb613_xyz' }));
        }
        if (/^\/v1\.0\/[\w-]+\/children$/.test(u.pathname)) {
            if (childrenResponse === 'fail') return new Response(JSON.stringify({ error: { message: 'not found' } }), { status: 404 });
            return new Response(JSON.stringify({ data: childrenResponse }));
        }
        if (/^\/v1\.0\/[\w-]+$/.test(u.pathname) && u.searchParams.get('fields')?.includes('thumbnail_url')) {
            return new Response(JSON.stringify(thumbnailUrl ? { id: 'x', thumbnail_url: thumbnailUrl } : { id: 'x' }));
        }
        if (u.pathname === '/v1.0/222/threads' && init.method === 'POST') {
            const body = JSON.parse(init.body);
            if (body.auto_publish_text) return new Response(JSON.stringify({ id: 'pub-1', permalink: 'https://www.threads.com/t/pub-1' }));
            return new Response(JSON.stringify({ id: `container-${calls.length}` }));
        }
        if (u.pathname === '/v1.0/222/threads_publish' && init.method === 'POST') {
            if (publishFailBody) return new Response(JSON.stringify(publishFailBody.body), { status: publishFailBody.status });
            return new Response(JSON.stringify({ id: `pub-${calls.length}`, permalink: `https://www.threads.com/t/pub-${calls.length}` }));
        }
        if (u.pathname.startsWith('/v1.0/container-')) {
            return new Response(JSON.stringify({ id: 'c', status: 'FINISHED' }));
        }
        return new Response(JSON.stringify({ error: { message: `unexpected ${init.method ?? 'GET'} ${url}` } }), { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

afterEach(() => {
    vi.unstubAllGlobals();
    modelReplyRaw = '{"decision":"reply","reason":"日常分享，接一句","reply":"天氣好就多走走，記得喝水"}';
    imageDownloadShouldFail = false;
    childrenResponse = [];
    thumbnailUrl = 'https://cdn.example.com/thumb.jpg';
    publishFailBody = null;
});

const authHeaders = { Authorization: 'Bearer worker-token' };
const deps = { now: () => NOW, random: () => 0, retryDelays: [] as number[] };

// ─── 1. 生成 prompt：時間區塊、身份、場景、決策格式 ────────────────────
describe('buildThreadsCharacterRequest', () => {
    it('時間區塊用台北時間（deviceTimeZone 兜底），不是 UTC', () => {
        const snapshot = makeSnapshot();
        const messages = buildThreadsCharacterRequest(snapshot, [{ role: 'user', content: 'hi' }]);
        const system = String(messages[0].content);
        // 現在台北時間（用 Intl 當場算，避免寫死日期）
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Taipei', year: 'numeric', month: 'numeric', day: 'numeric',
        }).formatToParts(new Date());
        const map: Record<string, string> = {};
        for (const p of parts) map[p.type] = p.value;
        expect(system).toContain(`现在是 ${map.year}年${map.month}月${map.day}日`);
        expect(system).toContain('台北 (UTC+8)');
        expect(system).toContain('### 当前时间 (Now)');
    });

    it('T-59：公開回覆不帶她的位置（舊快照留的定位文字也不讀）', () => {
        const snapshot = makeSnapshot({ locationContext: '\n### 她当前的位置\n现在在 SYNTHETIC-PLACE\n' } as any);
        const system = String(buildThreadsCharacterRequest(snapshot, [{ role: 'user', content: 'hi' }])[0].content);
        expect(system).not.toContain('SYNTHETIC-PLACE');
    });

    it('快照沒身份時明說沒有、不要編造', () => {
        const snapshot = makeSnapshot(); // user {"name":"用户","bio":""}、userPersona null
        const messages = buildThreadsCharacterRequest(snapshot, [{ role: 'user', content: 'hi' }]);
        const system = String(messages[0].content);
        expect(system).toContain('還沒有她的名字和簡介');
        expect(system).toContain('不要編造');
    });

    it('快照有身份時寫進去', () => {
        const snapshot = makeSnapshot({
            user: { name: '葉安冉', bio: '台南上班族，養兩隻貓' },
            char: {
                id: 'char-test', name: '夏以晝', systemPrompt: '你是夏以晝。',
                userPersona: { name: '安冉', supplement: '喜歡吃蘋果' },
            } as any,
        });
        const messages = buildThreadsCharacterRequest(snapshot, [{ role: 'user', content: 'hi' }], { postUsername: 'pai_miao' });
        const system = String(messages[0].content);
        expect(system).toContain('pai_miao');
        expect(system).toContain('安冉');
        expect(system).toContain('台南上班族');
        expect(system).not.toContain('還沒有她的名字和簡介');
    });

    it('場景是公開社群：只認私聊的書不進 prompt，公開場景的書才進', () => {
        const snapshot = makeSnapshot({
            char: {
                id: 'char-test', name: '夏以晝', systemPrompt: '你是夏以晝。',
                mountedWorldbooks: [
                    { id: 'b-private', content: '私聊專屬秘密設定', scenes: ['chat.private'] },
                    { id: 'b-spark', content: '公開社群設定', scenes: ['apps.spark'] },
                    { id: 'b-all', content: '通用設定' },
                ],
            } as any,
        });
        const messages = buildThreadsCharacterRequest(snapshot, [{ role: 'user', content: 'hi' }]);
        const system = String(messages[0].content);
        expect(system).not.toContain('私聊專屬秘密設定');
        expect(system).toContain('公開社群設定');
        expect(system).toContain('通用設定');
    });

    it('指示含 Book 09 規則與決策 JSON 格式', () => {
        const snapshot = makeSnapshot();
        const messages = buildThreadsCharacterRequest(snapshot, [{ role: 'user', content: 'hi' }]);
        const system = String(messages[0].content);
        expect(system).toContain('不要發工作報告');
        expect(system).toContain('"decision":"reply"');
        expect(system).toContain('可以不回');
        expect(system).toContain('絕對不要引用 LINE');
    });
});

// ─── 2. 決策解析 ────────────────────────────────────────────────────────
describe('parseThreadsDecision', () => {
    it('四種決策都認', () => {
        expect(parseThreadsDecision('{"decision":"reply","reason":"好笑","reply":"哈哈"}').decision).toBe('reply');
        expect(parseThreadsDecision('{"decision":"skip","reason":"沒什麼好說","reply":""}').decision).toBe('skip');
        expect(parseThreadsDecision('{"decision":"dm","reason":"私下關心","reply":""}').decision).toBe('dm');
        expect(parseThreadsDecision('{"decision":"remember","reason":"記住就好","reply":""}').decision).toBe('remember');
    });
    it('JSON 外面包了廢話也解析得出來', () => {
        const r = parseThreadsDecision('好，我決定了：\n{"decision":"skip","reason":"路過","reply":""}\n就這樣。');
        expect(r.decision).toBe('skip');
        expect(r.reason).toBe('路過');
    });
    it('解析失敗／決策不在集合內／reply 沒文字 → skip，絕不發原文', () => {
        expect(parseThreadsDecision('我覺得這篇很好笑哈哈').decision).toBe('skip');
        expect(parseThreadsDecision('{"decision":"maybe","reason":"?","reply":"hi"}').decision).toBe('skip');
        expect(parseThreadsDecision('{"decision":"reply","reason":"x","reply":""}').decision).toBe('skip');
        expect(parseThreadsDecision('').reason).toBe('decision_parse_failed');
    });
});

// ─── 3. 圖片 part 構造 ──────────────────────────────────────────────────
describe('fetchThreadsPostMedia', () => {
    it('IMAGE：下載成功 → image_url part＋看到的說明', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const post = { id: 'p1', account: 'her' as const, username: 'pai_miao', text: '看這個', mediaType: 'IMAGE', mediaUrl: 'https://cdn.example.com/pic.jpg', permalink: '', postedAt: NOW };
        const media = await fetchThreadsPostMedia(env, post);
        expect(media.imageParts).toHaveLength(1);
        expect(media.imageParts[0].image_url.url.startsWith('data:image/jpeg;base64,')).toBe(true);
        expect(media.imagesSeen).toBe(1);
        expect(media.mediaFailed).toBe(false);
    });

    it('IMAGE：下載失敗 → 沒有圖、明說看不到', async () => {
        installFetch();
        imageDownloadShouldFail = true;
        const db = new FakeD1();
        const env = makeEnv(db);
        const post = { id: 'p1', account: 'her' as const, username: 'pai_miao', text: '看這個', mediaType: 'IMAGE', mediaUrl: 'https://cdn.example.com/pic.jpg', permalink: '', postedAt: NOW };
        const media = await fetchThreadsPostMedia(env, post);
        expect(media.imageParts).toHaveLength(0);
        expect(media.mediaFailed).toBe(true);
        expect(media.mediaNote).toContain('看不到');
    });

    it('CAROUSEL：children 取圖、上限 4 張', async () => {
        installFetch();
        childrenResponse = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, media_type: 'IMAGE', media_url: `https://cdn.example.com/c${i}.jpg` }));
        const db = new FakeD1();
        const env = makeEnv(db);
        const post = { id: 'p1', account: 'her' as const, username: 'pai_miao', text: '', mediaType: 'CAROUSEL_ALBUM', mediaUrl: 'https://cdn.example.com/first.jpg', permalink: '', postedAt: NOW };
        const media = await fetchThreadsPostMedia(env, post);
        expect(media.imageParts).toHaveLength(4);
        expect(media.imagesSeen).toBe(4);
        expect(media.mediaNote).toContain('輪播');
    });

    it('CAROUSEL：children 拿不到 → 退回 media_url 單張', async () => {
        installFetch();
        childrenResponse = 'fail';
        const db = new FakeD1();
        const env = makeEnv(db);
        const post = { id: 'p1', account: 'her' as const, username: 'pai_miao', text: '', mediaType: 'CAROUSEL_ALBUM', mediaUrl: 'https://cdn.example.com/first.jpg', permalink: '', postedAt: NOW };
        const media = await fetchThreadsPostMedia(env, post);
        expect(media.imageParts).toHaveLength(1);
        expect(media.mediaFailed).toBe(false);
    });

    it('VIDEO：只取封面、prompt 說明只看到封面；封面拿不到就明說看不到', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const video = { id: 'p1', account: 'her' as const, username: 'pai_miao', text: '', mediaType: 'VIDEO', mediaUrl: 'https://cdn.example.com/v.mp4', permalink: '', postedAt: NOW };
        const ok = await fetchThreadsPostMedia(env, video);
        expect(ok.imageParts).toHaveLength(1);
        expect(ok.mediaNote).toContain('封面');
        expect(ok.mediaNote).toContain('不要編造');
        thumbnailUrl = null;
        const fail = await fetchThreadsPostMedia(env, video);
        expect(fail.imageParts).toHaveLength(0);
        expect(fail.mediaFailed).toBe(true);
        expect(fail.mediaNote).toContain('看不到');
    });
});

// ─── 4. 節流／風控 ──────────────────────────────────────────────────────
describe('checkAutoThrottle 與風控', () => {
    it('預設關閉：沒設過 flag 就拒絕', async () => {
        const db = new FakeD1();
        const config = await getAutoConfig(db, NOW);
        expect(config.enabled).toBe(false);
        expect(config.dailyCap).toBe(THREADS_AUTO_DAILY_CAP_DEFAULT);
    });

    it('間隔未到拒絕，force 可跳過間隔', async () => {
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        await stateSet(db, 'threads_auto_next_allowed_at', String(NOW + 60_000));
        const env = makeEnv(db);
        installFetch();
        seedDb(db);
        seedHerPost(db);
        const blocked = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(blocked.ok).toBe(false);
        expect(blocked.reason).toContain('spacing');
        const forced = await autoReplyToPost(env, 'her-post-1', { force: true }, deps);
        expect(forced.ok).toBe(true);
        expect(forced.action).toBe('reply');
        expect(forced.publishedId).toBeTruthy();
    });

    it('每日上限到了拒絕；上限可改', async () => {
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        for (let i = 0; i < THREADS_AUTO_DAILY_CAP_DEFAULT; i++) {
            db.autoLog.set(`seed-${i}`, { id: `seed-${i}`, post_id: `p${i}`, action: 'reply', reason: 'x', reply_text: 'x', published_id: 'pub', created_at: NOW - 1000 });
        }
        const env = makeEnv(db);
        installFetch();
        seedDb(db);
        seedHerPost(db);
        const blocked = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(blocked.ok).toBe(false);
        expect(blocked.reason).toContain('daily_cap');
        // 上限改成 6 就放行
        await stateSet(db, 'threads_auto_daily_cap', '6');
        const allowed = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(allowed.ok).toBe(true);
    });

    it('垃圾信息錯誤 → 24 小時 backoff，之後的呼叫直接擋下、不重試發文', async () => {
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        installFetch();
        publishFailBody = { status: 400, body: { error: { code: 368, message: 'The action attempted has been deemed abusive or is otherwise disallowed.' } } };
        seedDb(db);
        seedHerPost(db);
        const r = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(r.ok).toBe(false);
        expect(r.reason).toContain('spam_backoff_24h');
        expect(isSpamRestrictionError({} as any)).toBe(false);
        const config = await getAutoConfig(db, NOW);
        expect(config.backoffUntil).toBe(NOW + 24 * 60 * 60 * 1000);
        expect(config.backoffReason).toContain('spam_restriction');
        // 冷卻期間再叫：直接擋，不會再打模型／發文
        const callsBefore = calls.length;
        seedHerPost(db, { id: 'her-post-2' });
        const blocked = await autoReplyToPost(env, 'her-post-2', {}, deps);
        expect(blocked.ok).toBe(false);
        expect(blocked.reason).toContain('backoff');
        expect(calls.length).toBe(callsBefore);
    });
});

// ─── 5. autoReplyToPost 端到端（mock） ──────────────────────────────────
describe('autoReplyToPost', () => {
    it('dryRun：決策＋起草，但不發文、不吃節流', async () => {
        installFetch();
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        seedDb(db);
        seedHerPost(db);
        const r = await autoReplyToPost(env, 'her-post-1', { dryRun: true }, deps);
        expect(r.ok).toBe(true);
        expect(r.action).toBe('reply');
        expect(r.dryRun).toBe(true);
        expect(r.publishedId).toBeNull();
        expect(r.replyText).toContain('天氣好');
        expect(calls.some((c) => c.url.includes('threads_publish'))).toBe(false);
        expect(db.autoLog.size).toBe(1);
        // 模型由已授權的測試 transport 提供，不取快照或舊預設。
        const juziCall = calls.find((c) => c.url.includes('juziqishui'));
        expect(JSON.parse(juziCall!.init.body).model).toBe('mock-authorized-public-model');
    });

    it('快照沒帶 model 仍使用測試 transport 的模型', async () => {
        installFetch();
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        const snapshot = makeSnapshot({ dialogueApi: undefined } as any);
        snapshot.char.dialogueApi = undefined;
        seedDb(db, snapshot);
        seedHerPost(db);
        const r = await autoReplyToPost(env, 'her-post-1', { dryRun: true }, deps);
        expect(r.ok).toBe(true);
        const juziCall = calls.find((c) => c.url.includes('juziqishui'));
        expect(JSON.parse(juziCall!.init.body).model).toBe('mock-authorized-public-model');
    });

    it('決策 skip：不發文、只記 log', async () => {
        installFetch();
        modelReplyRaw = '{"decision":"skip","reason":"只是路過看看","reply":""}';
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        seedDb(db);
        seedHerPost(db);
        const r = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(r.ok).toBe(true);
        expect(r.action).toBe('skip');
        expect(r.publishedId).toBeNull();
        expect(calls.some((c) => c.url.includes('threads_publish'))).toBe(false);
        expect([...db.autoLog.values()][0].action).toBe('skip');
    });

    it('dryRun 的 reply 不吃每日上限', async () => {
        installFetch();
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        seedDb(db);
        seedHerPost(db);
        const dry = await autoReplyToPost(env, 'her-post-1', { dryRun: true }, deps);
        expect(dry.action).toBe('reply');
        const config = await getAutoConfig(db, NOW);
        expect(config.todayAutoReplies).toBe(0);
    });

    it('決策 dm：不公開回，只記意圖', async () => {
        installFetch();
        modelReplyRaw = '{"decision":"dm","reason":"私下關心比較好","reply":""}';
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        seedDb(db);
        seedHerPost(db);
        const r = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(r.action).toBe('dm');
        expect(calls.some((c) => c.url.includes('threads_publish'))).toBe(false);
    });

    it('發佈成功：去重標記＋下次允許時間往後推（間隔＋抖動）', async () => {
        installFetch();
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        seedDb(db);
        seedHerPost(db);
        const r = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(r.ok).toBe(true);
        expect(r.publishedId).toBeTruthy();
        expect(db.posts.get('her-post-1')!.replied).toBe(1);
        const config = await getAutoConfig(db, NOW);
        expect(config.nextAllowedAt).toBeGreaterThanOrEqual(NOW + THREADS_AUTO_MIN_SPACING_MS);
        // 再叫同一則：已回覆過，拒絕
        const again = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(again.reason).toBe('already_replied');
    });

    it('太舊的貼文不回、不打模型；但 dryRun 可以拿舊貼文測生成', async () => {
        installFetch();
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        seedDb(db);
        seedHerPost(db, { posted_at: NOW - 25 * 60 * 60 * 1000 });
        const r = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(r.action).toBe('skip');
        expect(r.reason).toBe('stale_post');
        expect(calls.some((c) => c.url.includes('juziqishui'))).toBe(false);
        const dry = await autoReplyToPost(env, 'her-post-1', { dryRun: true }, deps);
        expect(dry.action).toBe('reply');
        expect(dry.dryRun).toBe(true);
        expect(dry.publishedId).toBeNull();
    });

    it('沒有快照就報錯、不發文', async () => {
        installFetch();
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        db.botConfig = { owner_user_id: 'U-owner', whitelist: '[]', character_id: 'char-test', enabled: 1 };
        // 刻意不放快照
        seedHerPost(db);
        const r = await autoReplyToPost(env, 'her-post-1', {}, deps);
        expect(r.ok).toBe(false);
        expect(r.reason).toBe('no_snapshot');
        expect(calls.some((c) => c.url.includes('threads_publish'))).toBe(false);
    });

    it('模型回覆超長 → 截到 150 字內的完整句尾', async () => {
        installFetch();
        modelReplyRaw = JSON.stringify({ decision: 'reply', reason: '長', reply: '今天天氣真的很好啊。'.repeat(20) });
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        seedDb(db);
        seedHerPost(db);
        const r = await autoReplyToPost(env, 'her-post-1', { dryRun: true }, deps);
        expect([...(r.replyText ?? '')].length).toBeLessThanOrEqual(150);
        expect(r.replyText!.endsWith('。')).toBe(true);
    });
});

// ─── 6. runThreadsAutoReplies：一次拉取最多一則 ────────────────────────
describe('runThreadsAutoReplies', () => {
    it('兩則新貼文只處理最舊的一則', async () => {
        installFetch();
        const db = new FakeD1();
        await stateSet(db, 'threads_auto_reply_enabled', '1');
        const env = makeEnv(db);
        seedDb(db);
        const posts = [
            { id: 'new-1', account: 'her' as const, username: 'pai_miao', text: '第一則', mediaType: 'TEXT', mediaUrl: null, permalink: '', postedAt: NOW - 2000 },
            { id: 'new-2', account: 'her' as const, username: 'pai_miao', text: '第二則', mediaType: 'TEXT', mediaUrl: null, permalink: '', postedAt: NOW - 1000 },
        ];
        for (const p of posts) {
            db.posts.set(p.id, { ...p, media_type: p.mediaType, media_url: p.mediaUrl, posted_at: p.postedAt, replied: 0, reply_id: null, created_at: NOW });
        }
        const r = await runThreadsAutoReplies(env, posts, deps);
        expect(r.attempted).toBe(1);
        expect(r.results[0].postId).toBe('new-1');
        expect(r.results[0].action).toBe('reply');
        expect(db.posts.get('new-2')!.replied).toBe(0);
    });

    it('開關關著：不打模型、不發文', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        seedDb(db);
        const posts = [{ id: 'new-1', account: 'her' as const, username: 'pai_miao', text: '第一則', mediaType: 'TEXT', mediaUrl: null, permalink: '', postedAt: NOW - 2000 }];
        db.posts.set('new-1', { id: 'new-1', account: 'her', username: 'pai_miao', text: '第一則', media_type: 'TEXT', media_url: null, permalink: '', posted_at: NOW - 2000, replied: 0, reply_id: null, created_at: NOW });
        const r = await runThreadsAutoReplies(env, posts, deps);
        expect(r.results[0].reason).toContain('disabled');
        expect(calls.some((c) => c.url.includes('juziqishui'))).toBe(false);
    });
});

// ─── 7. HTTP 路由 ──────────────────────────────────────────────────────
describe('handleThreadsAutoRequest', () => {
    it('沒帶 token → 401', async () => {
        const db = new FakeD1();
        const env = makeEnv(db);
        const res = await handleThreadsAutoRequest(new Request('https://worker.test/threads-auto-status'), env);
        expect(res!.status).toBe(401);
    });

    it('非 auto 路徑回 null', async () => {
        const db = new FakeD1();
        const env = makeEnv(db);
        const res = await handleThreadsAutoRequest(new Request('https://worker.test/threads-status', { headers: authHeaders }), env);
        expect(res).toBeNull();
    });

    it('status／config／log 路由', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        seedDb(db);
        seedHerPost(db);
        const statusRes = await handleThreadsAutoRequest(new Request('https://worker.test/threads-auto-status', { headers: authHeaders }), env);
        const status = await statusRes!.json() as any;
        expect(status.ok).toBe(true);
        expect(status.autoReply.enabled).toBe(false);
        expect(status.limits.model).toContain('separately authorized provider');
        expect(status.limits.modelFallback).toBeUndefined();

        const configRes = await handleThreadsAutoRequest(new Request('https://worker.test/threads-auto-config', {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: true, dailyCap: 3 }),
        }), env);
        const config = await configRes!.json() as any;
        expect(config.autoReply.enabled).toBe(true);
        expect(config.autoReply.dailyCap).toBe(3);

        const dryRes = await handleThreadsAutoRequest(new Request('https://worker.test/threads-auto-reply', {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ postId: 'her-post-1', dryRun: true }),
        }), env);
        const dry = await dryRes!.json() as any;
        expect(dry.ok).toBe(true);
        expect(dry.action).toBe('reply');
        expect(dry.dryRun).toBe(true);

        const logRes = await handleThreadsAutoRequest(new Request('https://worker.test/threads-auto-log', { headers: authHeaders }), env);
        const log = await logRes!.json() as any;
        expect(log.items).toHaveLength(1);
        expect(log.items[0].post_id).toBe('her-post-1');
    });
});
