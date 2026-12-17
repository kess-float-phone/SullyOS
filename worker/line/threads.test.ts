import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    handleThreadsRequest,
    buildAuthorizeUrl,
    pullHerPosts,
    publishPost,
    waitForContainerReady,
    MetaApiError,
    exchangeCodeForLongLivedToken,
    refreshLongLivedToken,
    resolveToken,
    runThreadsCron,
    splitTextForThread,
    THREADS_MAX_CHARS,
    THREADS_PULL_INTERVAL_MS,
    THREADS_SCOPES_HER,
    THREADS_SCOPES_HIM,
    type ThreadsEnv,
    type D1Database,
} from './src/threads';

// ─── 記憶體假 D1：只支援 threads.ts 實際發出的語句形狀 ──────────────────
type Row = Record<string, any>;

class FakeStmt {
    constructor(private db: FakeD1, private sql: string) {}
    private params: unknown[] = [];
    bind(...a: unknown[]) { this.params = a; return this; }

    /** 解析 INSERT 的 VALUES 清單：`?` 吃下一個 param，字面值（'x'／NULL／數字）直接取值。 */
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
        if (/WHERE COALESCE|WHERE 1 = 1 AND COALESCE|AND COALESCE/i.test(sql)) {
            if ((this.db.kv.get(String(p[p.length - 2]))?.value ?? '') !== p[p.length - 1]) return { success: true, meta: { changes: 0 } };
        }
        if (/INSERT OR REPLACE INTO line_threads_state/i.test(sql)) {
            this.db.kv.set(String(p[0]), { value: String(p[1]), updated_at: Number(p[2]) });
            return { success: true, meta: { changes: 1 } };
        }
        if (/DELETE FROM line_threads_state/i.test(sql)) {
            this.db.kv.delete(String(p[0]));
            return { success: true, meta: { changes: 1 } };
        }
        if (/INSERT OR IGNORE INTO threads_posts/i.test(sql)) {
            const row = sql.includes('SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?')
                ? { id: p[0], account: p[1], username: p[2], text: p[3], media_type: p[4], media_url: p[5], media_urls: p[6], permalink: p[7], posted_at: p[8], replied: 0, reply_id: null, created_at: p[9] }
                : this.insertRow();
            if (this.db.posts.has(String(row.id))) return { success: true, meta: { changes: 0 } };
            this.db.posts.set(String(row.id), row);
            return { success: true, meta: { changes: 1 } };
        }
        if (/UPDATE threads_posts SET account = 'public'/i.test(sql)) {
            const row = this.db.posts.get(String(p[6]));
            if (!row || row.account !== 'him' || row.username.toLowerCase() !== p[7]) return { success: true, meta: { changes: 0 } };
            Object.assign(row, { account: 'public', text: p[0], media_type: p[1], media_url: p[2], media_urls: p[3], permalink: p[4], posted_at: p[5] });
            return { success: true, meta: { changes: 1 } };
        }
        if (/UPDATE threads_posts SET media_url/i.test(sql)) {
            const row = this.db.posts.get(String(p[2]));
            if (!row || row.account !== 'her' || row.username?.toLowerCase() !== p[3] || !['IMAGE', 'CAROUSEL_ALBUM'].includes(row.media_type?.toUpperCase())) {
                return { success: true, meta: { changes: 0 } };
            }
            Object.assign(row, { media_url: p[0], media_urls: p[1] });
            return { success: true, meta: { changes: 1 } };
        }
        if (/UPDATE threads_posts SET media_type/i.test(sql)) {
            const row = this.db.posts.get(String(p[3]));
            if (!row || row.account !== p[4] || row.username?.toLowerCase() !== p[5]) return { success: true, meta: { changes: 0 } };
            Object.assign(row, { media_type: p[0], media_url: p[1], media_urls: p[2] });
            this.db.mediaUpdates++;
            return { success: true, meta: { changes: 1 } };
        }
        if (/DELETE FROM threads_posts WHERE id = \?/i.test(sql)) {
            const row = this.db.posts.get(String(p[0]));
            if (!row || row.account !== p[1] || row.username?.toLowerCase() !== p[2]) return { success: true, meta: { changes: 0 } };
            this.db.posts.delete(String(p[0]));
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
            // SET 子句里的 ? 按出現順序對應 params；WHERE id = ? 是最後一個 param。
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
        return { success: true, meta: { changes: 0 } };
    }

