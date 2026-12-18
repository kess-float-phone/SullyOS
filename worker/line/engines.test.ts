import { writeLineProvider } from './src/provider';
// worker/line/engines.test.ts
// §7 引擎真 SQL 測試：node:sqlite 當 D1 adapter。
// 驗人格決策解析、日記＋時間線、社群建議 dry-run（不發文不發送）、
// 包裹 watcher、粗粒度位置（座標拒收）、天氣／搜尋無 key 時回 not-configured。
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    activityBlockForHour,
    checkPackages,
    decideAction,
    formatSearchBackground,
    getLifeStatus,
    getLocationState,
    getWeather,
    handleEnginesRequest,
    listPackages,
    parsePersonalityDecision,
    searchBackground,
    setLocationState,
    suggestSocialShare,
    watchPackage,
    writeDiary,
    type EnginesEnv,
} from './src/engines';
import { ensureProactiveSchema, listMemoryItems, setProactiveDailyCap, setProactiveEnabled } from './src/proactive';
import { putSnapshot, setBotConfigFields, type SqlExecutor } from './src/db';
import type { LineSnapshot } from './src/types';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const makeDb = (): { db: InstanceType<typeof DatabaseSync>; adapter: SqlExecutor } => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE IF NOT EXISTS line_threads_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
    // 同上：threads.ts 的 once 旗標會讓後面的新 DB 跳過建 threads_posts，測試先手動建好。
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

const NOW_DAY = new Date('2026-12-16T10:00:00+08:00').getTime();

const snapshot = (): LineSnapshot => ({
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
    dialogueApi: { model: '[热红酒]gemini-3.1-pro-preview', temperature: 0.7, maxTokens: 1000 },
});

const seedSnapshot = async (adapter: SqlExecutor) => {
    await ensureProactiveSchema(adapter);
    await setBotConfigFields(adapter, { character_id: 'char-xia', owner_user_id: 'U123' }, NOW_DAY);
    await putSnapshot(adapter, snapshot(), NOW_DAY);
    await writeLineProvider({ DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') }, snapshot().characterId, { baseUrl:'https://juziqishui.org/v1', apiKey:'fixture-provider-key', model:snapshot().dialogueApi!.model! });
};

const modelFetch = (decisionJson: string, counter: { juzi: number; external: number }) =>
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
        counter.external += 1;
        throw new Error(`unexpected external fetch: ${u}`);
    }) as unknown as typeof fetch;

describe('人格決策解析', () => {
    it('合法 JSON 通過；垃圾／空回覆的 reply 一律變 skip；wait 帶 deferMinutes', () => {
        const ok = parsePersonalityDecision(JSON.stringify({ action: 'reply', reply: '在，怎麼啦？', reason: '她在叫我', deferMinutes: 0 }));
        expect(ok.action).toBe('reply');
        expect(parsePersonalityDecision('今天天氣很好').action).toBe('skip');
        expect(parsePersonalityDecision(JSON.stringify({ action: 'reply', reply: '', reason: 'x' })).action).toBe('skip');
        const wait = parsePersonalityDecision(JSON.stringify({ action: 'wait', reply: '', reason: '晚點再說', deferMinutes: 120 }));
        expect(wait.action).toBe('wait');
        expect(wait.deferMinutes).toBe(120);
    });
});

describe('§7.1 自主生活：日記＋時間線', () => {
    it('作息區塊按台北小時推導', () => {
        expect(activityBlockForHour(6).block).toBe('morning');
        expect(activityBlockForHour(10).block).toBe('forenoon');
        expect(activityBlockForHour(13).block).toBe('noon');
        expect(activityBlockForHour(16).block).toBe('afternoon');
        expect(activityBlockForHour(20).block).toBe('evening');
        expect(activityBlockForHour(23).block).toBe('night');
    });

    it('日記寫入＋life-status 含未完成的事', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const entry = await writeDiary(adapter, '今天她說上班好煩，我記下了。', 'daily', NOW_DAY);
        expect(entry.dateKey).toBe('2026-12-16');
        const status = await getLifeStatus(adapter, NOW_DAY);
        expect(status.activityBlock).toBe('forenoon');
        expect(status.todayDiary).toHaveLength(1);
        expect(status.unfinishedCount).toBe(0);
    });
});

