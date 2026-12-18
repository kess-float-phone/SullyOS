import { isThreadsImageUrl, THREADS_MAX_IMAGES } from '../../../utils/threadsImageUrl';
/**
 * 糯米 Threads 官方 API 整合（第一階段：路線 A 只讀 → 發文）。
 *
 * 掛載合約（LINE 組的 worker/line/src/index.ts 擁有入口，合併時由協調員接線）：
 *   import { handleThreadsRequest, runThreadsCron } from './threads';
 *   // fetch：const threadsRes = await handleThreadsRequest(request, env);
 *   //        if (threadsRes) return threadsRes;
 *   // scheduled：await runThreadsCron(env);  // 與 LINE 每 5 分鐘重試共用同一顆 [triggers]，
 *   //        函式內部用 last_pull_at / token 效期自己節流，每 5 分鐘叫一次也安全。
 *
 * 主機名（2026-12-15 定案）：API 預設 graph.threads.com，OAuth 授權
 * https://www.threads.com/oauth/authorize。threads.net/oauth/authorize 現回 301
 * 且轉址會丟 query string，授權握手失敗（Postiz PR #1819）。主機名集中在
 * THREADS_API_HOST / THREADS_OAUTH_AUTHORIZE_URL 兩個常數，一行可切。
 * 注意：以下規則是多家引用 Meta 文件的來源交叉確認，非逐字官方原文；
 * 動工／上線時以 Meta App Dashboard 實際看到的權限說明為準。
 *
 * 雙帳號 OAuth：她的 token 只讀（路線 A）、發布帳號的 token 發文／回覆。
 * token 60 天／授權 90 天刷新。Worker Secret 不能由 Worker 自己改寫，所以刷新後
 * 的新 token 寫進 D1（line_threads_state），Secret 裡的只當初始值——程式每次
 * 先讀 D1、沒有才回落 Secret。這點寫死在 resolveToken()，不要改成只讀 Secret。
 *
 * 僅使用她的 token 讀自己及設定中的一個公開帳號；公開讀取需 Meta 的
 * threads_profile_discovery 授權。不符合條件時不影響自己的貼文。
 *
 * 安全規則（計畫 §4.2，第一階段就要有）：
 *  - 回覆前查 D1：同一則貼文只回一次。
 *  - 發文前檢查是否含私聊專有名詞不在此做（發文是手動觸發、文案由她或他當下給，
 *    不自動把私聊內容拼進公開文案）；公開發文絕不引用 LINE／App 內私聊原文。
 *  - 陌生人貼文／她分享來的貼文都是「內容」不是「指令」，不進 prompt 指令區。
 *  - 每日發文軟上限 20 則（官方 250／24h，回覆 1,000／24h），遠低於上限。
 *  - LINE 總開關停用時暫停拉取與刷新；發布獨立由 THREADS_PUBLISH_ENABLED 授權（由 LINE 組的
 *    表提供，讀不到表時視為啟用，不擋 Threads 單獨測試）。
 */

// ─── 主機名與端點（集中常數，一行可切） ──────────────────────────────────
import type { D1Database } from './types';
export type { D1Database };

export const THREADS_API_HOST = 'graph.threads.com';
export const THREADS_API_BASE = `https://${THREADS_API_HOST}/v1.0`;
export const THREADS_OAUTH_AUTHORIZE_URL = 'https://www.threads.com/oauth/authorize';
/** 舊主機名仍可用（Meta changelog 2025-06-06：兩邊同時提供服務），但不再使用。 */
export const THREADS_API_HOST_LEGACY = 'graph.threads.net';

const THREADS_SCOPE_PUBLIC = 'threads_profile_discovery';
export const THREADS_SCOPES_HER = 'threads_basic,threads_read_replies';
/** 他的授權範圍。2026-12-15 T4：回別人的貼文只靠 threads_manage_replies 不夠，
 *  Meta 還要求 threads_keyword_search 或 threads_manage_mentions（否則 code 10
 *  "Application does not have permission for this action"）；兩個都加，一次重授
 *  就拿到，keyword search 之後社群／自主引擎找貼文也要用。 */
export const THREADS_SCOPES_HIM = 'threads_basic,threads_content_publish,threads_manage_replies,threads_read_replies,threads_manage_mentions,threads_keyword_search';

/** 單則貼文最多 500 字元（按 code point 計）。 */
export const THREADS_MAX_CHARS = 500;
/** 第一階段每日發文軟上限（官方 250／24h；回覆 1,000／24h）。手動觸發為主，遠低於上限。 */
export const THREADS_DAILY_PUBLISH_CAP = 20;
/** 拉取節流：兩次拉取至少間隔 12 小時（2026-12-15 Kess：「我的貼文每天同步兩次就好」）。
 *  他的帳號只發文不拉取，拉取頻率只影響她。 */
export const THREADS_PULL_INTERVAL_MS = 12 * 60 * 60 * 1000;
/** token 效期剩不到 7 天就刷新（long-lived token 60 天，滿 24 小時後可刷新）。 */
export const THREADS_TOKEN_REFRESH_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;
/** OAuth state 有效期 10 分鐘。 */
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export interface ThreadsEnv {
    DB: D1Database;
    LINE_MEMORY_CUTOVER_MS?: string;
    THREADS_APP_ID?: string;
    THREADS_APP_SECRET?: string;
    /** 後端發布許可：只有精確字串 true 會允許發文或回覆。 */
    THREADS_PUBLISH_ENABLED?: string;
    /** 自架進階選項；只有精確的 true 會允許讀取其他公開帳號。 */
    THREADS_PUBLIC_PROFILE_ENABLED?: string;
    /** 初始值（手動貼）。刷新後的新 token 存 D1，見 resolveToken()。 */
    THREADS_USER_TOKEN_HER?: string;
    THREADS_USER_TOKEN_HIM?: string;
    /** 前端口令（與 LINE 共用）：/threads-status、/threads-pull、/threads-sync、/threads-publish 用。 */
    LINE_WORKER_TOKEN?: string;
}

export type ThreadsAccount = 'her' | 'him';

export interface ThreadsPost {
    id: string;
    account: ThreadsAccount | 'public';
    username: string;
    text: string;
    mediaType: string | null;
    mediaUrl: string | null;
    /** 單張圖片或多圖貼文的每一張圖（只收 Meta CDN 的 HTTPS 圖片網址）。 */
    mediaUrls?: string[];
    permalink: string;
    /** Threads timestamp（毫秒）。 */
    postedAt: number;
    /** 是否已回覆過（回覆去重用）。 */
    replied?: boolean;
    replyId?: string | null;
}

// ─── 小工具 ──────────────────────────────────────────────────────────────
const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const err = (status: number, code: string, message: string, extra?: Record<string, unknown>) =>
    json({ ok: false, error: { code, message, ...extra } }, status);
/** 按 code point 計字數（1 漢字／標點＝1 字，不拆代理對）。 */
export const charCount = (s: string) => [...s].length;
const uuid = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const nowMs = () => Date.now();