    async first<T = unknown>(): Promise<T | null> {
        const sql = this.sql;
        const p = this.params;
        if (/SELECT id FROM threads_posts WHERE id = /i.test(sql)) {
            const row = this.db.posts.get(String(p[0]));
            return row?.account === 'her' && row.username?.toLowerCase() === p[1] && ['IMAGE', 'CAROUSEL_ALBUM'].includes(row.media_type?.toUpperCase())
                ? {id: row.id} as T : null;
        }
        if (/SELECT account FROM threads_posts WHERE id = /i.test(sql)) {
            const row = this.db.posts.get(String(p[0]));
            const ok = row && ((row.account === 'her' && row.username?.toLowerCase() === p[1]) || (row.account === 'public' && row.username?.toLowerCase() === p[2]));
            return ok ? { account: row.account } as T : null;
        }

        if (/DELETE FROM line_threads_state WHERE key = \? RETURNING value/i.test(sql)) {
            const row = this.db.kv.get(String(p[0]));
            this.db.kv.delete(String(p[0]));
            return row as T | null;
        }
        if (/^SELECT value FROM line_threads_state/i.test(sql)) {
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
        // line_bot_config 表不存在 → 回 null（threads.ts 視為啟用）
        return null;
    }

    async all<T = unknown>(): Promise<{ results: T[] }> {
        const sql = this.sql;
        const p = this.params;
        if (/SELECT \* FROM threads_posts WHERE posted_at > /i.test(sql)) {
            const rows = [...this.db.posts.values()]
                .filter((r) => r.posted_at > Number(p[0]) &&
                    (p.length === 2 || r.username.toLowerCase() === p[r.account === 'her' ? 1 : r.account === 'public' ? 2 : -1]))
                .sort((a, b) => b.posted_at - a.posted_at)
                .slice(0, Number(p[p.length - 1]));
            return { results: rows as T[] };
        }
        if (/SELECT id, media_type, media_url, media_urls, posted_at FROM threads_posts WHERE account = /i.test(sql)) {
            const rows = [...this.db.posts.values()].filter(r => r.account === p[0] && r.username?.toLowerCase() === p[1] && r.posted_at >= Number(p[2]));
            return { results: rows as T[] };
        }
        return { results: [] as T[] };
    }
}

class FakeD1 implements D1Database {
    kv = new Map<string, { value: string; updated_at: number }>();
    posts = new Map<string, Row>();
    outbox = new Map<string, Row>();
    mediaUpdates = 0;
    prepare(q: string) { return new FakeStmt(this, q) as any; }
    async batch(s: any[]) { const out = []; for (const stmt of s) out.push(await stmt.run()); return out; }
    async exec(_q: string) { return {}; }
}

const makeEnv = (db: FakeD1, extra: Partial<ThreadsEnv> = {}): ThreadsEnv => ({
    DB: db,
    THREADS_APP_ID: 'app-123',
    THREADS_APP_SECRET: 'secret-abc',
    THREADS_USER_TOKEN_HER: 'her-secret-token',
    THREADS_USER_TOKEN_HIM: 'him-secret-token',
    LINE_WORKER_TOKEN: 'worker-token',
    ...extra,
});

// ─── mock fetch：按 URL＋Authorization 分流 ─────────────────────────────
interface FetchCall { url: string; init: any }
let calls: FetchCall[] = [];
let herPosts: any[] = [
    { id: 'post-2', text: '第二則', media_type: 'TEXT', permalink: 'https://www.threads.com/t/post-2', timestamp: '2026-12-15T10:00:00Z', username: 'her_name' },
    { id: 'post-1', text: '第一則', media_type: 'TEXT', permalink: 'https://www.threads.com/t/post-1', timestamp: '2026-12-15T09:00:00Z', username: 'her_name' },
];
let publicFixture: { status?: number; body: unknown } = { body: { error: { code: 10 } }, status: 403 };
let refreshShouldFail = false;
/** 容器狀態預檢的回應佇列：測試塞 IN_PROGRESS／ERROR；空了就回 FINISHED。 */
let containerStatusQueue: Array<{ status: string; error_message?: string }> = [];
/** publish 失敗注入：{ status, body }，測錯誤全文捕捉用；null 表示正常發。 */
let publishFailBody: { status: number; body: any } | null = null;

function installFetch(ownPosts?: typeof herPosts) {
    calls = [];
    const fetchMock = vi.fn(async (url: string, init: any = {}) => {
        calls.push({ url, init });
        const auth = init.headers?.Authorization ?? '';
        const u = new URL(url);
        if (u.pathname === '/v1.0/me') {
            return new Response(JSON.stringify(auth.includes('him-secret') || auth.includes('long-him')
                ? { id: '222', username: 'oauth_author_fixture' }
                : { id: '111', username: 'her_name' }));
        }
        if (u.pathname === '/v1.0/profile_posts') return new Response(JSON.stringify(publicFixture.body), { status: publicFixture.status ?? 200 });
        if (u.pathname === '/v1.0/111/threads' && (!init.method || init.method === 'GET')) {
            return new Response(JSON.stringify({ data: ownPosts ?? herPosts }));
        }
        if (u.pathname === '/v1.0/oauth/access_token' && init.method === 'POST') {
            return new Response(JSON.stringify({ access_token: 'short-lived', user_id: 111 }));
        }
        if (u.pathname === '/v1.0/access_token' && u.searchParams.get('grant_type') === 'th_exchange_token') {
            return new Response(JSON.stringify({ access_token: 'long-her', expires_in: 60 * 24 * 3600 }));
        }
        if (u.pathname === '/v1.0/access_token' && u.searchParams.get('grant_type') === 'th_refresh_token') {
            if (refreshShouldFail) return new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token.' } }), { status: 400 });
            return new Response(JSON.stringify({ access_token: 'long-her-new', expires_in: 60 * 24 * 3600 }));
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
        // 容器狀態預檢：GET /v1.0/container-N?fields=id,status,error_message
        if (u.pathname.startsWith('/v1.0/container-') && (!init.method || init.method === 'GET')) {
            const next = containerStatusQueue.shift() ?? { status: 'FINISHED' };
            return new Response(JSON.stringify({ id: u.pathname.split('/').pop(), ...next }));
        }
        // 診斷：用他的 token 讀單則貼文（GET /v1.0/<數字 id>）
        if (/^\/v1\.0\/\d+$/.test(u.pathname) && (!init.method || init.method === 'GET')) {
            const id = u.pathname.split('/').pop()!;
            return new Response(JSON.stringify({ id, text: '昨天開服第一天…', username: 'pai_miao', media_type: 'CAROUSEL_ALBUM', permalink: `https://www.threads.com/t/${id}` }));
        }
        // 診斷：他的 mentions
        if (u.pathname === '/v1.0/me/mentions' && (!init.method || init.method === 'GET')) {
            return new Response(JSON.stringify({ data: [
                { id: 'm-1', text: '@caleb613_xyz', username: 'pai_miao', media_type: 'TEXT', permalink: 'https://www.threads.com/t/m-1' },
                { id: 'm-2', text: 'hello', username: 'fan1', media_type: 'TEXT', permalink: 'https://www.threads.com/t/m-2' },
            ] }));
        }
        return new Response(JSON.stringify({ error: { message: `unexpected ${init.method ?? 'GET'} ${url}` } }), { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

afterEach(() => { vi.unstubAllGlobals(); publicFixture = { body: { error: { code: 10 } }, status: 403 }; refreshShouldFail = false; containerStatusQueue = []; publishFailBody = null; });

describe('splitTextForThread（T7：500 字元上限）', () => {
    it('500 字元內原樣一則', () => {
        expect(splitTextForThread('你好')).toEqual(['你好']);
        expect(splitTextForThread('a'.repeat(THREADS_MAX_CHARS))).toHaveLength(1);
    });
    it('超過就拆成每則 ≤500 字元的串文，不拆代理對', () => {
        const text = '😀'.repeat(600); // 600 個 code point，emoji 各算 1
        const parts = splitTextForThread(text);
        expect(parts.length).toBeGreaterThan(1);
        for (const p of parts) expect([...p].length).toBeLessThanOrEqual(THREADS_MAX_CHARS);
        expect(parts.join('')).toBe(text);
    });
    it('空文案回空陣列', () => {
        expect(splitTextForThread('   ')).toEqual([]);
    });
});

describe('OAuth 與 token 刷新（T1／T5）', () => {
    it('code 換 long-lived token 後寫進 D1，resolveToken 優先讀 D1', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const r = await exchangeCodeForLongLivedToken(env, 'her', 'auth-code', 'https://worker.test/threads-oauth-callback');
        expect(r.accessToken).toBe('long-her');
        expect(r.expiresIn).toBe(60 * 24 * 3600);
        expect(await resolveToken(env, 'her')).toBe('long-her'); // D1 贏過 Secret 初始值
        expect(calls.some((c) => c.url.includes('th_exchange_token'))).toBe(true);
    });

    it('效期還久不刷新；效期 <7 天才刷新並寫回新 token', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        // 先換一次，效期 60 天 → 不刷新
        await exchangeCodeForLongLivedToken(env, 'her', 'code', 'https://worker.test/threads-oauth-callback');
        const before = calls.length;
        expect((await refreshLongLivedToken(env, 'her')).refreshed).toBe(false);
        expect(calls.length).toBe(before);
        // 把效期改成 6 天後 → 刷新
        db.kv.set('threads_token_expires_at_her', { value: String(Date.now() + 6 * 24 * 3600 * 1000), updated_at: Date.now() });
        const r = await refreshLongLivedToken(env, 'her');
        expect(r.refreshed).toBe(true);
        expect(await resolveToken(env, 'her')).toBe('long-her-new');
    });

    it('刷新失敗記 invalid，不靜默失效', async () => {
        installFetch();
        refreshShouldFail = true;
        const db = new FakeD1();
        const env = makeEnv(db);
        db.kv.set('threads_token_her', { value: 'stale', updated_at: Date.now() });
        db.kv.set('threads_token_expires_at_her', { value: String(Date.now() + 1000), updated_at: Date.now() });
        const r = await refreshLongLivedToken(env, 'her');
        expect(r.refreshed).toBe(false);
        expect(db.kv.get('threads_token_status_her')?.value).toBe('invalid');
    });

    it('沒有 token 時 resolveToken 回 null（不編值）', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_USER_TOKEN_HER: undefined });
        expect(await resolveToken(env, 'her')).toBeNull();
    });

    it('他的授權範圍含回別人貼文要的兩個權限（T4，2026-12-15），她的維持唯讀', async () => {
        const scopes = THREADS_SCOPES_HIM.split(',');
        expect(scopes).toContain('threads_manage_mentions');
        expect(scopes).toContain('threads_keyword_search');
        // 原有的四個權限還在。
        expect(scopes).toContain('threads_basic');
        expect(scopes).toContain('threads_content_publish');
        expect(scopes).toContain('threads_manage_replies');
        expect(scopes).toContain('threads_read_replies');
        expect(THREADS_SCOPES_HER).toBe('threads_basic,threads_read_replies');
        // 授權 URL 真的帶上新權限（重授後 token 才會有）。
        const db = new FakeD1();
        const env = makeEnv(db);
        const { url } = await buildAuthorizeUrl(env, 'him', 'https://worker.test/threads-oauth-callback');
        const himScope = new URL(url).searchParams.get('scope') ?? '';
        expect(himScope.split(',')).toContain('threads_manage_mentions');
        expect(himScope.split(',')).toContain('threads_keyword_search');
        const herUrl = (await buildAuthorizeUrl(env, 'her', 'https://worker.test/threads-oauth-callback')).url;
        expect(new URL(herUrl).searchParams.get('scope')).toBe('threads_basic,threads_read_replies');
    });
});

describe('路線 A 拉取（T2）', () => {
    it('拉取寫進 D1，第二次拉取不重複寫入', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const first = await pullHerPosts(env);
        expect(first.pulled).toBe(2);
        expect(first.inserted).toBe(2);
        expect(db.posts.get('post-1')?.text).toBe('第一則');
        const second = await pullHerPosts(env);
        expect(second.inserted).toBe(0);
        expect(db.posts.size).toBe(2);
    });

    it('requests and syncs image-only posts and refreshes an existing URL without re-firing a reply', async () => {
        const image = { id: 'nov5-fixture', media_type: 'IMAGE', text: '', username: 'her_name',
            timestamp: '2026-11-05T07:00:00Z', media_url: 'https://scontent.cdninstagram.com/fixture.jpg?sig=first' };
        const db = new FakeD1();
        const env = makeEnv(db);
        installFetch([image]);
        expect((await pullHerPosts(env)).inserted).toBe(1);
        const api = calls.find(call => new URL(call.url).pathname === '/v1.0/111/threads')!;
        expect(new URL(api.url).searchParams.get('fields')?.split(',')).toContain('media_url');
        const row = db.posts.get(image.id)!;
        expect(row.media_url).toBe(image.media_url);

        Object.assign(row, { media_url: null, replied: 1, reply_id: 'old-reply' });
        image.media_url = 'https://scontent.cdninstagram.com/fixture.jpg?sig=fresh';
        installFetch([image]);
        expect(await pullHerPosts(env)).toMatchObject({ inserted: 0, insertedPosts: [] });
        expect(row).toMatchObject({ media_url: image.media_url, replied: 1, reply_id: 'old-reply' });

        const refreshed = await handleThreadsRequest(new Request('https://worker.test/threads-sync', { headers: { Authorization: 'Bearer worker-token' } }), env);
        expect((await refreshed!.json()).posts).toEqual([expect.objectContaining({
            id: image.id, mediaType: 'IMAGE', mediaUrl: image.media_url, text: '',
        })]);
    });

    it('refreshes a single old owned image and never fetches public or absent posts', async () => {
        const id = '180000000000055';
        const image = { id, media_type: 'IMAGE', username: 'her_name', text: '',
            timestamp: '2026-11-05T07:00:00Z' };
        installFetch([image]);
        const db = new FakeD1();
        const env = makeEnv(db);
        await pullHerPosts(env);
        db.posts.set('180000000000056', {...db.posts.get(id), id: '180000000000056', account: 'public'});
        const mediaUrl = 'https://scontent.cdninstagram.com/old-photo.jpg';
        const fetchMedia = vi.fn(async () => new Response(JSON.stringify({ ...image, media_url: mediaUrl })));
        vi.stubGlobal('fetch', fetchMedia);
        const request = (postId: string) => new Request('https://worker.test/threads-refresh-image', {
            method: 'POST', headers: {Authorization: 'Bearer worker-token'}, body: JSON.stringify({postId}),
        });
        for (const noAccess of ['180000000000056', '180000000000057']) {
            const r = await handleThreadsRequest(request(noAccess), env);
            expect(r?.status).toBe(404);
        }
        expect(fetchMedia).not.toHaveBeenCalled();
        expect((await handleThreadsRequest(request(id), env))?.status).toBe(200);
        expect(fetchMedia).toHaveBeenCalledWith(expect.stringContaining(`/${id}?fields=id,username,media_type,media_url`), expect.anything());
        expect(db.posts.get(id)?.media_url).toBe(mediaUrl);
        expect(db.posts.get('180000000000056')?.media_url).toBeNull();

        fetchMedia.mockResolvedValueOnce(new Response(JSON.stringify({ ...image, username: 'different_owner', media_url: mediaUrl + '?other' })));
        expect((await handleThreadsRequest(request(id), env))?.status).toBe(404);
        expect(db.posts.get(id)?.media_url).toBe(mediaUrl);
    });

    it('沒有她的 token 時拉取失敗並報清楚原因', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_USER_TOKEN_HER: undefined });
        await expect(pullHerPosts(env)).rejects.toThrow('請先連結要讀取的 Threads 帳號');
    });
});