describe('§7.2 人格決策引擎 dry-run', () => {
    it('threads-post 決策拒絕使用私聊 BYOK，不碰模型或寫記憶', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const counter = { juzi: 0, external: 0 };
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as EnginesEnv;
        const r = await decideAction(env,
            { kind: 'threads-post', text: '上班好煩，想辭職', postUsername: 'pai_miao' },
            { fetchFn: modelFetch(JSON.stringify({ action: 'remember', reply: '她今天說上班好煩、想辭職', reason: '公開追問不好，先記下', deferMinutes: 0 }), counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r.ok).toBe(false);
        expect(r.reason).toContain('threads_provider_not_authorized');
        expect(counter.juzi).toBe(0);
        expect(counter.external).toBe(0);
        const mems = await listMemoryItems(adapter, 0);
        expect(mems.some((m) => m.content.includes('想辭職'))).toBe(false);
    });

    it('line-message 決策 wait：帶 deferMinutes，不發送', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const counter = { juzi: 0, external: 0 };
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as EnginesEnv;
        const r = await decideAction(env,
            { kind: 'line-message', text: '晚點再聊' },
            { fetchFn: modelFetch(JSON.stringify({ action: 'wait', reply: '', reason: '她在忙，晚點再說', deferMinutes: 120 }), counter), now: () => NOW_DAY, retryDelays: [] });
        expect(r.action).toBe('wait');
        expect(r.deferMinutes).toBe(120);
        expect(counter.external).toBe(0);
    });
});

describe('§7.2 決策提示用角色自己的名字', () => {
    it('line-message 的 task 說「你是<角色名>」，不寫死夏以晝', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const renamed = snapshot();
        renamed.char = { ...renamed.char, name: '黎深' };
        await putSnapshot(adapter, renamed, NOW_DAY);
        const bodies: string[] = [];
        const counter = { juzi: 0, external: 0 };
        const inner = modelFetch(JSON.stringify({ action: 'skip', reply: '', reason: '不用回', deferMinutes: 0 }), counter);
        const fetchFn = (async (url: string | URL, init?: RequestInit) => {
            bodies.push(String(init?.body ?? ''));
            return inner(url, init);
        }) as unknown as typeof fetch;
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as EnginesEnv;
        await decideAction(env, { kind: 'line-message', text: '在嗎' }, { fetchFn, now: () => NOW_DAY, retryDelays: [] });
        expect(counter.juzi).toBe(1);
        expect(bodies.join('')).toContain('你是黎深，在 LINE 私訊裡回她');
        expect(bodies.join('')).not.toContain('你是夏以晝，在 LINE');
    });
});

describe('§7.3 社群行動 dry-run', () => {
    it('沒有她的貼文就直說沒有；有貼文時挑一則起草，不對外發請求', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const env = { DB: adapter, LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901') } as unknown as EnginesEnv;
        const empty = await suggestSocialShare(env);
        expect(empty.reason).toBe('no_her_posts');

        // 直接寫一則她的貼文進 threads_posts。
        await adapter.prepare(
            `INSERT INTO threads_posts (id, account, username, text, media_type, media_url, permalink, posted_at, replied, reply_id, created_at)
             VALUES (?, 'her', 'pai_miao', '今天看到兩隻貓打架，笑死', 'TEXT', NULL, 'https://threads.net/t/1', ?, 0, NULL, ?)`,
        ).bind('post-1', NOW_DAY - 3600 * 1000, NOW_DAY).run();
        const counter = { juzi: 0, external: 0 };
        const r = await suggestSocialShare(env, {
            fetchFn: modelFetch(JSON.stringify({ postIndex: 1, draft: '妳看這個，兩隻貓打架，跟我們家那兩隻一模一樣。', reason: '她會喜歡' }), counter),
            now: () => NOW_DAY, retryDelays: [],
        });
        expect(r.ok).toBe(true);
        expect(r.postId).toBe('post-1');
        expect(r.draft).toContain('兩隻貓打架');
        expect(counter.external).toBe(0);
    });
});