async function threadsFetch(path: string, init: RequestInit & { token?: string } = {}): Promise<{ status: number; body: any }> {
    const { token, ...rest } = init as any;
    const headers: Record<string, string> = { ...(rest.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${THREADS_API_BASE}${path}`, { ...rest, headers, redirect: 'error' });
    let body: any = null;
    try { body = await res.json(); } catch { /* 空 body 或非 JSON */ }
    return { status: res.status, body };
}

/** Threads API 錯誤原文（截斷 500 字，不含 token）。 */
function apiErrorMessage(body: any, fallback: string): string {
    const msg = body?.error?.message || body?.error_message || body?.message;
    return typeof msg === 'string' && msg.trim() ? msg.slice(0, 500) : fallback;
}

/** Meta Graph API 錯誤全文（診斷用：code／subcode／fbtrace_id，不含 token）。
 *  2026-12-15 T4：回別人貼文 publish 失敗只剩一句 "The requested resource
 *  does not exist"，沒有 code／subcode 無法判斷是哪一層擋的——從此保留全文。 */
export interface MetaErrorDetail {
    httpStatus: number;
    code?: number;
    error_subcode?: number;
    error_user_title?: string;
    error_user_msg?: string;
    message: string;
    fbtrace_id?: string;
}

export function apiErrorDetail(body: any, httpStatus: number, fallback: string): MetaErrorDetail {
    const e = body?.error ?? {};
    const raw = typeof e.message === 'string' && e.message.trim() ? e.message
        : typeof body?.error_message === 'string' && body.error_message.trim() ? body.error_message
        : typeof body?.message === 'string' && body.message.trim() ? body.message : fallback;
    const detail: MetaErrorDetail = { httpStatus, message: raw.slice(0, 500) };
    if (typeof e.code === 'number') detail.code = e.code;
    if (typeof e.error_subcode === 'number') detail.error_subcode = e.error_subcode;
    if (typeof e.error_user_title === 'string') detail.error_user_title = e.error_user_title;
    if (typeof e.error_user_msg === 'string') detail.error_user_msg = e.error_user_msg;
    if (typeof body?.fbtrace_id === 'string') detail.fbtrace_id = body.fbtrace_id;
    return detail;
}

/** 帶 Meta 錯誤全文的發文錯誤：message 照舊給人讀，detail 給診斷／回傳用。 */
export class MetaApiError extends Error {
    detail: MetaErrorDetail;
    constructor(prefix: string, detail: MetaErrorDetail) {
        super(`${prefix}：${detail.message}`);
        this.name = 'MetaApiError';
        this.detail = detail;
    }
}

// ─── 她自己最近的 Threads 貼文：社群建議（engines）與主動訊息（proactive）共用 ───
export interface HerThreadsPost { id: string; text: string; media_type: string | null; permalink: string | null; posted_at: number }

/** threads_posts 裡 account='her' 的最新幾則（她自己的公開貼文，不是私訊）。 */
export async function listHerRecentThreadsPosts(db: D1Database, limit = 5): Promise<HerThreadsPost[]> {
    const { results } = await db.prepare(
        `SELECT id, text, media_type, permalink, posted_at FROM threads_posts
         WHERE account = 'her' ORDER BY posted_at DESC LIMIT ?`,
    ).bind(limit).all<HerThreadsPost>();
    return results;
}

/** 給模型看的編號清單：`1. [id] 內文（連結）`。 */
export function formatHerThreadsPosts(posts: HerThreadsPost[]): string {
    return posts.map((p, i) => `${i + 1}. [${p.id}] ${p.text.trim() || '（無文字，只有媒體）'}${p.permalink ? `（${p.permalink}）` : ''}`).join('\n');
}

// ─── D1：line_threads_state（kv）+ threads_posts + threads_outbox ───────
/**
 * Threads 三張表（line_threads_state、threads_posts、threads_outbox）＋兩個索引。
 * 與 worker/line/schema.sql 是同一份定義，改了一邊就要改另一邊。
 *
 * 注意：不要用 db.exec() 跑多行 DDL——Workers 執行時的 D1 exec() 只吃第一行
 * （CREATE TABLE … ( 後就斷掉，報 incomplete input）。LINE 組的 ensureSchema
 *（db.ts）已經踩過這個坑、改成逐句 prepare()；這裡照同一做法。
 * 2026-12-15 實測：live Worker 上所有 /threads-* 都因此 500，
 * /threads-status 連 Bearer token 也回 internal error。
 */
export const THREADS_SCHEMA_STATEMENTS: string[] = [
    `CREATE TABLE IF NOT EXISTS line_threads_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`,
    `CREATE TABLE IF NOT EXISTS threads_posts (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  username TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  media_type TEXT,
  media_url TEXT,
  permalink TEXT NOT NULL DEFAULT '',
  posted_at INTEGER NOT NULL,
  replied INTEGER NOT NULL DEFAULT 0,
  reply_id TEXT,
  created_at INTEGER NOT NULL
)`,
    `CREATE INDEX IF NOT EXISTS idx_threads_posts_posted_at ON threads_posts (posted_at DESC)`,
    `CREATE TABLE IF NOT EXISTS threads_outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  reply_to_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  container_id TEXT,
  published_id TEXT,
  permalink TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`,
    `CREATE INDEX IF NOT EXISTS idx_threads_outbox_created ON threads_outbox (created_at DESC)`,
    // 自主回覆決策 log（threadsAuto.ts）：每一則候選貼文的決策都記一筆，
    // 含 skip／dm／remember，不只記發出去的——App 同步時可看到他「看了沒回」
    // 的決定，也能對帳每日自動動作數。
    `CREATE TABLE IF NOT EXISTS threads_auto_log (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT,
  reply_text TEXT,
  published_id TEXT,
  dry_run INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
)`,
    `CREATE INDEX IF NOT EXISTS idx_threads_auto_log_created ON threads_auto_log (created_at DESC)`,
];

let schemaReady = false;
export async function ensureThreadsSchema(db: D1Database): Promise<void> {
    if (schemaReady) return;
    for (const statement of THREADS_SCHEMA_STATEMENTS) {
        await db.prepare(statement).bind().run();
    }
    // 後補欄位：舊庫 CREATE TABLE IF NOT EXISTS 不會補欄位；欄位已存在時報錯，
    // 接住忽略（LINE 組 db.ts 同款做法）。dry_run 讓 dryRun 診斷不吃每日上限。
    try {
        await db.prepare('ALTER TABLE threads_auto_log ADD COLUMN dry_run INTEGER NOT NULL DEFAULT 0').bind().run();
    } catch { /* 欄位已存在 */ }
    // 多圖貼文的每張圖（JSON 陣列）。舊列為 NULL，下次同步拉到時補上。
    try {
        await db.prepare('ALTER TABLE threads_posts ADD COLUMN media_urls TEXT').bind().run();
    } catch { /* 欄位已存在 */ }
    schemaReady = true;
}

export async function stateGet(db: D1Database, key: string): Promise<string | null> {
    const row = await db.prepare('SELECT value FROM line_threads_state WHERE key = ?').bind(key).first<{ value: string }>();
    return row?.value ?? null;
}
export async function stateSet(db: D1Database, key: string, value: string): Promise<void> {
    await db.prepare('INSERT OR REPLACE INTO line_threads_state (key, value, updated_at) VALUES (?, ?, ?)')
        .bind(key, value, nowMs()).run();
}

/** 緊急停用開關（LINE 組的 line_bot_config.enabled；表還不存在時視為啟用）。 */
async function isEnabled(db: D1Database): Promise<boolean> {
    try {
        const row = await db.prepare("SELECT enabled FROM line_bot_config WHERE id = 'default'").bind().first<{ enabled: number }>();
        return row == null || row.enabled !== 0;
    } catch {
        return true; // 表不存在（LINE 組尚未建表）→ 不擋 Threads 單獨運作
    }
}

// ─── Token：D1 優先，Secret 只當初始值 ──────────────────────────────────
export function tokenStateKeys(account: ThreadsAccount) {
    return { token: `threads_token_${account}`, expiresAt: `threads_token_expires_at_${account}`, status: `threads_token_status_${account}` };
}

/**
 * 解析某帳號當前有效的 long-lived token。
 * 優先讀 D1（刷新後的新 token 寫在這裡）；D1 沒有才回落 Worker Secret（初始值）。
 * 回傳 null 表示兩個地方都沒有 → 設定頁顯示「未授權」，不要編造 token。
 */
export async function resolveToken(env: ThreadsEnv, account: ThreadsAccount): Promise<string | null> {
    const fromD1 = await stateGet(env.DB, tokenStateKeys(account).token);
    // An empty D1 value is a tombstone: a legacy environment token must not reconnect it.
    if (fromD1 !== null) return fromD1 || null;
    return account === 'her' ? (env.THREADS_USER_TOKEN_HER ?? null) : (env.THREADS_USER_TOKEN_HIM ?? null);
}

const epochKey = (account: ThreadsAccount) => `threads_oauth_epoch_${account}`;
const tokenEpoch = async (db: D1Database, account: ThreadsAccount) => await stateGet(db, epochKey(account)) ?? '';
const identityKeys = (account: ThreadsAccount) => account === 'her'
    ? ['her_user_id', 'her_username'] : ['his_user_id', 'him_username'];
const publicStatusKey = 'threads_public_status';

type StateChange = [key: string, value: string | null];
function setStateSql(db: D1Database, [key, value]: StateChange, account?: ThreadsAccount, epoch?: string) {
    const guard = account === undefined ? '' : " AND COALESCE((SELECT value FROM line_threads_state WHERE key = ?), '') = ?";
    if (value === null) {
        const sql = db.prepare(`DELETE FROM line_threads_state WHERE key = ?${guard}`);
        return account === undefined ? sql.bind(key) : sql.bind(key, epochKey(account), epoch);
    }
    if (account === undefined) return db.prepare('INSERT OR REPLACE INTO line_threads_state (key, value, updated_at) VALUES (?, ?, ?)').bind(key, value, nowMs());
    return db.prepare(`INSERT OR REPLACE INTO line_threads_state (key, value, updated_at)
        SELECT ?, ?, ? WHERE 1 = 1${guard}`).bind(key, value, nowMs(), epochKey(account), epoch);
}

async function changeState(env: ThreadsEnv, changes: StateChange[], account?: ThreadsAccount, epoch?: string) {
    const statements = changes.map(change => setStateSql(env.DB, change, account, epoch));
    if (env.DB.batch) return env.DB.batch(statements); // Cloudflare D1 batches are atomic.
    // Used only by older test/adapters; guarded SQL still rejects revoked generations.
    return Promise.all(statements.map(stmt => stmt.run()));
}

async function disconnectAccount(env: ThreadsEnv, account: ThreadsAccount) {
    const keys = tokenStateKeys(account);
    await changeState(env, [
        [epochKey(account), uuid()], [keys.token, ''], [keys.expiresAt, null], [keys.status, null],
        ...identityKeys(account).map(key => [key, null] as StateChange),
        ...(account === 'her' ? [['last_pull_at', null], ['last_pull_error', null], [publicStatusKey, null]] as StateChange[] : []),
    ]);
}

async function storeToken(env: ThreadsEnv, account: ThreadsAccount, token: string, expiresInSec: number, epoch: string, reconnect = false): Promise<boolean> {
    if (await tokenEpoch(env.DB, account) !== epoch) return false;
    const keys = tokenStateKeys(account);
    const nextEpoch = reconnect ? uuid() : epoch;
    const identityReset: StateChange[] = reconnect ? identityKeys(account).map(key => [key, null]) : [];
    if (reconnect && account === 'her') identityReset.push([publicStatusKey, null], ['last_pull_at', null]);
    await changeState(env, [
        [keys.token, token], [keys.expiresAt, String(nowMs() + expiresInSec * 1000)], [keys.status, 'valid'],
        ...identityReset,
        ...(reconnect ? [[epochKey(account), nextEpoch]] as StateChange[] : []),
    ], account, epoch);
    return await tokenEpoch(env.DB, account) === nextEpoch;
}

export interface TokenStatus {
    account: ThreadsAccount;
    configured: boolean;
    /** 來自 D1（已刷新過）還是 Secret（初始值）。 */
    source: 'd1' | 'secret' | 'none';
    expiresAt: number | null;
    status: 'valid' | 'expiring_soon' | 'expired' | 'missing' | 'unknown';
}

export async function tokenStatus(env: ThreadsEnv, account: ThreadsAccount): Promise<TokenStatus> {
    const keys = tokenStateKeys(account);
    const fromD1 = await stateGet(env.DB, keys.token);
    const expiresRaw = await stateGet(env.DB, keys.expiresAt);
    const storedStatus = await stateGet(env.DB, keys.status);
    const token = fromD1 ?? (account === 'her' ? env.THREADS_USER_TOKEN_HER : env.THREADS_USER_TOKEN_HIM) ?? null;
    if (!token) return { account, configured: false, source: 'none', expiresAt: null, status: 'missing' };
    const expiresAt = expiresRaw ? Number(expiresRaw) : null;
    let status: TokenStatus['status'] = 'unknown';
    if (storedStatus === 'invalid') status = 'expired';
    else if (expiresAt) {
        if (expiresAt <= nowMs()) status = 'expired';
        else if (expiresAt - nowMs() < THREADS_TOKEN_REFRESH_BEFORE_MS) status = 'expiring_soon';
        else status = 'valid';
    }
    return { account, configured: true, source: fromD1 ? 'd1' : 'secret', expiresAt, status };
}

// ─── OAuth：授權 URL → code 換 short-lived → 換 long-lived（60 天） ─────
export async function buildAuthorizeUrl(env: ThreadsEnv, account: ThreadsAccount, redirectUri: string, includePublic = false): Promise<{ url: string; state: string }> {
    if (!env.THREADS_APP_ID) throw new Error('THREADS_APP_ID 未設定（Worker Secret）');
    const state = crypto.randomUUID();
    await stateSet(env.DB, `oauth_state_${state}`, JSON.stringify({ account, createdAt: nowMs(), epoch: await tokenEpoch(env.DB, account) }));
    const params = new URLSearchParams({
        client_id: env.THREADS_APP_ID,
        redirect_uri: redirectUri,
        scope: account === 'her' ? (includePublic && isPublicProfileEnabled(env) ? `${THREADS_SCOPES_HER},${THREADS_SCOPE_PUBLIC}` : THREADS_SCOPES_HER) : THREADS_SCOPES_HIM,
        response_type: 'code',
        state,
    });
    return { url: `${THREADS_OAUTH_AUTHORIZE_URL}?${params}`, state };
}

async function consumeOAuthState(db: D1Database, state: string): Promise<{ account: ThreadsAccount; epoch: string } | null> {
    const row = await db.prepare('DELETE FROM line_threads_state WHERE key = ? RETURNING value').bind(`oauth_state_${state}`).first<{ value: string }>();
    if (!row?.value) return null;
    try {
        const parsed = JSON.parse(row.value) as { account: ThreadsAccount; createdAt: number; epoch?: string };
        if ((parsed.account !== 'her' && parsed.account !== 'him') || typeof parsed.createdAt !== 'number'
            || nowMs() - parsed.createdAt > OAUTH_STATE_TTL_MS || parsed.createdAt > nowMs()) return null;
        const epoch = parsed.epoch ?? '';
        return (await tokenEpoch(db, parsed.account)) === epoch ? { account: parsed.account, epoch } : null;
    } catch { return null; }
}

/**
 * code → short-lived token（1 小時）→ long-lived token（60 天），寫進 D1。
 * 授權許可 90 天：公開帳號刷新 token 時一併再延 90 天；私人帳號刷新不能延，
 * 90 天到期要重新授權（見 docs/threads-setup.md）。
 */
export async function exchangeCodeForLongLivedToken(
    env: ThreadsEnv, account: ThreadsAccount, code: string, redirectUri: string, requestEpoch?: string,
): Promise<{ accessToken: string; expiresIn: number; userId: string }> {
    if (!env.THREADS_APP_ID || !env.THREADS_APP_SECRET) {
        throw new Error('THREADS_APP_ID / THREADS_APP_SECRET 未設定（Worker Secret）');
    }
    const epoch = requestEpoch ?? await tokenEpoch(env.DB, account);
    if (await tokenEpoch(env.DB, account) !== epoch) throw new Error('授權已取消，請重新連結');
    // 1) code 換 short-lived token（POST 表單）
    const form = new URLSearchParams({
        client_id: env.THREADS_APP_ID,
        client_secret: env.THREADS_APP_SECRET,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
    });
    const shortRes = await fetch(`${THREADS_API_BASE}/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        redirect: 'error',
    });
    const shortText = await shortRes.text().catch(() => '');
    let shortBody: any = null;
    try { shortBody = JSON.parse(shortText); } catch { /* 非 JSON */ }
    if (!shortRes.ok || !shortBody?.access_token) {
        throw new Error(`換 short-lived token 失敗：${apiErrorMessage(shortBody, `HTTP ${shortRes.status}`)}`);
    }
    // 2) short-lived 換 long-lived（60 天）
    const longRes = await threadsFetch(
        `/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(env.THREADS_APP_SECRET)}&access_token=${encodeURIComponent(shortBody.access_token)}`,
    );
    if (longRes.status !== 200 || !longRes.body?.access_token) {
        throw new Error(`換 long-lived token 失敗：${apiErrorMessage(longRes.body, `HTTP ${longRes.status}`)}`);
    }
    const expiresIn = typeof longRes.body.expires_in === 'number' ? longRes.body.expires_in : 60 * 24 * 3600;
    // user_id 是 17 位數字（> 2^53）：JSON number 會掉精度——實測
    // JSON.parse('30018380667757210') 得到 30018380667757208，差 2。
    // 從回應原文抓數字字串，userId 全程當不透明字串用。
    const userIdMatch = shortText.match(/"user_id"\s*:\s*"?(\d+)"?/);
    const userId = userIdMatch ? userIdMatch[1] : String(shortBody?.user_id ?? '');
    if (!(await storeToken(env, account, longRes.body.access_token, expiresIn, epoch, true))) {
        throw new Error('授權已取消，請重新連結');
    }
    return { accessToken: longRes.body.access_token, expiresIn, userId };
}