describe('發文（T3／T4／T7）', () => {
    it('單則純文字用 auto_publish_text 一步完成，outbox 記 done', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        const r = await publishPost(env, { text: '測試貼文' });
        expect(r.publishedIds).toEqual(['pub-1']);
        const task = db.outbox.get(r.taskId);
        expect(task?.status).toBe('done');
        expect(task?.published_id).toBe('pub-1');
        // 他自己發的文也進 threads_posts
        expect(db.posts.get('pub-1')?.account).toBe('him');
        expect(db.posts.get('pub-1')?.username).toBe('oauth_author_fixture');
    });

    it('超長文案拆串文：後一則 reply_to 前一則已發布 id', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        const text = '句'.repeat(600);
        const r = await publishPost(env, { text });
        expect(r.publishedIds.length).toBe(2);
        // 第二則容器帶 reply_to_id = 第一則已發布 id
        const containerCalls = calls.filter((c) => c.url.endsWith('/222/threads') && c.init.method === 'POST');
        expect(containerCalls.length).toBe(2);
        expect(JSON.parse(containerCalls[1].init.body).reply_to_id).toBe(r.publishedIds[0]);
    });

    it('回覆去重：同一則貼文只回一次（T4）', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        await pullHerPosts(env);
        const first = await publishPost(env, { text: '回覆妳', replyToId: 'post-1' });
        expect(first.publishedIds).toHaveLength(1);
        expect(db.posts.get('post-1')?.replied).toBe(1);
        await expect(publishPost(env, { text: '再回一次', replyToId: 'post-1' }))
            .rejects.toThrow('已回覆過貼文 post-1');
    });

    it('同一 taskId 重試不重發：已 done 直接回上次結果', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        const r1 = await publishPost(env, { text: '冪等測試', taskId: 'task-1' });
        const callsAfterFirst = calls.length;
        const r2 = await publishPost(env, { text: '冪等測試', taskId: 'task-1' });
        expect(r2.publishedIds).toEqual(r1.publishedIds);
        expect(calls.length).toBe(callsAfterFirst); // 沒再打 API
    });
});

