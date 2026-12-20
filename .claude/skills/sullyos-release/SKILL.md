---
name: sullyos-release
description: 在測試、建置、開 PR、檢查台灣繁體化、合併或部署 SullyOS 時，依專案的發布與驗證流程作業。
---

## 發布流程（SullyOS）

本節把上面的「代理開工流程」串成一次發布。紅線、分支與審查、指令與 Windows 注意事項照舊適用，本節不放寬任何一條；指令以「指令」一節與 `.github/workflows/` 為準，不另寫替代的輔助腳本。

### 維護規則

這些專案檔是發布流程的唯一依據：`AGENTS.md`、`CLAUDE.md`、`.claude/skills/sullyos-release/SKILL.md`。流程有變時，同一個 PR 內三份一起改，不能只改某個助理的私人技能。`AGENTS.md` 與 `CLAUDE.md` 逐位元相同；技能檔在 frontmatter 之後的內容與本節完全一致。`.claude/` 被 `.gitignore` 忽略，技能檔要用 `git add -f -- .claude/skills/sullyos-release/SKILL.md` 暫存。

### 1. 固定版本

- `git fetch origin` 後記下 `origin/master` 與候選版本的完整 SHA；候選改動要先提交才能固定。
- 兩個 SHA 各開一個乾淨工作樹（`git worktree add --detach <目錄> <SHA>`），各自 `pnpm install --frozen-lockfile`；`git status --porcelain` 必須是空的。
- `master` 或候選有新提交，就重新固定並重跑受影響的驗證。

### 2. 測試（兩邊用同樣的指令）

- 相關測試：兩邊跑同一份測試檔清單。先 `mkdir -p output/agent && rm -f output/agent/focused-results.json`，再 `pnpm exec vitest run <測試檔…> --reporter=default --reporter=json --outputFile=output/agent/focused-results.json > output/agent/focused-output.log 2>&1`。只存在於候選端的新測試檔只在候選端跑，必須全數通過。
- 全套：照「指令」一節在兩個工作樹各跑一次。
- 每次 Vitest 結束立刻記下結束碼（`echo $?`），保留完整紀錄與 JSON。
- 在候選工作樹比對：`node scripts/compare-vitest-baseline.mjs <master 工作樹>/output/agent/test-results.json output/agent/test-results.json --base-root <master 工作樹>`；相關測試的兩份報告同樣比對。全套另外照「指令」一節對 `.github/test-baseline.json` 比對（CI 用的是這份清單）。
- 腳本比對的是個別案例與 suite 失敗；unhandled error 要逐一對照兩邊紀錄。結束碼 `1` 是有新失敗，`2` 是報告不可用，兩者都不算通過；缺報告、中途中斷也不算。
- CI 會擋刪除測試檔，本機比對腳本不會；用 `git diff --name-only --diff-filter=D <master-SHA> <候選-SHA>` 自行確認。
- 檢查失敗時先查明原因。若證據清楚顯示只是斷言過時（例如介面文字已改繁體、測試仍比對舊簡體，或定位用的名稱已改），且預期行為沒變，就只更新該斷言或定位條件，保留全部有意義的覆蓋，重跑受影響的檢查；全部正常門檻通過後，依既有的限定範圍常設授權合併與部署，不必為此另發 Discord 通知或詢問。PR 說明記下過時之處、確切修法與重跑結果。只有證據分不出是測試過時還是真的回歸，或修法會改變正式行為時，才停下來詢問。任何情況都不得豁免必要檢查或弱化測試。

### 3. build

測試之後才在候選工作樹跑 `pnpm run build`，結束後看 `git status`，不帶入產物差異。

### 4. 台灣繁體 UI 文案

- 只處理自有的固定 UI 文案；使用者資料、模型提示詞、解析用字串、儲存鍵、本機設定值、第三方內容、外部來源文件與記憶範圍都不動。
- 改到 UI 文案時做一次 AST 乾跑：`node scripts/ui-copy-scan.mjs > output/agent/ui-copy-dry-run.json`（OpenCC `s2twp`，環境需求見 `docs/ui-copy-opencc.md`）。乾跑只給建議，逐筆依上下文人工審核台灣用語，不整批套用。
- 守門照「指令」一節的兩條 UI 用語檢查。守門只涵蓋 `scripts/ui-copy-policy.json` 列出的詞，通過不代表文案都審過。

### 5. 提交與 PR

- 逐一指定路徑暫存（`git add -- <路徑…>`），不用 `git add -A`；提交前核對 `git diff --cached --name-only`。
- 推送功能分支，不強推；PR 目標是 `master`。已有對應的 PR 就更新它，不另開。
- PR 說明寫實際改動、兩邊的 SHA、結束碼、新失敗數、build 與文案檢查結果，以及沒執行的項目。
- 開啟中的 PR（含 draft）最多 5 個；先合併並部署已驗證的 PR，再開始新工作（仍依「合併與部署」的條件與授權範圍）。發布分支與 `master` 衝突時，對目前的 `master` rebase（分支已推送時改為合併 `master`，維持不強推），重新測試並重跑必要檢查。

### 6. 合併與部署

- 合併條件：相關本機測試與 build 已在確切的 PR head 上驗證通過、必要的 CI（`PR checks` 的 `test`、`build`、`engine-guard`，以及依路徑觸發的其他檢查）全部通過、另一個代理看過完整 diff 與驗證輸出、本次發布在使用者授權內（專案擁有者給過的常設、限定範圍發布授權即算數；除下列例外事項外，不必每個 PR 重新取得同意；任何 CI 或工具規則不因此放寬）。合併前確認 PR head 仍是驗證過的 SHA。
- **合併到 `master` 就是正式部署**：`deploy-cloudflare-worker.yml` 不限路徑，純文件改動也會重新部署靜態站。授權合併時要一併說明會部署哪些目標。
- 依各工作流程的 `paths` 判斷本次另外會動到什麼：`deploy-proxy-worker.yml`（代理 Worker）、`deploy-apns-relay.yml`（轉發點，會一併寫入 secrets）、`sync-workers-repo.yml`（推送到 Worker 部署倉庫）。只部署本次改動涉及的既有目標；不手動觸發其他部署、不建立新目標或新資源。
- 繞過 canary 直接合進 `master` 的改動，依文件地圖的既有規則同步 canary（`docs/canary-channel.md`），這也是部署，要列在授權範圍內。

### 需要另外取得同意

發布授權不包含下列事項，遇到就停下來單獨詢問；紅線禁止的操作（例如正式 D1）不因發布而解禁：

- 正式 D1 的任何操作
- migration 或刪除資料
- 對真實資料做備份還原
- 憑證或 secrets 變更（含會寫入 secrets 的部署）
- 付費資源
- 重大上游變更

### 7. 確認上線

- 等本次觸發的部署工作流程全部成功。
- 繞過快取抓正式站入口 HTML，讀 `data-sully-build` 腳本內的 `__BUILD_COMMIT__`，應等於合併提交 SHA 的前 7 碼；並確認該 HTML 宣告的同源主模組（`type="module"` 腳本）能成功載入。工作流程成功不等於已確認上線版本。
- 沒有版本標記的目標，只回報部署工作的結果，並註明未確認線上版本。
- 最後回報一行：`PR #<編號>｜正式站版本 <版本或 master@提交號>｜這次能實測：<已上線的功能或沒有需實測項目>`。
