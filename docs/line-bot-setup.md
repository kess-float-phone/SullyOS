# LINE 接入設定指南（糯米／SullyOS）

在 LINE 上加「夏以晝」為好友就能聊天，關掉 App 也會回：訊息先到 Cloudflare Worker
`sullyos-line`，Worker 拿 App 上傳的快照（角色、世界書、記憶、對話 API 參數）去問橘子汽水，
再把回覆推回 LINE；對話也會寫回 App 裡跟他的私聊（`source: 'line'`），兩邊同一份記憶。

## 前置條件

- 一個 Cloudflare 帳號（免費方案即可）。
- LINE Developers 帳號（用自己的 LINE 帳號登入 https://developers.line.biz/ 即可）。
- 橘子汽水的 API Key（模型走 `[薄荷奶绿] gemini-3.1-pro-preview`，Worker 裡叫 `JUZI_API_KEY`）。
- 這個專案已部署在 Vercel（https://sully-os-teal.vercel.app/），App 裡已填好橘子汽水 API。

## 一、部署 Worker

程式碼在 `worker/line/`（`src/index.ts`、`wrangler.toml`、`schema.sql`、`deploy-prepare.sh`）。
跟主動消息 Worker 一樣是使用者自部署的後端，不掛在 AMSG 上。

```bash
cd worker/line
npx wrangler d1 create sullyos-line        # 記下回傳的 database_id，填進 wrangler.toml
npx wrangler deploy
```

第一次部署後，D1 的五張表（`line_inbox`、`line_bot_config`、`line_context_snapshots`、
`line_sent_log`、`line_sync_outbox`）由 Worker 啟動時自動建立（`CREATE TABLE IF NOT EXISTS`）。

## 二、設定 4 把 Secret（只放 Cloudflare Worker Secret）

在 Cloudflare 後台 → Workers → `sullyos-line` → Settings → Variables → Add Secret，
或用 `wrangler secret put <名字>`，一把一把加：

| Secret | 哪來的 |
|---|---|
| `LINE_CHANNEL_SECRET` | LINE Developers → 頻道 → Basic settings 最下面的 Channel Secret |
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE Developers → 頻道 → Messaging API → 最下面的 Channel access token（Issue 後複製） |
| `JUZI_API_KEY` | 橘子汽水的 API Key（跟 App 裡填的是同一把） |
| `LINE_WORKER_TOKEN` | 自己編一串亂碼（例如 `openssl rand -hex 16`），App 裡也要貼同一串 |

`LINE_OWNER_USER_ID` 可不填：第一個傳訊息的人會自動鎖定為擁有者。

**Channel Secret 和 Channel Access Token 絕對不要貼進 App**，App 裡只貼 `LINE_WORKER_TOKEN`。

## 三、在 LINE Developers 建頻道、設 Webhook

1. LINE Developers → Create → 建立一個 Messaging API 頻道，顯示名填「夏以晝」。
2. 頻道 → Messaging API → Webhook settings：
   - Webhook URL 填 `https://sullyos-line.<你的子域>.workers.dev/line-webhook`
     （子域在 Cloudflare 後台 → Workers → `sullyos-line` → Domains 看得到；
     也可以在 App 的「設定 → LINE 接入」裡按「複製 Webhook 地址」）。
   - 打開 Use webhook。
   - 按 Verify：LINE 會發一則空事件來驗證，Worker 回 200 就通過。
3. 把頻道的 QR Code／連結加為好友，就可以傳訊息了。

## 四、App 裡設定（設定 → LINE 接入）

1. Worker 地址：填 `https://sullyos-line.<你的子域>.workers.dev`（不要帶結尾斜線、不要帶 `/line-webhook`）。
2. `LINE_WORKER_TOKEN`：貼上跟 Worker Secret 同一串。
3. 綁定的角色：選夏以晝。
4. 按「上傳快照」：把他的設定、世界書、記憶和最近對話傳給 Worker。
   之後打開這個頁面會自動再上傳一次；改了角色或世界書也要回來按一次。
5. 按「立即同步對話」：把 LINE 上的對話拉回 App 私聊。

## 五、怎麼確認通了

- L1：在 LINE Developers 按 Verify 通過。
- L4：加好友後傳「在嗎」，他回覆，且 App 私聊裡出現同一則對話（`source: 'line'`）。
- L5：把 App 分頁整個關掉，再從 LINE 傳訊息，照樣回。
- 設定頁的「伺服器狀態」會顯示待處理則數和快照版本；有失敗會顯示最近錯誤。

## 停用／故障

- 緊急停用：App「設定 → LINE 接入」把總開關關掉（同時會通知 Worker）。
  停用後 Worker 收到訊息只回 200，不生成、不回覆；打開後待辦的訊息會繼續處理。
- 只有你能叫他：第一個傳訊息的人自動鎖定為擁有者，別人傳訊息不會回。
  換人鎖定要到 Cloudflare 後台 D1 的 `line_bot_config` 把 `owner_user_id` 清掉，
  或在設定頁（以後）按重置。
- 他不回、也沒報錯：先看設定頁的伺服器狀態（待處理則數、最近錯誤），
  再看 Cloudflare 後台 Workers → `sullyos-line` → Logs。
- 模型失敗（橘子汽水 500／額度用完）時他不會回罐頭訊息，訊息會留在待辦裡等重試，
  最多 3 次，之後標失敗等 cron 下次再看。

## 花費

每則 LINE 回覆約 🍊0.045（gemini-3.1-pro-preview，橘子汽水計價），
一天 50 則約 🍊2.25。Cloudflare Worker＋D1 免費額度夠用，
唯一要注意的是 Worker 每次呼叫 CPU 上限 10ms——提示詞組裝在 App 上傳快照時
多半已算好，Worker 只做最後拼裝；實測大份快照（17 本 × 50 條）約 5–20ms/次，
若日後超限再把組裝拆小或升級方案。