describe('Threads public profile, scoped sync, and disconnect', () => {
    const request = (path: string, body?: unknown, authorized = true) => new Request(`https://worker.test${path}`, {
        ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
        headers: authorized ? { Authorization: 'Bearer worker-token' } : {},
    });
    const call = async (env: ThreadsEnv, path: string, body?: unknown) =>
        (await handleThreadsRequest(request(path, body), env))!;
    const grant = async (env: ThreadsEnv, account = 'her', publicScope = false) => {
        const { authorizeUrl } = await (await call(env, `/threads-oauth-url?account=${account}&public=${publicScope ? '1' : '0'}`)).json() as any;
        return new URL(authorizeUrl);
    };

    it('defaults to own posts even with a previously authorized, ready public profile', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const optedIn = { ...env, THREADS_PUBLIC_PROFILE_ENABLED: 'true' };
        await call(optedIn, '/threads-settings', { publicUsername: 'friend' });
        publicFixture = { body: { data: [{ id: 'public-legacy', username: 'friend' }] } };
        await call(optedIn, '/threads-pull', {});
        expect(db.posts.has('public-legacy')).toBe(true);
        calls.length = 0;
        expect((await grant(env, 'her', true)).searchParams.get('scope')).toBe(THREADS_SCOPES_HER);
        expect((await call(env, '/threads-settings', { publicUsername: 'other' })).status).toBe(403);
        await expect((await call(env, '/threads-settings', { publicUsername: '', autoSyncEnabled: false })).json())
            .resolves.toMatchObject({ autoSyncEnabled: false, publicProfile: { username: 'friend', status: 'disabled' } });
        await expect((await call(env, '/threads-pull', {})).json()).resolves.toMatchObject({
            ok: true, pulled: 2, publicProfile: { username: 'friend', status: 'disabled' },
        });
        expect(calls.some(c => new URL(c.url).pathname.endsWith('/profile_posts'))).toBe(false);
        await expect((await call(env, '/threads-sync')).json()).resolves.toMatchObject({
            publicUsername: null, publicProfile: { username: 'friend', status: 'disabled' },
            posts: [{ id: 'post-2' }, { id: 'post-1' }],
        });
        expect(db.posts.has('public-legacy')).toBe(true);
    });

    it('uses her optional discovery scope, never publishing scopes, and validates authenticated settings', async () => {
        const fetchMock = installFetch();
        const env = { ...makeEnv(new FakeD1()), THREADS_PUBLIC_PROFILE_ENABLED: 'true' };
        expect((await handleThreadsRequest(request('/threads-settings', { publicUsername: 'friend' }, false), env))?.status).toBe(401);
        expect((await call(env, '/threads-settings', { publicUsername: 'https://www.threads.com/@friend' })).status).toBe(400);
        expect((await call(env, '/threads-settings', { publicUsername: 'friend,another' })).status).toBe(400);
        expect((await call(env, '/threads-settings', { autoSyncEnabled: 'false' })).status).toBe(400);
        expect((await grant(env)).searchParams.get('scope')).toBe(THREADS_SCOPES_HER);
        expect((await grant(env, 'her', true)).searchParams.get('scope')).toBe(`${THREADS_SCOPES_HER},threads_profile_discovery`);
        await expect((await call(env, '/threads-settings', { publicUsername: '@Friend', autoSyncEnabled: false })).json()).resolves.toMatchObject({
            publicProfile: { username: 'friend', status: 'pending' }, autoSyncEnabled: false,
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not block or hide her own posts when public discovery is not granted', async () => {
        installFetch();
        const env = { ...makeEnv(new FakeD1()), THREADS_PUBLIC_PROFILE_ENABLED: 'true' };
        await call(env, '/threads-settings', { publicUsername: 'friend' });
        await expect((await call(env, '/threads-pull', {})).json()).resolves.toMatchObject({
            ok: true, pulled: 2, publicProfile: { username: 'friend', status: 'permission_required' },
        });
        await expect((await call(env, '/threads-sync')).json()).resolves.toMatchObject({
            herUsername: 'her_name', publicUsername: null, posts: [{ id: 'post-2' }, { id: 'post-1' }],
        });
    });

    it('loads only the configured public account with her credential, then filters before LIMIT on scope changes', async () => {
        installFetch();
        const db = new FakeD1();
        const env = { ...makeEnv(db), THREADS_PUBLIC_PROFILE_ENABLED: 'true' };
        await call(env, '/threads-settings', { publicUsername: 'friend' });
        db.posts.set('public-1', { id: 'public-1', account: 'him', username: 'friend', replied: 1, reply_id: 'already-replied' });
        publicFixture = { body: { data: [
            { id: 'public-1', username: 'friend', text: '公開貼文' },
            { id: 'unexpected-author', username: 'stranger', text: '別人內容' },
            { id: 'missing-author', text: '無法確認來源' },
        ] } };
        await expect((await call(env, '/threads-pull', {})).json()).resolves.toMatchObject({
            pulled: 3, publicProfile: { username: 'friend', status: 'ready' },
        });
        const discover = calls.find(c => new URL(c.url).pathname === '/v1.0/profile_posts')!;
        expect(new URL(discover.url).searchParams.get('username')).toBe('friend');
        expect(discover.init.headers.Authorization).toBe('Bearer her-secret-token');
        expect(db.posts.has('unexpected-author')).toBe(false);
        expect(db.posts.has('missing-author')).toBe(false);
        await expect((await call(env, '/threads-sync?limit=1')).json()).resolves.toMatchObject({
            publicUsername: 'friend', posts: [{ id: 'public-1', account: 'public', replied: true, replyId: 'already-replied' }],
        });
        await call(env, '/threads-settings', { publicUsername: 'other' });
        db.posts.set('previous-him-post', { id: 'previous-him-post', account: 'him', username: 'fixture', posted_at: Date.now() + 2000 });
        db.posts.set('old-own-identity', { id: 'old-own-identity', account: 'her', username: 'old', posted_at: Date.now() + 1000 });
        await expect((await call(env, '/threads-sync?limit=1')).json()).resolves.toMatchObject({
            publicUsername: null, posts: [{ id: 'post-2', account: 'her' }],
        });
        expect(db.posts.has('public-1')).toBe(true); // scope filtering, never production deletion
    });

    it('does not auto-pull when disabled, still accepts manual pulls, and never feeds public posts into cron auto-reply', async () => {
        installFetch();
        const db = new FakeD1();
        const env = { ...makeEnv(db), THREADS_PUBLIC_PROFILE_ENABLED: 'true' };
        await call(env, '/threads-settings', { publicUsername: 'friend', autoSyncEnabled: false });
        publicFixture = { body: { data: [{ id: 'public-1', username: 'friend' }] } };
        expect((await runThreadsCron(env)).pulled).toBe(0);
        expect(calls.some(c => c.url.includes('/111/threads'))).toBe(false);
        expect((await call(env, '/threads-pull', {})).status).toBe(200);
        await call(env, '/threads-settings', { autoSyncEnabled: true });
        db.kv.delete('last_pull_at');
        db.posts.clear();
        const result = await runThreadsCron(env);
        expect(result.pulled).toBe(3);
        expect(result.newPosts.map(p => p.id)).toEqual(['post-2', 'post-1']);
    });

    it('disconnect blocks legacy tokens and pending OAuth states; deliberate fresh OAuth can reconnect', async () => {
        const fetch = installFetch();
        const env = makeEnv(new FakeD1());
        const stale = (await grant(env)).searchParams.get('state');
        await call(env, '/threads-disconnect', { account: 'her' });
        expect(await resolveToken(env, 'her')).toBeNull();
        expect(await resolveToken(env, 'him')).toBe('him-secret-token');
        expect((await call(env, `/threads-oauth-callback?state=${stale}&code=old`)).status).toBe(400);
        expect(fetch).not.toHaveBeenCalled();
        const fresh = (await grant(env)).searchParams.get('state');
        const callback = await call(env, `/threads-oauth-callback?state=${fresh}&code=new`);
        expect(callback.status).toBe(200);
        expect(await callback.text()).not.toContain('long-her');
        expect(await resolveToken(env, 'her')).toBe('long-her');
    });

    it('a disconnect concurrent with the upstream OAuth exchange does not reactivate credentials', async () => {
        const fetch = installFetch();
        const env = makeEnv(new FakeD1());
        const state = (await grant(env)).searchParams.get('state');
        let release!: (value: Response) => void;
        let started!: () => void;
        const exchangeStarted = new Promise<void>(resolve => { started = resolve; });
        fetch.mockImplementationOnce(async () => {
            started();
            return new Promise<Response>(resolve => { release = resolve; });
        });
        const callback = call(env, `/threads-oauth-callback?state=${state}&code=in-flight`);
        await exchangeStarted;
        await call(env, '/threads-disconnect', { account: 'her' });
        release(new Response(JSON.stringify({ access_token: 'short-lived', user_id: '111' })));
        expect((await callback).status).toBe(502);
        expect(await resolveToken(env, 'her')).toBeNull();
    });
});

describe('handleThreadsRequest 路由', () => {
    const req = (path: string, init: RequestInit = {}) =>
        new Request(`https://worker.test${path}`, init);

    it('非 Threads 路徑回 null（交給 LINE 路由）', async () => {
        installFetch();
        const db = new FakeD1();
        expect(await handleThreadsRequest(req('/line-webhook', { method: 'POST' }), makeEnv(db))).toBeNull();
    });

    it('/threads-status 沒帶 worker token 回 401；帶了回 token 狀態與水位', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const noAuth = await handleThreadsRequest(req('/threads-status'), env);
        expect(noAuth?.status).toBe(401);
        const ok = await handleThreadsRequest(req('/threads-status', { headers: { Authorization: 'Bearer worker-token' } }), env);
        expect(ok?.status).toBe(200);
        const body: any = await ok?.json();
        expect(body.ok).toBe(true);
        expect(body.publishEnabled).toBe(false);
        expect(body.himUsername).toBeNull();
        expect(calls).toHaveLength(0);
        expect(body.tokens.her.configured).toBe(true);
        expect(body.tokens.her.source).toBe('secret'); // 還沒刷新過，Secret 是初始值
        expect(body.routeB.status).toBe('disabled');
    });

    it('預設拒絕發布路由及直接呼叫，均不觸發 Meta', async () => {
        const fetchMock = installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const res = await handleThreadsRequest(req('/threads-publish', {
            method: 'POST', headers: { Authorization: 'Bearer worker-token' }, body: 'not JSON',
        }), env);
        expect(res?.status).toBe(403);
        expect(((await res?.json()) as any).error.code).toBe('threads_publish_disabled');
        await expect(publishPost(env, { text: '不應發出' })).rejects.toThrow('Threads 發布未啟用');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(db.outbox.size).toBe(0);
    });

    it('唯讀模式封鎖發布帳號 OAuth，但仍可授權讀取帳號', async () => {
        const env = makeEnv(new FakeD1());
        const options = { headers: { Authorization: 'Bearer worker-token' } };
        const him = await handleThreadsRequest(req('/threads-oauth-url?account=him', options), env);
        expect(him?.status).toBe(403);
        const her = await handleThreadsRequest(req('/threads-oauth-url?account=her', options), env);
        expect(her?.status).toBe(200);
        const body: any = await her?.json();
        expect(new URL(body.authorizeUrl).searchParams.get('scope')).not.toContain('threads_content_publish');
    });

    it('明確開啟 Threads 發布後由 OAuth 帳號發文，不查 LINE 發布許可', async () => {
        installFetch();
        const db = new FakeD1();
        const prepare = db.prepare.bind(db);
        const statements: string[] = [];
        db.prepare = (sql: string) => { statements.push(sql); return prepare(sql); };
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        const res = await handleThreadsRequest(req('/threads-publish', {
            method: 'POST', headers: { Authorization: 'Bearer worker-token' },
            body: JSON.stringify({ text: '已授權發布' }),
        }), env);
        expect(res?.status).toBe(200);
        expect(statements.every(sql => !sql.includes('line_bot_config'))).toBe(true);
        expect(db.posts.get('pub-1')?.username).toBe('oauth_author_fixture');
    });

    it('/threads-sync 回 D1 的貼文（瀏覽器拉回用）', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        await pullHerPosts(env);
        const res = await handleThreadsRequest(
            req('/threads-sync?since=0', { headers: { 'X-Client-Token': 'worker-token' } }), env);
        const body: any = await res?.json();
        expect(body.ok).toBe(true);
        expect(body.posts).toHaveLength(2);
        expect(body.posts[0].id).toBe('post-2'); // posted_at 倒序
        const filtered = await handleThreadsRequest(
            req(`/threads-sync?since=${Date.parse('2026-12-15T09:30:00Z')}`, { headers: { 'X-Client-Token': 'worker-token' } }), env);
        expect(((await filtered?.json()) as any).posts).toHaveLength(1);
    });

    it('/threads-oauth-callback 用錯 state 拒絕；正確 state 換 token', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const bad = await handleThreadsRequest(req('/threads-oauth-callback?code=x&state=nope'), env);
        expect(bad?.status).toBe(400);
        // 先拿授權 URL 產生合法 state，再回調
        const urlRes = await handleThreadsRequest(
            req('/threads-oauth-url?account=her', { headers: { Authorization: 'Bearer worker-token' } }), env);
        const { authorizeUrl }: any = await urlRes?.json();
        const state = new URL(authorizeUrl).searchParams.get('state')!;
        const good = await handleThreadsRequest(req(`/threads-oauth-callback?code=auth-code&state=${state}`), env);
        expect(good?.status).toBe(200);
        expect(((await good?.json()) as any).account).toBe('her');
        expect(await resolveToken(env, 'her')).toBe('long-her');
    });
});

