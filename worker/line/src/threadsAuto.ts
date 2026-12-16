/**
 * Threads 自主回覆引擎（第二階段）。
 *
 * 他回她的貼文時，不再由人手寫回覆，改由模型用 D1 快照裡的
 * 角色卡＋世界書＋使用者畫像生成（見 context.ts buildThreadsCharacterRequest）。
 * 模型取快照的 dialogueApi（與 LINE 同一套規則，見 llm.ts：不要在 Worker
 * 寫死另一套）；快照沒帶 model 時才退回 THREADS_AUTO_MODEL_FALLBACK。
 * 2026-12-15 實測：live 快照的 model 是 [热红酒]gemini-3.1-pro-preview，
 * 寫死 [薄荷奶绿] gemini-3.8-flash 時橘子汽水連續回 503，換回快照模型才通。
 *
 * ─── 垃圾信息／大量操作風控（2026-12-15 硬規則，不是偏好） ───
 * caleb613_xyz 當天因為短時間內連續測試發文／回覆，被 Threads 平台以
 * 「違反社群守則有關垃圾信息／大量操作」移除了輪播貼文下的一則回覆，
 * 帳號已有被限制的風險。所以自主引擎的頻率是硬上限：
 *  - 兩次自動動作至少間隔 10 分鐘（再加 0–5 分鐘隨機抖動），絕不連發。
 *  - 每天自動回覆上限 5 則（預設），遠低於 20 則軟上限；軟上限是天花板不是目標。
 *  - 一次拉取週期（12 小時）最多處理一則新貼文；其餘等下次拉取。
 *  - 超過 24 小時的舊貼文不回（太舊了，回了也奇怪）。
 *  - 發文 API 回垃圾信息／限制類錯誤時，立刻停 24 小時（backoff），記 log、
 *    在 /threads-auto-status 露出，不重試、不硬發。
 *  - 手動觸發（POST /threads-auto-reply）同樣受間隔／每日上限管制，
 *    force 只能跳過間隔，不能跳過 backoff 與每日上限。
 *
 * 開關（D1 line_threads_state，改 flag 不用重新部署）：
 *  - threads_auto_reply_enabled：'1' 開／'0' 關；沒設過＝關（預設安全）。
 *  - threads_auto_daily_cap：每日自動回覆上限（預設 5）。
 *  - threads_auto_next_allowed_at：下一次允許自動動作的時間戳（間隔＋抖動）。
 *  - threads_auto_backoff_until／threads_auto_backoff_reason：風控冷卻。
 *
 * 決策（§7.2：由模型判斷，不是隨機機率）：一次模型呼叫同時做決策＋起草，
 * 只輸出 JSON {"decision":"reply"|"skip"|"dm"|"remember","reason","reply"}。
 * reply 才走既有的 publishPost（去重、每日上限、容器預檢都在那裡）；
 * skip／dm／remember 只記 threads_auto_log，不發文。dm／remember 是給
 * 之後的主動訊息／記憶互通留的意圖記錄，本階段不自動發 LINE 私訊。
 *
 * 圖片（2026-12-15 Kess 問「他能辨貼文的圖片嗎」——之前不能，現在能）：
 * IMAGE 下載 media_url、CAROUSEL 下載 children（最多 4 張）、VIDEO 只看
 * thumbnail 封面，下載失敗就明說「看不到」，絕不編造畫面。走 LINE 媒體
 * 路徑同款 base64 image_url part（見 media.ts）。
 */

import { buildDialogueRequestBody, callJuziChat } from './llm';
import { buildThreadsCharacterRequest } from './context';
import { getBotConfig, getSnapshot } from './db';
import { truncateLineReply } from './line-protocol';
import { arrayBufferToBase64, fetchExternalImage } from './media';
import {
    ensureThreadsSchema,
    publishPost,
    resolveToken,
    stateGet,
    stateSet,
    workerTokenOk,
    THREADS_API_BASE,
    MetaApiError,
    type ThreadsEnv,
    type ThreadsPost,
} from './threads';

