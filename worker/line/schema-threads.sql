-- 糯米 Threads（第一階段：路線 A 只讀 → 發文）D1 表結構。
-- 與 worker/line/src/threads.ts 的 THREADS_SCHEMA_SQL 是同一份定義：
-- Worker 啟動時自動建（加性、不破壞老資料）；這份檔案是給手動建庫／對照用的副本。
-- 改了一邊就要改另一邊。
--
-- line_threads_state：kv 狀態（token、效期、水位、最近錯誤、OAuth state）。
--   注意：刷新後的新 token 寫在這裡，Worker Secret 裡的只當初始值。
--   key 清單：
--     threads_token_her / threads_token_him       刷新後的 long-lived token
--     threads_token_expires_at_her / _him         效期（毫秒時間戳）
--     threads_token_status_her / _him             valid / invalid
--     her_user_id / her_username / his_user_id    /me 快取（省一次呼叫）
--     last_pull_at / last_pull_error              上次拉取時間／錯誤
--     last_seen_post_at_her                       她最新貼文的時間戳
--     last_publish_at                             上次發文時間
--     oauth_state_<uuid>                          OAuth state（10 分鐘有效，用完即刪）
-- threads_posts：拉取到的她的貼文＋他發的文（瀏覽器經 /threads-sync 拉回，
--   寫進 IndexedDB 的 threads_posts 表；與 social_posts 的哔哔本機模擬貼文分開）。
-- threads_outbox：發文任務（冪等鍵 taskId；容器建好但發布失敗時重試用同一容器）。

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