describe('ensureThreadsSchema 回歸：不用 db.exec() 跑多行 DDL', () => {
    // 2026-12-15 實測：live Worker 上所有 /threads-* 都 500，因為
    // ensureThreadsSchema 用 db.exec(多行 DDL)，Workers 的 D1 exec() 只吃
    // 第一行就報 incomplete input（LINE 組 db.ts 已有同一教訓）。
    // 建表必須逐句 prepare().bind().run()。
    it('exec() 會炸也不影響建表：七句 DDL 各走一次 prepare()（含自主回覆 threads_auto_log）', async () => {
        vi.resetModules();
        const fresh = await import('./src/threads');
        const prepared: string[] = [];
        let execCalls = 0;
        class RecordingD1 extends FakeD1 {
            override prepare(q: string) {
                prepared.push(q);
                return super.prepare(q);
            }
            override async exec(_q: string): Promise<never> {
                execCalls++;
                throw new Error('incomplete input');
            }
        }
        const db = new RecordingD1();
        await fresh.ensureThreadsSchema(db as unknown as D1Database);
        expect(execCalls).toBe(0);
        const ddl = prepared.filter((q) => /CREATE (TABLE|INDEX)/i.test(q));
        expect(ddl).toHaveLength(7);
        expect(ddl.join('\n')).toMatch(/CREATE TABLE IF NOT EXISTS line_threads_state/i);
        expect(ddl.join('\n')).toMatch(/CREATE TABLE IF NOT EXISTS threads_posts/i);
        expect(ddl.join('\n')).toMatch(/CREATE TABLE IF NOT EXISTS threads_outbox/i);
        expect(ddl.join('\n')).toMatch(/CREATE TABLE IF NOT EXISTS threads_auto_log/i);
        expect(ddl.join('\n')).toMatch(/idx_threads_posts_posted_at/i);
        expect(ddl.join('\n')).toMatch(/idx_threads_outbox_created/i);
        expect(ddl.join('\n')).toMatch(/idx_threads_auto_log_created/i);
        // 同一個新模組走完整路由：/threads-status 不再 500
        const env = makeEnv(db);
        const res = await fresh.handleThreadsRequest(
            new Request('https://worker.test/threads-status', { headers: { Authorization: 'Bearer worker-token' } }), env);
        expect(res?.status).toBe(200);
        expect(((await res?.json()) as any).ok).toBe(true);
    });
});