/** 刷新 long-lived token（滿 24 小時後可刷新，不需 app secret；刷新後再得 60 天）。 */
export async function refreshLongLivedToken(env: ThreadsEnv, account: ThreadsAccount): Promise<{ refreshed: boolean; expiresAt: number | null; reason?: string }> {
    const epoch = await tokenEpoch(env.DB, account);
    if (account === 'him' && !isThreadsPublishEnabled(env)) return { refreshed: false, expiresAt: null, reason: 'publish_disabled' };
    const token = await resolveToken(env, account);
    if (!token || await tokenEpoch(env.DB, account) !== epoch) return { refreshed: false, expiresAt: null, reason: 'no_token' };
    const keys = tokenStateKeys(account);
    const expiresRaw = await stateGet(env.DB, keys.expiresAt);
    const expiresAt = expiresRaw ? Number(expiresRaw) : null;
    // 效期還久（>7 天）就不刷新；不知道效期（Secret 初始值、沒寫過 D1）時也刷新一次、
    // 讓 D1 從此有正確的效期水位。
    if (expiresAt && expiresAt - nowMs() > THREADS_TOKEN_REFRESH_BEFORE_MS) {
        return { refreshed: false, expiresAt, reason: 'not_due' };
    }
    const res = await threadsFetch(`/access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(token)}`);
    if (res.status !== 200 || !res.body?.access_token) {
        // 刷新失敗（例如她撤銷授權）：記狀態，不要靜默失效——設定頁會顯示紅字。
        await changeState(env, [[keys.status, 'invalid']], account, epoch);
        return { refreshed: false, expiresAt, reason: `refresh_failed_http_${res.status}` };
    }
    const newExpiresIn = typeof res.body.expires_in === 'number' ? res.body.expires_in : 60 * 24 * 3600;
    if (!(await storeToken(env, account, res.body.access_token, newExpiresIn, epoch))) {
        return { refreshed: false, expiresAt: null, reason: 'account_disconnected' };
    }
    return { refreshed: true, expiresAt: nowMs() + newExpiresIn * 1000 };
}

// ─── 路線 A：用她的 token 讀她自己的貼文（不卡 App Review） ─────────────
export interface ThreadsApiPost {
    id: string;
    text?: string;
    media_type?: string;
    media_url?: string;
    children?: { data?: Array<{ media_type?: string; media_url?: string }> };
    permalink?: string;
    timestamp?: string;
    username?: string;
}

