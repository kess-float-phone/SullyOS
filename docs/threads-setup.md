# Threads 接入開通指南（糯米，第一階段）

> 範圍：路線 A（讀取帳號的 token 讀取自己的貼文）；公開發布另行明確啟用，預設關閉。
> 可選讀取一個指定的公開帳號，仍使用讀取帳號的授權，不讀首頁動態。
> LINE Bot 另見 `docs/line-bot-setup.md`（LINE 組）；兩個功能共用同一台
> `sullyos-line` Worker、同一顆 D1（`sullyos-line`）。

## 先決條件

- `sullyos-line` Worker 已部署，D1 `sullyos-line` 已建（表由 Worker 自動建，
  也可以手動跑 `worker/line/schema.sql`）。
## 1. 建 Meta App

1. 進 [Meta Developers](https://developers.facebook.com/) 建 App，選 Threads 用途，
   加 Threads 產品。
2. 申請權限：`threads_basic`（必填）、`threads_content_publish`（發文）、
   `threads_manage_replies`（回覆）、`threads_read_replies`（讀回覆）。
   讀取額外公開帳號時才需要 `threads_profile_discovery`（見第 8 節）。
3. 開發階段先把讀取帳號加為測試人員。只有另行啟用發布時才需要發布帳號。
4. 記下 App ID 與 App Secret。

## 2. 設 Worker Secret（絕不寫進程式碼、絕不貼進聊天室）

```bash
wrangler secret put THREADS_APP_ID
wrangler secret put THREADS_APP_SECRET
```

`LINE_WORKER_TOKEN`（前端口令，與 LINE 共用）也要設好，否則設定頁連不上 Worker。
Threads 使用者憑證透過 OAuth 寫入 D1。既有 Worker Secret 只為舊部署相容，斷線後不會回用舊 Secret。

## 3. 連線 Threads

1. 打開「嗶嗶 → 嗶嗶設定 → 連線 Threads」。如果連不上，先到「LINE 接入」填 Worker 地址和連線口令。
2. 先授權讀取帳號。發布預設關閉；只有明確開啟發布後，才可授權發布帳號。
   - 設定頁向 Worker 要授權 URL（Worker 組裝公開授權網址；App Secret 和 Threads Token 不會送到瀏覽器），
     開新分頁到 `https://www.threads.com/oauth/authorize`。
   - 授權後 Threads 跳回 Worker 的 `/threads-oauth-callback`，Worker 用 code
     換 short-lived token（1 小時）→ 再換 long-lived token（60 天），寫進 D1。
   - 授權連結 10 分鐘內有效（state），過期請重新點授權。
3. 授權完按「重新檢查」，確認顯示「已連線」。唯讀不需要發布帳號。
4. 按「立即同步」，到 Threads 分頁看自己的貼文。
5. 按「斷開連線」並確認可移除 Worker 的授權並停止讀取。要一併取消 Meta 授權，
   請在 Threads「設定 → 帳號 → 網站權限」移除該 App。已同步資料不會刪除。

授權許可 90 天：公開帳號刷新 token 時一併再延 90 天；私人帳號刷新不能延，
90 天到期要重新授權。若發布帳號是私人帳號，
之後每 90 天要手動重新授權一次。

## 4. token 刷新（自動，不用管）

- Long-lived token 60 天；Worker 的 cron 每天檢查一次，效期剩不到 7 天就刷新，
  新 token 寫進 D1（Worker Secret 不能由 Worker 自己改寫）。
- 刷新失敗（例如她撤銷授權）會記狀態，設定頁顯示「已失效，請重新授權」，
  不會靜默失效、讓發文無聲無息失敗。
- 手動檢查：設定頁沒有單獨按鈕；Worker 有 `POST /threads-refresh-tokens`
 （帶 `LINE_WORKER_TOKEN`），排障時用。

## 5. 發文

- 不設定 `THREADS_PUBLISH_ENABLED` 就是唯讀；只有 Worker 環境變數值為精確字串
  `true` 才能授權發布帳號及發文／回覆。關閉 LINE 不會關閉已明確開啟的 Threads 發布許可；
  如需停發，移除該環境變數或設為 `false`。
- 發布開啟且可確認發布帳號時，才可在設定頁確認手動發文。不做自動發文；作者名
  由目前有效發布 token 的 `/me` 取得。
- 單則純文字 ≤500 字元：一步完成（`auto_publish_text=true`）。
- 超過 500 字元：Worker 自動拆成串文，後一則回覆前一則已發布 id。
  已發布的貼文無法 rollback，失敗就停在當則，不重發整串。
- 回覆她的貼文：發文時帶 `replyToId`；同一則貼文只回一次（D1 記帳，
  重複回會被拒絕）。
- 每日軟上限 20 則（官方 250／24h，回覆 1,000／24h），遠低於上限。
- 發布結果保留在 D1；瀏覽分頁只顯示本人和另行選定的公開來源。

## 6. 同步

- 「自動同步新貼文」沿用 Worker 現有排程。關閉不影響手動「立即同步」或授權更新。
- 在設定勾選「在嗶嗶顯示 Threads 分頁」。隱藏分頁不會停止伺服器同步。
- 貼文保留在獨立的 `threads_posts`，不會混進模擬動態，也不會自動匯入記憶。
  舊發布帳號資料不在瀏覽範圍內；切換公開帳號或斷開後，原貼文留存但不再顯示。

## 7. 本機接話

點一篇貼文的「讓他回這篇」，才會呼叫一次既有角色 API。角色沿用嗶嗶權重；未設權重時優先使用連線綁定的角色。純媒體貼文只提供類型，
不傳圖片、影片或原文網址。回覆顯示在該篇的本機討論區，同一則回覆在角色私聊留一筆記錄，
不用開聊天室或手動送出，也不會發到 Threads。

## 8. 選讀他的公開貼文

設定一個公開帳號後，用自己的帳號授權讀取公開貼文。`/profile_posts` 由 Worker 呼叫，
需要 Meta 的 `threads_profile_discovery` 權限，正式使用通常需要進階存取。
[Meta Threads API 參考](https://developers.facebook.com/documentation/threads/reference/user) 說明來源限制。
無法讀取（例如權限不足、帳號私密或停權）不會影響自己的貼文，也不改用發布帳號或其他來源。

## 9. 驗收

- 無發布開關：用自己的帳號 OAuth，確認只出現讀取和同步操作。另一個帳號不必授權。
- 自己的貼文正常；指定公開帳號無權限時，仍能看自己的貼文並看到公開來源狀態。
- 點「讓他回這篇」後看到本機回覆、私聊只有一筆，Threads 官網沒有新增貼文或留言。
- 確認斷開後手動與排程都不再使用原授權；先前開啟的授權頁不能悄悄連回。
- 自架後正式驗收 OAuth 與公開來源權限需實際 Meta App；勿在正式環境使用測試寫入。

## 檔案一覽

| 檔案 | 內容 |
|---|---|
| `worker/line/src/threads.ts` | Threads API 客戶端＋路由（`handleThreadsRequest`／`runThreadsCron`） |
| `worker/line/schema.sql` | D1 表結構（八張表；Threads 三張與 threads.ts 內的 `THREADS_SCHEMA_SQL` 同一份定義） |
| `worker/line/threads.test.ts` | vitest（mocked fetch＋記憶體假 D1） |
| `worker/line/threads-cron.md` | cron 節流、掛載接線、build manifest 補法、顯示層取捨 |
| `components/settings/ThreadsSettings.tsx` | 設定頁元件與唯讀狀態；嗶嗶的獨立分頁只讀 `threads_posts` |
| `utils/threadsSync.ts` | 瀏覽器把 D1 的貼文拉回 IndexedDB |
| `utils/db.ts`（v80）／`types.ts`／`context/OSContext.tsx`／`utils/storageStats.ts`／`utils/legacyIndependentUserImport.ts` | `threads_posts` 表＋備份接線 |