/** 快照沒帶 model 時的退回值：與 live 快照一致的 3.1-pro-preview。 */
export const THREADS_AUTO_MODEL_FALLBACK = '[热红酒]gemini-3.1-pro-preview';
/** 兩次自動動作的最短間隔（10 分鐘）。 */
export const THREADS_AUTO_MIN_SPACING_MS = 10 * 60 * 1000;
/** 間隔上的隨機抖動上限（0–5 分鐘），寫進 next_allowed_at 一起算。 */
export const THREADS_AUTO_JITTER_MS = 5 * 60 * 1000;
/** 每日自動回覆上限（預設 5 則，遠低於 20 則軟上限）。 */
export const THREADS_AUTO_DAILY_CAP_DEFAULT = 5;
/** 貼文超過多久算太舊、不回（24 小時）。 */
export const THREADS_AUTO_MAX_POST_AGE_MS = 24 * 60 * 60 * 1000;
/** 風控冷卻：垃圾信息／限制錯誤後停 24 小時。 */
export const THREADS_AUTO_SPAM_BACKOFF_MS = 24 * 60 * 60 * 1000;
/** 限流（429）冷卻：1 小時。 */
export const THREADS_AUTO_RATE_BACKOFF_MS = 60 * 60 * 1000;
/** 輪播一次最多餵幾張圖。 */
export const THREADS_AUTO_MAX_CAROUSEL_IMAGES = 4;
/** 一次拉取週期最多看幾則候選貼文（只處理一則，其餘等下次）。 */
export const THREADS_AUTO_MAX_CANDIDATES_PER_RUN = 3;

export type ThreadsAutoEnv = ThreadsEnv & {
    JUZI_API_KEY?: string;
    JUZI_BASE_URL?: string;
};

export type ThreadsAutoDecision = 'reply' | 'skip' | 'dm' | 'remember';

export interface AutoReplyDeps {
    fetchFn?: typeof fetch;
    now?: () => number;
    /** 測試注入：抖動改固定值（預設 Math.random）。 */
    random?: () => number;
    /** 模型重試間隔（測試用短間隔；正式預設 [5000]）。 */
    retryDelays?: number[];
}

const uuid = () =>
    globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const nowMs = (deps?: AutoReplyDeps) => (deps?.now ? deps.now() : Date.now());

const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string, extra?: Record<string, unknown>) =>
    json({ ok: false, error: { code, message, ...extra } }, status);

