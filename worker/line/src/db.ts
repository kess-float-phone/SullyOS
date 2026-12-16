// worker/line/src/db.ts
// D1 存取層。SQL 只走這裡；函式收一個最小的 prepare/bind/run/all/first
// 介面（D1Database 原生滿足），測試用 node:sqlite  adapter 代入同一介面驗真 SQL。
// 五張表（計畫 §1.4；不要建 line_threads_state，那是 Threads 組的）：
// line_inbox / line_bot_config / line_context_snapshots / line_sent_log / line_sync_outbox。

import type { LineOutboxRow, LineSnapshot } from './types';

export interface SqlStatement {
  bind(...params: unknown[]): {
    run(): Promise<{ success?: boolean; meta?: { changes?: number } }>;
    all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
    first<T = Record<string, unknown>>(): Promise<T | null>;
  };
}

export interface SqlExecutor {
  prepare(sql: string): SqlStatement;
  exec?(sql: string): Promise<unknown>;
}

export const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS line_inbox (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    reply_token TEXT,
    event_type TEXT NOT NULL,
    message_type TEXT NOT NULL,
    message_text TEXT NOT NULL DEFAULT '',
    media_id TEXT,
    share_url TEXT,
    event_timestamp_ms INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    payload TEXT NOT NULL DEFAULT '{}',
    reply_attempts INTEGER NOT NULL DEFAULT 0,
    result_note TEXT,
    mark_as_read_token TEXT,
    read_at INTEGER,
    read_attempts INTEGER NOT NULL DEFAULT 0,
    read_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_line_inbox_pending ON line_inbox(status, event_timestamp_ms) WHERE status = 'pending'`,
  `CREATE INDEX IF NOT EXISTS idx_line_inbox_user ON line_inbox(user_id, event_timestamp_ms)`,
  `CREATE TABLE IF NOT EXISTS line_bot_config (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT,
    whitelist TEXT NOT NULL DEFAULT '[]',
    character_id TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS line_context_snapshots (
    character_id TEXT PRIMARY KEY,
    snapshot_json TEXT NOT NULL,
    snapshot_version INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS line_sent_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    inbox_id TEXT NOT NULL,
    send_kind TEXT NOT NULL,
    line_message_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_line_sent_log_inbox ON line_sent_log(inbox_id, send_kind)`,
  `CREATE TABLE IF NOT EXISTS line_sync_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'line',
    line_event_id TEXT,
    line_user_id TEXT,
    created_at INTEGER NOT NULL,
    synced INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_line_outbox_sync ON line_sync_outbox(character_id, synced, created_at)`,
];

const ensuredDbs = new WeakMap<object, boolean>();

export const ensureSchema = async (db: SqlExecutor): Promise<void> => {
  // 同一個 D1 連線只建一次表：每次請求都重跑 10 句 DDL 會讓 webhook
  // 回 200 變慢，LINE 的 Verify 逾時就是這樣來的。WeakMap 以 db 實例
  // 為 key——Worker 裡 env.DB 同一個 isolate 共用同一實例，暖機後直接
  // 跳過；測試每回都用新的 adapter，不會誤跳過。
  if (ensuredDbs.has(db as object)) return;
  // 注意：不要用 db.exec() 跑這些多行 DDL——Workers 執行時的 D1 exec()
  // 只吃第一行（CREATE TABLE … ( 後就斷掉，報 incomplete input）。
  // prepare().bind().run() 才能完整送出多行建表語句。
  for (const statement of SCHEMA_STATEMENTS) {
    await db.prepare(statement).bind().run();
  }
  // 2026-12-15 已讀欄位遷移：線上 D1 的 line_inbox 表已存在，
  // CREATE TABLE IF NOT EXISTS 不會補欄位；逐欄 ALTER 補上。
  // 新庫 CREATE TABLE 已含這些欄位，ALTER 會報 duplicate column——接住忽略，
  // 其他錯誤才拋出（prepare().bind().run() 單句 DDL，見上方 exec() 警告）。
  const readColumns: Array<[string, string]> = [
    ['mark_as_read_token', 'TEXT'],
    ['read_at', 'INTEGER'],
    ['read_attempts', 'INTEGER NOT NULL DEFAULT 0'],
    ['read_error', 'TEXT'],
  ];
  for (const [name, def] of readColumns) {
    try {
      await db.prepare(`ALTER TABLE line_inbox ADD COLUMN ${name} ${def}`).bind().run();
    } catch (error) {
      if (!/duplicate column/i.test(String((error as Error)?.message || error))) throw error;
    }
  }
  await db.prepare(
    `INSERT OR IGNORE INTO line_bot_config (id, owner_user_id, whitelist, character_id, enabled, updated_at)
     VALUES ('default', NULL, '[]', NULL, 1, ?)`,
  ).bind(Date.now()).run();
  ensuredDbs.set(db as object, true);
};

export interface BotConfig {
  owner_user_id: string | null;
  whitelist: string[];
  character_id: string | null;
  enabled: boolean;
}

export const getBotConfig = async (db: SqlExecutor): Promise<BotConfig> => {
  const row = await db.prepare(
    `SELECT owner_user_id, whitelist, character_id, enabled FROM line_bot_config WHERE id = 'default'`,
  ).bind().first<{ owner_user_id: string | null; whitelist: string; character_id: string | null; enabled: number }>();
  if (!row) return { owner_user_id: null, whitelist: [], character_id: null, enabled: true };
  let whitelist: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.whitelist || '[]');
    if (Array.isArray(parsed)) whitelist = parsed.filter((v): v is string => typeof v === 'string');
  } catch { whitelist = []; }
  return {
    owner_user_id: row.owner_user_id ?? null,
    whitelist,
    character_id: row.character_id ?? null,
    enabled: row.enabled !== 0,
  };
};

/** 擁有者鎖定：條件寫入，先搶先贏。回傳是否由這次呼叫鎖定。 */
export const tryLockOwner = async (db: SqlExecutor, userId: string, nowMs: number): Promise<boolean> => {
  const result = await db.prepare(
    `UPDATE line_bot_config SET owner_user_id = ?, updated_at = ?
     WHERE id = 'default' AND owner_user_id IS NULL`,
  ).bind(userId, nowMs).run();
  return (result.meta?.changes ?? 0) > 0;
};

export const setBotConfigFields = async (
  db: SqlExecutor,
  patch: { owner_user_id?: string | null; whitelist?: string[]; character_id?: string | null; enabled?: boolean },
  nowMs: number,
): Promise<void> => {
  const sets: string[] = [];
  const params: unknown[] = [];
  if ('owner_user_id' in patch) { sets.push('owner_user_id = ?'); params.push(patch.owner_user_id ?? null); }
  if ('whitelist' in patch) { sets.push('whitelist = ?'); params.push(JSON.stringify(patch.whitelist ?? [])); }
  if ('character_id' in patch) { sets.push('character_id = ?'); params.push(patch.character_id ?? null); }
  if ('enabled' in patch) { sets.push('enabled = ?'); params.push(patch.enabled ? 1 : 0); }
  if (sets.length === 0) return;
  sets.push('updated_at = ?');
  params.push(nowMs);
  await db.prepare(`UPDATE line_bot_config SET ${sets.join(', ')} WHERE id = 'default'`).bind(...params).run();
};

export interface InboxRow {
  id: string;
  user_id: string;
  reply_token: string | null;
  event_type: string;
  message_type: string;
  message_text: string;
  media_id: string | null;
  share_url: string | null;
  event_timestamp_ms: number;
  status: string;
  payload: string;
  reply_attempts: number;
  result_note: string | null;
  /** webhook message 事件的 markAsReadToken（無有效期限）；舊事件／follow 為 null。 */
  mark_as_read_token: string | null;
  /** 已讀成功時間（毫秒）；null 表示尚未成功標示。webhook 主路徑不寫 D1，
   *  由 queue／cron 的備援路徑寫入。 */
  read_at: number | null;
  /** 已讀嘗試次數（含成功那次）。 */
  read_attempts: number;
  /** 最近一次已讀失敗的錯誤（成功時清掉）。 */
  read_error: string | null;
  created_at: number;
  updated_at: number;
}

export const insertInboxIgnore = async (db: SqlExecutor, row: InboxRow): Promise<boolean> => {
  const result = await db.prepare(
    `INSERT OR IGNORE INTO line_inbox
     (id, user_id, reply_token, event_type, message_type, message_text, media_id, share_url,
      event_timestamp_ms, status, payload, reply_attempts, result_note,
      mark_as_read_token, read_at, read_attempts, read_error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    row.id, row.user_id, row.reply_token, row.event_type, row.message_type, row.message_text,
    row.media_id, row.share_url, row.event_timestamp_ms, row.status, row.payload,
    row.reply_attempts, row.result_note, row.mark_as_read_token, row.read_at,
    row.read_attempts, row.read_error, row.created_at, row.updated_at,
  ).run();
  return (result.meta?.changes ?? 0) > 0;
};

/** 記錄一次已讀嘗試：成功寫 read_at 並清掉 read_error；失敗只記 read_error。
 *  每次嘗試 read_attempts 都＋1（可觀測：webhook 主路徑成功後備援仍會再試一次，
 *  markAsRead 冪等，多呼叫一次無副作用）。 */
export const markInboxRead = async (
  db: SqlExecutor,
  id: string,
  ok: boolean,
  errorDetail: string | null,
  nowMs: number,
): Promise<void> => {
  if (ok) {
    await db.prepare(
      `UPDATE line_inbox SET read_at = ?, read_attempts = read_attempts + 1, read_error = NULL, updated_at = ? WHERE id = ?`,
    ).bind(nowMs, nowMs, id).run();
  } else {
    await db.prepare(
      `UPDATE line_inbox SET read_attempts = read_attempts + 1, read_error = ?, updated_at = ? WHERE id = ?`,
    ).bind(errorDetail, nowMs, id).run();
  }
};

export const getInboxById = async (db: SqlExecutor, id: string): Promise<InboxRow | null> => {
  const row = await db.prepare(`SELECT * FROM line_inbox WHERE id = ?`).bind(id).first<InboxRow>();
  return row ?? null;
};

/** 按 id 認領一則 pending（queue 路徑處理「這則」訊息用；已被認領／已終結時回 null，避免重複處理）。 */
export const claimInboxById = async (db: SqlExecutor, id: string, nowMs: number): Promise<InboxRow | null> => {
  const row = await getInboxById(db, id);
  if (!row || row.status !== 'pending') return null;
  const claimed = await db.prepare(
    `UPDATE line_inbox SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'pending'`,
  ).bind(nowMs, id).run();
  if ((claimed.meta?.changes ?? 0) === 0) return null;
  return { ...row, status: 'processing', updated_at: nowMs };
};

/** 領取最舊一則 pending（按 event_timestamp_ms 順序，一次一則）。 */
export const claimNextPending = async (db: SqlExecutor, nowMs: number): Promise<InboxRow | null> => {
  const row = await db.prepare(
    `SELECT * FROM line_inbox WHERE status = 'pending' ORDER BY event_timestamp_ms ASC LIMIT 1`,
  ).bind().first<InboxRow>();
  if (!row) return null;
  const claimed = await db.prepare(
    `UPDATE line_inbox SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'pending'`,
  ).bind(nowMs, row.id).run();
  if ((claimed.meta?.changes ?? 0) === 0) return null;
  return { ...row, status: 'processing', updated_at: nowMs };
};

export const markInbox = async (
  db: SqlExecutor,
  id: string,
  status: 'done' | 'failed' | 'ignored' | 'pending',
  resultNote: string | null,
  nowMs: number,
  bumpAttempts = false,
): Promise<void> => {
  if (bumpAttempts) {
    await db.prepare(
      `UPDATE line_inbox SET status = ?, result_note = ?, reply_attempts = reply_attempts + 1, updated_at = ? WHERE id = ?`,
    ).bind(status, resultNote, nowMs, id).run();
  } else {
    await db.prepare(
      `UPDATE line_inbox SET status = ?, result_note = ?, updated_at = ? WHERE id = ?`,
    ).bind(status, resultNote, nowMs, id).run();
  }
};

/** cron：processing 超過 10 分鐘視為卡住。嘗試滿 3 次改 failed，其餘撈回 pending。 */
export const reclaimStaleProcessing = async (db: SqlExecutor, nowMs: number): Promise<{ failed: number; requeued: number }> => {
  const cutoff = nowMs - 10 * 60 * 1000;
  const failed = await db.prepare(
    `UPDATE line_inbox SET status = 'failed', result_note = '處理逾時（processing 超過 10 分鐘），重試 3 次未完成', updated_at = ?
     WHERE status = 'processing' AND reply_attempts >= 3 AND updated_at < ?`,
  ).bind(nowMs, cutoff).run();
  const requeued = await db.prepare(
    `UPDATE line_inbox SET status = 'pending', reply_attempts = reply_attempts + 1, updated_at = ?
     WHERE status = 'processing' AND updated_at < ?`,
  ).bind(nowMs, cutoff).run();
  return { failed: failed.meta?.changes ?? 0, requeued: requeued.meta?.changes ?? 0 };
};

export const getSnapshot = async (db: SqlExecutor, characterId: string): Promise<LineSnapshot | null> => {
  const row = await db.prepare(
    `SELECT snapshot_json FROM line_context_snapshots WHERE character_id = ?`,
  ).bind(characterId).first<{ snapshot_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.snapshot_json) as LineSnapshot;
  } catch {
    return null;
  }
};

export const putSnapshot = async (db: SqlExecutor, snapshot: LineSnapshot, nowMs: number): Promise<void> => {
  await db.prepare(
    `INSERT INTO line_context_snapshots (character_id, snapshot_json, snapshot_version, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(character_id) DO UPDATE SET snapshot_json = excluded.snapshot_json,
       snapshot_version = excluded.snapshot_version, updated_at = excluded.updated_at`,
  ).bind(snapshot.characterId, JSON.stringify(snapshot), snapshot.snapshotVersion, nowMs).run();
};

export const getSnapshotMeta = async (db: SqlExecutor, characterId: string): Promise<{ snapshot_version: number; updated_at: number } | null> => {
  const row = await db.prepare(
    `SELECT snapshot_version, updated_at FROM line_context_snapshots WHERE character_id = ?`,
  ).bind(characterId).first<{ snapshot_version: number; updated_at: number }>();
  return row ?? null;
};

export const insertOutbox = async (
  db: SqlExecutor,
  row: Omit<LineOutboxRow, 'id' | 'synced'>,
): Promise<void> => {
  await db.prepare(
    `INSERT INTO line_sync_outbox (character_id, role, content, source, line_event_id, line_user_id, created_at, synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
  ).bind(row.character_id, row.role, row.content, row.source, row.line_event_id, row.line_user_id, row.created_at).run();
};

/** outbox keyset 遊標：(created_at, id)。id 是 AUTOINCREMENT 單調序列，
 *  與 created_at 並用才能跨過「同一毫秒多則」的分頁邊界——單用 created_at
 *  當 since 時，分頁邊界上同時間戳的列會被 `created_at > since` 永遠漏掉
 *  （列本身還留在 synced=0，之後再也拉不到）。
 *  與記憶 watermark 無關：那是 App 端的記憶生成水位，這裡只是拉取位置。 */
export interface OutboxCursor {
  createdAt: number;
  id: number;
}

/**
 * 拉回未同步的 outbox 列（created_at 升冪；同毫秒按 id 升冪，順序確定）。
 * `after` 有值時走 keyset 分頁：只取 (created_at, id) 嚴格大於遊標的列，
 * 並忽略 `sinceMs`（遊標更精確）；不帶 `after` 時是舊行為（`created_at > sinceMs`），
 * 兩種模式都只取 synced=0；GET 不標記，由客戶端落盤後另送 ACK。
 */
export const listUnsyncedOutbox = async (
  db: SqlExecutor,
  characterId: string,
  sinceMs: number,
  limit = 100,
  after?: OutboxCursor,
): Promise<LineOutboxRow[]> => {
  if (after) {
    const { results } = await db.prepare(
      `SELECT * FROM line_sync_outbox
       WHERE character_id = ? AND synced = 0
         AND (created_at > ? OR (created_at = ? AND id > ?))
       ORDER BY created_at ASC, id ASC LIMIT ?`,
    ).bind(characterId, after.createdAt, after.createdAt, after.id, limit).all<LineOutboxRow>();
    return results;
  }
  const { results } = await db.prepare(
    `SELECT * FROM line_sync_outbox
     WHERE character_id = ? AND synced = 0 AND created_at > ?
     ORDER BY created_at ASC, id ASC LIMIT ?`,
  ).bind(characterId, sinceMs, limit).all<LineOutboxRow>();
  return results;
};

export const markOutboxSynced = async (db: SqlExecutor, characterId: string, ids: number[]): Promise<void> => {
  // D1 allows at most 100 bound parameters per statement, one of which is characterId.
  // If a later chunk fails, replaying this ACK safely retries the still-pending rows.
  for (let start = 0; start < ids.length; start += 99) {
    const chunk = ids.slice(start, start + 99);
    const placeholders = chunk.map(() => '?').join(', ');
    await db.prepare(`UPDATE line_sync_outbox SET synced = 1 WHERE character_id = ? AND synced = 0 AND id IN (${placeholders})`).bind(characterId, ...chunk).run();
  }
};

export const hasSentLog = async (db: SqlExecutor, inboxId: string, sendKind: 'reply' | 'push'): Promise<boolean> => {
  const row = await db.prepare(
    `SELECT id FROM line_sent_log WHERE inbox_id = ? AND send_kind = ? LIMIT 1`,
  ).bind(inboxId, sendKind).first<{ id: number }>();
  return !!row;
};

export const insertSentLog = async (
  db: SqlExecutor,
  inboxId: string,
  sendKind: 'reply' | 'push',
  nowMs: number,
): Promise<void> => {
  await db.prepare(
    `INSERT INTO line_sent_log (inbox_id, send_kind, line_message_id, created_at) VALUES (?, ?, NULL, ?)`,
  ).bind(inboxId, sendKind, nowMs).run();
};

export interface LineStatusSummary {
  pending: number;
  processing: number;
  failed: number;
  lastError: string | null;
  snapshot: { snapshot_version: number; updated_at: number } | null;
}

export const getStatusSummary = async (db: SqlExecutor, characterId: string | null): Promise<LineStatusSummary> => {
  const counts = await db.prepare(
    `SELECT status, COUNT(*) AS n FROM line_inbox WHERE status IN ('pending', 'processing', 'failed') GROUP BY status`,
  ).bind().all<{ status: string; n: number }>();
  const byStatus = new Map(counts.results.map(r => [r.status, r.n]));
  const lastFailed = await db.prepare(
    `SELECT result_note FROM line_inbox WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 1`,
  ).bind().first<{ result_note: string | null }>();
  const snapshot = characterId ? await getSnapshotMeta(db, characterId) : null;
  return {
    pending: byStatus.get('pending') ?? 0,
    processing: byStatus.get('processing') ?? 0,
    failed: byStatus.get('failed') ?? 0,
    lastError: lastFailed?.result_note ?? null,
    snapshot,
  };
};
