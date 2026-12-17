# SullyOS Merge → Test → Push → Deploy

合併一輪 patch、跑測試、推上 master、部署前端＋Worker、驗收回報的完整流程。每次合併（整合輪、最終版、下一輪）都照這份做。

## 什麼時候用

- 有一組已審查通過的 patch 要合併進 master 並部署上線。
- 包含前端（Vercel）和／或 amsg Worker（Cloudflare）的改動。

## 前置

- 工作區：`~/workspace/app-integration-work`，分支 `integration/all-groups`，基底一律取當前 fork main 最新版。部署方式是整檔覆蓋，打包前先對 fork/main 做 diff，絕對不要拿本地 `~/workspace/sullyos/` 或舊快照整檔部署。
- 讀 `AGENTS.md`（專案 house rules）：pnpm（`pnpm vitest run`；pnpm 不在 PATH 時用 `node_modules/.bin/vitest`）；大功能才 bump 版號，bug 修復／文案不 bump。
- 只合併已通過深審的 patch。Patch 以純文字 diff 貼群組，不用 base64＋script。

## 步驟

### 1. 合併 patch
- 把每份 patch 套到基底上，記下每份的 SHA。
- 合併完立刻做 diff 檢查，確認沒有靜默覆蓋別人的改動（曾發生：後部署的整檔覆蓋吃掉先部署的鍵盤修復）。

### 2. 跑完整測試一次（只跑一次）
- 全套測試只在最後跑一次做驗收，不要重複跑（燒時間跟額度）。
- 命令：`node_modules/.bin/vitest run`（或 `pnpm vitest run`）。
- 失敗先對照乾淨基底（clean base）跑同樣的檔案：基底也失敗＝ pre-existing，不擋合併；只有新失敗才要修。
- 修好後只重跑受影響的單一測試檔確認，不要重跑全套。

### 3. Push 到 master
- 提交後用 `git push origin HEAD:master`。絕對不要 `git push origin master`。
- 記下 commit SHA，回群組報。

### 4. 部署前端（Vercel）
- Push 到 master 後 Vercel 自動部署。去 Vercel dashboard 確認該 commit 的 Production 部署是 Ready（不是 Building／Failed）。
- 生產網址：`https://sully-os-teal.vercel.app/`。

### 5. 部署 Worker（Cloudflare）
- `wrangler` 不在 PATH，用 `npx -y wrangler`。
- OAuth 登入在這台 VM 上行不通（localhost callback 到不了雲端瀏覽器）。用 API token：去 Cloudflare dashboard（帳號 `xyz613@muse.ai`，絕對不要用 `m***06@g***.com`，那是另一個帳號）開一個臨時 token（Edit Cloudflare Workers 範本），部署完立刻刪掉。
- `wrangler.toml`：`keep_vars = true`（不然部署會清空面板上的明文變數）。migration tag 必須跟線上已部署的一致（曾因本地 `v1` vs 線上 `amsg-instant-tick-v1` 不一致，部署報 code 10074）。
- 部署完驗證：看 wrangler 回傳的 Version ID，加上 Worker 的 `/config-check` 回 `ok:true`。**不要用 `AMSG_BUNDLE_VERSION`／workerVersion 標籤判斷**——那是程式裡寫死的舊日期，不是部署狀態。

### 6. 同步 canary（master 直合的改動）
- 這輪是直接合進 master、繞過 canary 的，合完順手把 master 同步到 canary：照 `docs/canary-channel.md`（master 改動同步到 canary）走完，直到 `deploy-canary.yml` 部署成功、`origin/canary..origin/master` 為空。

### 7. 回報
- 前端 Ready＋Worker Version ID＋`/config-check ok:true` 三項齊了，才跟 Kess 說可以測。只報實際跑出來的結果，不報口頭進度。
- 寫 state 檔：`~/workspace/goals/sullyos-self-deployment/hidden_files/final-merge-state.json`（stage／gate）。

## 地雷（都是踩過的）

- 基底用舊快照 → 整檔覆蓋吃掉別人的改動。
- `git push origin master` → 推錯分支。用 `HEAD:master`。
- 用 workerVersion 標籤判斷部署 → 它是舊日期，會誤判。用 Version ID＋`/config-check`。
- wrangler migration tag 跟線上不一致 → 部署失敗 code 10074。
- 部署完不刪臨時 API token → token 留在帳號上。
- 全套測試重複跑 → 燒時間跟額度。只跑一次。
- 文案／bug 修復 bump 版號 → 不用，只有大功能才 bump。