describe('重授權清快取（2026-12-15：her_user_id 快取永不過期 bug）', () => {
    it('先誤授成 caleb613_xyz、重授後拉取改用新帳號的 id（不再拿舊快取 222）', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        // 誤授的殘留：舊 token＋快取的 user id／username 都是 caleb613_xyz 的。
        db.kv.set('threads_token_her', { value: 'stale-token', updated_at: Date.now() });
        db.kv.set('her_user_id', { value: '222', updated_at: Date.now() });
        db.kv.set('her_username', { value: 'caleb613_xyz', updated_at: Date.now() });
        // 重授（OAuth 回呼換 token）：token 寫進 D1 的同時清掉舊快取。
        await exchangeCodeForLongLivedToken(env, 'her', 'auth-code', 'https://worker.test/threads-oauth-callback');
        expect(db.kv.get('her_user_id')).toBeUndefined();
        expect(db.kv.get('her_username')).toBeUndefined();
        // 下次拉取重打 /me：新 token 是她的，id 111，拉 /111/threads，不再拿 222。
        const r = await pullHerPosts(env);
        expect(r.pulled).toBe(2);
        expect(calls.some((c) => new URL(c.url).pathname === '/v1.0/me')).toBe(true);
        expect(calls.some((c) => c.url.includes('/v1.0/111/threads'))).toBe(true);
        expect(calls.some((c) => c.url.includes('/v1.0/222/threads') && (!c.init.method || c.init.method === 'GET'))).toBe(false);
        expect(db.kv.get('her_user_id')?.value).toBe('111');
        expect(db.kv.get('her_username')?.value).toBe('her_name');
    });

    it('他的快取也一樣：重授 him 清掉 his_user_id', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        db.kv.set('his_user_id', { value: '999', updated_at: Date.now() });
        await exchangeCodeForLongLivedToken(env, 'him', 'auth-code', 'https://worker.test/threads-oauth-callback');
        expect(db.kv.get('his_user_id')).toBeUndefined();
    });

    it('刷新同一帳號的 token 保留已驗證身分，不會讓同一份來源快照暫時消失', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        await exchangeCodeForLongLivedToken(env, 'her', 'code', 'https://worker.test/threads-oauth-callback');
        await pullHerPosts(env);
        expect(db.kv.get('her_user_id')?.value).toBe('111');
        db.kv.set('threads_token_expires_at_her', { value: String(Date.now() + 6 * 24 * 3600 * 1000), updated_at: Date.now() });
        expect((await refreshLongLivedToken(env, 'her')).refreshed).toBe(true);
        expect(db.kv.get('her_user_id')?.value).toBe('111');
    });
});

describe('拉取頻率（每天兩次／12 小時）', () => {
    it('THREADS_PULL_INTERVAL_MS 是 12 小時（43200000 ms）', () => {
        expect(THREADS_PULL_INTERVAL_MS).toBe(12 * 60 * 60 * 1000);
    });

    it('/threads-status 回報 pullIntervalMs 43200000', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const res = await handleThreadsRequest(
            new Request('https://worker.test/threads-status', { headers: { Authorization: 'Bearer worker-token' } }), env);
        expect(((await res?.json()) as any).limits.pullIntervalMs).toBe(43200000);
    });
});

describe('runThreadsCron 節流', () => {
    it('12 小時內第二次呼叫不重拉；token 效期還久不刷新', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        const first = await runThreadsCron(env);
        expect(first.pulled).toBe(2);
        expect(first.inserted).toBe(2);
        // 預設唯讀時，只會刷新讀取帳號。
        expect(first.refreshed).toEqual(['her']);
        const fetchCount = calls.length;
        const second = await runThreadsCron(env);
        expect(second.pulled).toBe(0);
        expect(second.refreshed).toEqual([]);
        expect(calls.length).toBe(fetchCount); // 沒再打拉取，也沒刷新 token
    });
});

describe('容器狀態預檢（2026-12-15 T4 診斷）', () => {
    it('FINISHED 直接發：回覆前會先 GET 容器狀態，容器 id 記進 outbox', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        await pullHerPosts(env);
        const r = await publishPost(env, { text: '回覆妳', replyToId: 'post-1' });
        expect(r.publishedIds).toHaveLength(1);
        const statusCalls = calls.filter((c) => c.url.includes('/v1.0/container-') && (!c.init.method || c.init.method === 'GET'));
        expect(statusCalls).toHaveLength(1);
        expect(statusCalls[0].url).toContain('fields=id,status,error_message');
        expect(db.outbox.get(r.taskId)?.container_id).toMatch(/^container-/);
    });

    it('ERROR 直接拋出 error_message，不進 publish', async () => {
        installFetch();
        containerStatusQueue = [{ status: 'ERROR', error_message: 'Reply target unavailable' }];
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        await pullHerPosts(env);
        await expect(publishPost(env, { text: '回覆妳', replyToId: 'post-1', taskId: 'task-err' }))
            .rejects.toThrow('Reply target unavailable');
        expect(calls.some((c) => c.url.endsWith('/222/threads_publish'))).toBe(false);
        const row = db.outbox.get('task-err');
        expect(row?.status).toBe('failed');
        expect(String(row?.error ?? '')).toContain('Reply target unavailable');
    });

    it('EXPIRED 也直接拋出，不無限等', async () => {
        installFetch();
        containerStatusQueue = [{ status: 'EXPIRED' }];
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        await expect(publishPost(env, { text: '回覆妳', replyToId: 'post-1' }))
            .rejects.toThrow('容器狀態異常');
    });

    it('IN_PROGRESS→FINISHED 會等再發（waitForContainerReady 直接測，快進）', async () => {
        installFetch();
        containerStatusQueue = [{ status: 'IN_PROGRESS' }, { status: 'FINISHED' }];
        const db = new FakeD1();
        const env = makeEnv(db);
        const status = await waitForContainerReady(env, 'him-secret-token', 'container-1', { pollIntervalMs: 1, maxWaitMs: 100 });
        expect(status).toBe('FINISHED');
        expect(calls.filter((c) => c.url.includes('/v1.0/container-1'))).toHaveLength(2);
    });

    it('一直 IN_PROGRESS 會逾時（不無限等）', async () => {
        installFetch();
        containerStatusQueue = Array.from({ length: 20 }, () => ({ status: 'IN_PROGRESS' }));
        const db = new FakeD1();
        const env = makeEnv(db);
        await expect(waitForContainerReady(env, 'him-secret-token', 'container-1', { pollIntervalMs: 1, maxWaitMs: 10 }))
            .rejects.toThrow('等待逾時');
    });

    it('查容器狀態本身 404 也帶全文拋出（不當成可發）', async () => {
        installFetch();
        // 'no-such-container' 不符合容器 mock 的路徑前綴，走 mock 的 404 分支，
        // 模擬 Meta 回「容器不存在」：預檢要拋出，而不是當成可發。
        const db = new FakeD1();
        const env = makeEnv(db);
        await expect(waitForContainerReady(env, 'him-secret-token', 'no-such-container', { pollIntervalMs: 1, maxWaitMs: 10 }))
            .rejects.toThrow('查容器狀態失敗');
    });
});

