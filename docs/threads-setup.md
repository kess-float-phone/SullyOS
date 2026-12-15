# Threads 接入開通指南（糯米，第一階段）

> 範圍：路線 A（她的 token 讀她自己的貼文）＋發文（他的帳號 `caleb613_xyz`）。
> 路線 B（`profile_posts`＋App Review）本階段不做，只留設計——見文末。
> LINE Bot 另見 `docs/line-bot-setup.md`（LINE 組）；兩個功能共用同一台
> `sullyos-line` Worker、同一顆 D1（`sullyos-line`）。

## 先決條件

- `sullyos-line` Worker 已部署，D1 `sullyos-line` 已建（表由 Worker 自動建，
  也可以手動跑 `worker/line/schema-threads.sql`）。
- Cloudflare 帳號用 `xyz613@muse.ai`（與糯嘰嘰 relay 同一帳號）；
  `m***06@g***.com` 是不同帳號，絕對不要用。
- 她的 Threads 帳號是公開的、追蹤者 100 以上（已確認，2026-12-15）。

## 1. 建 Meta App

1. 進 [Meta Developers](https://developers.facebook.com/) 建 App，選 Threads 用途，
   加 Threads 產品。
2. 申請權限：`threads_basic`（必填）、`threads_content_publish`（發文）、
   `threads_manage_replies`（回覆）、`threads_read_replies`（讀回覆）。
   `threads_profile_discovery` 是路線 B 用的，本階段先不申請（見文末）。
3. 把兩個帳號都加為 App 的測試人員／成員：她的帳號（讀）、他的帳號
   `caleb613_xyz`（發）。開發階段這樣不用過 App Review 就能用路線 A。
4. 記下 App ID 與 App Secret。

## 2. 設 Worker Secret（絕不寫進程式碼、絕不貼進聊天室）

```bash
wrangler secret put THREADS_APP_ID
wrangler secret put THREADS_APP_SECRET
# 下面兩個是初始值：走完 OAuth 後，刷新後的新 token 寫進 D1，
# Worker 每次先讀 D1、沒有才回落這裡。也可以先不設，等 OAuth 走完。
wrangler secret put THREADS_USER_TOKEN_HER
wrangler secret put THREADS_USER_TOKEN_HIM
```

`LINE_WORKER_TOKEN`（前端口令，與 LINE 共用）也要設好，否則設定頁連不上 Worker。

## 3. 雙帳號 OAuth（兩個帳號各走一次）

1. 在糯米設定頁打開 Threads 設定（掛載位置見 `apps/Settings.tsx`，合併時接線）。
2. 按「授權」：先她的帳號（只讀），再他的帳號（發文）。
   - 設定頁向 Worker 要授權 URL（App ID 在 Worker 端組，不進前端），
     開新分頁到 `https://www.threads.com/oauth/authorize`。
   - 授權後 Threads 跳回 Worker 的 `/threads-oauth-callback`，Worker 用 code
     換 short-lived token（1 小時）→ 再換 long-lived token（60 天），寫進 D1。
   - 授權連結 10 分鐘內有效（state），過期請重新點授權。
3. 授權完按「重新整理」，確認兩邊都顯示「已授權」。
4. 按「立即同步」：她最新貼文應該出現在本機（設定頁顯示已存則數）。

授權許可 90 天：公開帳號刷新 token 時一併再延 90 天；私人帳號刷新不能延，
90 天到期要重新授權。`caleb613_xyz` 是公開還是私人仍待確認——若是私人，
之後每 90 天要手動重新授權一次。

## 4. token 刷新（自動，不用管）

- Long-lived token 60 天；Worker 的 cron 每天檢查一次，效期剩不到 7 天就刷新，
  新 token 寫進 D1（Worker Secret 不能由 Worker 自己改寫）。
- 刷新失敗（例如她撤銷授權）會記狀態，設定頁顯示「已失效，請重新授權」，
  不會靜默失效、讓發文無聲無息失敗。
- 手動檢查：設定頁沒有單獨按鈕；Worker 有 `POST /threads-refresh-tokens`
 （帶 `LINE_WORKER_TOKEN`），排障時用。

## 5. 發文

- 第一階段手動觸發為主，不自動發文。設定頁「發文」區輸入文字、按發佈。
- 單則純文字 ≤500 字元：一步完成（`auto_publish_text=true`）。
- 超過 500 字元：Worker 自動拆成串文，後一則回覆前一則已發布 id。
  已發布的貼文無法 rollback，失敗就停在當則，不重發整串。
- 回覆她的貼文：發文時帶 `replyToId`；同一則貼文只回一次（D1 記帳，
  重複回會被拒絕）。
- 每日軟上限 20 則（官方 250／24h，回覆 1,000／24h），遠低於上限。
- 發佈後貼文 id、permalink 寫回 D1，瀏覽器同步時一起拉回 App。

## 6. 拉取

- 每 30 分鐘拉一次她的最新貼文（路線 A），寫進 D1 的 `threads_posts`，
  瀏覽器開 App 時經 `/threads-sync` 拉回本機 IndexedDB（同名表）。
- 第一階段只記錄、不自動回覆：要不要回、回什麼，由她在 App 內看到後決定，
  或由她主動問他。自動回覆是第二階段。
- 緊急停用：`line_bot_config.enabled=0` 時拉取／發文／刷新全部停
  （開關在 LINE 設定頁，與 LINE 共用）。

## 7. 顯示層兩個選項（未定，只記錄取捨）

本階段只做拉取＋儲存進 IndexedDB，**不改顯示 UI、不混進哔哔的本機模擬貼文**。
顯示二選一，留給之後決定：

- (a) 好友圈（哔哔）標「來自 Threads」：優點是她本來就在看的地方；
  缺點是哔哔是本機模擬內容，混進真貼文會讓「模擬／真實」的邊界變模糊，
  且哔哔有保留清理（`utils/sparkRetention.ts`），真貼文可能被誤清。
- (b) 獨立的「她的 Threads」清單：優點是來源乾淨、真假不混、清理規則可分開；
  缺點是多一個入口。
- 建議 (b)：真實社群內容與本機模擬內容分開，是計畫 §2.6 的原意。

## 8. 路線 B（profile_posts＋App Review）：本階段不做

- 用他的 token 經 `profile_posts` 讀她的貼文，需要 `threads_basic`＋
  `threads_profile_discovery`（進階權限，需 App Review）。
- 未通過前只能查 @meta／@threads／@instagram／@facebook 四個官方帳號，
  查她的帳號會失敗。程式裡的佔位 `fetchProfilePosts()` 一律回
  `app_review_required`，不發請求。
- 她的帳號已確認公開＋追蹤者 100 以上，三個條件只剩 App Review。
  審查通常 2–3 天、不到一週，沒有 SLA；送審前 30 天內每個申請的權限
  至少要有一次成功的 API 呼叫。App Review 由誰送、送什麼資料（應用程式說明、
  錄影、隱私政策），是她要決定的事（計畫 §6 第 5 項）。
- App Review 通過後，再把佔位換成真正的呼叫（見
  `worker/line/src/threads.ts` 的 `fetchProfilePosts()` 註解）。

## 9. 測試（T1–T7，對照計畫 §5.2）

| # | 測試 | 怎麼驗 | 通過標準 |
|---|---|---|---|
| T1 | OAuth 流程 | 兩個帳號各走一次授權 → 換 long-lived token | 兩個 token 都拿到，寫進 D1；`/me` 讀到正確的帳號 |
| T2 | 拉取她貼文 | 她發一則新貼文，等一個 cron 週期（30 分鐘）或按「立即同步」 | D1 出現該貼文；本機 `threads_posts` 有該貼文 |
| T3 | 發文寫回 | 用他的帳號發一則測試貼文（文字） | Threads 上看得到；D1 與本機留有貼文 id 與 permalink；刪掉測試貼文 |
| T4 | 回覆她的貼文 | 他回覆她的一則貼文（`reply_to_id`） | Threads 上顯示為他的帳號回覆；D1 記一筆，不會重複回第二次 |
| T5 | token 刷新 | 把 D1 裡的 token 效期改成 6 天（或等自然到期前），跑一次刷新 | 拿到新 token，舊 token 失效後新 token 能用；設定頁狀態正常 |
| T6 | App Review 前的狀態 | 未通過 App Review 時，用他的 token 調 `profile_posts` 查她的帳號 | 預期失敗（只能查官方帳號）；路線 A 仍能拉到她的貼文 |
| T7 | 500 字元上限 | 發一則超過 500 字元的文案 | Worker 先拆成串文再發，不直接送 API 讓它報錯 |

不用她手機／Meta App 就能驗的，已經在 `worker/line/threads.test.ts`
用 mocked fetch 驗過（19 項全過）：OAuth 換 token、刷新節流與失敗記帳、
拉取去重、發文一步／串文／回覆去重／taskId 冪等、路由與授權、cron 節流、
路線 B 佔位不發請求。T1–T7 全部要 Meta App＋token＋她手機才能驗，
見上表。

## 檔案一覽

| 檔案 | 內容 |
|---|---|
| `worker/line/src/threads.ts` | Threads API 客戶端＋路由（`handleThreadsRequest`／`runThreadsCron`） |
| `worker/line/schema-threads.sql` | D1 表結構（與 threads.ts 內的 `THREADS_SCHEMA_SQL` 同一份定義） |
| `worker/line/threads.test.ts` | vitest（mocked fetch＋記憶體假 D1），19 項 |
| `worker/line/threads-cron.md` | cron 節流、掛載接線、build manifest 補法、顯示層取捨 |
| `components/settings/ThreadsSettings.tsx` | 設定頁元件（獨立，不改 `apps/Settings.tsx`） |
| `utils/threadsSync.ts` | 瀏覽器把 D1 的貼文拉回 IndexedDB |
| `utils/db.ts`（v80）／`types.ts`／`context/OSContext.tsx`／`utils/storageStats.ts`／`utils/legacyIndependentUserImport.ts` | `threads_posts` 表＋備份接線 |

## 還缺的東西（上一層的工作，不在這組）

- Meta App（未建，需瀏覽器＋Meta Developers console）
- `THREADS_APP_ID`／`THREADS_APP_SECRET`／兩個 user token（走完 OAuth 後才有）
- App Review（`threads_profile_discovery`，路線 B）
- `caleb613_xyz` 公開／私人未確認（影響 90 天授權許可性能否靠刷新延長）
- `worker/line/src/index.ts`（LINE 組）＋`worker/line/wrangler.toml`（LINE 組）＋
  `scripts/build-workers.mjs` manifest 補一行（合併時，見 `threads-cron.md`）
- Threads 設定頁掛進 `apps/Settings.tsx`（合併時由協調員決定位置與 props）
