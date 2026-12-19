-- 糯米（SullyOS）LINE 伺服器端生成 · D1 schema
-- 預設無需手動執行：全新的空資料庫會自動建表；已有資料表時 Worker 不改結構（見 wrangler.toml 的 LINE_SCHEMA_CHANGES）。
-- 想提前建表／排查時可手動：
--   wrangler d1 create sullyos-line
--   wrangler d1 execute sullyos-line --file schema.sql
--
-- 八張表：LINE 五張（計畫 §1.4）＋ Threads 三張（line_threads_state、threads_posts、threads_outbox；
-- 與 worker/line/src/threads.ts 的 THREADS_SCHEMA_SQL 是同一份定義，改了一邊就要改另一邊）。

-- 訊息佇列。id 用 webhookEventId 作主鍵（缺失時用時間戳＋replyToken 合成，
-- 與小手機相同規則）；LINE 重發同一事件時 INSERT OR IGNORE 去重。
CREATE TABLE IF NOT EXISTS line_inbox (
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
  claim_id TEXT,
  claim_expires_at INTEGER,
  generated_reply TEXT,
  stage TEXT NOT NULL DEFAULT 'pending',
  push_retry_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- pending 掃描用 partial index（供重試 cron 撈取）。
CREATE INDEX IF NOT EXISTS idx_line_inbox_pending ON line_inbox(status, event_timestamp_ms) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_line_inbox_processing ON line_inbox(status, claim_expires_at) WHERE status = 'processing';
CREATE INDEX IF NOT EXISTS idx_line_inbox_user ON line_inbox(user_id, event_timestamp_ms);

-- Bot 設定單列。擁有者鎖定：第一位傳訊者自動鎖定——用條件寫入
-- UPDATE ... WHERE owner_user_id IS NULL，先搶先贏；
-- 環境變數 LINE_OWNER_USER_ID（若設定）優先於資料庫鎖定值。
CREATE TABLE IF NOT EXISTS line_bot_config (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT,
  whitelist TEXT NOT NULL DEFAULT '[]',
  character_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- Worker 生成用的快照。瀏覽器每次開啟 App、以及角色卡／世界書／對話有變動時上傳。
CREATE TABLE IF NOT EXISTS line_context_snapshots (
  character_id TEXT PRIMARY KEY,
  snapshot_json TEXT NOT NULL,
  snapshot_version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 發送冪等記錄：Reply 的 replyToken 只能用一次、Push 只發一次，
-- 重試前先查這張表，已發過就不重發。
CREATE TABLE IF NOT EXISTS line_sent_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inbox_id TEXT NOT NULL,
  send_kind TEXT NOT NULL,
  line_message_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_line_sent_log_inbox ON line_sent_log(inbox_id, send_kind);

-- 待同步回 App 的對話（她的 LINE 訊息＋他的回覆，source='line'）。
-- 瀏覽器開 App 時經 /line-sync 拉回，寫進與夏以晝的同一條私聊。
CREATE TABLE IF NOT EXISTS line_sync_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'line',
  line_event_id TEXT,
  line_user_id TEXT,
  created_at INTEGER NOT NULL,
  synced INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_line_outbox_sync ON line_sync_outbox(character_id, synced, created_at);

-- ── Threads（第一階段：路線 A 只讀 → 發文）──
CREATE TABLE IF NOT EXISTS line_threads_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS threads_posts (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  username TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  media_type TEXT,
  media_url TEXT,
  media_urls TEXT,
  permalink TEXT NOT NULL DEFAULT '',
  posted_at INTEGER NOT NULL,
  replied INTEGER NOT NULL DEFAULT 0,
  reply_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_threads_posts_posted_at ON threads_posts (posted_at DESC);

CREATE TABLE IF NOT EXISTS threads_outbox (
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
);
CREATE INDEX IF NOT EXISTS idx_threads_outbox_created ON threads_outbox (created_at DESC);