describe('發文錯誤全文（2026-12-15 T4 診斷）', () => {
    it('publish 失敗時 /threads-publish 回 detail（code／subcode／fbtrace_id），outbox 存全文', async () => {
        installFetch();
        publishFailBody = {
            status: 400,
            body: {
                error: { message: 'The requested resource does not exist', code: 100, error_subcode: 33, error_user_title: 'Cannot publish', error_user_msg: 'This post cannot be published.' },
                fbtrace_id: 'TRACE123',
            },
        };
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        await pullHerPosts(env);
        const res = await handleThreadsRequest(
            new Request('https://worker.test/threads-publish', {
                method: 'POST',
                headers: { Authorization: 'Bearer worker-token', 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: '回覆妳', replyToId: 'post-1', taskId: 'task-detail' }),
            }), env);
        expect(res?.status).toBe(502);
        const body: any = await res?.json();
        expect(body.error.code).toBe('publish_failed');
        expect(body.error.message).toContain('The requested resource does not exist');
        expect(body.error.detail.code).toBe(100);
        expect(body.error.detail.error_subcode).toBe(33);
        expect(body.error.detail.fbtrace_id).toBe('TRACE123');
        expect(body.error.detail.httpStatus).toBe(400);
        const row = db.outbox.get('task-detail');
        expect(row?.status).toBe('failed');
        const stored = JSON.parse(String(row?.error ?? '{}'));
        expect(stored.code).toBe(100);
        expect(stored.error_subcode).toBe(33);
        expect(stored.fbtrace_id).toBe('TRACE123');
    });

    it('MetaApiError 帶 detail；一般錯誤沒有 detail 也不破壞回傳形狀', async () => {
        const detail = { httpStatus: 400, message: 'x' };
        const e = new MetaApiError('發文失敗', detail);
        expect(e.message).toContain('發文失敗');
        expect(e.detail).toBe(detail);
        expect(e instanceof Error).toBe(true);
    });
});

describe('GET /threads-diag（唯讀診斷）', () => {
    const req = (path: string, init: RequestInit = {}) =>
        new Request(`https://worker.test${path}`, init);

    it('沒帶 worker token 回 401；帶了回他的 token 讀得到目標貼文＋mentions', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        const noAuth = await handleThreadsRequest(req('/threads-diag?postId=18082709513732236'), env);
        expect(noAuth?.status).toBe(401);
        const ok = await handleThreadsRequest(
            req('/threads-diag?postId=18082709513732236', { headers: { Authorization: 'Bearer worker-token' } }), env);
        expect(ok?.status).toBe(200);
        const body: any = await ok?.json();
        expect(body.ok).toBe(true);
        expect(body.postId).toBe('18082709513732236');
        expect(body.post.status).toBe(200);
        expect(body.post.body.id).toBe('18082709513732236');
        expect(body.post.body.username).toBe('pai_miao');
        expect(body.mentions.status).toBe(200);
        expect(body.mentions.count).toBe(2);
        expect(body.mentions.usernames).toEqual(['pai_miao', 'fan1']);
    });

    it('沒帶 postId 也能只查 mentions；不發文、不建容器、不寫 outbox', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true' });
        const res = await handleThreadsRequest(
            req('/threads-diag', { headers: { Authorization: 'Bearer worker-token' } }), env);
        const body: any = await res?.json();
        expect(body.ok).toBe(true);
        expect(body.post).toBeNull();
        expect(body.postId).toBeNull();
        expect(body.mentions.count).toBe(2);
        expect(calls.some((c) => c.init.method === 'POST')).toBe(false);
        expect(db.outbox.size).toBe(0);
    });

    it('他的 token 沒設定時回 503（不 500）', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db, { THREADS_PUBLISH_ENABLED: 'true', THREADS_USER_TOKEN_HIM: undefined });
        const res = await handleThreadsRequest(
            req('/threads-diag?postId=1', { headers: { Authorization: 'Bearer worker-token' } }), env);
        expect(res?.status).toBe(503);
        expect(((await res?.json()) as any).error.code).toBe('token_missing');
    });
});

