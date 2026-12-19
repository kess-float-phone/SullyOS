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
    -- 認領圍欄（2026-12-15 架構修正）：claim_id＋租約到期，認領時原子寫入；
    -- 每次狀態轉換都要帶 claim_id 驗證擁有權，避免兩個路徑同時處理同一則。
    claim_id TEXT,
    claim_expires_at INTEGER,
    -- 生成持久化：模型回覆先寫庫（stage='generated'）再發送；認領者死在發送前，
    -- 下一個認領者直接發已生成的回覆，不重叫模型。
    generated_reply TEXT,
    -- 細粒度階段：pending → processing → generated → sending → sent → done。
    -- status 仍是粗粒度（pending／processing／done／failed／ignored），供狀態頁與佇列邏輯用。
    stage TEXT NOT NULL DEFAULT 'pending',
    -- Push 重試冪等：X-Line-Retry-Key，同一則訊息每次 Push 重試都用同一把 key。
    push_retry_key TEXT,
    -- 同批編號（2026-12-15 連續訊息統一回覆）：同批訊息共用第一則的 id；
    -- 單則訊息也寫自己的 id。恢復／重試時用它取回整批，不再擴大、不重複回覆。
    burst_id TEXT,
    -- 回覆目標（2026-12-15 群組支援）：私訊＝user_id；群組／聊天室＝groupId／roomId。
    -- Push 必須發到這裡，不是發給傳訊者本人。
    target_id TEXT,
    -- 傳訊者在群組裡的顯示名稱（LINE profile API 抓的，寫回 outbox／prompt 標示說話者用；
    -- 抓不到時為 null，呼叫方用 userId 末四碼當備援標籤）。
    sender_name TEXT,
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
    audience TEXT,
    created_at INTEGER NOT NULL,
    synced INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_line_outbox_sync ON line_sync_outbox(character_id, synced, created_at)`,
];

/** 認領租約：10 分鐘。認領者死掉（免費方案 CPU 被砍、Worker 當掉）後，
 *  租約到期才允許別人接手；cron 回收也用同一把尺。 */
export const CLAIM_LEASE_MS = 10 * 60 * 1000;
/** 全域重試上限（列級）：一則訊息最多處理這麼多次（含 LLM 內部重試是另一個層級，
 *  每一次列級嘗試最多 3 次 LLM 呼叫；超過就 failed，不再重試）。
 *  舊架構 LLM 3× × queue 3× × cron 無限，單則最多 12 次以上 LLM 呼叫且無上限；
 *  現在由列上的 reply_attempts 統一封頂。 */
export const MAX_TOTAL_ATTEMPTS = 3;

/** 產生認領 token（圍欄用）。Workers／Node 都有 crypto.randomUUID。 */
export const newClaimId = (): string => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `claim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const ensuredDbs = new WeakMap<object, boolean>();

