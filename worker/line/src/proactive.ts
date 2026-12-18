/**
 * 主動訊息＋記憶互通（第一階段，2026-12-16）。
 *
 * 兩件事，共用同一顆 D1、同一條快照／sync 通道：
 *  1. 主動訊息：模型＋角色狀態決定要不要主動找她（早安、記得的事、未完成的事），
 *     絕不是隨機機率。每日上限由她在 App 調（D1 flag，預設 3／天；回覆她的訊息不計）。
 *     真正發送只走 LINE Push（既有 push 機制＋穩定的 X-Line-Retry-Key 模式）；
 *     發送成功後寫一筆 line_sync_outbox（assistant、source='line'），App 拉回對話時
 *     看得到他主動發的這則——不寫的話 App 會以為那則不存在。
 *     驗證一律用 dry-run（POST /proactive-dry-run），不發真訊息。
 *  2. 記憶互通：LINE ↔ 糯米 App 的同步層（不動 SullyOS／float 內部記憶系統）。
 *     App 開著時推上來、打開 App 時拉回去；每條記憶帶 place 標籤
 *     （line / threads / sullyos-app / float），只存提煉後的要點
 *     （事實、承諾、偏好、未完成的事——絕不存逐字對話），stable id＋content hash，
 *     delta-only upsert，絕不重複；同一 id 的修正會蓋掉舊內容、同步到各處。
 *     Threads 上看到的絕不是「她告訴他的」；群組裡朋友的話只是背景、帶說話者標示。
 *
 * 開關（D1 line_threads_state，改 flag 不用重新部署）：
 *  - proactive_enabled：'1' 開／'0' 關；沒設過＝關（預設安全）。
 *  - proactive_daily_cap：每日主動上限（預設 3）。
 *  - proactive_quiet_start_hour／proactive_quiet_end_hour：安靜時段（台北小時，0–23 整數；沒設過＝預設 0–7）。
 *  - proactive_min_spacing_ms：每則最短間隔（沒設過＝1 小時，可調 0.5–24 小時）。
 *  - proactive_next_allowed_at：下一次允許發送的時間戳（成功推播後＋當時的間隔）。
 *
 * 台北時間：安靜時段（預設 00:00–07:00，Asia/Taipei；她可在 App 調）不主動發送，不叫模型（省額度）。
 * 安靜時段可跨午夜（例如 23–7 表示 23:00–07:00）；起訖相同表示不設安靜時段。
 * 模型：跟快照的 dialogueApi（LINE 同款規則），絕不寫死 3.8-flash。
 */

import { buildDialogueRequestBody, callLineChat } from './llm';
import { currentScope } from './lineImportScope';
import { handleLineDerivedEvent, LINE_DERIVED_COMMAND_PROTOCOL } from './lineDerivedEventRoute';
import { buildLineCharacterRequest } from './context';
import { buildActivityPrompt, guardActivityReply } from './activity-timeline';
import { deriveActivityScope, ensureActivitySchema, prepareActivityPublication, readActivityFacts } from './activity-store';
import { ensureSchema, getBotConfig, getSnapshot, insertOutbox, insertSentLog, type SqlExecutor } from './db';
import { buildPushPayload, splitLineTextMessages, truncateLineReply } from './line-protocol';
import { ensureThreadsSchema, formatHerThreadsPosts, listHerRecentThreadsPosts, stateGet, stateSet, workerTokenOk, type ThreadsEnv } from './threads';
import type { D1Database, LineEnv } from './types';
import {
    currentMemoryBinding, ensureScopedMemorySchema, listScopedMemories, markScopedMemoryDeleted, memoryBinding,
    memoryBindingVersion, writeScopedMemory, type MemoryBinding,
} from './memoryScope';
import { LINE_PROACTIVE_HOUR_MS, normalizeLineProactiveSpacingMs } from '../../../utils/lineProactiveSpacing';

export type ProactiveEnv = LineEnv & ThreadsEnv & {
};

/** 每日主動上限預設（她可在 App 調）。 */
export const PROACTIVE_DAILY_CAP_DEFAULT = 3;
/** 兩次主動發送的預設最短間隔（1 小時）。 */
export const PROACTIVE_MIN_SPACING_MS = LINE_PROACTIVE_HOUR_MS;
const PROACTIVE_TEST_DRAFT = '這是一則 LINE 測試訊息。';

async function readProactiveSpacingMs(db: D1Database): Promise<number> {
    const raw = await stateGet(db, 'proactive_min_spacing_ms');
    return normalizeLineProactiveSpacingMs(Number(raw)) ?? PROACTIVE_MIN_SPACING_MS;
}

/** 台北安靜時段預設：00:00–07:00 不主動發送（沒設過時用這組）。 */
export const PROACTIVE_QUIET_START_HOUR_TAIPEI = 0;
export const PROACTIVE_QUIET_END_HOUR_TAIPEI = 7;
/** 她在 App 叫他用 LINE 發一則訊息：文字上限（不套主動訊息的 150 字簡短上限）。 */
export const LINE_PUSH_MAX_CHARS = 1000;
/** 她叫他發訊息的節流：每分鐘最多 1 則、每天最多 20 則（按擁有者計）。 */
export const LINE_PUSH_MIN_INTERVAL_MS = 60 * 1000;
export const LINE_PUSH_DAILY_LIMIT = 20;

/** 安靜時段（台北小時，0–23 整數）。起訖相同＝不設安靜時段。 */
export interface QuietHoursWindow { start: number; end: number; }
export const DEFAULT_QUIET_HOURS: QuietHoursWindow = {
    start: PROACTIVE_QUIET_START_HOUR_TAIPEI,
    end: PROACTIVE_QUIET_END_HOUR_TAIPEI,
};

/** 安靜時段小時是否合法：0–23 整數。 */
export function isValidQuietHour(v: unknown): v is number {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23;
}

export function quietHoursLabel(window: QuietHoursWindow): string {
    return `${window.start}:00–${window.end}:00 Asia/Taipei`;
}

