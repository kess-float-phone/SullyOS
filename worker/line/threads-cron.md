# Threads cron 與掛載說明（第一階段）

## 掛進哪裡

Threads 不另開 Worker，掛在 `sullyos-line` Worker 旁邊（同一台、多一組路由），
與 LINE 共用同一顆 D1（`sullyos-line`）。不要掛 AMSG（整包、認證衝突、職責不同）。

`worker/line/src/index.ts`（LINE 組所有）接線：

```ts
import { handleThreadsRequest, runThreadsCron } from './threads';

// fetch 入口：非 Threads 路徑回 null，交給 LINE 的路由繼續處理
const threadsRes = await handleThreadsRequest(request, env);
if (threadsRes) return threadsRes;

// scheduled 入口：與 LINE 每 5 分鐘重試共用同一顆 [triggers]，程式內分流
await runThreadsCron(env);
```

`wrangler.toml`（LINE 組的 `worker/line/wrangler.toml`）的 `[triggers]` 沿用 LINE
的每 5 分鐘一跳，不用為 Threads 另加一顆 cron——`runThreadsCron()` 內部自己節流：

| 任務 | 節流方式 | 頻率 |
|---|---|---|
| 拉取 Threads 貼文 | 自動同步開啟時檢查 `last_pull_at` | 每 12 小時；可手動同步 |
| token 刷新檢查 | 效期剩不到 7 天才刷新 | 每次 cron 檢查 |
| LINE 重試／回收 | LINE 組的邏輯 | 沿用現有觸發器 |

| 路由 | 驗證 | 作用 |
|---|---|---|
| `GET /threads-status` | Worker 口令 | 連結狀態、同步開關、公開帳號狀態，不會回傳權杖 |
| `POST /threads-settings` | Worker 口令 | `{publicUsername?, autoSyncEnabled?}`；公開帳號限一個，填空可清除 |
| `GET /threads-oauth-url?account=her&public=1` | Worker 口令 | 同時申請讀自己及公開帳號的權限；不帶 `public=1` 只申請原讀取權限 |
| `GET /threads-oauth-url?account=him` | Worker 口令 | 發布預設關閉，只有開啟發布後才允許 |
| `GET /threads-oauth-callback?code=&state=` | 一次性 state | 10 分鐘內完成授權，權杖留在 Worker D1 |
| `POST /threads-disconnect` | Worker 口令 | `{account:'her'|'him'}`；只解除此部署連結、清除 D1 權杖並封鎖舊環境值及已發出的 OAuth state |
| `POST /threads-pull` | Worker 口令 | 手動讀自己的貼文，再嘗試讀選定的一個公開帳號 |
| `GET /threads-sync?since=&limit=` | Worker 口令 | 回傳目前連結範圍內的貼文及範圍名稱；保留舊資料但不顯示不同帳號 |
| `POST /threads-publish` | Worker 口令 | 手動發文／回覆，需要發布開關及發布帳號授權 |
| `POST /threads-refresh-tokens` | Worker 口令 | 立刻檢查權杖效期，不回傳權杖 |

`publicProfile.status` 可能為 `disabled`（未指定）、`not_connected`（未連結讀取帳號）、`pending`（等同步）、`ready`、`permission_required` 或 `unavailable`。公開貼文用讀取帳號權杖呼叫 Meta 的 `/profile_posts`，需額外的 `threads_profile_discovery`。實際可存取的公開帳號仍以 Meta 的 App 權限及帳號可見性為準，未獲准不影響讀自己的貼文。公開貼文不會送進自主回覆。

斷開連結不是撤銷 Meta 授權；若需要撤銷，請使用 Threads/Meta 帳號中的授權管理。本補丁不修改既有 D1 結構，也不清除歷史貼文。後續發布此版本時，使用既有 `pnpm run build:workers` 重新產生 `worker/line/worker.bundle.js`；這次驗證不部署。