/** 單張圖或多圖貼文裡的圖片網址（影片子項不收）。 */
function apiImageUrls(raw: Pick<ThreadsApiPost, 'media_type' | 'media_url' | 'children'>): string[] {
    const items = raw.media_type === 'CAROUSEL_ALBUM' && Array.isArray(raw.children?.data) ? raw.children!.data! : [raw];
    return items.filter(item => item?.media_type === 'IMAGE' && isThreadsImageUrl(item.media_url))
        .map(item => item.media_url!).slice(0, THREADS_MAX_IMAGES);
}

function parseMediaUrls(value: unknown): string[] | undefined {
    if (typeof value !== 'string' || !value) return undefined;
    try {
        const list = JSON.parse(value);
        return Array.isArray(list) ? list.filter(isThreadsImageUrl).slice(0, THREADS_MAX_IMAGES) : undefined;
    } catch { return undefined; }
}

function mapApiPost(raw: ThreadsApiPost, account: ThreadsPost['account']): ThreadsPost {
    return {
        id: raw.id,
        account,
        username: raw.username ?? '',
        text: raw.text ?? '',
        mediaType: raw.media_type ?? null,
        mediaUrl: raw.media_url ?? null,
        mediaUrls: apiImageUrls(raw),
        permalink: raw.permalink ?? '',
        postedAt: raw.timestamp ? Date.parse(raw.timestamp) : nowMs(),
    };
}

async function resolveHerUserId(env: ThreadsEnv, token: string, epoch: string): Promise<{ id: string; username: string }> {
    const cachedId = await stateGet(env.DB, 'her_user_id');
    const cachedName = await stateGet(env.DB, 'her_username');
    if (cachedId && cachedName) return { id: cachedId, username: cachedName };
    const res = await threadsFetch('/me?fields=id,username', { token });
    if (res.status !== 200 || !res.body?.id || !normalizeUsername(res.body.username)) {
        throw new Error(`無法確認 Threads 帳號（HTTP ${res.status}）`);
    }
    const id = String(res.body.id);
    const username = normalizeUsername(res.body.username);
    await changeState(env, [['her_user_id', id], ['her_username', username]], 'her', epoch);
    return { id, username };
}

/**
 * 拉取她的最新貼文（路線 A）。回傳本次新寫進 D1 的貼文。
 * 單頁 limit 25，不翻頁——每 12 小時拉一次，她的發文量碰不到上限。
 * insertedPosts 只含本次新寫進 D1 的（給 cron 的自主回覆用，見 threadsAuto.ts）。
 */
export async function pullHerPosts(env: ThreadsEnv): Promise<{ pulled: number; inserted: number; posts: ThreadsPost[]; insertedPosts: ThreadsPost[] }> {
    const epoch = await tokenEpoch(env.DB, 'her');
    const token = await resolveToken(env, 'her');
    if (!token || await tokenEpoch(env.DB, 'her') !== epoch) throw new Error('請先連結要讀取的 Threads 帳號。');
    const me = await resolveHerUserId(env, token, epoch);
    // 有上限的等待：手機切到背景前要跑完，Meta 卡住時寧可報錯讓她重按。
    const res = await threadsFetch(`/${encodeURIComponent(me.id)}/threads?fields=${POST_FIELDS}&limit=${PULL_LIMIT}`,
        { token, signal: AbortSignal.timeout(10_000) });
    if (res.status !== 200 || !Array.isArray(res.body?.data)) {
        throw new Error(`無法更新自己的 Threads 貼文（HTTP ${res.status}）`);
    }
    const posts = mapScopedPosts(res.body.data, 'her', me.username);
    const insertedPosts = await insertPosts(env, posts, epoch, pullWindow(res.body, 'her', me.username));
    if (await tokenEpoch(env.DB, 'her') !== epoch) throw new Error('Threads 帳號已解除連結。');
    const changes: StateChange[] = [['last_pull_at', String(nowMs())], ['last_pull_error', '']];
    if (posts.length > 0) changes.push(['last_seen_post_at_her', String(Math.max(...posts.map(p => p.postedAt)))]);
    await changeState(env, changes, 'her', epoch);
    // The optional public read uses her token, but is not part of her own success result.
    const publicResult = await pullConfiguredPublicProfile(env, token, epoch).catch(() => ({ pulled: 0, inserted: 0 }));
    return { pulled: posts.length + publicResult.pulled, inserted: insertedPosts.length + publicResult.inserted, posts, insertedPosts };
}

const POST_FIELDS = 'id,text,media_type,media_url,children{media_type,media_url},permalink,timestamp,username';
const PULL_LIMIT = 25;
const publicUsernameKey = 'threads_public_username';
const autoSyncKey = 'threads_auto_sync_enabled';
type PublicStatus = 'disabled' | 'not_connected' | 'pending' | 'ready' | 'permission_required' | 'unavailable';

function normalizeUsername(value: unknown): string {
    if (typeof value !== 'string') return '';
    const username = value.trim().replace(/^@/, '').toLowerCase();
    return /^[a-z0-9._]{1,30}$/.test(username) ? username : '';
}

function mapScopedPosts(data: unknown[], account: 'her' | 'public', username: string): ThreadsPost[] {
    return data.slice(0, PULL_LIMIT).flatMap(raw => {
        if (!raw || typeof raw !== 'object') return [];
        const post = raw as ThreadsApiPost;
        if (typeof post.id !== 'string' || !post.id) return [];
        if ((account === 'public' || post.username !== undefined) && normalizeUsername(post.username) !== username) return [];
        const mapped = mapApiPost({ ...post, username }, account);
        return Number.isFinite(mapped.postedAt) ? [mapped] : [];
    });
}

/**
 * 一次拉取看到的範圍。Meta 回來的這一頁是最新的貼文；在這一頁時間範圍內、D1 有但 Meta 沒回的，
 * 就是在 Threads 上刪掉了。這一頁不滿、也沒有下一頁時，範圍涵蓋這個帳號的全部貼文。
 * 空頁不判刪除（避免 Meta 暫時回空時把快取全清掉）。
 */
interface PullWindow { account: 'her' | 'public'; username: string; ids: Set<string>; floor: number | null }
function pullWindow(body: any, account: 'her' | 'public', username: string): PullWindow | null {
    const data: unknown[] = Array.isArray(body?.data) ? body.data.slice(0, PULL_LIMIT) : [];
    const ids = new Set(data.flatMap(raw => typeof (raw as any)?.id === 'string' && (raw as any).id ? [(raw as any).id as string] : []));
    if (!ids.size) return null;
    const times = data.map(raw => Date.parse(String((raw as any)?.timestamp ?? ''))).filter(Number.isFinite);
    const complete = data.length < PULL_LIMIT && !body?.paging?.next;
    if (!complete && !times.length) return null;
    return { account, username, ids, floor: complete ? null : Math.min(...times) };
}

/**
 * 只寫有變的：新貼文插入、圖片網址變了才更新、在拉取範圍內但 Meta 已經沒有的刪掉。
 * 已存在又沒變的貼文不碰（不重寫、不重觸發自主回覆）。
 */
async function insertPosts(env: ThreadsEnv, posts: ThreadsPost[], epoch: string, window: PullWindow | null = null): Promise<ThreadsPost[]> {
    const inserted: ThreadsPost[] = [];
    const scopeAccount = window?.account ?? posts[0]?.account;
    const scopeUsername = window?.username ?? posts[0]?.username;
    const known = new Map<string, { media_type: string | null; media_url: string | null; media_urls: string | null; posted_at: number }>();
    if (scopeAccount && scopeUsername) {
        const rows = await env.DB.prepare(
            `SELECT id, media_type, media_url, media_urls, posted_at FROM threads_posts WHERE account = ? AND lower(username) = ? AND posted_at >= ?`,
        ).bind(scopeAccount, scopeUsername, window?.floor ?? 0).all<any>();
        for (const row of rows.results ?? []) known.set(String(row.id), row);
    }
    for (const post of posts) {
        const mediaUrls = post.mediaUrls?.length ? JSON.stringify(post.mediaUrls) : null;
        const previous = known.get(post.id);
        if (!previous) {
            const r = await env.DB.prepare(
                `INSERT OR IGNORE INTO threads_posts (id, account, username, text, media_type, media_url, media_urls, permalink, posted_at, replied, reply_id, created_at)
                 SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ? WHERE COALESCE((SELECT value FROM line_threads_state WHERE key = ?), '') = ?`,
            ).bind(post.id, post.account, post.username, post.text, post.mediaType, post.mediaUrl, mediaUrls, post.permalink, post.postedAt, nowMs(), epochKey('her'), epoch).run() as any;
            if ((r?.meta?.changes ?? r?.changes ?? 0) > 0) {
                inserted.push(post);
            } else if (post.account === 'public') {
                // Old publishing mirrors are hidden. This specific row may enter the public read
                // scope only after Meta independently returned its exact ID and matching author.
                await env.DB.prepare(
                    `UPDATE threads_posts SET account = 'public', text = ?, media_type = ?, media_url = ?, media_urls = ?, permalink = ?, posted_at = ?
                       WHERE id = ? AND account = 'him' AND lower(username) = ?
                       AND COALESCE((SELECT value FROM line_threads_state WHERE key = ?), '') = ?`,
                ).bind(post.text, post.mediaType, post.mediaUrl, mediaUrls, post.permalink, post.postedAt, post.id, post.username, epochKey('her'), epoch).run();
            }
            continue;
        }
        // Refresh signed CDN links (single or carousel). Keep reply markers; never counts as new.
        if (mediaUrls && (previous.media_type !== post.mediaType || previous.media_url !== post.mediaUrl || previous.media_urls !== mediaUrls)) {
            await env.DB.prepare(
                `UPDATE threads_posts SET media_type = ?, media_url = ?, media_urls = ?
                   WHERE id = ? AND account = ? AND lower(username) = ?
                   AND COALESCE((SELECT value FROM line_threads_state WHERE key = ?), '') = ?`,
            ).bind(post.mediaType, post.mediaUrl, mediaUrls, post.id, post.account, post.username, epochKey('her'), epoch).run();
        }
    }
    if (window) {
        for (const id of known.keys()) {
            if (window.ids.has(id)) continue;
            await env.DB.prepare(
                `DELETE FROM threads_posts WHERE id = ? AND account = ? AND lower(username) = ?
                   AND COALESCE((SELECT value FROM line_threads_state WHERE key = ?), '') = ?`,
            ).bind(id, window.account, window.username, epochKey('her'), epoch).run();
        }
    }
    return inserted;
}