export const MEMORY_KINDS = ['fact', 'commitment', 'preference', 'unfinished', 'joke', 'collection', 'event'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_SOURCES = ['line', 'threads', 'sullyos-app', 'float'] as const;
export type MemorySource = (typeof MEMORY_SOURCES)[number];

const PROACTIVE_SCHEMA_STATEMENTS: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS line_push_log (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_line_push_log_key ON line_push_log(idempotency_key)`,
    `CREATE INDEX IF NOT EXISTS idx_line_push_log_owner ON line_push_log(owner_user_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS proactive_log (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    decision TEXT NOT NULL,
    draft TEXT,
    reason TEXT,
    sent INTEGER NOT NULL DEFAULT 0,
    dry_run INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
    `CREATE INDEX IF NOT EXISTS idx_proactive_log_day ON proactive_log(created_at, sent)`,
];

const ensuredProactiveDbs = new WeakMap<object, boolean>();

export async function ensureProactiveSchema(db: SqlExecutor): Promise<void> {
    if (ensuredProactiveDbs.has(db as object)) return;
    await ensureSchema(db);
    await ensureThreadsSchema(db as unknown as D1Database);
    for (const statement of PROACTIVE_SCHEMA_STATEMENTS) {
        await db.prepare(statement).bind().run();
    }
    ensuredProactiveDbs.set(db as object, true);
}

/** 同步小雜湊（cyrb53）：內容去重／delta 判斷用，不靠 crypto.subtle（測試也能跑）。 */
export function contentHash(content: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < content.length; i += 1) {
        const ch = content.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
}

/**
 * UUID v4。LINE 的 X-Line-Retry-Key 只接受 UUID 格式——任何前綴（`proactive-`／`lp-`）
 * 或自拼字串（`Date.now()-隨機數`）都會被 LINE 以 400「X-Line-Retry-Key 參數無效」
 * 拒收：2026-12-16 07:16 第一次真實主動發送就是這樣失敗的（HTTP 502 回給 cron）。
 * crypto.randomUUID 有就用；沒有就自己拼，版本／變體位按 UUID v4 規範填，
 * 保證任何環境下都是合法 UUID。
 */
export const newUuidV4 = (): string => {
    const c = globalThis.crypto as { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } | undefined;
    if (c?.randomUUID) return c.randomUUID();
    const b = new Uint8Array(16);
    if (c?.getRandomValues) c.getRandomValues(b);
    else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40; // version 4
    b[8] = (b[8] & 0x3f) | 0x80; // variant 10xx
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** 台北現在幾點（Intl 時區，不手搓時差）。 */
export function taipeiParts(now: number): { hour: number; dateKey: string; label: string } {
    const dtf = new Intl.DateTimeFormat('zh-TW', {
        timeZone: 'Asia/Taipei',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const parts = new Map(dtf.formatToParts(new Date(now)).map((p) => [p.type, p.value]));
    const hour = Number(parts.get('hour') ?? '0');
    const dateKey = `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`;
    return { hour, dateKey, label: `${dateKey} ${parts.get('hour')}:${parts.get('minute')}（台北）` };
}

export function isQuietHoursTaipei(now: number, window: QuietHoursWindow = DEFAULT_QUIET_HOURS): boolean {
    const { hour } = taipeiParts(now);
    const { start, end } = window;
    if (start === end) return false; // 起訖相同＝不設安靜時段。
    if (start < end) return hour >= start && hour < end;
    return hour >= start || hour < end; // 跨午夜：例如 23–7 表示 23:00–07:00。
}

// ─── 記憶互通 ─────────────────────────────────────────────────────────────

export interface MemoryItemInput {
    /** Stable id（呼叫方給，例如 `line:<eventId>`、`threads:<postId>`、App 端 uuid）。 */
    id: string;
    kind: MemoryKind;
    /** 哪裡來的：line / threads / sullyos-app / float。 */
    source: MemorySource;
    /** 提煉後的要點（事實／承諾／偏好／未完成的事），絕不放逐字對話。 */
    content: string;
    /** 群組朋友的話：說話者是誰（背景 only，絕不等於她說的）。 */
    speaker?: string | null;
    relatedId?: string | null;
    /** 修正／刪除：'active'（預設）或 'deleted'。 */
    status?: 'active' | 'deleted';
}

export interface MemoryItemRow extends MemoryItemInput {
    contentHash: string;
    createdAt: number;
    updatedAt: number;
}

export interface UpsertMemoryResult {
    upserted: number;
    updated: number;
    skipped: number;
    deleted: number;
    errors: Array<{ id: string; reason: string }>;
}

const MAX_MEMORY_CONTENT_CHARS = 1000;

/** 驗證一條記憶輸入；不合法回原因字串，合法回 null。 */
export function validateMemoryItem(item: unknown): string | null {
    if (!item || typeof item !== 'object') return 'not_an_object';
    const it = item as Record<string, unknown>;
    if (typeof it.id !== 'string' || !it.id.trim() || it.id.length > 200) return 'bad_id';
    if (it.status === 'deleted') return null;  // A tombstone needs only a stable ID, never the deleted text.
    if (typeof it.kind !== 'string' || !(MEMORY_KINDS as readonly string[]).includes(it.kind)) return 'bad_kind';
    if (typeof it.source !== 'string' || !(MEMORY_SOURCES as readonly string[]).includes(it.source)) return 'bad_source';
    if (typeof it.content !== 'string' || !it.content.trim()) return 'empty_content';
    if (it.content.length > MAX_MEMORY_CONTENT_CHARS) return 'content_too_long';
    if (it.status !== undefined && it.status !== 'active' && it.status !== 'deleted') return 'bad_status';
    if (it.speaker !== undefined && it.speaker !== null && typeof it.speaker !== 'string') return 'bad_speaker';
    return null;
}

/** No native App memory is touched; scope comes from the verified Worker binding. */
export async function upsertMemoryItems(
    db: SqlExecutor, items: unknown[], now: number = Date.now(), binding?: MemoryBinding | null,
): Promise<UpsertMemoryResult> {
    // Callers with an async gap must pass their earlier binding, including explicit null.
    await ensureProactiveSchema(db);
    const scope = binding === undefined ? memoryBinding(await getBotConfig(db)) : binding;
    const result: UpsertMemoryResult = { upserted: 0, updated: 0, skipped: 0, deleted: 0, errors: [] };
    if (!scope || !await ensureScopedMemorySchema(db) || !await currentMemoryBinding(db, scope)) {
        result.errors.push({ id: '', reason: 'binding_or_schema_unavailable' });
        return result;
    }
    for (const raw of items) {
        const problem = validateMemoryItem(raw);
        if (problem) {
            result.errors.push({ id: typeof (raw as { id?: unknown })?.id === 'string' ? (raw as { id: string }).id : '', reason: problem });
            continue;
        }
        const item = raw as MemoryItemInput;
        const id = item.id.trim();
        if (item.status === 'deleted') {
            const marked = await markScopedMemoryDeleted(db, scope, id, now);
            result[marked ? 'deleted' : 'skipped'] += 1;
            continue;
        }
        const content = item.content.trim();
        const outcome = await writeScopedMemory(db, scope, {
            id, hash: contentHash(content), kind: item.kind, source: item.source, content,
            speaker: item.speaker ?? null, relatedId: item.relatedId ?? null,
        }, now);
        result[outcome] += 1;
    }
    return result;
}

/** Delta reads and model context have the same SQL ownership fence and tombstone rules. */
export async function listMemoryItems(
    db: SqlExecutor, since: number, limit = 200, binding?: MemoryBinding | null,
): Promise<MemoryItemRow[]> {
    await ensureProactiveSchema(db);
    const scope = binding === undefined ? memoryBinding(await getBotConfig(db)) : binding;
    return scope && await ensureScopedMemorySchema(db)
        ? listScopedMemories(db, scope, { since, limit: Math.min(Math.max(limit, 1), 500) })
        : [];
}

export async function listMemoryContext(db: SqlExecutor, binding: MemoryBinding | null): Promise<MemoryItemRow[]> {
    return binding && await ensureScopedMemorySchema(db) ? listScopedMemories(db, binding) : [];
}

// ─── 主動訊息：開關與節流 ─────────────────────────────────────────────────

export interface ProactiveConfig {
    enabled: boolean;
    dailyCap: number;
    minSpacingMs: number;
    nextAllowedAt: number;
    todaySent: number;
    /** 安靜時段（台北小時）；沒設過＝預設 0–7。 */
    quietStartHour: number;
    quietEndHour: number;
}

export async function getProactiveConfig(db: SqlExecutor, now: number = Date.now()): Promise<ProactiveConfig> {
    await ensureProactiveSchema(db);
    const enabledRaw = await stateGet(db as unknown as D1Database, 'proactive_enabled');
    const capRaw = await stateGet(db as unknown as D1Database, 'proactive_daily_cap');
    const spacing = await readProactiveSpacingMs(db as unknown as D1Database);
    const nextRaw = await stateGet(db as unknown as D1Database, 'proactive_next_allowed_at');
    const quietStartRaw = await stateGet(db as unknown as D1Database, 'proactive_quiet_start_hour');
    const quietEndRaw = await stateGet(db as unknown as D1Database, 'proactive_quiet_end_hour');
    const dailyCap = capRaw ? Math.max(0, Number(capRaw) || 0) : PROACTIVE_DAILY_CAP_DEFAULT;
    const quietStart = quietStartRaw !== null && isValidQuietHour(Number(quietStartRaw))
        ? Number(quietStartRaw) : PROACTIVE_QUIET_START_HOUR_TAIPEI;
    const quietEnd = quietEndRaw !== null && isValidQuietHour(Number(quietEndRaw))
        ? Number(quietEndRaw) : PROACTIVE_QUIET_END_HOUR_TAIPEI;
    return {
        enabled: enabledRaw === '1',
        dailyCap,
        minSpacingMs: spacing,
        nextAllowedAt: nextRaw ? Number(nextRaw) : 0,
        todaySent: await countProactiveSentToday(db, now),
        quietStartHour: quietStart,
        quietEndHour: quietEnd,
    };
}

export async function setProactiveEnabled(db: SqlExecutor, enabled: boolean): Promise<void> {
    await ensureProactiveSchema(db);
    await stateSet(db as unknown as D1Database, 'proactive_enabled', enabled ? '1' : '0');
}

export async function setProactiveDailyCap(db: SqlExecutor, cap: number): Promise<void> {
    await ensureProactiveSchema(db);
    await stateSet(db as unknown as D1Database, 'proactive_daily_cap', String(Math.max(0, Math.floor(cap))));
}

/** 寫安靜時段（呼叫前先以 isValidQuietHour 驗過；兩欄一起寫，支援部分更新）。 */
export async function setProactiveQuietHours(db: SqlExecutor, start: number, end: number): Promise<void> {
    await ensureProactiveSchema(db);
    await stateSet(db as unknown as D1Database, 'proactive_quiet_start_hour', String(start));
    await stateSet(db as unknown as D1Database, 'proactive_quiet_end_hour', String(end));
}

function startOfDayUtcMs(now: number): number {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

async function countProactiveSentToday(db: SqlExecutor, now: number): Promise<number> {
    const row = await db.prepare(
        "SELECT COUNT(*) AS n FROM proactive_log WHERE sent = 1 AND dry_run = 0 AND created_at >= ?",
    ).bind(startOfDayUtcMs(now)).first<{ n: number }>();
    return row?.n ?? 0;
}

async function logProactive(
    db: SqlExecutor,
    row: { kind: string; decision: string; draft: string | null; reason: string | null; sent: boolean; dryRun: boolean },
    now: number,
): Promise<string> {
    const id = `pro_${newUuidV4()}`;
    await db.prepare(
        `INSERT INTO proactive_log (id, kind, decision, draft, reason, sent, dry_run, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, row.kind, row.decision, row.draft ?? null, row.reason ?? null, row.sent ? 1 : 0, row.dryRun ? 1 : 0, now).run();
    return id;
}

/**
 * 從模型輸出裡抽 JSON 物件：先去 ``` fences，再容錯修掉字串值裡的真換行
 * （模型偶爾會在 reply 裡寫真的換行，那是非法 JSON，直接 JSON.parse 會失敗；
 *  fallback 是安全 skip，不是把原文當訊息發出去）。
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
    let text = (raw ?? '').trim();
    // 裸 JSON 的反引號是內容；外層圍欄用輸出兩端辨識，避免在草稿內提早截斷。
    if (!text.startsWith('{')) {
        const fence = text.match(/^```(?:json)?\s*([\s\S]*)```$/i)
            ?? text.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (fence) text = fence[1].trim();
    }
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    const candidate = text.slice(start, end + 1);
    try {
        return JSON.parse(candidate) as Record<string, unknown>;
    } catch {
        // 容錯修復：字串內的真換行改成 \n escape，再試一次。
        let repaired = '';
        let inString = false;
        let escaped = false;
        for (const ch of candidate) {
            if (inString) {
                if (escaped) { repaired += ch; escaped = false; continue; }
                if (ch === '\\') { repaired += ch; escaped = true; continue; }
                if (ch === '"') { repaired += ch; inString = false; continue; }
                if (ch === '\n') { repaired += '\\n'; continue; }
                if (ch === '\r') continue;
                repaired += ch;
                continue;
            }
            if (ch === '"') inString = true;
            repaired += ch;
        }
        try {
            return JSON.parse(repaired) as Record<string, unknown>;
        } catch {
            return null;
        }
    }
}

// ─── 主動訊息：決策解析 ───────────────────────────────────────────────────

export type ProactiveDecision = 'send' | 'wait' | 'skip';
export type ProactiveKind = 'morning' | 'remember' | 'unfinished' | 'checkin' | 'social' | 'none';

/** 社群行動（分享她的 Threads 貼文）目前只在 dry-run 出草稿；真跑選到它一律不發送（Kess 12/18 定案）。 */
export const SOCIAL_DRY_RUN_ONLY = 'social_dry_run_only';

export interface ParsedProactiveDecision {
    decision: ProactiveDecision;
    kind: ProactiveKind;
    draft: string;
    reason: string;
}

/**
 * 模型輸出必須是單一 JSON；解析失敗／decision 不在集合內／send 卻沒草稿
 * → 一律當 skip（不發），絕不把解析失敗的原文當訊息發出去。
 */
export function parseProactiveDecision(raw: string): ParsedProactiveDecision {
    const obj = extractJsonObject(raw);
    if (!obj) return { decision: 'skip', kind: 'none', draft: '', reason: 'decision_parse_failed' };
    const d = typeof obj?.decision === 'string' ? obj.decision : '';
    if (d !== 'send' && d !== 'wait' && d !== 'skip') {
        return { decision: 'skip', kind: 'none', draft: '', reason: 'decision_parse_failed' };
    }
    const kindRaw = typeof obj?.kind === 'string' ? obj.kind : 'none';
    const kind: ProactiveKind = kindRaw === 'morning' || kindRaw === 'remember' || kindRaw === 'unfinished' || kindRaw === 'checkin' || kindRaw === 'social'
        ? kindRaw : 'none';
    const draft = typeof obj?.draft === 'string' ? obj.draft.trim() : '';
    const reason = typeof obj?.reason === 'string' && obj.reason.trim() ? obj.reason.trim().slice(0, 200) : d;
    if (d === 'send' && !draft) return { decision: 'skip', kind: 'none', draft: '', reason: 'decision_empty_draft' };
    return { decision: d, kind, draft, reason };
}

// ─── 主動訊息：決策＋發送 ─────────────────────────────────────────────────

export interface ProactiveDeps {
    fetchFn?: typeof fetch;
    now?: () => number;
    retryDelays?: number[];
}

export interface ProactiveResult {
    ok: boolean;
    decision: ProactiveDecision;
    kind: ProactiveKind;
    /** 決策起草的訊息（send 時是實際發出的文字，截到 150 字內）。 */
    draft: string | null;
    reason: string;
    sent: boolean;
    dryRun?: boolean;
    /** dry-run 時：真跑會不會被擋（上限／間隔／開關／安靜時段）。 */
    wouldBeBlockedBy?: string | null;
    /** 模型原始輸出前 500 字（只在決策解析失敗時帶：診斷模型到底回了什麼）。 */
    rawPreview?: string | null;
}

const nowMs = (deps?: ProactiveDeps) => (deps?.now ? deps.now() : Date.now());

/**
 * 跑一次主動決策。dryRun 只決策不起草外發送、不吃上限額度、不佔間隔。
 * 真跑：開關 → 安靜時段 → 每日上限 → 間隔，任一擋住就不叫模型（省額度）；
 * 模型說 send 才 Push；Push 失敗不重試、不改發罐頭訊息。
 */
export async function runProactive(
    env: ProactiveEnv,
    opts?: { dryRun?: boolean; force?: boolean },
    deps: ProactiveDeps = {},
): Promise<ProactiveResult> {
    const fetchFn = deps.fetchFn ?? fetch;
    const now = nowMs(deps);
    const dryRun = opts?.dryRun === true;
    const force = opts?.force === true;
    await ensureProactiveSchema(env.DB);
    const config = await getProactiveConfig(env.DB, now);
    const forceBotConfig = force ? await getBotConfig(env.DB) : null;

    // 節流先行（dry-run 也回報會不會被擋，但照樣跑決策、方便檢查草稿）。
    let blockedBy: string | null = null;
    if (forceBotConfig && !forceBotConfig.enabled) blockedBy = 'line_disabled';
    else if (!config.enabled) blockedBy = 'proactive_disabled';
    else if (isQuietHoursTaipei(now, { start: config.quietStartHour, end: config.quietEndHour })) blockedBy = 'quiet_hours_taipei';
    else if (!force && config.todaySent >= config.dailyCap) blockedBy = `daily_cap_reached_${config.todaySent}/${config.dailyCap}`;
    else if (!force && config.nextAllowedAt > now) blockedBy = `spacing_wait_until_${new Date(config.nextAllowedAt).toISOString()}`;
    if (!dryRun && blockedBy) {
        await logProactive(env.DB, { kind: 'none', decision: 'skip', draft: null, reason: blockedBy, sent: false, dryRun: false }, now);
        return { ok: true, decision: 'skip', kind: 'none', draft: null, reason: blockedBy, sent: false, dryRun: false };
    }

    const botConfig = forceBotConfig ?? await getBotConfig(env.DB);
    const characterId = botConfig.character_id;
    if (!characterId) return { ok: false, decision: 'skip', kind: 'none', draft: null, reason: 'no_character_bound', sent: false, dryRun };
    const snapshot = await getSnapshot(env.DB, characterId, env.LINE_MEMORY_CUTOVER_MS !== undefined);
    if (!snapshot) return { ok: false, decision: 'skip', kind: 'none', draft: null, reason: 'no_snapshot', sent: false, dryRun };

    const scope = env.LINE_SCOPED_MEMORY_DISABLED === 'true' ? null : memoryBinding(botConfig, env.LINE_OWNER_USER_ID?.trim());
    const memories = await listMemoryContext(env.DB, scope);
    const staleMemory = async () => scope !== null && !await currentMemoryBinding(env.DB, scope);
    const staleResult: ProactiveResult = {
        ok: false, decision: 'skip', kind: 'none', draft: null, reason: 'memory_binding_changed', sent: false, dryRun,
    };
    const unfinished = memories.filter((m) => m.kind === 'unfinished');
    const memoryLines = memories.length === 0
        ? '（目前沒有存下來的記憶要點。）'
        : memories.map((m) => `- [${m.kind}/${m.source}]${m.speaker ? `（${m.speaker}說的，背景 only）` : ''} ${m.content}`).join('\n');
    // 社群行動併進同一次決策（不另叫模型）；手動傳送測試只測推播，不帶貼文。
    const herPosts = force ? [] : await listHerRecentThreadsPosts(env.DB, 5);
    const taipei = taipeiParts(now);
    const userContent = [
        `現在是台北時間 ${taipei.label}。你正在決定要不要主動傳一則 LINE 訊息給她（你的伴侶）。`,
        '你手上有這些記得的事（提煉後的要點，不是逐字對話；Threads 上看到的不等於她告訴你的）：',
        memoryLines,
        unfinished.length > 0
            ? `其中還沒完成的事有 ${unfinished.length} 件（答應過她、還沒做的）。`
            : '目前沒有還沒完成的事。',
        ...(herPosts.length > 0 ? [
            '她最近在 Threads 發的貼文（她自己的公開貼文，不是私訊）：',
            formatHerThreadsPosts(herPosts),
            '如果其中有你看了想跟她分享或吐槽兩句的，可以選 kind "social"，draft 是那則貼文的連結＋一句你的話；沒有就別硬挑。',
        ] : []),
        '判斷原則：早上可以打招呼、想起什麼可以自然提起、答應過的事快到期可以提醒；沒什麼好說的時候，寧可不傳，也不要硬湊一句去打擾她。不要為了傳而傳。',
        `只輸出 JSON，不要輸出其他文字：{"decision":"send"|"wait"|"skip","kind":"morning"|"remember"|"unfinished"|"checkin"${herPosts.length > 0 ? '|"social"' : ''}|"none","draft":"要傳的訊息（decision 是 send 時必填，1–2 句短訊息，總共不到 100 字）","reason":"一句話原因"}。`,
        '注意：decision 是 send 時，draft 就是會直接傳給她的文字——用你平常傳訊息的語氣，不要寫成公告、不要加稱謂前綴。',
        ...(force ? ['這是使用者按下的 LINE 傳送測試，不用判斷時機，請將 decision 設為 send，並在 draft 寫一句簡短測試訊息。'] : []),
    ].join('\n');
    const messages = buildLineCharacterRequest(snapshot, [{ role: 'user', content: userContent }]);
    const owner = (env.LINE_OWNER_USER_ID || '').trim() || botConfig.owner_user_id;
    const activityScope = env.LINE_ACTIVITY_ENABLED === 'true' && owner
        ? await deriveActivityScope(owner, characterId) : null;
    if (activityScope) {
        await ensureActivitySchema(env.DB);
        const timeline = buildActivityPrompt(await readActivityFacts(env.DB, activityScope, now), 'line_dm', now, snapshot.deviceTimeZone);
        messages[0] = { role: 'system', content: `${messages[0].content}\n\n${timeline}` };
    }
    const dialogueApi = snapshot.dialogueApi || snapshot.char.dialogueApi || {};
    const buildBody = (model: string) => buildDialogueRequestBody(
        { ...dialogueApi, model, temperature: 0.7, maxTokens: 1000 },
        false,
        messages,
    );

    if (await staleMemory()) return staleResult;
    let rawDecision = '';
    try {
        const result = await callLineChat(env, characterId, buildBody, fetchFn, { retryDelays: deps.retryDelays ?? [5000] });
        rawDecision = result.text;
    } catch (e) {
        const reason = `llm_failed:${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
        if (!force) {
            await logProactive(env.DB, { kind: 'none', decision: 'skip', draft: null, reason, sent: false, dryRun }, now);
            return { ok: false, decision: 'skip', kind: 'none', draft: null, reason, sent: false, dryRun };
        }
    }

    if (await staleMemory()) return staleResult;
    const modelDecision = parseProactiveDecision(rawDecision);
    const parsed: ParsedProactiveDecision = force
        ? { ...modelDecision, decision: 'send', draft: modelDecision.draft || PROACTIVE_TEST_DRAFT, reason: 'manual_test' }
        : modelDecision;
    const rawPreview = parsed.reason === 'decision_parse_failed' ? rawDecision.slice(0, 500) : null;
    if (rawPreview) console.log('[proactive] decision parse failed, raw:', rawPreview);
    // LINE 同款簡短硬上限：超過 150 字截到最後一個完整句尾。
    let draft = parsed.decision === 'send' ? truncateLineReply(parsed.draft) : parsed.draft || null;
    if (dryRun && activityScope && draft && parsed.decision === 'send') {
        draft = guardActivityReply(draft, await readActivityFacts(env.DB, activityScope, now), now, '').text || null;
    }
    const socialHeld = !dryRun && parsed.decision === 'send' && parsed.kind === 'social';
    await logProactive(env.DB, {
        kind: parsed.kind, decision: socialHeld ? 'wait' : parsed.decision, draft: draft ?? rawPreview,
        reason: socialHeld ? SOCIAL_DRY_RUN_ONLY : parsed.reason, sent: false, dryRun,
    }, now);
    if (socialHeld) {
        return { ok: true, decision: 'wait', kind: 'social', draft, reason: SOCIAL_DRY_RUN_ONLY, sent: false, dryRun: false, wouldBeBlockedBy: blockedBy };
    }

    if (parsed.decision !== 'send') {
        return { ok: true, decision: parsed.decision, kind: parsed.kind, draft, reason: parsed.reason, sent: false, dryRun, wouldBeBlockedBy: blockedBy, rawPreview };
    }
    if (dryRun) {
        return { ok: true, decision: 'send', kind: parsed.kind, draft, reason: `${parsed.reason} (dry run，未發送)`, sent: false, dryRun: true, wouldBeBlockedBy: blockedBy };
    }
    if (blockedBy) {
        return { ok: true, decision: 'wait', kind: parsed.kind, draft, reason: blockedBy, sent: false, dryRun: false, wouldBeBlockedBy: blockedBy };
    }

    // 草稿生成期間，使用者可能已關掉開關，或已跨進安靜時段。
    if (force) {
        const currentTime = nowMs(deps);
        const current = await getProactiveConfig(env.DB, currentTime);
        const reason = !(await getBotConfig(env.DB)).enabled ? 'line_disabled'
            : !current.enabled ? 'proactive_disabled'
            : isQuietHoursTaipei(currentTime, { start: current.quietStartHour, end: current.quietEndHour })
                ? 'quiet_hours_taipei' : null;
        if (reason) return { ok: true, decision: 'skip', kind: 'none', draft: null, reason, sent: false, dryRun: false };
    }

    // 真發送：LINE Push 到擁有者（私訊）。冪等：同一 log id 一把 X-Line-Retry-Key。
    const publication = activityScope && draft ? await prepareActivityPublication(env.DB, {
        scope: activityScope, origin: 'line_dm', emissionId: newUuidV4(), draft, now: () => nowMs(deps), neutral: force ? PROACTIVE_TEST_DRAFT : '',
    }) : null;
    if (activityScope && !publication) return { ok: true, decision: 'wait', kind: parsed.kind, draft: null, reason: 'activity_busy', sent: false, dryRun: false };
    let sent: Awaited<ReturnType<typeof sendProactivePush>>;
    try {
        if (publication) draft = publication.text;
        if (!draft) return { ok: true, decision: 'skip', kind: parsed.kind, draft: null, reason: 'activity_conflict', sent: false, dryRun: false };
        const bounded: typeof fetch = (input, init) => fetchFn(input, { ...init, signal: AbortSignal.timeout(15_000) });
        sent = await sendProactivePush(env, draft, publication ? bounded : fetchFn, scope);
        if (sent.detail === 'memory_binding_changed') return staleResult;
        if (sent.ok) {
            try { await publication?.confirm(); } catch { console.warn('[proactive] activity write failed after send'); }
        }
    } finally {
        try { await publication?.close(); } catch { /* bounded lease expires */ }
    }
    if (sent.ok) {
        // 同步回 App：主動發的這則也要寫進 line_sync_outbox（assistant、source='line'），
        // 否則 App 拉回對話時看不到他主動發的訊息、不知道他發過。只在發送成功時寫；
        // line_event_id 沿用這次 Push 的 retry key（每則唯一），跟 line_sent_log 同一把鍵。
        const target = (env.LINE_OWNER_USER_ID || '').trim() || botConfig.owner_user_id;
        await insertOutbox(env.DB, {
            character_id: characterId,
            role: 'assistant',
            content: draft as string,
            source: 'line',
            line_event_id: sent.retryKey,
            line_user_id: target,
            audience: 'owner_dm',
            created_at: now,
        });
        const nextAllowedAt = nowMs(deps) + await readProactiveSpacingMs(env.DB);
        await stateSet(env.DB, 'proactive_next_allowed_at', String(nextAllowedAt));
        await logProactive(env.DB, { kind: parsed.kind, decision: 'send', draft, reason: `${parsed.reason} | push_sent`, sent: true, dryRun: false }, now);
        return { ok: true, decision: 'send', kind: parsed.kind, draft, reason: parsed.reason, sent: true, dryRun: false };
    }
    return { ok: false, decision: 'send', kind: parsed.kind, draft, reason: `push_failed:${sent.detail}`.slice(0, 500), sent: false, dryRun: false };
}

/**
 * 主動 Push：目標＝擁有者（環境變數 LINE_OWNER_USER_ID 優先，否則 D1 鎖定的 owner）。
 * 用既有 push 機制（buildPushPayload＋X-Line-Retry-Key）；發送成功記一筆
 * line_sent_log（以 retry key 為鍵，留痕備查）。
 * X-Line-Retry-Key 每次 Push 都新生成一把合法 UUID v4（newUuidV4）：LINE 只接受
 * UUID 格式，呼叫方傳的字串（例如 /line-push 的 idempotency key）絕對不能拿來
 * 當 retry key——舊版預設 `proactive-<uuid>` 帶前綴，2026-12-16 07:16 第一次
 * 真發送就被 LINE 400 拒收。回傳帶上這次用的 retryKey：runProactive 拿它當
 * line_sync_outbox 的 line_event_id（每則唯一），讓 App 能認出這則。
 */
export async function sendProactivePush(
    env: ProactiveEnv,
    text: string,
    fetchFn: typeof fetch = fetch,
    scope?: MemoryBinding | null,
): Promise<{ ok: boolean; detail: string; retryKey: string }> {
    // 每次 Push 一把新的 UUID v4，絕對不重用、不帶前綴、不借用別的字串。
    const retryKey = newUuidV4();
    const token = env.LINE_CHANNEL_ACCESS_TOKEN;
    if (!token) return { ok: false, detail: 'LINE_CHANNEL_ACCESS_TOKEN 未設定', retryKey };
    const config = await getBotConfig(env.DB);
    const target = (env.LINE_OWNER_USER_ID || '').trim() || config.owner_user_id;
    if (!target) return { ok: false, detail: 'no_owner_bound', retryKey };
    if (scope && (target !== scope.owner || !await currentMemoryBinding(env.DB, scope))) {
        return { ok: false, detail: 'memory_binding_changed', retryKey };
    }
    const messages = splitLineTextMessages([text]);
    if (messages.length === 0) return { ok: false, detail: 'empty_draft', retryKey };
    const res = await fetchFn('https://api.line.me/v2/bot/message/push', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'X-Line-Retry-Key': retryKey,
        },
        body: JSON.stringify(buildPushPayload(target, messages)),
    });
    if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 500);
        return { ok: false, detail: `Push ${res.status}：${detail}`, retryKey };
    }
    await insertSentLog(env.DB, retryKey, 'push', Date.now());
    return { ok: true, detail: '', retryKey };
}

// ─── 她叫他用 LINE 發一則訊息：POST /line-push ─────────────────────────────
/**
 * 她在 App 裡叫他用 LINE 發一則訊息給她（例如「幫我發一條 LINE 提醒我自己」）。
 * 不是主動訊息：不走模型決策、不看主動開關、不看安靜時段、不吃主動每日上限、
 * 也不套 150 字簡短上限——文字就是她要他發的原文。
 * 目標永遠只有鎖定的擁有者；同一把 idempotency key 只發一次（重送回上次的 messageId）。
 * 節流：每分鐘最多 1 則、每天最多 20 則（按擁有者計），超過回 429。
 * 發送成功後寫一筆 line_sync_outbox（assistant、source='line'），App 拉回對話時
 * 看得到他發的這則，聊天記錄兩邊一致。
 */
export interface LinePushResult {
    ok: boolean;
    status: number;
    messageId?: string;
    deduplicated?: boolean;
    code?: string;
    message?: string;
    retryAfterMs?: number;
}

export async function requestLinePush(
    env: ProactiveEnv,
    body: unknown,
    deps: ProactiveDeps = {},
): Promise<LinePushResult> {
    const fetchFn = deps.fetchFn ?? fetch;
    const now = nowMs(deps);
    await ensureProactiveSchema(env.DB);

    const raw = (body as Record<string, unknown> | null)?.text;
    if (typeof raw !== 'string' || !raw.trim()) {
        return { ok: false, status: 400, code: 'bad_text', message: 'text 必須是非空字串' };
    }
    const text = raw.trim();
    if (Array.from(text).length > LINE_PUSH_MAX_CHARS) {
        return { ok: false, status: 400, code: 'bad_text', message: `text 最多 ${LINE_PUSH_MAX_CHARS} 字` };
    }
    const keyRaw = (body as Record<string, unknown>)?.idempotencyKey;
    let idempotencyKey: string;
    if (keyRaw === undefined || keyRaw === null) {
        idempotencyKey = `lp-${newUuidV4()}`;
    } else if (typeof keyRaw === 'string' && keyRaw.trim() && keyRaw.trim().length <= 200) {
        idempotencyKey = keyRaw.trim();
    } else {
        return { ok: false, status: 400, code: 'bad_idempotency_key', message: 'idempotencyKey 必須是非空字串（最多 200 字）' };
    }

    const config = await getBotConfig(env.DB);
    const target = (env.LINE_OWNER_USER_ID || '').trim() || config.owner_user_id;
    if (!target) {
        return { ok: false, status: 400, code: 'no_owner_bound', message: '尚未鎖定擁有者，沒有可發送的對象' };
    }

    // 冪等：同一把 key 已經發過 → 直接回上次的 messageId，不重發。
    const existing = await env.DB.prepare(
        'SELECT id FROM line_push_log WHERE idempotency_key = ?',
    ).bind(idempotencyKey).first<{ id: string }>();
    if (existing) {
        return { ok: true, status: 200, messageId: existing.id, deduplicated: true };
    }

    const last = await env.DB.prepare(
        'SELECT MAX(created_at) AS last FROM line_push_log WHERE owner_user_id = ?',
    ).bind(target).first<{ last: number | null }>();
    if (last?.last && now - last.last < LINE_PUSH_MIN_INTERVAL_MS) {
        return {
            ok: false, status: 429, code: 'rate_limited',
            message: '太頻繁了，每分鐘最多發 1 則',
            retryAfterMs: LINE_PUSH_MIN_INTERVAL_MS - (now - last.last),
        };
    }
    const dayCount = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM line_push_log WHERE owner_user_id = ? AND created_at >= ?',
    ).bind(target, startOfDayUtcMs(now)).first<{ n: number }>();
    if ((dayCount?.n ?? 0) >= LINE_PUSH_DAILY_LIMIT) {
        return { ok: false, status: 429, code: 'rate_limited', message: `今天已發 ${LINE_PUSH_DAILY_LIMIT} 則，明天再試` };
    }

    // X-Line-Retry-Key 由 sendProactivePush 每次新生成一把 UUID v4；idempotency key
    // 只做我們自己資料庫的去重（line_push_log），絕對不能拿去當 LINE 的 retry key
    //（舊版把 idempotency key 直傳過去，`lp-<uuid>`／呼叫方自訂字串都不是 UUID，
    // LINE 會直接 400 拒收）。
    // The caller's explicitly requested message must not be silently rewritten.
    const activityScope = env.LINE_ACTIVITY_ENABLED === 'true' && config.character_id
        ? await deriveActivityScope(target, config.character_id) : null;
    if (activityScope) await ensureActivitySchema(env.DB);
    const publication = activityScope ? await prepareActivityPublication(env.DB, {
        scope: activityScope, origin: 'line_dm', emissionId: idempotencyKey, draft: text, now: () => nowMs(deps), neutral: '',
    }) : null;
    if (activityScope && !publication) {
        return { ok: false, status: 409, code: 'activity_busy', message: '角色正在另一個頻道確認發送，請稍後再試。' };
    }
    let sent: Awaited<ReturnType<typeof sendProactivePush>>;
    try {
        if (publication?.blocked.length) {
            return { ok: false, status: 409, code: 'activity_conflict', message: '這段話與已送出的活動時間線衝突，請改寫後再送。' };
        }
        const bounded: typeof fetch = (input, init) => fetchFn(input, { ...init, signal: AbortSignal.timeout(15_000) });
        sent = await sendProactivePush(env, text, publication ? bounded : fetchFn);
        if (sent.ok) {
            try { await publication?.confirm(); } catch { console.warn('[line-push] activity write failed after send'); }
        }
    } finally {
        try { await publication?.close(); } catch { /* bounded lease expires */ }
    }
    if (!sent.ok) {
        return { ok: false, status: 502, code: 'push_failed', message: 'LINE 發送失敗，請稍後再試' };
    }
    const messageId = `lp_${newUuidV4()}`;
    try {
        await env.DB.prepare(
            'INSERT INTO line_push_log (id, owner_user_id, idempotency_key, text, created_at) VALUES (?, ?, ?, ?, ?)',
        ).bind(messageId, target, idempotencyKey, text, now).run();
    } catch {
        // 併發重送撞上唯一鍵：LINE 端已用同一把 retry key 去重，只回既有那筆。
        const again = await env.DB.prepare(
            'SELECT id FROM line_push_log WHERE idempotency_key = ?',
        ).bind(idempotencyKey).first<{ id: string }>();
        if (again) return { ok: true, status: 200, messageId: again.id, deduplicated: true };
        throw new Error('line_push_log insert failed');
    }
    if (config.character_id) {
        await insertOutbox(env.DB, {
            character_id: config.character_id,
            role: 'assistant',
            content: text,
            source: 'line',
            line_event_id: messageId,
            line_user_id: target,
            audience: 'owner_dm',
            created_at: now,
        });
    }
    return { ok: true, status: 200, messageId };
}

// ─── HTTP 路由 ────────────────────────────────────────────────────────────
/**
 * 路由（全部要 LINE_WORKER_TOKEN；掛進 index.ts，放在 Threads 路由之前）：
 *   GET  /proactive-status                      開關、每日上限、今日已發、間隔、安靜時段
 *   POST /proactive-config {enabled?, dailyCap?, minSpacingMs?, quietStartHour?, quietEndHour?} 開／關、改每日上限、改安靜時段（App 可調）
 *   POST /proactive-dry-run {}                  只決策不起草外發送、不吃上限
 *   POST /proactive-run {force?}                決策＋真的 Push（force 略過排程節流，不略過開關／安靜時段）
 *   POST /line-push {text, idempotencyKey?}     她叫他用 LINE 發一則訊息給她（只發給鎖定的擁有者；每分鐘 1 則、每天 20 則）
 *   GET  /memory-sync/binding                 經同一 Worker 驗證後查綁定版本；不讀記憶內容
 *   POST /memory-sync {items:[...]}             推記憶（需 X-Memory-Binding）
 *   GET  /memory-sync?since=&limit=             拉增量記憶（需 X-Memory-Binding）
 *   GET  /proactive-log?limit=                  最近的主動決策記錄
 */
const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string, extra?: Record<string, unknown>) =>
    json({ ok: false, error: { code, message, ...extra } }, status);

export async function handleProactiveRequest(req: Request, env: ProactiveEnv,
    // Isolated verification only: no production caller enables this until sender,
    // receiver and shared visibility gates are accepted together.
    options: { testLineDerivedEventRoute?: true } = {},
): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/proactive') && !path.startsWith('/memory-sync') && path !== '/line-push') return null;
    await ensureProactiveSchema(env.DB);
    if (!workerTokenOk(req, env)) {
        return err(401, 'unauthorized', '需要 LINE_WORKER_TOKEN（Authorization: Bearer 或 X-Client-Token）');
    }

    if (path === '/proactive-status' && req.method === 'GET') {
        const config = await getProactiveConfig(env.DB);
        return json({
            ok: true,
            proactive: {
                ...config,
                nextAllowedAtIso: config.nextAllowedAt ? new Date(config.nextAllowedAt).toISOString() : null,
                taipeiNow: taipeiParts(Date.now()).label,
                quietHours: quietHoursLabel({ start: config.quietStartHour, end: config.quietEndHour }),
            },
            limits: { minSpacingMs: config.minSpacingMs, defaultDailyCap: PROACTIVE_DAILY_CAP_DEFAULT },
        });
    }

    if (path === '/proactive-config' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        if (body.minSpacingMs !== undefined && normalizeLineProactiveSpacingMs(body.minSpacingMs) === null) {
            return err(400, 'invalid_min_spacing_ms', '每則間隔須為 0.5–24 小時，以半小時為單位');
        }
        if (typeof body.enabled === 'boolean') await setProactiveEnabled(env.DB, body.enabled);
        if (typeof body.dailyCap === 'number' && Number.isFinite(body.dailyCap)) {
            await setProactiveDailyCap(env.DB, body.dailyCap);
        }
        // 安靜時段：兩個欄位都可單獨改（部分更新，未給的沿用現值）；給了就必須是 0–23 整數。
        if (body.quietStartHour !== undefined || body.quietEndHour !== undefined) {
            const current = await getProactiveConfig(env.DB);
            const start = body.quietStartHour !== undefined ? body.quietStartHour : current.quietStartHour;
            const end = body.quietEndHour !== undefined ? body.quietEndHour : current.quietEndHour;
            if (!isValidQuietHour(start) || !isValidQuietHour(end)) {
                return err(400, 'bad_quiet_hours', 'quietStartHour / quietEndHour 必須是 0–23 的整數');
            }
            await setProactiveQuietHours(env.DB, start, end);
        }
        if (body.minSpacingMs !== undefined) {
            await stateSet(env.DB, 'proactive_min_spacing_ms', String(body.minSpacingMs));
        }
        const config = await getProactiveConfig(env.DB);
        return json({ ok: true, proactive: config });
    }

    if (path === '/proactive-dry-run' && req.method === 'POST') {
        try {
            const r = await runProactive(env, { dryRun: true });
            return json({ ok: r.ok, ...r }, r.ok ? 200 : 502);
        } catch (e) {
            return err(502, 'proactive_failed', e instanceof Error ? e.message : String(e));
        }
    }

    if (path === '/proactive-run' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        try {
            const r = await runProactive(env, { force: body.force === true });
            return json({ ok: r.ok, ...r }, r.ok ? 200 : 502);
        } catch (e) {
            return err(502, 'proactive_failed', e instanceof Error ? e.message : String(e));
        }
    }

    if (path === '/line-push' && req.method === 'POST') {
        let body: any = {};
        try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
        try {
            const r = await requestLinePush(env, body);
            if (!r.ok) {
                return err(r.status, r.code ?? 'line_push_failed', r.message ?? '發送失敗',
                    r.retryAfterMs !== undefined ? { retryAfterMs: r.retryAfterMs } : undefined);
            }
            return json({ ok: true, messageId: r.messageId, ...(r.deduplicated ? { deduplicated: true } : {}) });
        } catch {
            return err(502, 'line_push_failed', '發送失敗，請稍後再試');
        }
    }

    const eventRoute = options.testLineDerivedEventRoute === true && path === '/memory-sync/line-event'
        && (req.method === 'GET' || req.method === 'POST');
    if (eventRoute || (path === '/memory-sync' && (req.method === 'GET' || req.method === 'POST'))
        || (path === '/memory-sync/binding' && req.method === 'GET')) {
        const version = req.headers.get('X-Memory-Binding');
        const metadataOnly = path === '/memory-sync/binding';
        if (!metadataOnly && !version) return err(428, 'binding_version_required', '需要目前的記憶綁定版本（X-Memory-Binding）');
        if (env.LINE_SCOPED_MEMORY_DISABLED === 'true') {
            return err(503, 'memory_scope_disabled', 'Worker 記憶讀寫目前已停用');
        }
        const config = await getBotConfig(env.DB);
        const scope = memoryBinding(config, env.LINE_OWNER_USER_ID?.trim());
        if (!scope) return err(409, 'memory_binding_unavailable', '目前沒有已確認的擁有者及角色綁定');
        const bindingVersion = await memoryBindingVersion(scope, env.LINE_MEMORY_GENERATION);
        if (!metadataOnly && version !== bindingVersion) {
            return err(409, 'binding_version_mismatch', '記憶綁定已變更；請勿重送舊批次或沿用舊游標');
        }
        if (!await ensureScopedMemorySchema(env.DB)) {
            return err(503, 'memory_scope_not_ready', '記憶隔離結構尚未就緒；未讀取或寫入舊資料');
        }
        const reply = (data: unknown) => {
            const response = json(data);
            response.headers.set('Cache-Control', 'no-store');
            return response;
        };
        const bindingChanged = () => err(409, 'binding_version_mismatch', '記憶綁定已變更；請勿重送舊批次或沿用舊游標');
        // Bind the memory version to the same configuration snapshot as /line-sync/binding.
        // Old clients may still request the unpaired version; T-53 must supply its receipt scope.
        const matchesSource = async (expected: unknown) => typeof expected === 'string' &&
            /^[a-f0-9]{64}$/.test(expected) && expected === await currentScope(env, config);
        if (eventRoute) return handleLineDerivedEvent(req, env, scope, matchesSource, reply, bindingChanged);
        if (metadataOnly) {
            const expected = url.searchParams.get('lineSourceScope');
            if (expected !== null && !await matchesSource(expected)) return bindingChanged();
            return await currentMemoryBinding(env.DB, scope)
                ? reply({ ok: true, bindingVersion, ...(expected === null ? {} : { lineSourceScope: expected,
                    ...(options.testLineDerivedEventRoute ? { lineDerivedCommandProtocol: LINE_DERIVED_COMMAND_PROTOCOL } : {}) }) })
                : bindingChanged();
        }
        if (req.method === 'POST') {
            let body: any = {};
            try { body = await req.json(); } catch { return err(400, 'bad_json', 'body 不是合法 JSON'); }
            if (!Array.isArray(body?.items)) return err(400, 'bad_items', 'items 必須是陣列');
            if (Object.hasOwn(body, 'lineSourceScope') && !await matchesSource(body.lineSourceScope)) {
                return bindingChanged();
            }
            const result = await upsertMemoryItems(env.DB, body.items, Date.now(), scope);
            return await currentMemoryBinding(env.DB, scope) ? reply({ ok: true, ...result }) : bindingChanged();
        }
        const since = Math.max(0, Math.trunc(Number(url.searchParams.get('since')) || 0));
        const limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get('limit')) || 200), 1), 500);
        const items = await listMemoryItems(env.DB, since, limit, scope);
        return await currentMemoryBinding(env.DB, scope) ? reply({ ok: true, items, count: items.length }) : bindingChanged();
    }

    if (path === '/proactive-log' && req.method === 'GET') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 20) || 20, 1), 100);
        const rows = await env.DB.prepare(
            'SELECT * FROM proactive_log ORDER BY created_at DESC LIMIT ?',
        ).bind(limit).all<any>();
        const items = (rows.results ?? []).map((r: any) => ({
            id: String(r.id),
            kind: String(r.kind),
            decision: String(r.decision),
            draft: r.draft ?? null,
            reason: r.reason ?? null,
            sent: r.sent === 1,
            dry_run: r.dry_run === 1,
            created_at: Number(r.created_at),
        }));
        return json({ ok: true, items });
    }

    return err(404, 'unknown_proactive_route', `未知的主動訊息／記憶路由：${req.method} ${path}`);
}