function startOfDayUtcMs(now: number): number {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

// ─── 開關與節流（D1 line_threads_state） ───────────────────────────────

export interface AutoConfig {
    enabled: boolean;
    dailyCap: number;
    nextAllowedAt: number;
    backoffUntil: number;
    backoffReason: string | null;
    todayAutoReplies: number;
}

export async function getAutoConfig(db: ThreadsEnv['DB'], now: number = Date.now()): Promise<AutoConfig> {
    const enabledRaw = await stateGet(db, 'threads_auto_reply_enabled');
    const capRaw = await stateGet(db, 'threads_auto_daily_cap');
    const nextRaw = await stateGet(db, 'threads_auto_next_allowed_at');
    const backoffRaw = await stateGet(db, 'threads_auto_backoff_until');
    const backoffReason = await stateGet(db, 'threads_auto_backoff_reason');
    const dailyCap = capRaw ? Math.max(0, Number(capRaw) || 0) : THREADS_AUTO_DAILY_CAP_DEFAULT;
    const todayAutoReplies = await countAutoRepliesToday(db, now);
    return {
        enabled: enabledRaw === '1',
        dailyCap,
        nextAllowedAt: nextRaw ? Number(nextRaw) : 0,
        backoffUntil: backoffRaw ? Number(backoffRaw) : 0,
        backoffReason: backoffReason || null,
        todayAutoReplies,
    };
}

export async function setAutoReplyEnabled(db: ThreadsEnv['DB'], enabled: boolean): Promise<void> {
    await stateSet(db, 'threads_auto_reply_enabled', enabled ? '1' : '0');
}

export async function setAutoDailyCap(db: ThreadsEnv['DB'], cap: number): Promise<void> {
    await stateSet(db, 'threads_auto_daily_cap', String(Math.max(0, Math.floor(cap))));
}

async function countAutoRepliesToday(db: ThreadsEnv['DB'], now: number): Promise<number> {
    // dryRun 診斷不算：只計真正發出去的（dry_run=0；舊記錄沒欄位時 IS NULL 也算數）。
    const row = await db.prepare(
        "SELECT COUNT(*) AS n FROM threads_auto_log WHERE action = 'reply' AND (dry_run IS NULL OR dry_run = 0) AND created_at >= ?",
    ).bind(startOfDayUtcMs(now)).first<{ n: number }>();
    return row?.n ?? 0;
}

/**
 * 節流檢查（發文前必過）。順序：開關 → 風控冷卻 → 每日上限 → 間隔。
 * force 只能跳過「間隔」與「每日上限」，永遠跳不過開關與冷卻。
 */
export async function checkAutoThrottle(
    db: ThreadsEnv['DB'],
    now: number,
    opts?: { force?: boolean },
): Promise<{ allowed: boolean; reason?: string }> {
    const config = await getAutoConfig(db, now);
    if (!config.enabled) return { allowed: false, reason: 'auto_reply_disabled' };
    if (config.backoffUntil > now) {
        return { allowed: false, reason: `backoff_until_${new Date(config.backoffUntil).toISOString()}${config.backoffReason ? `:${config.backoffReason}` : ''}` };
    }
    if (!opts?.force) {
        if (config.todayAutoReplies >= config.dailyCap) {
            return { allowed: false, reason: `daily_cap_reached_${config.todayAutoReplies}/${config.dailyCap}` };
        }
        if (config.nextAllowedAt > now) {
            return { allowed: false, reason: `spacing_wait_until_${new Date(config.nextAllowedAt).toISOString()}` };
        }
    }
    return { allowed: true };
}

async function setNextAllowedAt(db: ThreadsEnv['DB'], now: number, random: () => number): Promise<void> {
    const jitter = Math.floor(random() * THREADS_AUTO_JITTER_MS);
    await stateSet(db, 'threads_auto_next_allowed_at', String(now + THREADS_AUTO_MIN_SPACING_MS + jitter));
}

async function setAutoBackoff(db: ThreadsEnv['DB'], untilMs: number, reason: string): Promise<void> {
    await stateSet(db, 'threads_auto_backoff_until', String(untilMs));
    await stateSet(db, 'threads_auto_backoff_reason', reason.slice(0, 500));
}

/** 發文錯誤是不是垃圾信息／限制類（Meta code 368 或訊息關鍵字）。 */
export function isSpamRestrictionError(error: unknown): boolean {
    if (error instanceof MetaApiError && error.detail.code === 368) return true;
    const text = error instanceof MetaApiError
        ? JSON.stringify(error.detail)
        : error instanceof Error ? error.message : String(error ?? '');
    return /spam|abusive|bulk|大量操作|垃圾信息|垃圾訊息|temporarily blocked|restricted|restriction|violating/i.test(text);
}

function isRateLimitError(error: unknown): boolean {
    if (error instanceof MetaApiError && error.detail.httpStatus === 429) return true;
    const text = error instanceof Error ? error.message : String(error ?? '');
    return /429|rate limit|too many requests/i.test(text);
}

// ─── 決策 log（threads_auto_log） ───────────────────────────────────────

export interface AutoLogRow {
    id: string;
    post_id: string;
    action: ThreadsAutoDecision | 'error';
    reason: string | null;
    reply_text: string | null;
    published_id: string | null;
    created_at: number;
}

async function logAutoDecision(db: ThreadsEnv['DB'], row: Omit<AutoLogRow, 'id' | 'created_at'> & { createdAt: number; dryRun?: boolean }): Promise<string> {
    const id = `auto_${uuid()}`;
    await db.prepare(
        `INSERT INTO threads_auto_log (id, post_id, action, reason, reply_text, published_id, dry_run, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, row.post_id, row.action, row.reason ?? null, row.reply_text ?? null, row.published_id ?? null, row.dryRun ? 1 : 0, row.createdAt).run();
    return id;
}

async function updateAutoLogReason(db: ThreadsEnv['DB'], id: string, reason: string, publishedId?: string | null): Promise<void> {
    if (publishedId !== undefined) {
        await db.prepare('UPDATE threads_auto_log SET reason = ?, published_id = ? WHERE id = ?')
            .bind(reason.slice(0, 500), publishedId, id).run();
    } else {
        await db.prepare('UPDATE threads_auto_log SET reason = ? WHERE id = ?')
            .bind(reason.slice(0, 500), id).run();
    }
}

// ─── 決策解析 ───────────────────────────────────────────────────────────

export interface ParsedThreadsDecision {
    decision: ThreadsAutoDecision;
    reason: string;
    reply: string;
}

/**
 * 模型輸出必須是單一 JSON；解析失敗／決策不在集合內／reply 決策卻沒回覆文字
 * → 一律當 skip（不發文），絕不把解析失敗的原文當回覆發出去。
 */
export function parseThreadsDecision(raw: string): ParsedThreadsDecision {
    const trimmed = (raw ?? '').trim();
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) return { decision: 'skip', reason: 'decision_parse_failed', reply: '' };
    try {
        const obj = JSON.parse(trimmed.slice(start, end + 1)) as { decision?: unknown; reason?: unknown; reply?: unknown };
        const d = typeof obj?.decision === 'string' ? obj.decision : '';
        if (d !== 'reply' && d !== 'skip' && d !== 'dm' && d !== 'remember') {
            return { decision: 'skip', reason: 'decision_parse_failed', reply: '' };
        }
        const reply = typeof obj?.reply === 'string' ? obj.reply.trim() : '';
        const reason = typeof obj?.reason === 'string' && obj.reason.trim()
            ? obj.reason.trim().slice(0, 200) : d;
        if (d === 'reply' && !reply) return { decision: 'skip', reason: 'decision_empty_reply', reply: '' };
        return { decision: d, reason, reply };
    } catch {
        return { decision: 'skip', reason: 'decision_parse_failed', reply: '' };
    }
}

// ─── 貼文媒體：下載餵模型（LINE 媒體路徑同款） ─────────────────────────

export interface ThreadsPostMedia {
    /** 餵給模型的 image_url parts（文字 part 由呼叫方另拼）。 */
    imageParts: Array<{ type: 'image_url'; image_url: { url: string } }>;
    /** 貼在貼文文字後面的媒體說明（讓模型知道看到／沒看到什麼）。 */
    mediaNote: string;
    imagesSeen: number;
    mediaFailed: boolean;
}

async function downloadImageAsDataUrl(url: string, fetchFn: typeof fetch): Promise<string | null> {
    const downloaded = await fetchExternalImage(url, fetchFn);
    if (!downloaded.ok) return null;
    return `data:${downloaded.mimeType};base64,${arrayBufferToBase64(downloaded.bytes)}`;
}

interface ThreadsApiChild {
    id?: string;
    media_type?: string;
    media_url?: string;
    thumbnail_url?: string;
}

async function threadsGetJson(
    env: ThreadsAutoEnv,
    path: string,
    fetchFn: typeof fetch,
): Promise<{ status: number; body: any }> {
    const token = await resolveToken(env, 'him');
    if (!token) throw new Error('他的 token 未設定：先走 OAuth 授權');
    const res = await fetchFn(`${THREADS_API_BASE}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
    });
    let body: any = null;
    try { body = await res.json(); } catch { /* 非 JSON */ }
    return { status: res.status, body };
}