describe('§7.4 現實感知', () => {
    it('包裹 watcher：登記＋列出；沒接追蹤 API，check 回 not-configured', async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const row = await watchPackage(adapter, 'TB123456', '菜鳥集運', '淘寶件', NOW_DAY);
        expect(row.trackingNo).toBe('TB123456');
        expect(row.status).toBe('watching');
        expect(await listPackages(adapter)).toHaveLength(1);
        const checked = await checkPackages(adapter);
        expect(checked.checked).toBe(false);
        expect(checked.reason).toBe('no_tracker_configured');
    });

    it('位置：座標拒收；粗粒度狀態可存可讀', async () => {
        const { adapter } = makeDb();
        await expect(setLocationState(adapter, { home: 'home', inTaiwan: true, latitude: 22.99, longitude: 120.19 }, NOW_DAY))
            .rejects.toThrow('coordinates_not_accepted');
        const state = await setLocationState(adapter, { home: 'away', inTaiwan: false }, NOW_DAY);
        expect(state).toEqual({ home: 'away', inTaiwan: false, updatedAt: NOW_DAY });
        expect(await getLocationState(adapter)).toEqual({ home: 'away', inTaiwan: false, updatedAt: NOW_DAY });
    });

    it('天氣／搜尋沒 key 時回 not-configured，不對外發請求', async () => {
        const env = { DB: makeDb().adapter } as unknown as EnginesEnv;
        const weather = await getWeather(env, '台南');
        expect(weather.configured).toBe(false);
        expect(weather.reason).toBe('no_weather_key_configured');
        const search = await searchBackground(env, '貓');
        expect(search.configured).toBe(false);
        expect(search.reason).toBe('no_search_key_configured');
    });

    it('搜尋背景段落絕不出現禁用的說法', () => {
        const bg = formatSearchBackground([
            { title: '貓', url: 'https://example.com', description: '貓是一種動物。' },
        ]);
        expect(bg).toContain('貓是一種動物');
        expect(bg).not.toMatch(/根據搜尋結果|資料顯示|我剛查了一下/);
        expect(formatSearchBackground([])).toBe('');
    });
});

describe('POST /social-suggest 節流（與主動訊息同一套）', () => {
    afterEach(() => { vi.useRealTimers(); });
    const call = (env: EnginesEnv) => handleEnginesRequest(new Request('https://w/social-suggest', {
        method: 'POST', headers: { Authorization: 'Bearer tok-123', 'Content-Type': 'application/json' }, body: '{}',
    }), env);
    const setup = async () => {
        const { adapter } = makeDb();
        await seedSnapshot(adapter);
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123' } as unknown as EnginesEnv;
        return { adapter, env };
    };

    it('主動訊息沒開：429 wait proactive_disabled，不叫模型', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW_DAY);
        const { env } = await setup();
        const res = await call(env);
        expect(res?.status).toBe(429);
        const body = await res!.json() as { ok: boolean; decision: string; reason: string; draft: unknown };
        expect(body).toMatchObject({ ok: false, decision: 'wait', reason: 'proactive_disabled', draft: null });
    });

    it('安靜時段（預設台北 0–7 點）：429 quiet_hours_taipei', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-16T03:00:00+08:00'));
        const { adapter, env } = await setup();
        await setProactiveEnabled(adapter, true);
        const body = await (await call(env))!.json() as { reason: string };
        expect(body.reason).toBe('quiet_hours_taipei');
    });

    it('今日已達上限：429 daily_cap_reached；放行時才進到挑貼文', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW_DAY);
        const { adapter, env } = await setup();
        await setProactiveEnabled(adapter, true);
        await setProactiveDailyCap(adapter, 0);
        const capped = await call(env);
        expect(capped?.status).toBe(429);
        expect((await capped!.json() as { reason: string }).reason).toBe('daily_cap_reached_0/0');

        await setProactiveDailyCap(adapter, 3);
        const passed = await call(env);
        // 節流放行 → 進 suggestSocialShare；沒有她的貼文就在叫模型前停下。
        expect(passed?.status).toBe(502);
        expect((await passed!.json() as { reason: string }).reason).toBe('no_her_posts');
    });
});

describe('HTTP 路由', () => {
    it('沒 token 回 401；位置帶座標回 400 coordinates_not_accepted', async () => {
        const { adapter } = makeDb();
        const env = { DB: adapter, LINE_WORKER_TOKEN: 'tok-123' } as unknown as EnginesEnv;
        const noAuth = await handleEnginesRequest(
            new Request('https://w/life-status', { method: 'GET' }), env);
        expect(noAuth?.status).toBe(401);

        const token = { headers: { Authorization: 'Bearer tok-123', 'Content-Type': 'application/json' } };
        const badLoc = await handleEnginesRequest(
            new Request('https://w/location-state', { method: 'POST', headers: token.headers, body: JSON.stringify({ home: 'home', inTaiwan: true, latitude: 1, longitude: 2 }) }), env);
        expect(badLoc?.status).toBe(400);
        const badBody = await badLoc!.json() as { error: { code: string } };
        expect(badBody.error.code).toBe('coordinates_not_accepted');

        const pkg = await handleEnginesRequest(
            new Request('https://w/package-status', { method: 'GET', headers: token.headers }), env);
        const pkgBody = await pkg!.json() as { checked: boolean; reason: string };
        expect(pkgBody.checked).toBe(false);
        expect(pkgBody.reason).toBe('no_packages_tracked');
    });
});