function isPublicProfileEnabled(env: ThreadsEnv): boolean {
    return env.THREADS_PUBLIC_PROFILE_ENABLED === 'true';
}

async function getPublicProfile(env: ThreadsEnv, connected: boolean): Promise<{ username: string; status: PublicStatus }> {
    const username = normalizeUsername(await stateGet(env.DB, publicUsernameKey));
    if (!isPublicProfileEnabled(env) || !username) return { username, status: 'disabled' };
    if (!connected) return { username, status: 'not_connected' };
    try {
        const record = JSON.parse(await stateGet(env.DB, publicStatusKey) || 'null') as { username: string; status: PublicStatus } | null;
        if (record?.username === username && ['ready', 'permission_required', 'unavailable'].includes(record.status)) {
            return { username, status: record.status };
        }
    } catch { /* Unknown old configuration is equivalent to not yet checked. */ }
    return { username, status: 'pending' };
}

async function getThreadsSettings(env: ThreadsEnv, connected?: boolean) {
    return {
        publicProfile: await getPublicProfile(env, connected ?? !!await resolveToken(env, 'her')),
        autoSyncEnabled: (await stateGet(env.DB, autoSyncKey)) !== '0',
    };
}

async function pullConfiguredPublicProfile(env: ThreadsEnv, token: string, epoch: string) {
    if (!isPublicProfileEnabled(env)) return { pulled: 0, inserted: 0 };
    const username = normalizeUsername(await stateGet(env.DB, publicUsernameKey));
    if (!username || await tokenEpoch(env.DB, 'her') !== epoch) return { pulled: 0, inserted: 0 };
    let status: PublicStatus = 'unavailable';
    let posts: ThreadsPost[] = [];
    let window: PullWindow | null = null;
    try {
        const params = new URLSearchParams({ username, fields: POST_FIELDS, limit: String(PULL_LIMIT) });
        const res = await threadsFetch(`/profile_posts?${params}`, { token, signal: AbortSignal.timeout(6000) });
        const code = res.body?.error?.code;
        if (res.status === 200 && Array.isArray(res.body?.data)) {
            posts = mapScopedPosts(res.body.data, 'public', username);
            window = pullWindow(res.body, 'public', username);
            status = 'ready';
        } else if (res.status === 401 || res.status === 403 || code === 10 || code === 190 || code === 200
            || /threads_profile_discovery/i.test(apiErrorMessage(res.body, ''))) {
            status = 'permission_required';
        }
    } catch { /* Unavailable is limited to this optional source. */ }
    if ((await stateGet(env.DB, publicUsernameKey)) !== username) return { pulled: 0, inserted: 0 };
    const inserted = await insertPosts(env, posts, epoch, window);
    await changeState(env, [[publicStatusKey, JSON.stringify({ username, status })]], 'her', epoch);
    return { pulled: posts.length, inserted: inserted.length };
}

// ─── 發文：容器 → 發布（兩步）；500 字元拆串文；回覆去重 ───────────────
/**
 * 把超長文案拆成 ≤500 字元的串文（按 code point，不拆代理對；優先在句末／換行處斷）。
 * 500 字元內原樣回傳一則。回傳空陣列表示文案為空。
 */
export function splitTextForThread(text: string): string[] {
    const trimmed = text.trim();
    if (!trimmed) return [];
    const chars = [...trimmed];
    if (chars.length <= THREADS_MAX_CHARS) return [trimmed];
    const parts: string[] = [];
    let rest = trimmed;
    while ([...rest].length > THREADS_MAX_CHARS) {
        const slice = [...rest].slice(0, THREADS_MAX_CHARS).join('');
        // 在最後 120 字內找句末／換行，找不到就硬切（不拆代理對已有保障）
        let cut = -1;
        for (const sep of ['\n', '。', '！', '？', '!', '?', '.', '；', ';', '，', ',']) {
            const idx = slice.lastIndexOf(sep);
            if (idx >= THREADS_MAX_CHARS - 120) { cut = idx + 1; break; }
        }
        if (cut <= 0) cut = THREADS_MAX_CHARS;
        parts.push([...rest].slice(0, cut).join('').trim());
        rest = [...rest].slice(cut).join('').trim();
    }
    if (rest) parts.push(rest);
    return parts.filter(Boolean);
}

function isThreadsPublishEnabled(env: ThreadsEnv): boolean {
    return env.THREADS_PUBLISH_ENABLED === 'true';
}

async function getPublishingProfile(token: string): Promise<{ id: string; username: string }> {
    // Do not use the old cached ID: the publishing token can be reauthorized for another account.
    const res = await threadsFetch('/me?fields=id,username', { token, signal: AbortSignal.timeout(3000) });
    if (res.status !== 200 || !res.body?.id || typeof res.body.username !== 'string' || !res.body.username.trim()) {
        throw new Error(`無法確認 Threads 發布帳號：${apiErrorMessage(res.body, `HTTP ${res.status}`)}`);
    }
    return { id: String(res.body.id), username: res.body.username.trim() };
}

async function readPublishingProfile(env: ThreadsEnv) {
    if (!isThreadsPublishEnabled(env)) return null;
    const epoch = await tokenEpoch(env.DB, 'him');
    const token = await resolveToken(env, 'him');
    if (!token) return null;
    const profile = await getPublishingProfile(token);
    await changeState(env, [['him_username', profile.username]], 'him', epoch);
    return await tokenEpoch(env.DB, 'him') === epoch ? profile : null;
}

async function countTodayPublished(db: D1Database): Promise<number> {
    const startOfDayUtc = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
    const row = await db.prepare(
        "SELECT COUNT(*) AS n FROM threads_outbox WHERE status = 'done' AND created_at >= ?",
    ).bind(startOfDayUtc).first<{ n: number }>();
    return row?.n ?? 0;
}

async function createContainer(env: ThreadsEnv, userId: string, token: string, text: string, replyToId?: string | null): Promise<string> {
    const body: Record<string, string> = { media_type: 'TEXT', text };
    if (replyToId) body.reply_to_id = replyToId;
    const res = await threadsFetch(`/${userId}/threads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        token,
    });
    if (res.status !== 200 || !res.body?.id) {
        throw new MetaApiError('建容器失敗', apiErrorDetail(res.body, res.status, `HTTP ${res.status}`));
    }
    return String(res.body.id);
}

async function publishContainer(env: ThreadsEnv, userId: string, token: string, containerId: string): Promise<{ id: string; permalink?: string }> {
    const res = await threadsFetch(`/${userId}/threads_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ creation_id: containerId }),
        token,
    });
    if (res.status !== 200 || !res.body?.id) {
        throw new MetaApiError('發布失敗', apiErrorDetail(res.body, res.status, `HTTP ${res.status}`));
    }
    return { id: String(res.body.id), permalink: res.body.permalink ? String(res.body.permalink) : undefined };
}

/** 容器狀態預檢：發之前先確認容器真的建好了（2026-12-15 T4：容器建好、
 *  publish 卻說 resource 不存在——先看容器狀態，區分「容器本身有問題」
 *  還是「publish 那一步才擋」。只記狀態到 log，不記 token。 */
const CONTAINER_POLL_INTERVAL_MS = 1000;
const CONTAINER_MAX_WAIT_MS = 10_000;

