/**
 * §7 引擎（第二階段，2026-12-16）：自主生活／人格決策／社群行動／現實感知。
 *
 * 全部是 Worker 內的獨立引擎，不動 SullyOS／float 內部記憶系統，
 * 不動 LINE 回覆主路徑與 threadsAuto（只復用它們的模式）。
 * 決策一律由模型＋角色狀態生成，絕不是隨機機率。
 *
 *  - §7.1 自主生活：私人日記（diary_entries）＋獨立時間線（台北時間推導的
 *    作息區塊＋今日日記＋未完成的事）＋長期記憶（復用 proactive 的 memory_items）。
 *  - §7.2 人格決策：獨立決策迴路 decideAction——看到一件事，可以公開回、
 *    改走 LINE 私訊、只記住不說、晚點再說、或不做；晚點再說帶 deferMinutes。
 *  - §7.3 社群行動：從她最近的 Threads 貼文裡挑她會喜歡的、起草 LINE 私訊
 *    分享（dry-run 只決策不起草外發送）；記住共同笑點進 memory_items kind='joke'。
 *  - §7.4 現實感知：包裹只做到集運倉到貨通知的 watcher 登記（目前沒有在途包裹，
 *    不接付費追蹤 API）；位置只存粗粒度狀態（在家／出門、台灣／離開台灣），
 *    絕不收連續 GPS／座標；天氣走 CWA 或 OpenWeatherMap 免費額度（沒 key 就
 *    回 not-configured，不硬查、不付費）。
 *  - §7.4.3 搜尋：Brave Search 免費額度，結果以「背景知識」形式揉進 prompt，
 *    絕不出現「根據搜尋結果」「資料顯示」「我剛查了一下」。
 *
 * 驗證原則：不發文、不發 LINE、不申訴。/social-share 需要 {confirm:true}
 * 才會真的 Push——本階段不實測它，只驗 dry-run。
 */

import { memoryBinding, type MemoryBinding } from './memoryScope';
import { buildDialogueRequestBody, callLineChat } from './llm';
import { buildLineCharacterRequest, buildThreadsCharacterRequest } from './context';
import { getBotConfig, getSnapshot, type SqlExecutor } from './db';
import { truncateLineReply } from './line-protocol';
import { ensureProactiveSchema, extractJsonObject, getProactiveConfig, listMemoryContext, proactiveThrottleBlock, sendProactivePush, taipeiParts, upsertMemoryItems, type ProactiveEnv } from './proactive';
import { ensureThreadsSchema, formatHerThreadsPosts, listHerRecentThreadsPosts, stateGet, stateSet, workerTokenOk, type ThreadsEnv } from './threads';
import type { D1Database, LineEnv } from './types';

export type EnginesEnv = LineEnv & ThreadsEnv & ProactiveEnv;