/** 舊設定列還沒有 memory_epoch 時，讀取端一律用這個固定值（不寫回資料庫）。 */
export const UNSET_MEMORY_EPOCH = '0'.repeat(32);
/** 回覆目標：target_id 是後補欄位，舊列為 NULL，代表私訊本人。 */
const rowTarget = 'COALESCE(target_id, user_id)';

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
    // 2026-12-15 架構修正欄位（認領圍欄＋生成持久化＋階段＋Push 重試鍵）。
    ['claim_id', 'TEXT'],
    ['claim_expires_at', 'INTEGER'],
    ['generated_reply', 'TEXT'],
    ['stage', "TEXT NOT NULL DEFAULT 'pending'"],
    ['push_retry_key', 'TEXT'],
    // 2026-12-15 連續訊息統一回覆：同批編號（第一則的 id）。
    ['burst_id', 'TEXT'],
    // 2026-12-15 群組支援：回覆目標＋傳訊者顯示名稱。
    ['target_id', 'TEXT'],
    ['sender_name', 'TEXT'],
    ['verified_kind', 'TEXT'], ['memory_scope', 'TEXT'], ['memory_replay_source', 'TEXT'],
  ];
  for (const [name, def] of readColumns) {
    try {
      await db.prepare(`ALTER TABLE line_inbox ADD COLUMN ${name} ${def}`).bind().run();
    } catch (error) {
      if (!/duplicate column/i.test(String((error as Error)?.message || error))) throw error;
    }
  }
  // 啟動只加表、加欄、加索引，不改任何既有資料列（正式 D1 的規矩）。沒有 target_id 的舊列
  // 一律是私訊，讀取時以 user_id 補上（見 rowTarget）。
  try { await db.prepare('ALTER TABLE line_sync_outbox ADD COLUMN audience TEXT').bind().run(); }
  catch (error) {
    if (!/duplicate column/i.test(String((error as Error)?.message || error))) throw error;
  }
  // 認領回收用的 partial index：引用新欄位 claim_expires_at，必須在上方 ALTER
  // 補欄之後才建——否則舊庫建表時欄位還不存在，CREATE INDEX 直接報錯、整個
  // ensureSchema 失敗（2026-12-15 部署時就這樣把 /line-status 打成 500）。
  await db.prepare(
    `CREATE INDEX IF NOT EXISTS idx_line_inbox_processing ON line_inbox(status, claim_expires_at) WHERE status = 'processing'`,
  ).bind().run();
  for (const column of ['line_bot_config ADD COLUMN memory_epoch TEXT',
    'line_sync_outbox ADD COLUMN memory_text TEXT', 'line_sync_outbox ADD COLUMN verified_kind TEXT',
    'line_sync_outbox ADD COLUMN memory_scope TEXT', 'line_sync_outbox ADD COLUMN memory_replay_source TEXT',
    // T-01-1：角色在 LINE 上用的原生功能（JSON），App 收件時交回原生執行。
    'line_sync_outbox ADD COLUMN native_actions TEXT']) {
    try { await db.prepare('ALTER TABLE ' + column).bind().run(); }
    catch (error) { if (!/duplicate column/i.test(String(error))) throw error; }
  }
  // 新庫才會插入這一列，同時給它 memory_epoch。既有的列不動：沒有 epoch 的舊列讀取時視為
  // UNSET_MEMORY_EPOCH，換擁有者或角色時才照常換成隨機值。
  await db.prepare(
    `INSERT OR IGNORE INTO line_bot_config (id, owner_user_id, whitelist, character_id, enabled, updated_at, memory_epoch)
     VALUES ('default', NULL, '[]', NULL, 1, ?, lower(hex(randomblob(16))))`,
  ).bind(Date.now()).run();
  ensuredDbs.set(db as object, true);
};

export interface BotConfig {
  memory_epoch?: string;
  owner_user_id: string | null;
  whitelist: string[];
  character_id: string | null;
  enabled: boolean;
}

export const getBotConfig = async (db: SqlExecutor): Promise<BotConfig> => {
  const row = await db.prepare(
    `SELECT * FROM line_bot_config WHERE id = 'default'`,
  ).bind().first<{ memory_epoch?: string; owner_user_id: string | null; whitelist: string; character_id: string | null; enabled: number }>();
  if (!row) return { owner_user_id: null, whitelist: [], character_id: null, enabled: true };
  let whitelist: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.whitelist || '[]');
    if (Array.isArray(parsed)) whitelist = parsed.filter((v): v is string => typeof v === 'string');
  } catch { whitelist = []; }
  return {
    memory_epoch: row.memory_epoch ?? UNSET_MEMORY_EPOCH,
    owner_user_id: row.owner_user_id ?? null,
    whitelist,
    character_id: row.character_id ?? null,
    enabled: row.enabled !== 0,
  };
};