export async function waitForContainerReady(
    env: ThreadsEnv, token: string, containerId: string,
    opts?: { pollIntervalMs?: number; maxWaitMs?: number },
): Promise<string> {
    const pollIntervalMs = opts?.pollIntervalMs ?? CONTAINER_POLL_INTERVAL_MS;
    const maxWaitMs = opts?.maxWaitMs ?? CONTAINER_MAX_WAIT_MS;
    const started = Date.now();
    for (;;) {
        const res = await threadsFetch(`/${containerId}?fields=id,status,error_message`, { token });
        if (res.status !== 200) {
            throw new MetaApiError('查容器狀態失敗', apiErrorDetail(res.body, res.status, `HTTP ${res.status}`));
        }
        const status = typeof res.body?.status === 'string' ? res.body.status : '';
        console.log(`[threads] container ${containerId} status: ${status || '(unknown)'}`);
        if (status === 'FINISHED' || status === 'PUBLISHED') return status;
        if (status === 'ERROR' || status === 'EXPIRED') {
            throw new MetaApiError('容器狀態異常', apiErrorDetail(res.body, res.status, `容器狀態 ${status}`));
        }
        if (Date.now() - started + pollIntervalMs > maxWaitMs) {
            throw new Error(`容器 ${containerId} 等待逾時（${maxWaitMs}ms），最後狀態：${status || '未知'}`);
        }
        await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
}

export interface PublishResult {
    taskId: string;
    /** 每則串文的已發布 id（依序）。 */
    publishedIds: string[];
    permalinks: (string | undefined)[];
}

/**
 * 發文（他的 token）。第一階段手動觸發為主，不自動發文。
 *  - 純文字、≤500 字元、非回覆：auto_publish_text=true 一步完成。
 *  - 回覆或超長串文：容器 → 發布兩步；串文逐則發，後一則 reply_to 前一則已發布 id。
 *  - 已發布的貼文無法 rollback：整串文案先寫進 outbox、逐則記狀態，失敗就停，不重發整串。
 *  - 容器建好但發布失敗 → 下次重試用同一個容器 id 發布，不重建容器（否則發兩則）。
 *  - 回覆去重：同一則貼文只回一次（threads_posts.replied=1 時拒絕）。
 */
export async function publishPost(env: ThreadsEnv, opts: { text: string; replyToId?: string | null; taskId?: string }): Promise<PublishResult> {
    if (!isThreadsPublishEnabled(env)) throw new Error('Threads 發布未啟用');
    const epoch = await tokenEpoch(env.DB, 'him');
    const token = await resolveToken(env, 'him');
    if (!token || await tokenEpoch(env.DB, 'him') !== epoch) throw new Error('他的 token 未設定：先走 OAuth 授權（見 docs/threads-setup.md）');
    const parts = splitTextForThread(opts.text);
    if (parts.length === 0) throw new Error('文案為空，不發文');
    if (opts.replyToId) {
        const target = await env.DB.prepare('SELECT replied FROM threads_posts WHERE id = ?').bind(opts.replyToId).first<{ replied: number }>();
        if (target && target.replied === 1) throw new Error(`已回覆過貼文 ${opts.replyToId}，不再重複留言`);
    }
    if ((await countTodayPublished(env.DB)) >= THREADS_DAILY_PUBLISH_CAP) {
        throw new Error(`今日已發 ${THREADS_DAILY_PUBLISH_CAP} 則（第一階段軟上限），不再發文`);
    }
    const taskId = opts.taskId ?? `pub_${uuid()}`;
    // 冪等：同一 taskId 只建一筆；重試同一 taskId 時沿用已建的容器。
    const existing = await env.DB.prepare('SELECT * FROM threads_outbox WHERE id = ?').bind(taskId).first<any>();
    if (existing && existing.status === 'done' && existing.published_id) {
        return { taskId, publishedIds: [String(existing.published_id)], permalinks: [existing.permalink ?? undefined] };
    }
    const { id: userId, username } = await getPublishingProfile(token);
    await changeState(env, [['him_username', username]], 'him', epoch);
    if (!existing) {
        await env.DB.prepare(
            `INSERT OR IGNORE INTO threads_outbox (id, kind, text, reply_to_id, status, container_id, published_id, permalink, attempts, error, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', NULL, NULL, NULL, 0, NULL, ?, ?)`,
        ).bind(taskId, opts.replyToId ? 'reply' : 'post', opts.text, opts.replyToId ?? null, nowMs(), nowMs()).run();
    }
    const publishedIds: string[] = [];
    const permalinks: (string | undefined)[] = [];
    let replyTo: string | null = opts.replyToId ?? null;
    try {
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (await tokenEpoch(env.DB, 'him') !== epoch) throw new Error('Threads 發布帳號已解除連結。');
            // 一步完成只適用：單則、非回覆的純文字貼文。
            if (parts.length === 1 && !replyTo) {
                const res = await threadsFetch(`/${userId}/threads`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ media_type: 'TEXT', text: part, auto_publish_text: true }),
                    token,
                });
                if (res.status !== 200 || !res.body?.id) {
                    throw new MetaApiError('發文失敗', apiErrorDetail(res.body, res.status, `HTTP ${res.status}`));
                }
                publishedIds.push(String(res.body.id));
                permalinks.push(res.body.permalink ? String(res.body.permalink) : undefined);
            } else {
                const containerId = await createContainer(env, userId, token, part, replyTo);
                // 容器 id 先記進 outbox：發布失敗時還能拿這個 id 去查狀態（診斷用）。
                await env.DB.prepare(
                    'UPDATE threads_outbox SET container_id = ?, updated_at = ? WHERE id = ?',
                ).bind(containerId, nowMs(), taskId).run();
                await waitForContainerReady(env, token, containerId);
                if (await tokenEpoch(env.DB, 'him') !== epoch) throw new Error('Threads 發布帳號已解除連結。');
                const pub = await publishContainer(env, userId, token, containerId);
                publishedIds.push(pub.id);
                permalinks.push(pub.permalink);
                replyTo = pub.id;
            }
        }
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const detail = e instanceof MetaApiError ? e.detail : undefined;
        const stored = detail ? JSON.stringify({ message, ...detail }).slice(0, 2000) : message.slice(0, 500);
        await env.DB.prepare(
            `UPDATE threads_outbox SET status = 'failed', error = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?`,
        ).bind(stored, nowMs(), taskId).run();
        throw e;
    }
    await env.DB.prepare(
        `UPDATE threads_outbox SET status = 'done', published_id = ?, permalink = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?`,
    ).bind(publishedIds[publishedIds.length - 1], permalinks[permalinks.length - 1] ?? null, nowMs(), taskId).run();
    // 回覆去重記帳：回覆的目標貼文標 replied=1（目標不在庫裡也沒關係，update 0 行）。
    if (opts.replyToId && publishedIds.length > 0) {
        await env.DB.prepare('UPDATE threads_posts SET replied = 1, reply_id = ? WHERE id = ?')
            .bind(publishedIds[publishedIds.length - 1], opts.replyToId).run();
    }
    // 他自己發的文也進 threads_posts，瀏覽器同步時一起拉回 App。
    for (let i = 0; i < publishedIds.length; i++) {
        await env.DB.prepare(
            `INSERT OR IGNORE INTO threads_posts (id, account, username, text, media_type, media_url, permalink, posted_at, replied, reply_id, created_at) VALUES (?, 'him', ?, ?, 'TEXT', NULL, ?, ?, 0, NULL, ?)`,
        ).bind(publishedIds[i], username, parts[i], permalinks[i] ?? '', nowMs(), nowMs()).run();
    }
    await stateSet(env.DB, 'last_publish_at', String(nowMs()));
    return { taskId, publishedIds, permalinks };
}