const ENGINES_SCHEMA_STATEMENTS: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS diary_entries (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
    `CREATE INDEX IF NOT EXISTS idx_diary_date ON diary_entries(date_key, created_at)`,
    `CREATE TABLE IF NOT EXISTS packages (
    tracking_no TEXT PRIMARY KEY,
    carrier TEXT NOT NULL,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'watching',
    last_checked_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
    `CREATE TABLE IF NOT EXISTS social_log (
    id TEXT PRIMARY KEY,
    post_id TEXT,
    action TEXT NOT NULL,
    draft TEXT,
    reason TEXT,
    sent INTEGER NOT NULL DEFAULT 0,
    dry_run INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
];

const ensuredEnginesDbs = new WeakMap<object, boolean>();

export async function ensureEnginesSchema(db: SqlExecutor): Promise<void> {
    if (ensuredEnginesDbs.has(db as object)) return;
    await ensureProactiveSchema(db);
    await ensureThreadsSchema(db as unknown as D1Database);
    for (const statement of ENGINES_SCHEMA_STATEMENTS) {
        await db.prepare(statement).bind().run();
    }
    ensuredEnginesDbs.set(db as object, true);
}

const uuid = () =>
    globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// ─── §7.1 自主生活：私人日記＋獨立時間線 ──────────────────────────────────

export interface DiaryEntry {
    id: string;
    dateKey: string;
    kind: string;
    content: string;
    createdAt: number;
}

export async function writeDiary(
    db: SqlExecutor,
    content: string,
    kind = 'daily',
    now: number = Date.now(),
): Promise<DiaryEntry> {
    await ensureEnginesSchema(db);
    const entry: DiaryEntry = {
        id: `diary_${uuid()}`,
        dateKey: taipeiParts(now).dateKey,
        kind,
        content: content.trim().slice(0, 2000),
        createdAt: now,
    };
    await db.prepare(
        `INSERT INTO diary_entries (id, date_key, kind, content, created_at) VALUES (?, ?, ?, ?, ?)`,
    ).bind(entry.id, entry.dateKey, entry.kind, entry.content, entry.createdAt).run();
    return entry;
}

export async function listDiary(db: SqlExecutor, dateKey: string, limit = 20): Promise<DiaryEntry[]> {
    await ensureEnginesSchema(db);
    const { results } = await db.prepare(
        `SELECT id, date_key AS dateKey, kind, content, created_at AS createdAt
         FROM diary_entries WHERE date_key = ? ORDER BY created_at DESC LIMIT ?`,
    ).bind(dateKey, Math.min(Math.max(limit, 1), 100)).all<DiaryEntry>();
    return results;
}

/** 台北時間推導的作息區塊（獨立時間線：即使她離線，他那邊的時間也在走）。 */
export function activityBlockForHour(hour: number): { block: string; activity: string } {
    if (hour >= 5 && hour < 9) return { block: 'morning', activity: '早上：晨跑、早餐、準備出門' };
    if (hour >= 9 && hour < 12) return { block: 'forenoon', activity: '上午：艦隊值班、訓練' };
    if (hour >= 12 && hour < 14) return { block: 'noon', activity: '中午：午餐、休息一下' };
    if (hour >= 14 && hour < 18) return { block: 'afternoon', activity: '下午：巡航、處理公務' };
    if (hour >= 18 && hour < 22) return { block: 'evening', activity: '晚上：晚餐、想她' };
    return { block: 'night', activity: '深夜：休息' };
}

export interface LifeStatus {
    taipeiNow: string;
    activityBlock: string;
    activity: string;
    todayDiary: DiaryEntry[];
    unfinishedCount: number;
    unfinished: Array<{ id: string; content: string; source: string }>;
}

export async function getLifeStatus(db: SqlExecutor, now: number = Date.now(), enforcedOwner?: string, memoryDisabled = false): Promise<LifeStatus> {
    await ensureEnginesSchema(db);
    const binding = memoryDisabled ? null : memoryBinding(await getBotConfig(db), enforcedOwner);
    const taipei = taipeiParts(now);
    const activity = activityBlockForHour(taipei.hour);
    const todayDiary = await listDiary(db, taipei.dateKey, 10);
    const memories = await listMemoryContext(db, binding);
    const unfinished = memories.filter((m) => m.kind === 'unfinished')
        .map((m) => ({ id: m.id, content: m.content, source: m.source }));
    return {
        taipeiNow: taipei.label,
        activityBlock: activity.block,
        activity: activity.activity,
        todayDiary,
        unfinishedCount: unfinished.length,
        unfinished,
    };
}

const engineMemoryBinding = (env: EnginesEnv, config: Awaited<ReturnType<typeof getBotConfig>>): MemoryBinding | null =>
    env.LINE_SCOPED_MEMORY_DISABLED === 'true' ? null : memoryBinding(config, env.LINE_OWNER_USER_ID?.trim());

// ─── §7.2 人格決策引擎（獨立決策迴路） ────────────────────────────────────

export type PersonalityAction = 'reply' | 'dm' | 'remember' | 'wait' | 'skip';
export type DecisionEventKind = 'threads-post' | 'line-message' | 'note';

export interface ParsedPersonalityDecision {
    action: PersonalityAction;
    reply: string;
    reason: string;
    /** 晚點再說：幾分鐘後再處理（action='wait' 時參考用）。 */
    deferMinutes: number;
}

/**
 * 模型輸出必須是單一 JSON；解析失敗／action 不在集合內／reply 卻沒文字
 * → 一律當 skip（不做），絕不把解析失敗的原文當回覆發出去。
 */
export function parsePersonalityDecision(raw: string): ParsedPersonalityDecision {
    const obj = extractJsonObject(raw);
    if (!obj) return { action: 'skip', reply: '', reason: 'decision_parse_failed', deferMinutes: 0 };
    const a = typeof obj?.action === 'string' ? obj.action : '';
    if (a !== 'reply' && a !== 'dm' && a !== 'remember' && a !== 'wait' && a !== 'skip') {
        return { action: 'skip', reply: '', reason: 'decision_parse_failed', deferMinutes: 0 };
    }
    const reply = typeof obj?.reply === 'string' ? obj.reply.trim() : '';
    const reason = typeof obj?.reason === 'string' && obj.reason.trim() ? obj.reason.trim().slice(0, 200) : a;
    const deferMinutes = Number.isFinite(obj?.deferMinutes) && (obj.deferMinutes as number) > 0
        ? Math.min(Math.floor(obj.deferMinutes as number), 60 * 24) : 0;
    if (a === 'reply' && !reply) return { action: 'skip', reply: '', reason: 'decision_empty_reply', deferMinutes: 0 };
    if (a === 'dm' && !reply) return { action: 'skip', reply: '', reason: 'decision_empty_dm', deferMinutes: 0 };
    return { action: a, reply, reason, deferMinutes };
}

export interface DecideActionDeps {
    fetchFn?: typeof fetch;
    now?: () => number;
    retryDelays?: number[];
}

export interface DecideActionResult {
    ok: boolean;
    action: PersonalityAction;
    /** reply／dm 時是起草的文字（截到 150 字內）；remember 時是記下的要點。 */
    reply: string | null;
    reason: string;
    deferMinutes: number;
    dryRun?: boolean;
    rawPreview?: string | null;
}

/**
 * 對一件事跑一次人格決策（dry-run 專用入口，不發文、不發 LINE）。
 * - threads-post：公開場景（buildThreadsCharacterRequest，私聊內容不進公開回覆）。
 * - line-message／note：私聊場景（buildLineCharacterRequest）。
 * action='remember' 時把要點寫進 memory_items（kind='fact'，source 依事件來源），
 * 其餘 action 只回決策、不寫庫、不發送。
 */
export async function decideAction(
    env: EnginesEnv,
    input: { kind: DecisionEventKind; text: string; source?: string; postUsername?: string },
    deps: DecideActionDeps = {},
): Promise<DecideActionResult> {
    const fetchFn = deps.fetchFn ?? fetch;
    const now = deps.now ? deps.now() : Date.now();
    await ensureEnginesSchema(env.DB);
    const text = (input.text ?? '').trim();
    if (!text) return { ok: false, action: 'skip', reply: null, reason: 'empty_event', deferMinutes: 0, dryRun: true };

    const botConfig = await getBotConfig(env.DB);
    const binding = engineMemoryBinding(env, botConfig);
    const characterId = botConfig.character_id;
    if (!characterId) return { ok: false, action: 'skip', reply: null, reason: 'no_character_bound', deferMinutes: 0, dryRun: true };
    const snapshot = await getSnapshot(env.DB, characterId, env.LINE_MEMORY_CUTOVER_MS !== undefined);
    if (!snapshot) return { ok: false, action: 'skip', reply: null, reason: 'no_snapshot', deferMinutes: 0, dryRun: true };

    const isPublic = input.kind === 'threads-post';
    const task = isPublic
        ? [
            `她剛發了一則 Threads 貼文：\n${text}`,
            `你是${snapshot.char.name}，在公開留言區回她。先判斷要不要做、做什麼，再決定說什麼。`,
            '可以不回（skip）；想私下關心就選 dm（不要把私事寫進公開回覆）；想記住但現在不說選 remember；想晚點再說選 wait（附 deferMinutes）；真的值得公開回才選 reply。',
            '只輸出 JSON，不要輸出其他文字：{"action":"reply"|"dm"|"remember"|"wait"|"skip","reply":"要說的話（reply／dm 時必填；remember 時是記下的要點；其餘空字串）","reason":"一句話原因","deferMinutes":0}。',
        ].join('\n')
        : [
            `這是她剛傳來的訊息／你剛注意到的事：\n${text}`,
            `你是${snapshot.char.name}，在 LINE 私訊裡回她。先判斷要不要做、做什麼，再決定說什麼。`,
            '可以不回（skip）；想記住但現在不說選 remember；想晚點再說選 wait（附 deferMinutes）；值得回才選 reply。dm 在私聊場景裡等同 reply（都是私下說），不要選 dm。',
            '只輸出 JSON，不要輸出其他文字：{"action":"reply"|"remember"|"wait"|"skip","reply":"要說的話（reply 時必填；remember 時是記下的要點；其餘空字串）","reason":"一句話原因","deferMinutes":0}。',
        ].join('\n');
    const messages = isPublic
        ? buildThreadsCharacterRequest(snapshot, [{ role: 'user', content: task }], { postUsername: input.postUsername })
        : buildLineCharacterRequest(snapshot, [{ role: 'user', content: task }]);
    const dialogueApi = snapshot.dialogueApi || snapshot.char.dialogueApi || {};
    const buildBody = (model: string) => buildDialogueRequestBody(
        { ...dialogueApi, model, temperature: 0.7, maxTokens: 1000 },
        false,
        messages,
    );

    let raw: string;
    try {
        const result = await callLineChat(env, characterId, buildBody, fetchFn, { retryDelays: deps.retryDelays ?? [5000], publicThreads: isPublic });
        raw = result.text;
    } catch (e) {
        return { ok: false, action: 'skip', reply: null, reason: `llm_failed:${e instanceof Error ? e.message : String(e)}`.slice(0, 500), deferMinutes: 0, dryRun: true };
    }
    const parsed = parsePersonalityDecision(raw);
    const rawPreview = parsed.reason === 'decision_parse_failed' ? raw.slice(0, 500) : null;
    if (rawPreview) console.log('[decision] parse failed, raw:', rawPreview);
    const reply = parsed.action === 'reply' || parsed.action === 'dm'
        ? truncateLineReply(parsed.reply) : parsed.reply || null;

    if (parsed.action === 'remember' && reply) {
        // 記住：只存提煉後的要點（絕不存逐字對話），來源標清楚。
        const saved = await upsertMemoryItems(env.DB, [{
            id: `decision-${input.kind}-${uuid()}`,
            kind: 'fact',
            source: input.kind === 'threads-post' ? 'threads' : 'line',
            content: reply.slice(0, 1000),
        }], now, binding);
        if (saved.upserted + saved.updated === 0) {
            return { ok: false, action: 'skip', reply: null, reason: 'memory_write_not_applied', deferMinutes: 0, dryRun: true };
        }
    }
    return { ok: true, action: parsed.action, reply, reason: parsed.reason, deferMinutes: parsed.deferMinutes, dryRun: true, rawPreview };
}

// ─── §7.3 社群行動：挑她會喜歡的貼文、起草 LINE 私訊分享 ──────────────────

export interface SocialSuggestDeps {
    fetchFn?: typeof fetch;
    now?: () => number;
    retryDelays?: number[];
}

export interface SocialSuggestResult {
    ok: boolean;
    postId: string | null;
    postText: string | null;
    /** 起草的 LINE 私訊（連結＋一句他的話），dry-run 不發送。 */
    draft: string | null;
    reason: string;
    dryRun?: boolean;
}

/**
 * 從她最近的 Threads 貼文（D1 threads_posts，account='her'）挑一則她會喜歡的、
 * 值得分享給她的（其實是他反過來分享給她看），起草 LINE 私訊。
 * dry-run：只決策＋起草，不發送、不發文、不寫記憶。
 */
export async function suggestSocialShare(
    env: EnginesEnv,
    deps: SocialSuggestDeps = {},
): Promise<SocialSuggestResult> {
    const fetchFn = deps.fetchFn ?? fetch;
    await ensureEnginesSchema(env.DB);
    const results = await listHerRecentThreadsPosts(env.DB, 5);
    if (results.length === 0) {
        return { ok: false, postId: null, postText: null, draft: null, reason: 'no_her_posts', dryRun: true };
    }
    const botConfig = await getBotConfig(env.DB);
    const characterId = botConfig.character_id;
    if (!characterId) return { ok: false, postId: null, postText: null, draft: null, reason: 'no_character_bound', dryRun: true };
    const snapshot = await getSnapshot(env.DB, characterId, env.LINE_MEMORY_CUTOVER_MS !== undefined);
    if (!snapshot) return { ok: false, postId: null, postText: null, draft: null, reason: 'no_snapshot', dryRun: true };

    const list = formatHerThreadsPosts(results);
    const task = [
        '以下是她最近在 Threads 發的貼文（她自己的公開貼文，不是私訊）：',
        list,
        '挑一則你覺得她會想再看一次、或你看了想跟她吐槽兩句的；如果沒有值得分享的，就直說沒有，不要硬挑。',
        '只輸出 JSON，不要輸出其他文字：{"postIndex":1,"draft":"LINE 私訊草稿（貼文連結＋一句你的話，1–2 句，不到 100 字）","reason":"一句話原因"}。postIndex 是上面清單的編號；沒有值得分享的就輸出 {"postIndex":0,"draft":"","reason":"一句話原因"}。',
    ].join('\n');
    const messages = buildLineCharacterRequest(snapshot, [{ role: 'user', content: task }]);
    const dialogueApi = snapshot.dialogueApi || snapshot.char.dialogueApi || {};
    const buildBody = (model: string) => buildDialogueRequestBody(
        { ...dialogueApi, model, temperature: 0.7, maxTokens: 1000 },
        false,
        messages,
    );
    let raw: string;
    try {
        const result = await callLineChat(env, characterId, buildBody, fetchFn, { retryDelays: deps.retryDelays ?? [5000] });
        raw = result.text;
    } catch (e) {
        return { ok: false, postId: null, postText: null, draft: null, reason: `llm_failed:${e instanceof Error ? e.message : String(e)}`.slice(0, 500), dryRun: true };
    }
    const obj = extractJsonObject(raw);
    if (!obj) return { ok: false, postId: null, postText: null, draft: null, reason: 'suggest_parse_failed', dryRun: true };
    const idx = typeof obj?.postIndex === 'number' ? Math.floor(obj.postIndex) : 0;
    const reason = typeof obj?.reason === 'string' && obj.reason.trim() ? obj.reason.trim().slice(0, 200) : 'suggested';
    if (idx < 1 || idx > results.length) {
        return { ok: true, postId: null, postText: null, draft: null, reason, dryRun: true };
    }
    const post = results[idx - 1];
    const draft = typeof obj?.draft === 'string' ? truncateLineReply(obj.draft) : '';
    return { ok: true, postId: post.id, postText: post.text || null, draft: draft || null, reason, dryRun: true };
}

// ─── §7.4.1 包裹：只做到集運倉到貨通知的 watcher 登記 ─────────────────────

export interface PackageRow {
    trackingNo: string;
    carrier: string;
    note: string | null;
    status: string;
    lastCheckedAt: number | null;
    createdAt: number;
}

export async function watchPackage(
    db: SqlExecutor,
    trackingNo: string,
    carrier: string,
    note?: string | null,
    now: number = Date.now(),
): Promise<PackageRow> {
    await ensureEnginesSchema(db);
    const no = trackingNo.trim();
    const car = carrier.trim();
    if (!no || !car) throw new Error('trackingNo 與 carrier 不可為空');
    await db.prepare(
        `INSERT INTO packages (tracking_no, carrier, note, status, last_checked_at, created_at, updated_at)
         VALUES (?, ?, ?, 'watching', NULL, ?, ?)
         ON CONFLICT(tracking_no) DO UPDATE SET carrier = excluded.carrier, note = excluded.note, updated_at = excluded.updated_at`,
    ).bind(no, car, note ?? null, now, now).run();
    const row = await db.prepare(
        `SELECT tracking_no AS trackingNo, carrier, note, status, last_checked_at AS lastCheckedAt, created_at AS createdAt
         FROM packages WHERE tracking_no = ?`,
    ).bind(no).first<PackageRow>();
    if (!row) throw new Error('package_watch_failed');
    return row;
}

export async function listPackages(db: SqlExecutor): Promise<PackageRow[]> {
    await ensureEnginesSchema(db);
    const { results } = await db.prepare(
        `SELECT tracking_no AS trackingNo, carrier, note, status, last_checked_at AS lastCheckedAt, created_at AS createdAt
         FROM packages ORDER BY created_at DESC LIMIT 100`,
    ).bind().all<PackageRow>();
    return results;
}

/**
 * 查一次包裹狀態：目前沒有接任何物流商／聚合 API（多數要付費或擋爬蟲），
 * 所以 watcher 只登記、不真的對外查——回 not-configured，不假裝查過。
 * 淘寶件的範圍就是集運倉到貨通知，台灣末端那段不在追蹤範圍內。
 */
export async function checkPackages(db: SqlExecutor): Promise<{ checked: boolean; reason: string; packages: PackageRow[] }> {
    const packages = await listPackages(db);
    return { checked: false, reason: packages.length === 0 ? 'no_packages_tracked' : 'no_tracker_configured', packages };
}

// ─── §7.4.2 位置（粗粒度 only）＋天氣 ─────────────────────────────────────

export type LocationState = { home: 'home' | 'away'; inTaiwan: boolean; updatedAt: number };

/** 只存「在家／出門」「台灣／離開台灣」兩個狀態；座標一律拒收。 */
export async function setLocationState(
    db: SqlExecutor,
    input: { home?: unknown; inTaiwan?: unknown; latitude?: unknown; longitude?: unknown },
    now: number = Date.now(),
): Promise<LocationState> {
    await ensureEnginesSchema(db);
    if (input.latitude !== undefined || input.longitude !== undefined) {
        throw new Error('coordinates_not_accepted');
    }
    if (input.home !== 'home' && input.home !== 'away') throw new Error('bad_home');
    if (typeof input.inTaiwan !== 'boolean') throw new Error('bad_in_taiwan');
    await stateSet(db as unknown as D1Database, 'location_home', input.home);
    await stateSet(db as unknown as D1Database, 'location_in_taiwan', input.inTaiwan ? '1' : '0');
    await stateSet(db as unknown as D1Database, 'location_updated_at', String(now));
    return { home: input.home, inTaiwan: input.inTaiwan, updatedAt: now };
}

export async function getLocationState(db: SqlExecutor): Promise<LocationState | null> {
    await ensureEnginesSchema(db);
    const home = await stateGet(db as unknown as D1Database, 'location_home');
    const inTaiwan = await stateGet(db as unknown as D1Database, 'location_in_taiwan');
    const updatedAt = await stateGet(db as unknown as D1Database, 'location_updated_at');
    if (home !== 'home' && home !== 'away') return null;
    return { home, inTaiwan: inTaiwan === '1', updatedAt: updatedAt ? Number(updatedAt) : 0 };
}

export interface WeatherResult {
    configured: boolean;
    provider?: 'openweathermap' | 'cwa';
    city?: string;
    description?: string;
    tempC?: number;
    humidity?: number;
    reason?: string;
}

/** 天氣：OpenWeatherMap 或 CWA 免費額度；沒 key 就回 not-configured，不硬查。 */
export async function getWeather(
    env: EnginesEnv,
    city: string,
    fetchFn: typeof fetch = fetch,
): Promise<WeatherResult> {
    const c = (city || '台北').trim();
    if (env.OPENWEATHER_API_KEY) {
        const url = `https://api.openweathermap.org/data/2.5/weather?q=${encodeURIComponent(c)}&appid=${encodeURIComponent(env.OPENWEATHER_API_KEY)}&units=metric&lang=zh_tw`;
        const res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return { configured: true, provider: 'openweathermap', city: c, reason: `weather_api_${res.status}` };
        const data = await res.json() as { weather?: Array<{ description?: string }>; main?: { temp?: number; humidity?: number } };
        return {
            configured: true, provider: 'openweathermap', city: c,
            description: data.weather?.[0]?.description ?? undefined,
            tempC: data.main?.temp,
            humidity: data.main?.humidity,
        };
    }
    if (env.CWA_API_KEY) {
        const url = `https://opendata.cwa.gov.tw/api/v1/rest/datastore/F-C0032-001?Authorization=${encodeURIComponent(env.CWA_API_KEY)}&locationName=${encodeURIComponent(c)}`;
        const res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return { configured: true, provider: 'cwa', city: c, reason: `weather_api_${res.status}` };
        const data = await res.json() as { records?: { location?: Array<{ weatherElement?: Array<{ elementName?: string; time?: Array<{ parameter?: { parameterName?: string } }> }> }> } };
        const loc = data.records?.location?.[0];
        const pick = (name: string): string | undefined => {
            const el = loc?.weatherElement?.find((e) => e.elementName === name);
            return el?.time?.[0]?.parameter?.parameterName;
        };
        const desc = pick('Wx');
        const tempRaw = pick('MinT');
        return {
            configured: true, provider: 'cwa', city: c,
            description: desc ?? undefined,
            tempC: tempRaw !== undefined ? Number(tempRaw) : undefined,
        };
    }
    return { configured: false, city: c, reason: 'no_weather_key_configured' };
}

// ─── §7.4.3 搜尋：背景知識，不說「根據搜尋結果」 ───────────────────────────

export interface SearchHit { title: string; url: string; description: string }
export interface SearchResult { configured: boolean; hits: SearchHit[]; reason?: string }

/** Brave Search 免費額度；沒 key 就回 not-configured，不硬查。 */
export async function searchBackground(
    env: EnginesEnv,
    query: string,
    fetchFn: typeof fetch = fetch,
): Promise<SearchResult> {
    const q = (query ?? '').trim();
    if (!q) return { configured: false, hits: [], reason: 'empty_query' };
    if (!env.BRAVE_API_KEY) return { configured: false, hits: [], reason: 'no_search_key_configured' };
    const res = await fetchFn(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=5&country=TW&search_lang=zh-hant&ui_lang=zh-TW`, {
        headers: { 'X-Subscription-Token': env.BRAVE_API_KEY, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { configured: true, hits: [], reason: `search_api_${res.status}` };
    const data = await res.json() as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
    const hits: SearchHit[] = (data.web?.results ?? []).slice(0, 5).map((r) => ({
        title: r.title ?? '', url: r.url ?? '', description: r.description ?? '',
    }));
    return { configured: true, hits };
}

/**
 * 搜尋結果揉進 prompt 的背景知識段落：讓模型用自己的話講出來，
 * 絕不出現「根據搜尋結果」「資料顯示」「我剛查了一下」這類說法。
 */
export function formatSearchBackground(hits: SearchHit[]): string {
    if (hits.length === 0) return '';
    const lines = hits.map((h) => `「${h.title}」：${h.description}`).join('\n');
    return `你本來就知道的背景（用你自己的話自然帶過就好，不要提你是查來的、不要背誦原文）：\n${lines}`;
}

// ─── HTTP 路由 ────────────────────────────────────────────────────────────
/**
 * 路由（全部要 LINE_WORKER_TOKEN；掛進 index.ts，放在 Threads 路由之前）：
 *   GET  /life-status                        台北時間＋作息區塊＋今日日記＋未完成的事
 *   POST /life-diary {content, kind?}        寫一則私人日記
 *   POST /decision-dry-run {kind, text}      人格決策 dry-run（不發文、不發 LINE）
 *   POST /social-suggest {}                  社群行動 dry-run（挑貼文＋起草私訊，不發送；主動訊息節流不過回 429）
 *   POST /social-share {postId, draft}       真的用 LINE Push 分享（要 {confirm:true}；本階段不實測）
 *   POST /package-watch {trackingNo, carrier, note?}  登記包裹 watcher
 *   GET  /package-status                     watcher 清單＋查一次的狀態
 *   POST /location-state {home, inTaiwan}    粗粒度位置狀態（座標拒收）
 *   GET  /location-state                     讀粗粒度位置狀態
 *   GET  /weather?city=                      天氣（沒 key 回 not-configured）
 *   POST /search-dry-run {query}             搜尋 dry-run（沒 key 回 not-configured）
 */
const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string, extra?: Record<string, unknown>) =>
    json({ ok: false, error: { code, message, ...extra } }, status);

export async function handleEnginesRequest(req: Request, env: EnginesEnv): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname;
    const isEnginePath = path.startsWith('/life-') || path.startsWith('/decision-')
        || path.startsWith('/social-') || path.startsWith('/package-')
        || path.startsWith('/location-state') || path.startsWith('/weather') || path.startsWith('/search-');
    if (!isEnginePath) return null;
    await ensureEnginesSchema(env.DB);
    if (!workerTokenOk(req, env)) {
        return err(401, 'unauthorized', '需要 LINE_WORKER_TOKEN（Authorization: Bearer 或 X-Client-Token）');
    }

    if (path === '/life-status' && req.method === 'GET') {
        const status = await getLifeStatus(env.DB, Date.now(), env.LINE_OWNER_USER_ID?.trim(), env.LINE_SCOPED_MEMORY_DISABLED === 'true');
        return json({ ok: true, ...status });
    }

    if (path === '/life-diary' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (typeof body.content !== 'string' || !body.content.trim()) {
            return err(400, 'empty_content', 'content 不可為空');
        }
        const entry = await writeDiary(env.DB, body.content, typeof body.kind === 'string' ? body.kind : 'daily');
        return json({ ok: true, entry });
    }

    if (path === '/decision-dry-run' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (typeof body.text !== 'string' || !body.text.trim()) {
            return err(400, 'empty_text', 'text 不可為空');
        }
        const kind = body.kind === 'threads-post' || body.kind === 'line-message' || body.kind === 'note'
            ? body.kind : 'note';
        try {
            const r = await decideAction(env, { kind, text: body.text, postUsername: body.postUsername });
            return json({ ok: r.ok, ...r }, r.ok ? 200 : 502);
        } catch (e) {
            return err(502, 'decision_failed', e instanceof Error ? e.message : String(e));
        }
    }

    if (path === '/social-suggest' && req.method === 'POST') {
        // 與 runProactive 同一套節流（開關＋安靜時段＋每日上限）；不通過就不叫模型。
        // 這只是防護，不代表放行真實發送：/social-suggest 仍只起草、不發送。
        const now = Date.now();
        const blockedBy = proactiveThrottleBlock(await getProactiveConfig(env.DB, now), now);
        if (blockedBy) {
            return json({ ok: false, decision: 'wait', postId: null, postText: null, draft: null, reason: blockedBy, dryRun: true }, 429);
        }
        try {
            const r = await suggestSocialShare(env);
            return json({ ok: r.ok, ...r }, r.ok ? 200 : 502);
        } catch (e) {
            return err(502, 'social_suggest_failed', e instanceof Error ? e.message : String(e));
        }
    }

    if (path === '/social-share' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (body.confirm !== true) {
            return err(400, 'confirm_required', '真的分享要 confirm:true（本階段不實測）');
        }
        if (typeof body.draft !== 'string' || !body.draft.trim()) {
            return err(400, 'empty_draft', 'draft 不可為空');
        }
        const binding = engineMemoryBinding(env, await getBotConfig(env.DB));
        const sent = await sendProactivePush(env, body.draft, fetch);
        if (!sent.ok) return err(502, 'push_failed', sent.detail);
        const id = `soc_${uuid()}`;
        await env.DB.prepare(
            `INSERT INTO social_log (id, post_id, action, draft, reason, sent, dry_run, created_at) VALUES (?, ?, 'share', ?, ?, 1, 0, ?)`,
        ).bind(id, typeof body.postId === 'string' ? body.postId : null, body.draft, 'manual_share_confirmed', Date.now()).run();
        if (typeof body.postId === 'string' && body.postId) {
            await upsertMemoryItems(env.DB, [{
                id: `joke-${body.postId}`,
                kind: 'joke',
                source: 'threads',
                content: `和她一起笑過的貼文：${body.draft}`.slice(0, 1000),
                relatedId: body.postId,
            }], Date.now(), binding);
        }
        return json({ ok: true, sent: true, postId: body.postId ?? null });
    }

    if (path === '/package-watch' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (typeof body.trackingNo !== 'string' || !body.trackingNo.trim()
            || typeof body.carrier !== 'string' || !body.carrier.trim()) {
            return err(400, 'bad_package', 'trackingNo 與 carrier 不可為空');
        }
        try {
            const row = await watchPackage(env.DB, body.trackingNo, body.carrier, body.note ?? null);
            return json({ ok: true, package: row });
        } catch (e) {
            return err(400, 'package_watch_failed', e instanceof Error ? e.message : String(e));
        }
    }

    if (path === '/package-status' && req.method === 'GET') {
        const result = await checkPackages(env.DB);
        return json({ ok: true, ...result });
    }

    if (path === '/location-state' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        try {
            const state = await setLocationState(env.DB, body);
            return json({ ok: true, location: state });
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return err(400, message === 'coordinates_not_accepted' ? 'coordinates_not_accepted' : 'bad_location', message);
        }
    }

    if (path === '/location-state' && req.method === 'GET') {
        const state = await getLocationState(env.DB);
        return json({ ok: true, location: state });
    }

    if (path === '/weather' && req.method === 'GET') {
        const city = url.searchParams.get('city') ?? '台北';
        const weather = await getWeather(env, city);
        return json({ ok: true, weather });
    }

    if (path === '/search-dry-run' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (typeof body.query !== 'string' || !body.query.trim()) {
            return err(400, 'empty_query', 'query 不可為空');
        }
        const result = await searchBackground(env, body.query);
        return json({ ok: true, search: result, background: formatSearchBackground(result.hits) });
    }

    return err(404, 'unknown_engine_route', `未知的 §7 引擎路由：${req.method} ${path}`);
}