/**
 * 依 media_type 取圖：
 * - IMAGE：media_url 一張。
 * - CAROUSEL_ALBUM：children 取圖（只取 IMAGE，最多 4 張）；children 拿不到時
 *   退回 media_url（第一張）單張處理。
 * - VIDEO：只取 thumbnail_url 當封面；拿不到就明說看不到，絕不拿 video URL 餵模型。
 * - 其他／無媒體：沒有圖。
 * 下載失敗的圖直接跳過、不硬湊；一張都沒拿到時 mediaNote 明說看不到。
 */
export async function fetchThreadsPostMedia(
    env: ThreadsAutoEnv,
    post: ThreadsPost,
    fetchFn: typeof fetch = fetch,
): Promise<ThreadsPostMedia> {
    const mediaType = (post.mediaType || '').toUpperCase();
    const empty: ThreadsPostMedia = { imageParts: [], mediaNote: '', imagesSeen: 0, mediaFailed: false };
    if (mediaType === 'TEXT' || mediaType === 'TEXT_POST' || !mediaType) return empty;

    if (mediaType === 'IMAGE') {
        if (!post.mediaUrl) return { ...empty, mediaNote: '（貼文附了一張圖片，但沒有圖片網址，我看不到圖片內容。不要聊畫面細節、不要猜圖裡有什麼。）', mediaFailed: true };
        const dataUrl = await downloadImageAsDataUrl(post.mediaUrl, fetchFn);
        if (!dataUrl) return { ...empty, mediaNote: '（貼文附了一張圖片，但圖片下載失敗，我看不到圖片內容。不要聊畫面細節、不要猜圖裡有什麼。）', mediaFailed: true };
        return {
            imageParts: [{ type: 'image_url', image_url: { url: dataUrl } }],
            mediaNote: '（上面是這則貼文附的圖片，請看圖回；看不到就直說看不到，不要猜。）',
            imagesSeen: 1,
            mediaFailed: false,
        };
    }

    if (mediaType === 'CAROUSEL_ALBUM') {
        const imageUrls: string[] = [];
        try {
            const res = await threadsGetJson(env, `/${encodeURIComponent(post.id)}/children?fields=id,media_type,media_url,thumbnail_url&limit=10`, fetchFn);
            if (res.status === 200 && Array.isArray(res.body?.data)) {
                for (const child of res.body.data as ThreadsApiChild[]) {
                    if ((child.media_type || '').toUpperCase() === 'IMAGE' && child.media_url) {
                        imageUrls.push(child.media_url);
                    }
                    if (imageUrls.length >= THREADS_AUTO_MAX_CAROUSEL_IMAGES) break;
                }
            }
        } catch { /* children 拿不到就退回 media_url */ }
        if (imageUrls.length === 0 && post.mediaUrl) imageUrls.push(post.mediaUrl);
        if (imageUrls.length === 0) {
            return { ...empty, mediaNote: '（這則是輪播貼文，但圖片都拿不到，我看不到圖片內容。不要聊畫面細節、不要猜圖裡有什麼。）', mediaFailed: true };
        }
        const imageParts: ThreadsPostMedia['imageParts'] = [];
        for (const url of imageUrls) {
            const dataUrl = await downloadImageAsDataUrl(url, fetchFn);
            if (dataUrl) imageParts.push({ type: 'image_url', image_url: { url: dataUrl } });
        }
        if (imageParts.length === 0) {
            return { ...empty, mediaNote: '（這則是輪播貼文，但圖片都下載失敗，我看不到圖片內容。不要聊畫面細節、不要猜圖裡有什麼。）', mediaFailed: true };
        }
        return {
            imageParts,
            mediaNote: `（上面是這則輪播貼文的 ${imageParts.length} 張圖片，請看圖回；看不到就直說看不到，不要猜。）`,
            imagesSeen: imageParts.length,
            mediaFailed: false,
        };
    }

    if (mediaType === 'VIDEO' || mediaType === 'VIDEO_POST') {
        let thumbnailUrl: string | null = null;
        try {
            const res = await threadsGetJson(env, `/${encodeURIComponent(post.id)}?fields=id,thumbnail_url`, fetchFn);
            if (res.status === 200 && typeof res.body?.thumbnail_url === 'string') {
                thumbnailUrl = res.body.thumbnail_url;
            }
        } catch { /* 拿不到封面就明說看不到 */ }
        if (!thumbnailUrl) {
            return { ...empty, mediaNote: '（這則是影片貼文，但封面拿不到，我看不到影片畫面也聽不到聲音。不要編造影片內容。）', mediaFailed: true };
        }
        const dataUrl = await downloadImageAsDataUrl(thumbnailUrl, fetchFn);
        if (!dataUrl) {
            return { ...empty, mediaNote: '（這則是影片貼文，但封面下載失敗，我看不到影片畫面也聽不到聲音。不要編造影片內容。）', mediaFailed: true };
        }
        return {
            imageParts: [{ type: 'image_url', image_url: { url: dataUrl } }],
            mediaNote: '（上面是這則影片的封面圖，你只看得到封面、聽不到聲音也看不到完整影片，不要編造影片裡的台詞或劇情。）',
            imagesSeen: 1,
            mediaFailed: false,
        };
    }

    return { ...empty, mediaNote: '（這則貼文附了媒體，但我看不到內容。不要聊畫面細節、不要猜裡面有什麼。）', mediaFailed: true };
}