/** 擁有者鎖定：條件寫入，先搶先贏。回傳是否由這次呼叫鎖定。 */
export const tryLockOwner = async (db: SqlExecutor, userId: string, nowMs: number): Promise<boolean> => {
  const result = await db.prepare(
    `UPDATE line_bot_config SET owner_user_id = ?, memory_epoch = lower(hex(randomblob(16))), updated_at = ?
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
  if ('owner_user_id' in patch) sets.push('memory_epoch = lower(hex(randomblob(16)))');
  else if ('character_id' in patch) {
    sets.push('memory_epoch = CASE WHEN character_id IS ? THEN memory_epoch ELSE lower(hex(randomblob(16))) END');
    params.push(patch.character_id ?? null);
  }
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
  verified_kind?: string | null;
  memory_scope?: string | null;
  memory_replay_source?: string | null;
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
  /** 認領圍欄：當前認領者的唯一 token；未認領／已終結時為 null。 */
  claim_id: string | null;
  /** 認領租約到期時間（毫秒）；null 表示未認領（舊列遷移前也是 null，視同已到期）。 */
  claim_expires_at: number | null;
  /** 已生成的回覆（stage='generated' 時寫入，發送前先持久化，認領者死掉也不丟）。 */
  generated_reply: string | null;
  /** 細粒度階段：pending → processing → generated → sending → sent → done。 */
  stage: string;
  /** Push 重試冪等鍵（X-Line-Retry-Key）：同一則訊息每次 Push 重試都用同一把。 */
  push_retry_key: string | null;
  /** 同批編號（2026-12-15 連續訊息統一回覆）：同批訊息共用第一則的 id；
   *  單則訊息也寫自己的 id；未分組（舊列）為 null。 */
  burst_id: string | null;
  /** 回覆目標：私訊＝user_id；群組／聊天室＝groupId／roomId（Push 發到這裡）。
   *  舊列可能為 NULL，讀取時視同 user_id；新列由 toInboxRow 寫入。 */
  target_id: string | null;
  /** 傳訊者顯示名稱（群組 speaker 標示用；抓不到時為 null）。 */
  sender_name: string | null;
  created_at: number;
  updated_at: number;
}

export const insertInboxIgnore = async (db: SqlExecutor, row: InboxRow): Promise<boolean> => {
  const result = await db.prepare(
    `INSERT OR IGNORE INTO line_inbox
     (id, user_id, reply_token, event_type, message_type, message_text, media_id, share_url,
      event_timestamp_ms, status, payload, reply_attempts, result_note,
      mark_as_read_token, read_at, read_attempts, read_error,
      claim_id, claim_expires_at, generated_reply, stage, push_retry_key, burst_id,
      target_id, sender_name, verified_kind, memory_scope, memory_replay_source,
      created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    row.id, row.user_id, row.reply_token, row.event_type, row.message_type, row.message_text,
    row.media_id, row.share_url, row.event_timestamp_ms, row.status, row.payload,
    row.reply_attempts, row.result_note, row.mark_as_read_token, row.read_at,
    row.read_attempts, row.read_error, row.claim_id ?? null, row.claim_expires_at ?? null,
    row.generated_reply ?? null, row.stage ?? 'pending', row.push_retry_key ?? null,
    row.burst_id ?? null, row.target_id ?? row.user_id, row.sender_name ?? null, row.verified_kind ?? null, row.memory_scope ?? null,
    row.memory_replay_source ?? null, row.created_at, row.updated_at,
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

/**
 * 按 id 認領一則訊息（queue 路徑處理「這則」訊息用）。
 * 認領條件（單一原子 UPDATE，先搶先贏）：
 * - status='pending'，或 status='processing' 但租約已到期（claim_expires_at 為空視同到期，照顧遷移前的舊列）；
 * - 且 reply_attempts 未滿全域上限（耗盡的列不認領，交給回收改 failed）。
 * 認領成功寫入新的 claim_id＋租約到期＋stage='processing'，回傳帶 claim 的列；
 * 已被認領（租約未到期）／已終結／已耗盡時回 null，呼叫方直接 ack，不重複處理。
 */
export const claimInboxById = async (db: SqlExecutor, id: string, nowMs: number, claimId: string = newClaimId()): Promise<InboxRow | null> => {
  const row = await getInboxById(db, id);
  if (!row || row.status === 'done' || row.status === 'failed' || row.status === 'ignored') return null;
  if (row.reply_attempts >= MAX_TOTAL_ATTEMPTS) return null;
  const claimed = await db.prepare(
    `UPDATE line_inbox SET status = 'processing',
     stage = CASE WHEN stage IN ('generated', 'sending', 'sent') THEN stage ELSE 'processing' END,
     claim_id = ?, claim_expires_at = ?, updated_at = ?
     WHERE id = ? AND reply_attempts < ?
       AND (status = 'pending' OR (status = 'processing' AND (claim_expires_at IS NULL OR claim_expires_at < ?)))`,
  ).bind(claimId, nowMs + CLAIM_LEASE_MS, nowMs, id, MAX_TOTAL_ATTEMPTS, nowMs).run();
  if ((claimed.meta?.changes ?? 0) === 0) return null;
  const stage = row.stage === 'generated' || row.stage === 'sending' || row.stage === 'sent' ? row.stage : 'processing';
  return { ...row, status: 'processing', stage, claim_id: claimId, claim_expires_at: nowMs + CLAIM_LEASE_MS, updated_at: nowMs };
};

/** 領取最舊一則可處理的訊息（按 event_timestamp_ms 順序，一次一則）。
 *  只領 pending 或租約已到期的 processing，且 reply_attempts 未滿上限。
 *  注意：cron 不再用這個函式生成（生成只走 queue）；保留給手動恢復／測試用。 */
export const claimNextPending = async (db: SqlExecutor, nowMs: number, claimId: string = newClaimId()): Promise<InboxRow | null> => {
  const row = await db.prepare(
    `SELECT * FROM line_inbox
     WHERE reply_attempts < ?
       AND (status = 'pending' OR (status = 'processing' AND (claim_expires_at IS NULL OR claim_expires_at < ?)))
     ORDER BY event_timestamp_ms ASC LIMIT 1`,
  ).bind(MAX_TOTAL_ATTEMPTS, nowMs).first<InboxRow>();
  if (!row) return null;
  const claimed = await db.prepare(
    `UPDATE line_inbox SET status = 'processing',
     stage = CASE WHEN stage IN ('generated', 'sending', 'sent') THEN stage ELSE 'processing' END,
     claim_id = ?, claim_expires_at = ?, updated_at = ?
     WHERE id = ? AND reply_attempts < ?
       AND (status = 'pending' OR (status = 'processing' AND (claim_expires_at IS NULL OR claim_expires_at < ?)))`,
  ).bind(claimId, nowMs + CLAIM_LEASE_MS, nowMs, row.id, MAX_TOTAL_ATTEMPTS, nowMs).run();
  if ((claimed.meta?.changes ?? 0) === 0) return null;
  const stage = row.stage === 'generated' || row.stage === 'sending' || row.stage === 'sent' ? row.stage : 'processing';
  return { ...row, status: 'processing', stage, claim_id: claimId, claim_expires_at: nowMs + CLAIM_LEASE_MS, updated_at: nowMs };
};

/**
 * 狀態轉換（認領者專用）。claimId 有值時驗證擁有權：租約已被別人接手時
 * UPDATE 影響 0 列，回傳 false，呼叫方必須停手（不要發送、不要再寫）。
 * claimId 省略時不驗證（測試／手動恢復用；生產路徑一律帶 claim）。
 * 終結或退回 pending 時一併清掉 claim（claim_id／租約），stage 一併更新。
 * 回傳是否成功寫入。
 */
export const markInbox = async (
  db: SqlExecutor,
  id: string,
  status: 'done' | 'failed' | 'ignored' | 'pending',
  resultNote: string | null,
  nowMs: number,
  bumpAttempts = false,
  claimId?: string | null,
  stage?: string | null,
): Promise<boolean> => {
  const sets: string[] = ['status = ?', 'result_note = ?', 'updated_at = ?', 'claim_id = NULL', 'claim_expires_at = NULL'];
  const params: unknown[] = [status, resultNote, nowMs];
  if (bumpAttempts) sets.push('reply_attempts = reply_attempts + 1');
  if (stage) { sets.push('stage = ?'); params.push(stage); }
  let sql = `UPDATE line_inbox SET ${sets.join(', ')} WHERE id = ?`;
  params.push(id);
  if (claimId) { sql += ' AND claim_id = ?'; params.push(claimId); }
  const result = await db.prepare(sql).bind(...params).run();
  return (result.meta?.changes ?? 0) > 0;
};

/**
 * 生成持久化：模型回覆先寫庫（stage='generated'）再發送。
 * claimId 驗證擁有權（認領者死掉、租約被接手時寫不進去，回傳 false，呼叫方不得發送）。
 * claimId 省略時不驗證（測試用）。
 */
export const setGeneratedReply = async (
  db: SqlExecutor,
  id: string,
  claimId: string | null | undefined,
  replyText: string,
  nowMs: number,
): Promise<boolean> => {
  let sql = `UPDATE line_inbox SET generated_reply = ?, stage = 'generated', updated_at = ? WHERE id = ?`;
  const params: unknown[] = [replyText, nowMs, id];
  if (claimId) { sql += ' AND claim_id = ?'; params.push(claimId); }
  const result = await db.prepare(sql).bind(...params).run();
  return (result.meta?.changes ?? 0) > 0;
};

/** 只改細粒度階段（sending／sent 等），認領擁有權驗證同上。回傳是否成功寫入。 */
export const setStage = async (
  db: SqlExecutor,
  id: string,
  claimId: string | null | undefined,
  stage: string,
  nowMs: number,
): Promise<boolean> => {
  let sql = `UPDATE line_inbox SET stage = ?, updated_at = ? WHERE id = ?`;
  const params: unknown[] = [stage, nowMs, id];
  if (claimId) { sql += ' AND claim_id = ?'; params.push(claimId); }
  const result = await db.prepare(sql).bind(...params).run();
  return (result.meta?.changes ?? 0) > 0;
};

// ─── 連續訊息統一回覆（2026-12-15） ───

/**
 * 列出同一使用者、指定時間窗口內、尚未處理的訊息列（合併同批的候選）：
 * status='pending'、event_type='message'、reply_attempts 未滿全域上限、
 * event_timestamp_ms 在 [anchorTs - windowMs, anchorTs + windowMs] 內，
 * 按 event_timestamp_ms 排序。窗口外的待辦不是同一批，不掃進來。
 */
export const listPendingBurstCandidates = async (
  db: SqlExecutor,
  userId: string,
  anchorTs: number,
  windowMs: number,
  limit = 10,
): Promise<InboxRow[]> => {
  const { results } = await db.prepare(
    `SELECT * FROM line_inbox
     WHERE user_id = ? AND status = 'pending' AND event_type = 'message'
       AND reply_attempts < ?
       AND event_timestamp_ms >= ? AND event_timestamp_ms <= ?
     ORDER BY event_timestamp_ms ASC LIMIT ?`,
  ).bind(userId, MAX_TOTAL_ATTEMPTS, anchorTs - windowMs, anchorTs + windowMs, limit).all<InboxRow>();
  return results;
};

/** 設定同批編號：認領者專用（claimId 驗證擁有權，租約被接手時寫不進去）。 */
export const setBurstId = async (
  db: SqlExecutor,
  id: string,
  claimId: string | null | undefined,
  burstId: string,
  nowMs: number,
): Promise<boolean> => {
  let sql = `UPDATE line_inbox SET burst_id = ?, updated_at = ? WHERE id = ?`;
  const params: unknown[] = [burstId, nowMs, id];
  if (claimId) { sql += ' AND claim_id = ?'; params.push(claimId); }
  const result = await db.prepare(sql).bind(...params).run();
  return (result.meta?.changes ?? 0) > 0;
};

/**
 * 列出同一對話（target_id：私訊是 user_id，群組是 groupId）、指定時間下限之後、
 * 尚未處理的訊息列（合併同批的候選）：status='pending'、event_type='message'、
 * reply_attempts 未滿全域上限、event_timestamp_ms >= anchorTs - windowMs，
 * 按 event_timestamp_ms 排序。
 * 注意：只有下限、沒有上限——同批的判定是「相鄰兩則的間隔」（見 index.ts
 * selectBurstChain），不是「離第一則多遠」；上限由呼叫方按間隔切斷。
 * 舊的 listPendingBurstCandidates（±window）保留給需要對稱窗口的呼叫方。
 */
export const listPendingBurstChainCandidates = async (
  db: SqlExecutor,
  targetId: string,
  anchorTs: number,
  windowMs: number,
  limit = 10,
): Promise<InboxRow[]> => {
  const { results } = await db.prepare(
    `SELECT * FROM line_inbox
     WHERE ${rowTarget} = ? AND status = 'pending' AND event_type = 'message'
       AND reply_attempts < ?
       AND event_timestamp_ms >= ?
     ORDER BY event_timestamp_ms ASC LIMIT ?`,
  ).bind(targetId, MAX_TOTAL_ATTEMPTS, anchorTs - windowMs, limit).all<InboxRow>();
  return results;
};

/**
 * 同一群組／對話最近有沒有一則「已經在處理或處理完」的訊息（擁有者續聊判定用）：
 * target_id 相同、event_timestamp_ms 在 [ts - windowMs, ts + windowMs] 內、
 * status 為 pending／processing／done。failed／ignored 不算（那代表沒回成、
 * 或本來就不該回，不能當成「正在跟他聊」的依據）。
 * 用途：群組裡擁有者沒點名、但 30 秒內才剛叫過他——那則是同一輪對話的續聊，
 * 不是無關閒聊，值得併進來回一次。
 */
export const hasRecentGroupActivity = async (
  db: SqlExecutor,
  targetId: string,
  ts: number,
  windowMs: number,
): Promise<boolean> => {
  const row = await db.prepare(
    `SELECT id FROM line_inbox
     WHERE ${rowTarget} = ? AND status IN ('pending', 'processing', 'done')
       AND event_timestamp_ms >= ? AND event_timestamp_ms <= ?
     LIMIT 1`,
  ).bind(targetId, ts - windowMs, ts + windowMs).first<{ id: string }>();
  return !!row;
};

/** 寫入傳訊者顯示名稱（群組 speaker 標示用；抓到名字後 best-effort 回填，失敗不擋回覆）。 */
export const setSenderName = async (
  db: SqlExecutor,
  id: string,
  senderName: string,
  nowMs: number,
): Promise<boolean> => {
  const result = await db.prepare(
    `UPDATE line_inbox SET sender_name = ?, updated_at = ? WHERE id = ?`,
  ).bind(senderName, nowMs, id).run();
  return (result.meta?.changes ?? 0) > 0;
};

/** 列出同一批的所有列（按 event_timestamp_ms 排序），供恢復／統一回覆用。 */
export const listBurstRows = async (db: SqlExecutor, burstId: string): Promise<InboxRow[]> => {
  const { results } = await db.prepare(
    `SELECT * FROM line_inbox WHERE burst_id = ? ORDER BY event_timestamp_ms ASC`,
  ).bind(burstId).all<InboxRow>();
  return results;
};

/**
 * cron 回收（只回收、不生成）：
 * - pending 但嘗試已耗盡（reply_attempts ≥ 全域上限）：改 failed，不再重試。
 * - processing 且租約已到期（claim_expires_at 為空時退回 updated_at 判斷，照顧遷移前的舊列）：
 *   嘗試滿上限改 failed，其餘撈回 pending（嘗試＋1、清掉舊 claim、stage 回 pending），
 *   等 cron 重新入隊給 queue consumer 處理。
 * 回傳 failed／requeued 筆數與被撈回 pending 的 id（供 cron 重新入隊）。
 */
export const reclaimStaleProcessing = async (db: SqlExecutor, nowMs: number): Promise<{ failed: number; requeued: number; ids: string[] }> => {
  const cutoff = nowMs - CLAIM_LEASE_MS;
  const exhaustedPending = await db.prepare(
    `UPDATE line_inbox SET status = 'failed', result_note = '重試已達全域上限，不再重試', stage = 'failed', updated_at = ?
     WHERE status = 'pending' AND reply_attempts >= ?`,
  ).bind(nowMs, MAX_TOTAL_ATTEMPTS).run();
  const failedStale = await db.prepare(
    `UPDATE line_inbox SET status = 'failed', result_note = '處理逾時（認領租約到期），重試已達全域上限', stage = 'failed', claim_id = NULL, claim_expires_at = NULL, updated_at = ?
     WHERE status = 'processing' AND reply_attempts >= ?
       AND (claim_expires_at IS NULL OR claim_expires_at < ?)`,
  ).bind(nowMs, MAX_TOTAL_ATTEMPTS, cutoff).run();
  const stale = await db.prepare(
    `SELECT id FROM line_inbox
     WHERE status = 'processing' AND reply_attempts < ?
       AND ((claim_expires_at IS NOT NULL AND claim_expires_at < ?)
         OR (claim_expires_at IS NULL AND updated_at < ?))`,
  ).bind(MAX_TOTAL_ATTEMPTS, cutoff, cutoff).all<{ id: string }>();
  const ids = stale.results.map(r => r.id);
  let requeued = 0;
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(', ');
    // 回 pending 時清掉舊 claim，但「保留已生成的回覆」：stage 已是 generated／
    // sending／sent 的列，下一個認領者直接發已生成的回覆，不重叫模型；
    // 還沒生成（stage='processing'）的才把 stage 重設為 pending。
    const result = await db.prepare(
      `UPDATE line_inbox SET status = 'pending',
       stage = CASE WHEN stage IN ('generated', 'sending', 'sent') THEN stage ELSE 'pending' END,
       result_note = '認領租約到期，回收待重試',
       reply_attempts = reply_attempts + 1, claim_id = NULL, claim_expires_at = NULL, updated_at = ?
       WHERE id IN (${placeholders})`,
    ).bind(nowMs, ...ids).run();
    requeued = result.meta?.changes ?? 0;
  }
  return {
    failed: (exhaustedPending.meta?.changes ?? 0) + (failedStale.meta?.changes ?? 0),
    requeued,
    ids: ids.slice(0, requeued),
  };
};

// A memory's day is the owner's local day. Without a valid zone, use the earliest-ahead
// zone so the cutover day is never placed too early.
const localDay = (ms: number, timeZone?: string): string => {
  const format = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  try { return format(timeZone || 'Pacific/Kiritimati'); } catch { return format('Pacific/Kiritimati'); }
};
const memoryDay = (date: string): string | null => {
  const parts = date.replace(/[/年月]/g, '-').replace('日', '').trim().split('-');
  if (parts.length < 3 || !/^\d{4}$/.test(parts[0])) return null;
  return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
};

/** Only memory whose own date is after the cutover day (or month, for monthly summaries). */
export function provenOwnerDmMemory(char: LineSnapshot['char'], cutoverMs: number, timeZone?: string): LineSnapshot['ownerDmMemory'] {
  const day = localDay(cutoverMs, timeZone);
  const month = day.slice(0, 7);
  const memories = (char.memories || []).filter(m => m.mood !== 'palace' && typeof m.date === 'string'
    && typeof m.summary === 'string' && (memoryDay(m.date) ?? '') > day);
  const refined = Object.entries(char.refinedMemories || {}).filter(([key, summary]) =>
    /^\d{4}-\d{2}$/.test(key) && key > month && typeof summary === 'string');
  const months = new Set(memories.map(m => memoryDay(m.date)!.slice(0, 7)));
  return {
    memories,
    refinedMemories: Object.fromEntries(refined),
    activeMemoryMonths: (char.activeMemoryMonths || []).filter(m => months.has(m)),
  };
}

const OWNER_DM_PALACE_LIMIT = 8;
const palaceDay = (ms: number, timeZone?: string): string => {
  const format = (zone: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(ms).reduce((out, part) => ({ ...out, [part.type]: part.value }), {} as Record<string, string>);
  let parts: Record<string, string>;
  try { parts = format(timeZone || 'UTC'); } catch { parts = format('UTC'); }
  return `${parts.year}年${parts.month}月${parts.day}日`;
};

/** The App's palace nodes whose creation time is after the cutover, as read-only palace text. */
export function provenOwnerDmPalace(nodes: unknown, cutoverMs: number, timeZone?: string): string | undefined {
  if (!Array.isArray(nodes)) return undefined;
  const proven = nodes.filter((node): node is { content: string; createdAt: number; importance: number } =>
    !!node && typeof node === 'object' && typeof node.content === 'string' && node.content.trim() !== ''
    && Number.isFinite(node.createdAt) && node.createdAt > cutoverMs && Number.isFinite(node.importance))
    .sort((a, b) => b.importance - a.importance || b.createdAt - a.createdAt)
    .slice(0, OWNER_DM_PALACE_LIMIT);
  if (!proven.length) return undefined;
  return `### 记忆宫殿 (Memory Palace)\n以下是你记得的几件重要的事，它们可能影响你此刻的感受和反应：\n\n`
    + proven.map(node => `- [${palaceDay(node.createdAt, timeZone)}] ${node.content.trim().slice(0, 500)}`).join('\n') + '\n';
}

export const getSnapshot = async (
  db: SqlExecutor, characterId: string, excludeLegacy = false, cutoverMs?: number | null,
): Promise<LineSnapshot | null> => {
  const row = await db.prepare(
    `SELECT snapshot_json FROM line_context_snapshots WHERE character_id = ?`,
  ).bind(characterId).first<{ snapshot_json: string }>();
  if (!row) return null;
  try {
    // Neither is read as uploaded: both are re-derived against the cutover for the owner's 1:1 only.
    // T-59：舊版存進 D1 的 locationContext 也不讀出來，位置不從快照進任何提示詞。
    const { ownerDmMemory: _uploaded, ownerDmPalace, locationContext: _location, ...snapshot } =
      JSON.parse(row.snapshot_json) as LineSnapshot & { locationContext?: unknown };
    if (!excludeLegacy) return snapshot;
    // Archived mirrors had no reliable audience tags. Don't propagate derived
    // impressions or summaries from an already-stored snapshot after cutover.
    const {
      memories, refinedMemories, activeMemoryMonths, impression, selfInsights,
      buffInjection, memoryPalaceInjection, roomPlatesInjection, ...char
    } = snapshot.char;
    const {
      recallSummary, memoryPalaceInjection: _oldPalace, innerState,
      scheduleText, ...rest
    } = snapshot;
    // Date-proven memory survives for the owner's own 1:1 prompt; everything else stays out.
    const palace = typeof cutoverMs === 'number' ? provenOwnerDmPalace(ownerDmPalace, cutoverMs, snapshot.deviceTimeZone) : undefined;
    const ownerDmMemory = typeof cutoverMs === 'number'
      ? { ...provenOwnerDmMemory(snapshot.char, cutoverMs, snapshot.deviceTimeZone), ...(palace ? { memoryPalaceInjection: palace } : {}) }
      : undefined;
    return { ...rest, char, recentMessages: [], ...(ownerDmMemory ? { ownerDmMemory } : {}) };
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
    `INSERT INTO line_sync_outbox (character_id, role, content, source, line_event_id, line_user_id, audience, verified_kind, memory_scope, memory_text, memory_replay_source, native_actions, created_at, synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  ).bind(row.character_id, row.role, row.content, row.source, row.line_event_id, row.line_user_id, row.audience ?? null,
    row.verified_kind ?? null, row.memory_scope ?? null, row.memory_text ?? null, row.memory_replay_source ?? null,
    row.native_actions ?? null, row.created_at).run();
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
  // 「最近錯誤」只認 provider 寫入之後的失敗：成功換過 provider（App 重新同步）
  // 後，寫入前的舊失敗不再顯示（Kess 2026-12-16：重新同步成功後設定頁仍掛著
  // 14:22 的 line_provider_not_configured）。失敗計數是歷史記錄，不動。
  // 沒寫過 provider、或舊列 updated_at 為 0（遷移前寫入）時不過濾，維持舊行為。
  let providerWrittenAt: number | null = null;
  if (characterId) {
    try {
      const row = await db.prepare(
        'SELECT updated_at FROM line_provider_sealed_v1 WHERE character_id = ?',
      ).bind(characterId).first<{ updated_at: number }>();
      if (row && row.updated_at > 0) providerWrittenAt = row.updated_at;
    } catch { /* 表還不存在（從未寫過 provider）→ 不過濾 */ }
  }
  const lastFailed = providerWrittenAt != null
    ? await db.prepare(
        `SELECT result_note FROM line_inbox WHERE status = 'failed' AND updated_at > ? ORDER BY updated_at DESC LIMIT 1`,
      ).bind(providerWrittenAt).first<{ result_note: string | null }>()
    : await db.prepare(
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