describe('ID 精度稽核（2026-12-15 T4 診斷）', () => {
    it('OAuth user_id 當字串回傳：17 位數字不經 JSON number（實測會差 2）', async () => {
        installFetch();
        const db = new FakeD1();
        const env = makeEnv(db);
        // mock 的 OAuth 回應是 user_id: 111（數字）；這裡驗的是型別與取值路徑。
        const r = await exchangeCodeForLongLivedToken(env, 'her', 'auth-code', 'https://worker.test/threads-oauth-callback');
        expect(typeof r.userId).toBe('string');
        expect(r.userId).toBe('111');
        // 精度對照：同一個 17 位數字，JSON number 解析後 BigInt 還原差 2，
        // 字串則原樣保留——所以 userId 必須走字串。
        expect(BigInt(JSON.parse('30018380667757210')).toString()).toBe('30018380667757208');
        expect(BigInt('30018380667757210').toString()).toBe('30018380667757210');
    });

    it('貼文／容器 id 全程字串：D1 欄位 TEXT、程式碼無 Number()/parseInt 轉 id', async () => {
        // 靜態稽核：讀 threads.ts 原始碼，確認沒有對 id 做數字轉換。
        const fs = await import('node:fs');
        const src = fs.readFileSync(new URL('./src/threads.ts', import.meta.url), 'utf8');
        const numericIdConversions = src.split('\n').filter((line: string) =>
            /Number\(\s*(res\.body\.id|post\.id|containerId|replyToId|publishedId|.*\.user_id)/.test(line)
            || /parseInt\(\s*(res\.body\.id|post\.id|containerId|replyToId)/.test(line));
        expect(numericIdConversions).toEqual([]);
        // D1 欄位都是 TEXT。
        expect(src).toMatch(/CREATE TABLE IF NOT EXISTS threads_posts \([\s\S]*?id TEXT PRIMARY KEY/);
        expect(src).toMatch(/reply_to_id TEXT/);
        expect(src).toMatch(/container_id TEXT/);
        expect(src).toMatch(/published_id TEXT/);
    });
});

describe('增量同步、多圖與留言（2026-12-17 Kess 手機回報）', () => {
    const cdn = (name: string) => `https://scontent.cdninstagram.com/${name}.jpg?sig=test`;
    const at = (hour: number) => `2026-12-16T${String(hour).padStart(2, '0')}:00:00Z`;
    const post = (id: string, hour: number, extra: Record<string, unknown> = {}) =>
        ({ id, text: `貼文 ${id}`, media_type: 'TEXT', permalink: `https://www.threads.com/t/${id}`, timestamp: at(hour), username: 'her_name', ...extra });
    const get = (env: ThreadsEnv, path: string) =>
        handleThreadsRequest(new Request(`https://worker.test${path}`, { headers: { Authorization: 'Bearer worker-token' } }), env);

    it('keeps single, carousel and image-only pictures; video children are skipped', async () => {
        installFetch([
            post('single', 3, { media_type: 'IMAGE', media_url: cdn('one') }),
            post('album', 2, { text: '', media_type: 'CAROUSEL_ALBUM', children: { data: [
                { media_type: 'IMAGE', media_url: cdn('a') }, { media_type: 'VIDEO', media_url: 'https://video.cdninstagram.com/v.mp4' },
                { media_type: 'IMAGE', media_url: cdn('b') }, { media_type: 'IMAGE', media_url: 'https://evil.example/c.jpg' },
            ] } }),
            post('pic-only', 1, { text: '', media_type: 'IMAGE', media_url: cdn('only') }),
        ]);
        const db = new FakeD1();
        const env = makeEnv(db);
        await pullHerPosts(env);
        const fields = new URL(calls.find(c => new URL(c.url).pathname === '/v1.0/111/threads')!.url).searchParams.get('fields');
        expect(fields).toContain('children{media_type,media_url}');
        const synced = ((await (await get(env, '/threads-sync?since=0'))!.json()) as any).posts;
        expect(synced.map((p: any) => [p.id, p.mediaUrls])).toEqual([
            ['single', [cdn('one')]], ['album', [cdn('a'), cdn('b')]], ['pic-only', [cdn('only')]],
        ]);
    });

    it('a second pull writes only new posts, refreshes changed media and removes posts deleted on Threads', async () => {
        const db = new FakeD1();
        const env = makeEnv(db);
        installFetch([post('p3', 3), post('p2', 2, { media_type: 'IMAGE', media_url: cdn('old') }), post('p1', 1)]);
        await pullHerPosts(env);
        db.posts.get('p3')!.replied = 1;
        installFetch([post('p4', 4), post('p3', 3), post('p2', 2, { media_type: 'IMAGE', media_url: cdn('old') }), post('p1', 1)]);
        expect((await pullHerPosts(env)).insertedPosts.map(p => p.id)).toEqual(['p4']);
        expect(db.mediaUpdates).toBe(0); // unchanged rows are not rewritten
        // p3 deleted on Threads; p2 got a fresh signed URL.
        installFetch([post('p4', 4), post('p2', 2, { media_type: 'IMAGE', media_url: cdn('new') }), post('p1', 1)]);
        expect((await pullHerPosts(env)).inserted).toBe(0);
        expect([...db.posts.keys()].sort()).toEqual(['p1', 'p2', 'p4']);
        expect(db.posts.get('p2')).toMatchObject({ media_url: cdn('new'), media_urls: JSON.stringify([cdn('new')]) });
    });

    it('only judges deletions inside the page Meta returned, and never on an empty page', async () => {
        const db = new FakeD1();
        const env = makeEnv(db);
        const full = Array.from({ length: 25 }, (_, i) => post(`n${30 - i}`, 0, { timestamp: `2026-12-${String(30 - i).padStart(2, '0')}T00:00:00Z` }));
        db.posts.set('older', { id: 'older', account: 'her', username: 'her_name', posted_at: Date.parse('2026-11-01T00:00:00Z') });
        db.posts.set('public-x', { id: 'public-x', account: 'public', username: 'friend', posted_at: Date.parse('2026-12-29T00:00:00Z') });
        installFetch(full);
        await pullHerPosts(env);
        expect(db.posts.has('older')).toBe(true); // older than a full page: not checked
        expect(db.posts.has('public-x')).toBe(true); // another account is never touched
        installFetch([]);
        await pullHerPosts(env);
        expect(db.posts.size).toBe(27);
    });

    it('reloads every picture of an old carousel on tap', async () => {
        const id = '180000000000077';
        installFetch([post(id, 1, { text: '', media_type: 'CAROUSEL_ALBUM' })]);
        const db = new FakeD1();
        const env = makeEnv(db);
        await pullHerPosts(env);
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id, username: 'her_name', media_type: 'CAROUSEL_ALBUM',
            children: { data: [{ media_type: 'IMAGE', media_url: cdn('x') }, { media_type: 'IMAGE', media_url: cdn('y') }] } }))));
        const res = await handleThreadsRequest(new Request('https://worker.test/threads-refresh-image', {
            method: 'POST', headers: { Authorization: 'Bearer worker-token' }, body: JSON.stringify({ postId: id }),
        }), env);
        expect(await res!.json()).toMatchObject({ ok: true, image: { mediaType: 'CAROUSEL_ALBUM', mediaUrls: [cdn('x'), cdn('y')] } });
        expect(JSON.parse(db.posts.get(id)!.media_urls)).toEqual([cdn('x'), cdn('y')]);
    });

    it('reads comments live only for a synced post in scope, hiding hidden replies', async () => {
        const id = '180000000000088';
        installFetch([post(id, 1)]);
        const db = new FakeD1();
        const env = makeEnv(db);
        await pullHerPosts(env);
        const meta = vi.fn(async (url: string) => new Response(JSON.stringify({ data: [
            { id: 'r1', text: '好看', username: 'Fan_1', timestamp: at(2) },
            { id: 'r2', text: '被隱藏', username: 'troll', timestamp: at(3), hide_status: 'HIDDEN' },
            { id: 'r3', text: '', username: 'fan_2', timestamp: at(4), media_type: 'IMAGE', media_url: cdn('reply') },
        ], paging: { next: 'https://graph.threads.com/next' } })));
        vi.stubGlobal('fetch', meta);
        for (const bad of ['abc', '999', '']) expect((await get(env, `/threads-replies?postId=${bad}`))!.status).toBeGreaterThanOrEqual(400);
        expect(meta).not.toHaveBeenCalled();
        const body = await (await get(env, `/threads-replies?postId=${id}`))!.json() as any;
        const url = new URL(meta.mock.calls[0][0] as string);
        expect(url.pathname).toBe(`/v1.0/${id}/replies`);
        expect(url.searchParams.get('reverse')).toBe('false');
        expect(body).toMatchObject({ ok: true, more: true, replies: [
            { id: 'r1', username: 'fan_1', text: '好看' }, { id: 'r3', username: 'fan_2', text: '', mediaUrls: [cdn('reply')] },
        ] });
        expect(body.replies).toHaveLength(2);
        expect(db.posts.size).toBe(1); // comments are not stored
    });
});