// ─── 生成＋決策＋發佈 ───────────────────────────────────────────────────

async function getPostRow(db: ThreadsEnv['DB'], postId: string): Promise<ThreadsPost | null> {
    const row = await db.prepare('SELECT * FROM threads_posts WHERE id = ?').bind(postId).first<any>();
    if (!row) return null;
    return {
        id: String(row.id),
        account: row.account,
        username: String(row.username ?? ''),
        text: String(row.text ?? ''),
        mediaType: row.media_type ?? null,
        mediaUrl: row.media_url ?? null,
        permalink: String(row.permalink ?? ''),
        postedAt: Number(row.posted_at),
        replied: row.replied === 1,
        replyId: row.reply_id ?? null,
    };
}

export interface AutoReplyResult {
    ok: boolean;
    postId: string;
    /** reply（已發）／skip／dm／remember／error。 */
    action: ThreadsAutoDecision | 'error';
    reason: string;
    /** 決策起草的回覆（reply 時是實際發出的文字）。 */
    replyText: string | null;
    publishedId: string | null;
    /** dryRun 時 true：只決策不發文。 */
    dryRun?: boolean;
    /** 模型原始輸出前 500 字（只在決策解析失敗時帶：診斷模型到底回了什麼）。 */
    rawPreview?: string | null;
    /** 媒體餵給模型的情況（診斷圖片路徑：真的看到了幾張、有沒有下載失敗）。 */
    media?: { imagesSeen: number; mediaFailed: boolean };
}