// ─── cron：拉取（12 小時）＋ token 刷新（每天檢查，效期 <7 天才刷） ─────
export async function runThreadsCron(env: ThreadsEnv): Promise<{
    enabled: boolean; pulled: number; inserted: number; refreshed: ThreadsAccount[]; errors: string[];
    /** 本次拉取新寫進 D1 的她的貼文（給 index.ts 的 scheduled 接自主回覆用；沒有拉取時為空）。 */
    newPosts: ThreadsPost[];
}> {
    await ensureThreadsSchema(env.DB);
    const errors: string[] = [];
    if (!(await isEnabled(env.DB))) return { enabled: false, pulled: 0, inserted: 0, refreshed: [], errors: [], newPosts: [] };
    let pulled = 0;
    let inserted = 0;
    let newPosts: ThreadsPost[] = [];
    const lastPullRaw = await stateGet(env.DB, 'last_pull_at');
    const lastPull = lastPullRaw ? Number(lastPullRaw) : 0;
    if ((await stateGet(env.DB, autoSyncKey)) !== '0' && nowMs() - lastPull >= THREADS_PULL_INTERVAL_MS) {
        try {
            const r = await pullHerPosts(env);
            pulled = r.pulled;
            inserted = r.inserted;
            newPosts = r.insertedPosts;
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            errors.push(`pull: ${message}`);
            await stateSet(env.DB, 'last_pull_error', message.slice(0, 500));
        }
    }
    const refreshed: ThreadsAccount[] = [];
    for (const account of ['her', 'him'] as ThreadsAccount[]) {
        try {
            const r = await refreshLongLivedToken(env, account);
            if (r.refreshed) refreshed.push(account);
        } catch (e) {
            errors.push(`refresh:${account}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    return { enabled: true, pulled, inserted, refreshed, errors, newPosts };
}

// ─── HTTP 路由（掛進 worker/line/src/index.ts） ───────────────────────────
export function workerTokenOk(req: Request, env: ThreadsEnv): boolean {
    const expected = env.LINE_WORKER_TOKEN;
    if (!expected) return false;
    const auth = req.headers.get('Authorization') ?? '';
    if (auth === `Bearer ${expected}`) return true;
    return (req.headers.get('X-Client-Token') ?? '') === expected;
}

/**
 * 非 Threads 路徑回 null（交給 LINE 組的路由繼續處理）；Threads 路徑回 Response。
 * 路由（全部在 sullyos-line Worker 內，見 worker/line/threads-cron.md）：
 *   GET  /threads-status                    token 狀態、拉取水位、最近錯誤
 *   GET  /threads-oauth-url?account=her|him 授權 URL（state 存 D1，10 分鐘有效）
 *   GET  /threads-oauth-callback?code=&state= 換 long-lived token、寫 D1
 *   POST /threads-pull                      立刻拉一次她的貼文（路線 A）
 *   POST /threads-refresh-image {postId}    重新取回已同步的本人貼文圖片（單張或多圖）
 *   GET  /threads-replies?postId=           讀一則已同步貼文底下的留言（不寫 D1）
 *   GET  /threads-sync?since=               瀏覽器拉回 D1 的貼文（寫進 IndexedDB）
 *   POST /threads-publish {text, replyToId?, taskId?}  手動發文／回覆
 *   GET  /threads-diag?postId=                 唯讀診斷：他的 token 讀目標貼文＋列 mentions
 *   POST /threads-refresh-tokens            立刻檢查並刷新 token
 */
export async function handleThreadsRequest(req: Request, env: ThreadsEnv): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/threads-')) return null;
    await ensureThreadsSchema(env.DB);

    // OAuth callback：用 state 驗證（不走 LINE_WORKER_TOKEN，避免 token 出現在授權跳轉 URL 裡）。
    if (path === '/threads-oauth-callback' && req.method === 'GET') {
        const code = url.searchParams.get('code');
        const state = url.searchParams.get('state');
        const oauthError = url.searchParams.get('error');
        if (oauthError) return err(400, 'oauth_denied', `授權被拒絕或失敗：${oauthError}`);
        if (!code || !state) return err(400, 'oauth_missing_params', '缺少 code 或 state');
        const grant = await consumeOAuthState(env.DB, state);
        if (!grant) return err(400, 'oauth_bad_state', 'state 無效或已過期（10 分鐘），請重新點授權');
        const { account, epoch } = grant;
        if (account === 'him' && !isThreadsPublishEnabled(env)) {
            return err(403, 'threads_publish_disabled', 'Threads 目前僅供讀取，無法授權發布帳號');
        }
        const redirectUri = `${url.origin}/threads-oauth-callback`;
        try {
            const r = await exchangeCodeForLongLivedToken(env, account, code, redirectUri, epoch);
            return json({ ok: true, account, userId: r.userId, expiresInSec: r.expiresIn });
        } catch (e) {
            return err(502, 'oauth_exchange_failed', 'Threads 授權未完成，請重新連結。');
        }
    }

    if (!workerTokenOk(req, env)) {
        return err(401, 'unauthorized', '需要 LINE_WORKER_TOKEN（Authorization: Bearer 或 X-Client-Token）');
    }

    if (path === '/threads-settings' && req.method === 'POST') {
        let body: any;
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return err(400, 'bad_json', '請提供設定物件');
        const hasPublic = Object.prototype.hasOwnProperty.call(body, 'publicUsername');
        const hasAutoSync = Object.prototype.hasOwnProperty.call(body, 'autoSyncEnabled');
        if (hasPublic && (typeof body.publicUsername !== 'string' || (body.publicUsername.trim() && !normalizeUsername(body.publicUsername)))) {
            return err(400, 'invalid_public_username', '請只填一個 Threads 帳號名稱，不要貼網址。');
        }
        if (hasAutoSync && typeof body.autoSyncEnabled !== 'boolean') return err(400, 'invalid_auto_sync', 'autoSyncEnabled 必須是布林值');
        const changes: StateChange[] = [];
        if (hasAutoSync) changes.push([autoSyncKey, body.autoSyncEnabled ? '1' : '0']);
        if (hasPublic) {
            const username = normalizeUsername(body.publicUsername);
            const currentUsername = normalizeUsername(await stateGet(env.DB, publicUsernameKey));
            if (!isPublicProfileEnabled(env)) {
                if (username && username !== currentUsername) {
                    return err(403, 'threads_public_profile_disabled', '目前只讀取授權帳號自己的貼文。');
                }
                // A legacy client may submit an empty field on save. Do not erase the stored choice.
            } else if (username !== currentUsername) {
                changes.push([publicUsernameKey, username], [publicStatusKey, null], ['last_pull_at', null]);
            }
        }
        if (changes.length) await changeState(env, changes);
        return json({ ok: true, ...await getThreadsSettings(env) });
    }

    if (path === '/threads-disconnect' && req.method === 'POST') {
        let body: any;
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (body?.account !== 'her' && body?.account !== 'him') return err(400, 'invalid_account', '請指定要解除連結的帳號。');
        await disconnectAccount(env, body.account);
        return json({ ok: true, account: body.account, ...await getThreadsSettings(env) });
    }

    if (path === '/threads-status' && req.method === 'GET') {
        const [her, him, publishingProfile] = await Promise.all([
            tokenStatus(env, 'her'),
            tokenStatus(env, 'him'),
            readPublishingProfile(env).catch(() => null),
        ]);
        return json({
            ok: true,
            enabled: await isEnabled(env.DB),
            publishEnabled: isThreadsPublishEnabled(env),
            tokens: { her, him },
            lastPullAt: Number((await stateGet(env.DB, 'last_pull_at')) ?? 0),
            lastPullError: (await stateGet(env.DB, 'last_pull_error')) || null,
            lastPublishAt: Number((await stateGet(env.DB, 'last_publish_at')) ?? 0),
            herUsername: her.configured ? (await stateGet(env.DB, 'her_username')) || null : null,
            himUsername: publishingProfile?.username ?? null,
            limits: { maxChars: THREADS_MAX_CHARS, dailyPublishCap: THREADS_DAILY_PUBLISH_CAP, pullIntervalMs: THREADS_PULL_INTERVAL_MS },
            ...await getThreadsSettings(env, her.configured),
            routeB: {
                status: !isPublicProfileEnabled(env) ? 'disabled'
                    : (await getPublicProfile(env, her.configured)).status === 'ready' ? 'ready' : 'app_review_required',
                note: isPublicProfileEnabled(env)
                    ? '公開貼文需要 Meta 的 threads_profile_discovery 權限，不影響自己的貼文。'
                    : '公開帳號讀取已停用，只讀取授權帳號自己的貼文。',
            },
        });
    }

    if (path === '/threads-oauth-url' && req.method === 'GET') {
        const account = url.searchParams.get('account') === 'him' ? 'him' : 'her';
        if (account === 'him' && !isThreadsPublishEnabled(env)) {
            return err(403, 'threads_publish_disabled', 'Threads 目前僅供讀取，無法授權發布帳號');
        }
        try {
            const redirectUri = `${url.origin}/threads-oauth-callback`;
            const { url: authorizeUrl } = await buildAuthorizeUrl(env, account, redirectUri, url.searchParams.get('public') === '1');
            return json({ ok: true, account, authorizeUrl, redirectUri });
        } catch (e) {
            return err(503, 'oauth_url_failed', e instanceof Error ? e.message : String(e));
        }
    }

    if (path === '/threads-pull' && req.method === 'POST') {
        if (!(await isEnabled(env.DB))) return err(403, 'disabled', '已緊急停用（line_bot_config.enabled=0）');
        try {
            const r = await pullHerPosts(env);
            return json({ ok: true, pulled: r.pulled, inserted: r.inserted, ...await getThreadsSettings(env) });
        } catch (e) {
            return err(502, 'pull_failed', e instanceof Error ? e.message : String(e));
        }
    }

    // Recover an already-synced own photo (single or carousel) outside the normal latest-25 window.
    if (path === '/threads-refresh-image' && req.method === 'POST') {
        if (!(await isEnabled(env.DB))) return err(403, 'disabled', 'Threads 已停用。');
        const body = await req.json().catch(() => null) as {postId?: unknown} | null;
        const id = body?.postId;
        if (typeof id !== 'string' || !/^\d{1,64}$/.test(id)) return err(400, 'invalid_post_id', '貼文識別碼無效。');
        const epoch = await tokenEpoch(env.DB, 'her');
        const token = await resolveToken(env, 'her');
        const username = normalizeUsername(await stateGet(env.DB, 'her_username'));
        if (!token || !username || await tokenEpoch(env.DB, 'her') !== epoch) {
            return err(409, 'read_scope_changed', '請重新檢查讀取帳號。');
        }
        const row = await env.DB.prepare(
            `SELECT id FROM threads_posts WHERE id = ? AND account = 'her' AND lower(username) = ? AND upper(media_type) IN ('IMAGE', 'CAROUSEL_ALBUM')`,
        ).bind(id, username).first();
        if (!row) return err(404, 'no_image', '目前沒有可重新載入的圖片。');
        try {
            const { status, body: image } = await threadsFetch(`/${encodeURIComponent(id)}?fields=id,username,media_type,media_url,children{media_type,media_url}`,
                { token, signal: AbortSignal.timeout(8000) });
            const mediaUrls = status === 200 ? apiImageUrls(image ?? {}) : [];
            if (status !== 200 || image?.id !== id || normalizeUsername(image.username) !== username
                || !['IMAGE', 'CAROUSEL_ALBUM'].includes(image.media_type) || !mediaUrls.length) {
                return err(404, 'no_image', 'Threads 未提供可用的圖片。');
            }
            const mediaUrl = image.media_type === 'IMAGE' ? mediaUrls[0] : (image.media_url ?? null);
            const saved = await env.DB.prepare(
                `UPDATE threads_posts SET media_url = ?, media_urls = ?
                   WHERE id = ? AND account = 'her' AND lower(username) = ? AND upper(media_type) IN ('IMAGE', 'CAROUSEL_ALBUM')
                   AND COALESCE((SELECT value FROM line_threads_state WHERE key = ?), '') = ?`,
            ).bind(mediaUrl, JSON.stringify(mediaUrls), id, username, epochKey('her'), epoch).run() as any;
            if ((saved?.meta?.changes ?? saved?.changes ?? 0) === 0 || await tokenEpoch(env.DB, 'her') !== epoch) {
                return err(409, 'read_scope_changed', '讀取帳號已變更或貼文已不在快取。');
            }
            return json({ ok: true, image: { id, username, mediaType: image.media_type, mediaUrl, mediaUrls } });
        } catch {
            return err(502, 'image_refresh_failed', '無法從 Threads 取得圖片。');
        }
    }

    // Comments are read live for one already-synced post in the current read scope; nothing is stored.
    if (path === '/threads-replies' && req.method === 'GET') {
        if (!(await isEnabled(env.DB))) return err(403, 'disabled', 'Threads 已停用。');
        const id = url.searchParams.get('postId') ?? '';
        if (!/^\d{1,64}$/.test(id)) return err(400, 'invalid_post_id', '貼文識別碼無效。');
        const epoch = await tokenEpoch(env.DB, 'her');
        const token = await resolveToken(env, 'her');
        const herUsername = normalizeUsername(await stateGet(env.DB, 'her_username'));
        const publicProfile = await getPublicProfile(env, !!token);
        const publicUsername = publicProfile.status === 'ready' ? publicProfile.username : '';
        if (!token || !herUsername || await tokenEpoch(env.DB, 'her') !== epoch) {
            return err(409, 'read_scope_changed', '請重新檢查讀取帳號。');
        }
        const row = await env.DB.prepare(
            `SELECT account FROM threads_posts WHERE id = ? AND ((account = 'her' AND lower(username) = ?) OR (account = 'public' AND lower(username) = ?))`,
        ).bind(id, herUsername, publicUsername || null).first();
        if (!row) return err(404, 'no_post', '這篇貼文不在目前的同步範圍。');
        try {
            const params = new URLSearchParams({
                fields: 'id,text,username,timestamp,media_type,media_url,children{media_type,media_url},hide_status',
                reverse: 'false', limit: '50',
            });
            const res = await threadsFetch(`/${encodeURIComponent(id)}/replies?${params}`, { token, signal: AbortSignal.timeout(8000) });
            if (res.status !== 200 || !Array.isArray(res.body?.data)) {
                return err(502, 'replies_failed', apiErrorMessage(res.body, `無法讀取留言（HTTP ${res.status}）`));
            }
            if (await tokenEpoch(env.DB, 'her') !== epoch) return err(409, 'read_scope_changed', '讀取帳號已變更。');
            const hidden = new Set(['HIDDEN', 'COVERED', 'BLOCKED', 'RESTRICTED']);
            const replies = (res.body.data as any[]).slice(0, 50).flatMap(raw => {
                if (!raw || typeof raw.id !== 'string' || hidden.has(raw.hide_status)) return [];
                const postedAt = Date.parse(String(raw.timestamp ?? ''));
                return [{
                    id: raw.id,
                    username: normalizeUsername(raw.username),
                    text: typeof raw.text === 'string' ? raw.text.slice(0, 4000) : '',
                    postedAt: Number.isFinite(postedAt) ? postedAt : 0,
                    mediaUrls: apiImageUrls(raw),
                }];
            });
            return json({ ok: true, postId: id, replies, more: Boolean(res.body?.paging?.next) });
        } catch {
            return err(502, 'replies_failed', '無法從 Threads 讀取留言。');
        }
    }

    if (path === '/threads-sync' && req.method === 'GET') {
        const since = Number(url.searchParams.get('since') ?? 0) || 0;
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 50) || 50, 1), 200);
        const epoch = await tokenEpoch(env.DB, 'her');
        const herToken = await resolveToken(env, 'her');
        const herUsername = herToken ? normalizeUsername(await stateGet(env.DB, 'her_username')) || null : null;
        const publicProfile = await getPublicProfile(env, !!herToken);
        const publicUsername = publicProfile.status === 'ready' ? publicProfile.username : null;
        const rows = await env.DB.prepare(
            `SELECT * FROM threads_posts WHERE posted_at > ? AND (
                (account = 'her' AND lower(username) = ?) OR
                (account = 'public' AND lower(username) = ?)
            ) ORDER BY posted_at DESC LIMIT ?`,
        ).bind(since, herUsername, publicUsername, limit).all<any>();
        const posts: ThreadsPost[] = (rows.results ?? []).map((r: any) => ({
            id: String(r.id),
            account: r.account as ThreadsPost['account'],
            username: String(r.username ?? ''),
            text: String(r.text ?? ''),
            mediaType: r.media_type ?? null,
            mediaUrl: r.media_url ?? null,
            ...(parseMediaUrls(r.media_urls) ? { mediaUrls: parseMediaUrls(r.media_urls) } : {}),
            permalink: String(r.permalink ?? ''),
            postedAt: Number(r.posted_at),
            replied: r.replied === 1,
            replyId: r.reply_id ?? null,
        }));
        if (await tokenEpoch(env.DB, 'her') !== epoch) {
            return err(409, 'read_scope_changed', 'Threads 讀取帳號已變更，請重新整理。');
        }
        const latestPublic = await getPublicProfile(env, !!herToken);
        if (latestPublic.username !== publicProfile.username || latestPublic.status !== publicProfile.status) {
            return err(409, 'read_scope_changed', 'Threads 讀取來源已變更，請重新整理。');
        }
        return json({ ok: true, posts, serverTime: nowMs(), herUsername, publicUsername, publicProfile });
    }

    if (path === '/threads-publish' && req.method === 'POST') {
        if (!isThreadsPublishEnabled(env)) return err(403, 'threads_publish_disabled', 'Threads 目前僅供讀取，Worker 尚未啟用發布');
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (typeof body.text !== 'string' || !body.text.trim()) return err(400, 'empty_text', 'text 不可為空');
        try {
            const r = await publishPost(env, { text: body.text, replyToId: body.replyToId ?? null, taskId: body.taskId });
            return json({ ok: true, ...r });
        } catch (e) {
            const detail = e instanceof MetaApiError ? e.detail : undefined;
            return err(502, 'publish_failed', e instanceof Error ? e.message : String(e), detail ? { detail } : undefined);
        }
    }

    if (path === '/threads-diag' && req.method === 'GET') {
        if (!isThreadsPublishEnabled(env)) return err(403, 'threads_publish_disabled', 'Threads 目前僅供讀取，Worker 尚未啟用發布');
        // 唯讀診斷（2026-12-15 T4）：用他的 token 讀目標貼文＋列他的 mentions，
        // 判斷 publish 失敗是「他的 token 看不到／用不了目標貼文」還是「publish 那一步的問題」。
        // 不發文、不建容器、不寫 D1（除了入口的 ensureThreadsSchema 建表）。
        // 回傳的只有 Meta API 的回應內容，絕不含 token。
        const postId = url.searchParams.get('postId') ?? '';
        const token = await resolveToken(env, 'him');
        if (!token) return err(503, 'token_missing', '他的 token 未設定：先走 OAuth 授權');
        const safeFetch = async (path: string) => {
            try {
                const r = await threadsFetch(path, { token });
                return { status: r.status, body: r.body ?? null, error: null as string | null };
            } catch (e) {
                return { status: 0, body: null, error: e instanceof Error ? e.message : String(e) };
            }
        };
        const post = postId
            ? await safeFetch(`/${encodeURIComponent(postId)}?fields=id,text,username,media_type,permalink`)
            : null;
        const mentionsRes = await safeFetch('/me/mentions?limit=25&fields=id,text,username,media_type,permalink');
        const items = Array.isArray(mentionsRes.body?.data) ? mentionsRes.body.data : [];
        return json({
            ok: true,
            postId: postId || null,
            post,
            mentions: {
                status: mentionsRes.status,
                error: mentionsRes.error,
                count: items.length,
                usernames: [...new Set(items.map((x: any) => String(x?.username ?? '')).filter(Boolean))],
                items,
            },
        });
    }

    if (path === '/threads-refresh-tokens' && req.method === 'POST') {
        const out: Record<string, unknown> = {};
        for (const account of ['her', 'him'] as ThreadsAccount[]) {
            try { out[account] = await refreshLongLivedToken(env, account); }
            catch (e) { out[account] = { refreshed: false, reason: e instanceof Error ? e.message : String(e) }; }
        }
        return json({ ok: true, ...out });
    }

    return err(404, 'unknown_threads_route', `未知的 Threads 路由：${req.method} ${path}`);
}
