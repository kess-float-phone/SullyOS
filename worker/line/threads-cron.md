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
| 拉取她的貼文（路線 A） | `last_pull_at` 未滿 30 分鐘就跳過 | 每 30 分鐘 |
| token 刷新檢查 | 效期剩不到 7 天才刷新；還久就跳過 | 每天檢查一次（每次 cron 都看一眼，便宜） |
| LINE 重試／回收 | LINE 組的邏輯 | 每 5 分鐘 |

## build manifest（合併時補，不要現在補）

`scripts/build-workers.mjs` 是顯式 manifest，`worker/line` 目前不在內，
`pnpm build` 不會打包 `worker/line/src/index.ts`（也就不會打包 threads.ts）。
等 LINE 組的 `index.ts` 落地後，合併時在 `WORKERS` 補一行：

```js
{ name: 'line', skipPublicOut: true },
```

**不要現在補**：manifest 要求 entry 存在，`index.ts` 還沒建時補了會讓
`pnpm build` 直接失敗（entry not found）。補完後 `pnpm build` 會產出
`worker/line/worker.bundle.js`（供貼進 Cloudflare 面板或對照 `wrangler deploy`）。

## 路由一覽（全部在 sullyos-line Worker 內）

| 路由 | 方法 | 認證 | 用途 |
|---|---|---|---|
| `/threads-status` | GET | LINE_WORKER_TOKEN | token 狀態、拉取水位、最近錯誤、路線 B 狀態 |
| `/threads-oauth-url?account=her\|him` | GET | LINE_WORKER_TOKEN | 授權 URL（state 存 D1，10 分鐘有效） |
| `/threads-oauth-callback?code=&state=` | GET | state（D1） | 換 long-lived token、寫 D1 |
| `/threads-pull` | POST | LINE_WORKER_TOKEN | 立刻拉一次她的貼文（路線 A） |
| `/threads-sync?since=&limit=` | GET | LINE_WORKER_TOKEN | 瀏覽器拉回 D1 的貼文（寫進 IndexedDB） |
| `/threads-publish` | POST | LINE_WORKER_TOKEN | 手動發文／回覆 `{text, replyToId?, taskId?}` |
| `/threads-refresh-tokens` | POST | LINE_WORKER_TOKEN | 立刻檢查並刷新 token |

## 路線 B（profile_posts＋App Review）：只留設計，不實作

- 端點：`GET /profile_posts?username={her-username}&fields=...`
- 權限：`threads_basic`＋`threads_profile_discovery`（進階權限，需 App Review）。
- 未通過前只能查 @meta／@threads／@instagram／@facebook，查她的帳號會失敗。
- 程式裡的佔位：`fetchProfilePosts()` 一律回 `app_review_required`，不發請求。
- 她的帳號已確認公開＋追蹤者 100 以上，三個條件只剩 App Review。
- App Review 通過後再把佔位換成真正的呼叫（見 `threads.ts` 註解）。

## 顯示層兩個選項（取捨，見 docs/threads-setup.md）

本階段只做拉取＋儲存進 IndexedDB（`threads_posts`），**不改顯示 UI、
不混進哔哔的本機模擬貼文**。顯示二選一，留給之後決定：

- (a) 好友圈（哔哔）標「來自 Threads」：優點是她本來就在看的地方；
  缺點是哔哔是本機模擬內容，混進真貼文會讓「模擬／真實」的邊界變模糊，
  且哔哔有保留清理（`utils/sparkRetention.ts`），真貼文可能被誤清。
- (b) 獨立的「她的 Threads」清單：優點是來源乾淨、真假不混、清理規則可分開；
  缺點是多一個入口。
- 建議 (b)：真實社群內容與本機模擬內容分開，是計畫 §2.6 的原意；
  (a) 的標籤做法只有在她堅持要在哔哔裡看時才考慮。

## 緊急停用

`line_bot_config.enabled=0` 時，拉取／發文／刷新全部停（`/threads-status` 會顯示
`enabled: false`）。設定頁一個開關，關掉就停。封號或異常時第一時間能停。