/**
 * 對一則她的貼文跑一次自主回覆：取貼文 → 節流 → 快照 → 媒體 → 模型決策＋起草
 * → reply 才發佈（既有 publishPost 路徑）。dryRun 只決策不發文、不吃節流額度。
 * 發佈失敗不重試：垃圾信息／限制類錯誤立刻進 24 小時（429 進 1 小時）backoff。
 */
export async function autoReplyToPost(
    env: ThreadsAutoEnv,
    postId: string,
    opts?: { dryRun?: boolean; force?: boolean },
    deps: AutoReplyDeps = {},
): Promise<AutoReplyResult> {
    const fetchFn = deps.fetchFn ?? fetch;
    const now = nowMs(deps);
    const random = deps.random ?? Math.random;
    await ensureThreadsSchema(env.DB);
    const dryRun = opts?.dryRun === true;

    const post = await getPostRow(env.DB, postId);
    if (!post) return { ok: false, postId, action: 'error', reason: 'post_not_found', replyText: null, publishedId: null, dryRun };
    if (post.account !== 'her') return { ok: false, postId, action: 'error', reason: 'not_her_post', replyText: null, publishedId: null, dryRun };
    if (post.replied) return { ok: false, postId, action: 'error', reason: 'already_replied', replyText: null, publishedId: null, dryRun };

    if (!dryRun) {
        const throttle = await checkAutoThrottle(env.DB, now, { force: opts?.force });
        if (!throttle.allowed) {
            return { ok: false, postId, action: 'error', reason: throttle.reason ?? 'throttled', replyText: null, publishedId: null, dryRun };
        }
    }
    // dryRun 是診斷（不發文），不適用「太舊不回」——這樣才能拿真實舊貼文
    // （含圖片貼文）測生成與圖片路徑，不用等她發新貼文。
    if (!dryRun && now - post.postedAt > THREADS_AUTO_MAX_POST_AGE_MS) {
        await logAutoDecision(env.DB, { post_id: post.id, action: 'skip', reason: 'stale_post', reply_text: null, published_id: null, createdAt: now, dryRun });
        return { ok: true, postId, action: 'skip', reason: 'stale_post', replyText: null, publishedId: null, dryRun };
    }
    if (!post.text.trim() && !post.mediaUrl && (post.mediaType || '').toUpperCase() !== 'VIDEO') {
        await logAutoDecision(env.DB, { post_id: post.id, action: 'skip', reason: 'empty_post', reply_text: null, published_id: null, createdAt: now, dryRun });
        return { ok: true, postId, action: 'skip', reason: 'empty_post', replyText: null, publishedId: null, dryRun };
    }

    const config = await getBotConfig(env.DB);
    const characterId = config.character_id;
    if (!characterId) return { ok: false, postId, action: 'error', reason: 'no_character_bound', replyText: null, publishedId: null, dryRun };
    const snapshot = await getSnapshot(env.DB, characterId);
    if (!snapshot) return { ok: false, postId, action: 'error', reason: 'no_snapshot', replyText: null, publishedId: null, dryRun };

    const media = await fetchThreadsPostMedia(env, post, fetchFn);
    const postText = post.text.trim()
        ? `她剛發了一則貼文：\n${post.text.trim()}`
        : '她剛發了一則沒有文字的貼文（只有圖片／影片）。';
    const userContent: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = [
        { type: 'text', text: media.mediaNote ? `${postText}\n${media.mediaNote}` : postText },
        ...media.imageParts,
    ];
    const messages = buildThreadsCharacterRequest(
        snapshot,
        [{ role: 'user', content: userContent }],
        { postUsername: post.username || undefined },
    );
    const dialogueApi = snapshot.dialogueApi || snapshot.char.dialogueApi || {};
    // 模型取快照的 dialogueApi（LINE 同款規則）；溫度 0.7＋maxTokens 1000
    // 是決策呼叫專用的短輸出設定，不動快照其他參數。
    const model = typeof dialogueApi.model === 'string' && dialogueApi.model.trim()
        ? dialogueApi.model : THREADS_AUTO_MODEL_FALLBACK;
    const body = buildDialogueRequestBody(
        { ...dialogueApi, model, temperature: 0.7, maxTokens: 1000 },
        false,
        messages,
    );

    let rawDecision: string;
    try {
        const result = await callJuziChat(env, body, fetchFn, { retryDelays: deps.retryDelays ?? [5000] });
        rawDecision = result.text;
    } catch (e) {
        const reason = `llm_failed:${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
        await logAutoDecision(env.DB, { post_id: post.id, action: 'error', reason, reply_text: null, published_id: null, createdAt: now, dryRun });
        return { ok: false, postId, action: 'error', reason, replyText: null, publishedId: null, dryRun };
    }

    const parsed = parseThreadsDecision(rawDecision);
    // 解析失敗時把原始輸出留下來（log＋回傳），否則永遠不知道模型到底回了什麼。
    const rawPreview = parsed.reason === 'decision_parse_failed' ? rawDecision.slice(0, 500) : null;
    if (rawPreview) console.log('[threads-auto] decision parse failed, raw:', rawPreview);
    // LINE 同款簡短硬上限：超過 150 字截到最後一個完整句尾。
    const replyText = parsed.decision === 'reply' ? truncateLineReply(parsed.reply) : parsed.reply || null;
    const logId = await logAutoDecision(env.DB, {
        post_id: post.id,
        action: parsed.decision,
        reason: parsed.reason,
        reply_text: replyText ?? rawPreview,
        published_id: null,
        createdAt: now,
        dryRun,
    });

    if (parsed.decision !== 'reply') {
        return { ok: true, postId, action: parsed.decision, reason: parsed.reason, replyText, publishedId: null, dryRun, rawPreview, media: { imagesSeen: media.imagesSeen, mediaFailed: media.mediaFailed } };
    }
    if (dryRun) {
        return { ok: true, postId, action: 'reply', reason: `${parsed.reason} (dry run，未發佈)`, replyText, publishedId: null, dryRun: true, media: { imagesSeen: media.imagesSeen, mediaFailed: media.mediaFailed } };
    }

    // 發佈（既有路徑：回覆去重、每日軟上限、容器預檢都在裡面）。
    try {
        const pub = await publishPost(env, { text: replyText as string, replyToId: post.id, taskId: `auto_${post.id}` });
        const publishedId = pub.publishedIds[pub.publishedIds.length - 1];
        await updateAutoLogReason(env.DB, logId, parsed.reason, publishedId);
        await setNextAllowedAt(env.DB, now, random);
        return { ok: true, postId, action: 'reply', reason: parsed.reason, replyText, publishedId, dryRun, media: { imagesSeen: media.imagesSeen, mediaFailed: media.mediaFailed } };
    } catch (e) {
        // 發佈失敗不重試；垃圾信息／限制類立刻冷卻，否則也先佔住間隔、別立刻再試。
        const message = e instanceof Error ? e.message : String(e);
        if (isSpamRestrictionError(e)) {
            await setAutoBackoff(env.DB, now + THREADS_AUTO_SPAM_BACKOFF_MS, `spam_restriction:${message}`.slice(0, 500));
            await updateAutoLogReason(env.DB, logId, `${parsed.reason} | publish_failed_spam:${message}`.slice(0, 500));
            return { ok: false, postId, action: 'error', reason: `publish_failed_spam_backoff_24h:${message}`.slice(0, 500), replyText, publishedId: null, dryRun };
        }
        if (isRateLimitError(e)) {
            await setAutoBackoff(env.DB, now + THREADS_AUTO_RATE_BACKOFF_MS, `rate_limited:${message}`.slice(0, 500));
        }
        await setNextAllowedAt(env.DB, now, random);
        await updateAutoLogReason(env.DB, logId, `${parsed.reason} | publish_failed:${message}`.slice(0, 500));
        return { ok: false, postId, action: 'error', reason: `publish_failed:${message}`.slice(0, 500), replyText, publishedId: null, dryRun };
    }
}

/**
 * 12 小時拉取後接著跑：新貼文按時間由舊到新，最多看 3 則候選，
 * 第一則真正嘗試回覆（成功或發佈失敗）就停；節流擋住就整批停；
 * skip（太舊／空白／模型說不回）則繼續看下一則。一次拉取最多一則回覆。
 */
export async function runThreadsAutoReplies(
    env: ThreadsAutoEnv,
    newPosts: ThreadsPost[],
    deps: AutoReplyDeps = {},
): Promise<{ attempted: number; results: AutoReplyResult[] }> {
    await ensureThreadsSchema(env.DB);
    const candidates = [...newPosts]
        .filter((p) => p.account === 'her')
        .sort((a, b) => a.postedAt - b.postedAt)
        .slice(0, THREADS_AUTO_MAX_CANDIDATES_PER_RUN);
    const results: AutoReplyResult[] = [];
    for (const post of candidates) {
        const r = await autoReplyToPost(env, post.id, {}, deps);
        results.push(r);
        // 節流／開關／冷卻擋住：後面的也不用試了。
        if (!r.ok && r.action === 'error' && /disabled|backoff|daily_cap|spacing/.test(r.reason)) break;
        // 真的嘗試回覆過（發出去了，或發佈失敗）：這輪就到這裡，一則就好。
        if (r.action === 'reply' || (r.action === 'error' && r.reason.startsWith('publish_failed'))) break;
    }
    return { attempted: results.length, results };
}

// ─── HTTP 路由（掛進 worker/line/src/index.ts，放在 handleThreadsRequest 之前：
///threads-auto-* 也符合 '/threads-' 前綴，先被 Threads 路由吃掉會變 404） ─
/**
 * 路由（全部要 LINE_WORKER_TOKEN）：
 *   GET  /threads-auto-status                  開關、每日上限、間隔、冷卻、今日已自動回覆數
 *   POST /threads-auto-config {enabled?, dailyCap?}  開／關、改每日上限（不用重新部署）
 *   POST /threads-auto-reply {postId, dryRun?, force?}  手動觸發一則（dryRun 只決策不發文）
 *   GET  /threads-auto-log?limit=              最近的自主決策記錄
 */
export async function handleThreadsAutoRequest(req: Request, env: ThreadsAutoEnv): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/threads-auto')) return null;
    await ensureThreadsSchema(env.DB);
    if (!workerTokenOk(req, env)) {
        return err(401, 'unauthorized', '需要 LINE_WORKER_TOKEN（Authorization: Bearer 或 X-Client-Token）');
    }

    if (path === '/threads-auto-status' && req.method === 'GET') {
        const config = await getAutoConfig(env.DB);
        return json({
            ok: true,
            autoReply: {
                ...config,
                nextAllowedAtIso: config.nextAllowedAt ? new Date(config.nextAllowedAt).toISOString() : null,
                backoffUntilIso: config.backoffUntil ? new Date(config.backoffUntil).toISOString() : null,
            },
            limits: {
                minSpacingMs: THREADS_AUTO_MIN_SPACING_MS,
                jitterMs: THREADS_AUTO_JITTER_MS,
                maxCandidatesPerRun: THREADS_AUTO_MAX_CANDIDATES_PER_RUN,
                maxPostAgeMs: THREADS_AUTO_MAX_POST_AGE_MS,
                model: 'snapshot dialogueApi model',
                modelFallback: THREADS_AUTO_MODEL_FALLBACK,
            },
        });
    }

    if (path === '/threads-auto-config' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (typeof body.enabled === 'boolean') await setAutoReplyEnabled(env.DB, body.enabled);
        if (typeof body.dailyCap === 'number' && Number.isFinite(body.dailyCap)) {
            await setAutoDailyCap(env.DB, body.dailyCap);
        }
        const config = await getAutoConfig(env.DB);
        return json({ ok: true, autoReply: config });
    }

    if (path === '/threads-auto-reply' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (typeof body.postId !== 'string' || !body.postId.trim()) {
            return err(400, 'empty_post_id', 'postId 不可為空');
        }
        try {
            const r = await autoReplyToPost(env, body.postId, {
                dryRun: body.dryRun === true,
                force: body.force === true,
            });
            return json({ ok: r.ok, ...r }, r.ok ? 200 : 502);
        } catch (e) {
            return err(502, 'auto_reply_failed', e instanceof Error ? e.message : String(e));
        }
    }

    if (path === '/threads-auto-log' && req.method === 'GET') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 20) || 20, 1), 100);
        const rows = await env.DB.prepare(
            'SELECT * FROM threads_auto_log ORDER BY created_at DESC LIMIT ?',
        ).bind(limit).all<any>();
        const items: AutoLogRow[] = (rows.results ?? []).map((r: any) => ({
            id: String(r.id),
            post_id: String(r.post_id),
            action: r.action,
            reason: r.reason ?? null,
            reply_text: r.reply_text ?? null,
            published_id: r.published_id ?? null,
            created_at: Number(r.created_at),
        }));
        return json({ ok: true, items });
    }

    return err(404, 'unknown_threads_auto_route', `未知的自主回覆路由：${req.method} ${path}`);
}
