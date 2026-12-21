# AGENTS.md / CLAUDE.md

## 效率優先

小克（Claude Code）、Codex、Hermes 都適用。每項工作開工前，先選最省額度、最快交付可驗證成果的方法；不為了省時間跳過必要檢查或核准。

1. 優先用現成工具、腳本或批次處理，不逐項手改。預估會開超過 3 個小 PR 時，先改用批次做法。
2. 不做沒有產出的事：不重跑相同條件的測試，不為小改動跑兩次全套，等待時改做下一個獨立項目，不寫未要求的報告。
3. 開工前說清楚交付後使用者能實測什麼。沒有明確可實測成果的工作往後排；必要的測試、建置與核准仍是交付門檻。
4. 同一個阻礙卡超過 30 分鐘就換方法，或保留證據並先做下一項；不得換路徑繞過核准或安全門檻。
5. 主動回報只說：上線了什麼、使用者能測什麼、需要使用者決定什麼。不主動回報例行進度；使用者問起時才直接回答。
6. 主模型不自行切換。唯讀的搜尋、日誌、例行檢查交 `scout`（Haiku）；需求明確、邊界獨立的實作與測試切片可交 `builder`（Sonnet），交辦寫齊需求與驗收條件，由主工作整合驗收（定義在 `.claude/agents/`）。
7. 每完成一個功能切片就更新本專案的進度檔 `docs/evan-progress.md`，不靠剩餘額度判斷何時存檔。
8. 不做全庫掃描、重複審查與空轉等待；詳細規格放 `docs/`，用到才讀。

给 AI 编程助手（Claude Code 等）的项目导航。SullyOS 是装在浏览器里的虚拟手机系统（React + TS + Vite，local-first，IndexedDB 存储）。详细介绍见 [`README.md`](./README.md)。

这份文件规定每次改动的工程约束，并告诉你遇到某类问题该去翻哪份文档。

> 包管理器统一用 **pnpm**：装依赖 `pnpm install`、跑测试 `pnpm vitest run`、跑脚本 `pnpm <script>`。别用 npm / yarn（仓库里是 `pnpm-lock.yaml`）。

## 代理開工流程

根目錄的 `AGENTS.md` 與 `CLAUDE.md` 內容逐位元相同，讀任一份即可；修改時兩份同步。

### 紅線

- 禁止操作正式 D1（查詢、寫入、migration、部署都不行），也不動其他正式系統與 secrets。
- 原生記憶的既有行為完全不動。`utils/memoryPalace/`、`apps/MemoryPalaceApp.tsx` 有 CI 守門；其他路徑也不得間接改變記憶行為。
- 新功能做成獨立模組，對上游檔案只留最小接點，保持可合併。
- 台灣繁體只轉換自有 UI 文案；使用者資料、模型提示詞、解析用字串、儲存鍵與第三方內容不轉。

### 分支與審查

- 每個分支都從最新 `master` 開，不疊 PR。
- 純 UI 改動合成大批次。
- 兩個代理交叉審查：合併前由另一個代理看完整 diff 與驗證輸出。
- 開工前分清各自負責的路徑；同一路徑同一時間只由一個代理編輯，交接後才換手。

### 指令（Node 22、pnpm 10，只用 pnpm）

```bash
# 安裝（依賴缺少或 lockfile 有變時）
pnpm install --frozen-lockfile

# 相關測試（擇一；pnpm test 是 watch 模式，不要用）
pnpm exec vitest run <測試檔…>
pnpm exec vitest related --run <改動的原始檔…>

# 全套一次：先清掉舊報告，完整輸出存檔、另寫 JSON，再比對基底
mkdir -p output/agent && rm -f output/agent/test-results.json
pnpm exec vitest run --reporter=default --reporter=json --outputFile=output/agent/test-results.json > output/agent/test-output.log 2>&1
# 命令順序與環境以 .github/workflows/pr-checks.yml 為準（Linux CI）
node .github/scripts/check-baseline.mjs output/agent/test-results.json .github/test-baseline.json

# UI 用語檢查（CI 同款）
node --test --test-name-pattern='CI 門檻' test/ui-copy-scan.test.mjs test/ui-copy-apply.test.mjs
node scripts/ui-copy-scan.mjs --check
node scripts/ui-copy-apply.mjs --check

# build
pnpm run build
```

- 順序：相關測試 → 一次全套 → build。
- 全套有失敗時 Vitest 本身會回傳非零，仍須依同一基準比對報告。Vitest 輸出裡的 unhandled error 不一定寫進 JSON，要看 `output/agent/test-output.log`。
- 不穩定的測試要找原因或如實回報，不靠重跑洗綠。
- 不靠跳過、刪除測試或擴充基底清單來過關。
- 要與特定 `master` 提交比較時，兩邊用同一平台及參數產生 JSON，正規化工作樹路徑後，依測試檔與完整案例名、suite 載入失敗及重複筆數比對。
- `build` 會重打 Worker bundle；結束後看 `git status`，不要帶入無關的產物差異。
- 沒執行的步驟就寫沒執行，不得稱通過。

### Windows

- 自動執行 Git／GitHub CLI 時，僅在該次程序設定 `GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never GH_PROMPT_DISABLED=1`，避免跳出互動提示。
- Git Bash 傳路徑給 Node 等原生程式時用 `C:/…` 形式（`cygpath -m <路徑>`），含空白要加引號。
- Git Bash 可能自動改寫 `/` 開頭的參數，是否改寫視執行環境而定（Hermes Gateway 預設停用路徑轉換）；遇到改寫且參數不是檔案路徑時，單次加 `MSYS_NO_PATHCONV=1`。
- `.github/scripts/check-baseline.mjs` 以 Linux CI 為準；Windows 本機報告須先正規化路徑並比對同平台基底，不得把路徑差異當成測試回歸。
- `.sh` 保持 LF 換行。
- RTK 已在代理執行環境接好：不要重裝，也不要在命令外再手動包一層 `rtk`。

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
- 相關與全套各自保留基底及候選報告，依「指令」一節正規化路徑並比對；全套另由 CI 對照受信任的 `.github/test-baseline.json`。
- 比對個別案例與 suite 失敗；unhandled error 要逐一對照兩邊紀錄。新增失敗、缺報告、報告不可用或中途中斷均不算通過。
- CI 會擋刪除測試檔，本機也要用 `git diff --name-only --diff-filter=D <master-SHA> <候選-SHA>` 自行確認。
- 檢查失敗時先查明原因。若證據清楚顯示只是斷言過時（例如介面文字已改繁體、測試仍比對舊簡體，或定位用的名稱已改），且預期行為沒變，就只更新該斷言或定位條件，保留全部有意義的覆蓋，重跑受影響的檢查；全部正常門檻通過後，依既有的限定範圍常設授權合併與部署，不必為此另發 Discord 通知或詢問。PR 說明記下過時之處、確切修法與重跑結果。只有證據分不出是測試過時還是真的回歸，或修法會改變正式行為時，才停下來詢問。任何情況都不得豁免必要檢查或弱化測試。本文件不授予任何權限；只有範圍可核對的既有授權才適用，且不取代獨立核准。

### 3. build

測試之後才在候選工作樹跑 `pnpm run build`，結束後看 `git status`，不帶入產物差異。

### 4. 台灣繁體 UI 文案

- 只處理自有的固定 UI 文案；使用者資料、模型提示詞、解析用字串、儲存鍵、本機設定值、第三方內容、外部來源文件與記憶範圍都不動。
- 改到 UI 文案時做一次 AST 乾跑：`node scripts/ui-copy-scan.mjs > output/agent/ui-copy-dry-run.json`（OpenCC `s2twp`，環境需求見 `docs/ui-copy-opencc.md`）。只將 AST 確認為固定介面且無歧義的項目按詞彙表批次套用；只人工確認爭議用語與排除清單。判不準的另列，不阻擋已確認項目。
- 守門照「指令」一節的兩條 UI 用語檢查。守門只涵蓋掃描器辨認的來源及 `scripts/ui-copy-policy.json` 的規則；新增簡體命中必須失敗，通過不等於所有畫面都已清零。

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

## 主动探索与影响范围分析

禁止将用户的自然语言需求直接视为完整的技术需求边界。

- 修改前，主动追踪相关功能的完整数据流、调用链、上下游依赖及共享逻辑，而非仅检查用户明确提及的代码位置。
- 主动检查数据存储、状态管理、前端展示、模型输入、配置开关、历史数据兼容性及其他调用入口是否受到影响。
- 不得依赖用户逐项提醒来发现关联逻辑。用户未提及某项机制，不代表该机制不存在或不重要。
- 区分用户的实际业务意图与其提出的具体实现方式，发现潜在遗漏、冲突或副作用时主动指出。
- 主动探索不等于擅自扩大修改范围。对于不属于当前需求的问题，应报告而非自行重构。
- 完成后说明实际修改范围、关联但无需修改的逻辑、兼容性影响，以及尚未确认的风险。
- 不得将测试通过等同于影响范围分析完整。

核心原则：用户负责定义目标，Agent 负责发现实现目标所涉及的技术边界。不得要求用户预先掌握完整代码结构，才能获得完整、可靠的实现。

## 每次改动的联动检查

按以下顺序检查改动影响。已有机制覆盖时复用原路径，收尾说明实际改动与验证结果。

1. **Umami 使用统计**。核对新入口、实际完成的动作与失败信号，先查已有事件，按同一口径计数。设置使用率进冷启动快照。属性只用显式白名单里的固定值，同时更新事件清单和隐私回归。要进 canary 的新功能，在同一批提交里按清单补齐结局、失败原因、分母、立项假设、用户操作、对照组和静默丢弃。[使用统计](./docs/analytics.md) · [canary 效果埋点](./docs/analytics.md#canary-功能的效果埋点)
2. **导入、导出与迁移**。逐项确认新增数据归属、文字／媒体／整合范围、单用户／全部用户、迁入为独立用户、云备份、旧文件和单项分享。用实际导出的数据恢复一次；媒体补图仅更新匹配记录。App 内的文件导出统一经 `shareOrDownloadBlob` 或 `shareOrDownloadFile` 拉起系统文件分享，大文件启用分块，网页「下载」可直接保存。区分成功、取消和失败。[用户空间](./docs/user-spaces.md) · [分享实现](./utils/shareExport.ts)
3. **Sully-11**。入口、按键、可调范围、存储边界或失败处理有变化时，更新对应手册区；涉及用户实际配置时核对设置摘要。[十一号手册](./docs/sully-11-handbook.md)
4. **协同工作制作提示词**。美化改动核对复制给 AI 的说明、选择器、预览和安装器。世界书等可制作格式改动同时检查制作提示词示例、校验、预览、安装、导出和旧作品加载；用新示例沿实际路径验收。[制作器](./features/collaboration/makers.ts) · [美化契约](./docs/chat-decoration.md)

## 文档地图

同行独立 App、轻量接话 / 完整上下文续答、持续看听和打断：先读 [`docs/companion-demo.md`](./docs/companion-demo.md)。不接入 CallApp 管线；长回复复用 ChatApp 组装器与公共上下文范围。

使用帮助里的 Sully-11 使用[操作手册](./docs/sully-11-handbook.md)和[Discord 社区规则](./docs/sully-11-discord.md)。改用户操作时同步对应功能区：二级标题列 App / 系统与别名，首行「能力」供检索，「核对」链接到实现，三级标题直接构成可查阅目录。社区规则每个二级标题为一区。每轮提供短目录，按需读区；应用和系统的实时设置由 `utils/sullyHelpSettings.ts` 投影。本机按用户空间保留完整咨询记录，每段仅最近 200 条可参与本轮上下文。20 分钟无互动或手动新建后归档，历史可续聊。

有改动绕过 canary 直接合进 master（外部 PR、热修）后，顺手把 master 同步到 canary：照 [`docs/canary-channel.md`](./docs/canary-channel.md#master-改动同步到-canary) 走完，直到 `deploy-canary.yml` 部署成功、`origin/canary..origin/master` 为空。说「同步 canary」也是走这一套。

静态资源、Service Worker 缓存、离线启动或网页更新：先读 [`docs/static-resource-cache.md`](./docs/static-resource-cache.md)。不得注销推送 SW、清应用数据库或按整个 `/assets/` 目录设置 immutable。

| 主题 | 文档 | 什么时候看 |
|------|------|-----------|
| **用户空间 / 角色继承 / 共享素材** | [`docs/user-spaces.md`](./docs/user-spaces.md) | 改用户切换、角色专属用户资料、跨空间继承、备份范围或素材删除前必读；会话固定所属空间、配置独立文件共用、继承不带经历；定位设置随个人备份，实时坐标不备份 |
| **备份与恢复 · 内存有界链路** | [`docs/backup-pipeline.md`](./docs/backup-pipeline.md) | 改备份导出/恢复、云端上传下载、备份格式、角色安全快照或故障页抢救导出，或往数据库加新表、新增 localStorage 键前必读；整份备份只以磁盘文件存在，内存只放一片（按字节封页），读包按需随机读，恢复逐页写库，上传一律分片加完成清单并以远端实际大小为准；新表默认进备份、新设置键默认不进，两张分类表都有覆盖测试；新加存 API 密钥、令牌、密码的地方要登记进 `utils/backupSecrets.ts`，文件导出可不带密钥、恢复时保留本机的；新加会跑很久的任务照「中断留痕」接 `utils/taskTrace.ts` |
| **自动备份（iOS 安装包）** | [`docs/auto-backup.md`](./docs/auto-backup.md) | 改自动备份的触发、写原生文件、保留份数、设置弹窗与设置页，或改 iOS 包的存储相关原生能力前必读；整份备份不出声地写进 `Documents/自动备份`，全程不经 OPFS，有人要独占共享素材锁就让路，只删自动备份命名的旧文件，状态键是设备状态不进备份 |
| **本机存储用量 · 分类登记** | [`docs/storage-usage.md`](./docs/storage-usage.md) | 往数据库加新表、往 `assets` 表存大块数据、新开独立的库，或改设置里的存储用量面板与清理入口前必读；明细一个 App 一行，主库每张表都要登记类别（有覆盖测试），图片池不带归属只有总数，已删除角色留下的数据由用户亲手清理 |
| **字体库 · 外观与字幕共用的导入字体** | [`docs/font-library.md`](./docs/font-library.md) | 改外观字体、字幕字体、外观预设里的字体，或改字体的备份与删除前必读；文件按内容哈希只存一份，各处只记编号，单文件分享时再内嵌；字体算媒体，不进纯文字备份；列表以实际文件对账，删除后引用退回默认 |
| **悬浮球、全局返回与聊天输入栏收起** | [`docs/navigation.md`](./docs/navigation.md) | 改快捷导航开关、拖动安全区、浏览器／Android 返回、美化子页退出、聊天工具栏外部收起或选图挂载前必读 |
| **整合聊天（通訊）** | [`docs/integrated-chat.md`](./docs/integrated-chat.md) | 改四個分頁的外殼、從分頁打開 App 後的返回、整合聊天的深淺色或強調色、桌面上哪些 App 收進通訊，或在聊天室與嗶嗶新增寫死的顏色前必讀；內容一律接原生 App，聊天／群聊／嗶嗶不放桌面圖示但 App 照常，直接打開到某一頁的入口離開那頁就回通訊，深色規則只在整合聊天內生效 |
| **默认桌面布局 · 坐标网格与整理模式** | [`docs/launcher-layout.md`](./docs/launcher-layout.md) | 改桌面排布、拖动整理、`launcherLayouts` 存储或桌面 DOM 前必读；横竖屏各存一份，组件尺寸等于默认时不写进数据，没整理过不写入，保存时原样带回看不见的条目，竖屏保存顺带写旧图标顺序，网格列行数改动须配迁移 |
| **桌面组件库 · 组件、模板组件与组件样式** | [`docs/launcher-widgets.md`](./docs/launcher-widgets.md) | 加内置组件、改组件取数、实例设置、模板组件的校验与渲染、组件样式或照片组件前必读；新组件在种类表和注册表各登记一行，模板只能经 `TemplateWidgetFrame` 显示，它的沙盒永远不开脚本权限、CSP 禁联网，照片的图存在实例设置里、不进 `launcherWidgets` 槽位表 |
| **自定义 App · 用户安装的第三方小应用** | [`docs/custom-apps.md`](./docs/custom-apps.md) | 改第三方 App 的运行环境、渲染名单、开放接口、授权与必需的权限、调模型的确认与次数上限、运行页全屏、包格式、安装流程、给模型看的开发文档或协同工作里的「App 制作」制作器前必读；App 的代码只在隔离框里的 Worker 中运行、碰不到页面和网络，渲染器只按名单造节点、把 Worker 发来的一切当不可信输入，按角色的接口只认用户挑过的角色，调模型由宿主代发且不带工具、拼进提示词的不超出已授权范围，用户触发由宿主认，没过审的包不联网，开发文档的数值和名单取自代码、页面接口以实测为准，协同工作做的 App 经应用管理的安装页安装、算未审，iOS 包不带 |
| **iOS 27 主屏幕顶部白雾 / 状态栏底色** | [`docs/ios-status-bar-edge.md`](./docs/ios-status-bar-edge.md) | 改顶部取色、viewport 或 iOS 门禁前必读；manifest standalone 使用 contain，零安全区不回退 44px，异步高度收缩要重建基线；纯色接合不等于壁纸贯穿 |
| **3D 小屋 · 布局与功能分区** | [`docs/room3d-layout.md`](./docs/room3d-layout.md) | 设计或重排任何房间/样板房、自动摆家具前必读；先划功能区，再按家具组合摆放，保留连续动线，不能逐件随机找空位；本轮统一黑 × 绿 × 白 |
| **美化分享码与人工审核** | [`docs/beauty-share.md`](./docs/beauty-share.md) | 改美化投稿、作者身份、分享码领取或 `worker/beauty-share` 前必读；未审文件保持私有，更新通过后才替换已发布指针，仅作者明确授权且已审作品进入公开静态装扮库，未授权旧作不公开 |
| **ChatApp 装扮、白框与深浅色对比度边界** | [`docs/chat-decoration.md`](./docs/chat-decoration.md) | 改 `.sully-chat-root` 挂载范围、消息时间位置/选择器、白框选择器、心象/装扮弹窗、深浅色表单控件或毛玻璃与减弱模糊前必读；弹窗与迷你应用挂载在 `.sully-chat-root` 外并带显式深字/浅底边界，深底 `<select>`／日期时间控件配 `[color-scheme:dark]` 与 `[&_option]`，白框用 `:not(:where(...))` 排除色板点/二维码白底/进度条/`qixi_event_card`/`like520_card`；「减弱模糊」开关只负责关掉毛玻璃、默认关，属于设备状态不随备份走 |
| **API 配置交互设计** | [`docs/api-settings-design.md`](./docs/api-settings-design.md) | 修改预设、对话／识图表单或调用记录前必读；预设默认跟随更新，不新增引用同步概念 |
| **角色默认对话 API** | [`docs/character-api.md`](./docs/character-api.md) | 改角色独立 API、API 预设分组或对话模型路由前必读；App 优先，单角色回复才使用角色默认，凭据整套选择 |
| **全站 API 槽位、预设引用与自动保存** | [`docs/api-slots.md`](./docs/api-slots.md) | 改任何 API 配置面板、预设增删改、副 API 回退或流式升级前必读；统一复用 `ApiSlotEditor`，预设按 `presetId` 引用联动并保留内联快照兼容双通道，自动保存仅在完整合法或全空时提交 |
| **决策模型 · 封闭题判断** | [`docs/decision-model.md`](./docs/decision-model.md) | 改决策模型设置、`utils/decisionApi.ts`、加新厂商格式或新接入点前必读；可选增强，整次失败返回 null、缺题按题回退，调用方一律落回原规则；不回退主对话 API，演示模式不发；每种用途各有开关，目前接了自习室填空题、聊天智能语境和记忆关联，文末列了还没接的候选和评估过不接的位置 |
| **Anthropic 原生接口 / Prompt Caching** | [`docs/anthropic-messages.md`](./docs/anthropic-messages.md) | 改 Messages 转换、SSE、缓存或 amsg 原生模型调用前必读；原生端点随整套凭据保存，不新增代理，旧 Worker 先更新并验证能力 |
| **私聊可见范围 / 模型上下文顺序** | [`docs/chat-message-visibility.md`](./docs/chat-message-visibility.md) | 改私聊取数、来源过滤、上下文排序或「接着说」续写前必读；界面按 id、模型按时间戳，时间戳偏晚的旧记录要挪回原轮次，家园记录除外 |
| **心象 / 思考摘要与正文分离** | [`docs/thinking-response.md`](./docs/thinking-response.md) | 改 thinking 解析、心象显示或排查思考漏进气泡前必读；只按明确字段和标签分流，不凭语言猜测，空正文不得用思考补齐 |
| **聊天译文样式 / 外挂字幕** | [`docs/chat-translation.md`](./docs/chat-translation.md) | 改双语展示或字幕定位前必读；默认保留气泡内译文，外挂字幕独立浮层贴原文末行，样式按角色保存 |
| **鱼声 Fish Audio 语音合成** | [`docs/fish-audio-tts.md`](./docs/fish-audio-tts.md) | 改鱼声模型列表、默认模型、语气标签收敛、S3 表演指引或语音显示清洗前必读；默认值会随保存落盘，改默认只影响新用户，旧免费版名字在读配置和发请求时都换成新名字；S3 表演指引默认开，没被关掉且实际模型是 S3 时才跳过收敛 |
| **ElevenLabs 角色语音** | [`docs/elevenlabs-tts.md`](./docs/elevenlabs-tts.md) | 改 v4 / Turbo 语音、Audio Tags、模型参数或字幕前必读；v4 保留开放式标签，只发送稳定度与相似度，不自动降级 |
| **YouTube 音乐与一起听** | [`docs/youtube-music.md`](./docs/youtube-music.md) | 改 YouTube 搜歌、IFrame 播放、一起听会话或角色音乐工具前必读；Key 是 BYOK（App 设置里的 `youtubeApiKey`），绝不进 `VITE_` 环境变量；播放器必须保持可见 |
| **角色统计 / 上下文字数与 Token 估算** | [`docs/character-statistics.md`](./docs/character-statistics.md) | 改神经链接角色统计前必读；可读范围不等于实际请求，概率预览不得抽签，宫殿缓存单列 |
| **使用情况与年度报告** | [`docs/year-review.md`](./docs/year-review.md) | 改本机统计、设置里的使用情况页、年度报告或分位点表前必读；消息表一遍扫完按年份和角色出一份汇总，用户打开页面才算；排名用的数与细档埋点同一种数法，本机的数不出设备，分位点表只放百分比；报告连同当时的数字整份存进历史，模型只调一次、失败时报告照样能看 |
| **API 调用记录 / 用途与云端记账** | [`docs/api-call-log.md`](./docs/api-call-log.md) | 新增 `/chat/completions` 调用点、改 `ApiCallMeta` 归属或云端模型用量回传前必读；显式 `meta` 不混入前台环境角色，推送不回传凭据 |
| **世界书管线、分组与角色绑定** | [`docs/worldbook-management.md`](./docs/worldbook-management.md) | 新增 App／角色生成请求或改世界书前必读；新入口使用 ContextBuilder.buildCharacterRequest，世界书自动随角色装载；每个入口声明启用场景，新 App 先登记子场景；绑定按 ID，整书开关与单条停用独立保存，库与角色缓存同事务更新 |
| **协同工作私聊衔接与转发** | [`docs/collaboration-chat-bridge.md`](./docs/collaboration-chat-bridge.md) | 改协同读取 ChatApp 范围或转发消息前必读；每轮读 DB，空范围不回退，多选只发当前窗口 |
| **canary 版本通道** | [`docs/canary-channel.md`](./docs/canary-channel.md) | 改 canary 加入退出、`/canary/` 跳转脚本、通道配对、`deploy-canary.yml` 或 Worker 的 `bundle_channel` 前必读；dev 合并进 canary 分支发布，master 直接合入的改动要同步过去，同网址子路径共用数据，加入先换 Worker 再换前端，冷启动按通道对齐且跳转未生效时不动 Worker，连续两次启动失败自动退回 |
| **iOS 安装包（TestFlight 内测）** | [`docs/ios-package.md`](./docs/ios-package.md) | 改 iOS 构建、给 iOS 包增减功能、新增运行时加载的第三方脚本或提审前必读；与网页同一分支，安装包不加载包外代码，不带的功能逐项登记了原因，官方包按团队编号识别 |
| **iOS 原生推送** | [`docs/ios-native-push.md`](./docs/ios-native-push.md) | 改 iOS 包的通知、通知服务扩展、`worker/apns-relay` 转发点或 Worker 发往 `/apns/v1/` 订阅的分支前必读；转发点和苹果只经手密文，私钥只在手机钥匙串，推送只带显示用的精简内容、完整消息照旧打开 App 时补收，静默类在 Worker 侧就不发；通知上的角色头像由主 App 存进 App Group、扩展在本机读，不经过推送 |
| **iOS 屏幕使用时间与健康数据** | [`docs/ios-screen-time-health.md`](./docs/ios-screen-time-health.md) | 做系统锁机、读取健康数据或申请相关权限前必读（应用内锁见 [`docs/app-lock.md`](./docs/app-lock.md)）；系统锁机与应用内锁共用标签和按角色的开关，看不到具体 App 和时长，云端锁机走可见推送、由通知服务扩展执行，主 App 和每个扩展分开申请权限；健康数据只读、不存本机库，发给模型与随云端快照上传各有开关 |
| **应用内锁** | [`docs/app-lock.md`](./docs/app-lock.md) | 改角色上锁/解锁标签、遮罩页拦截点、可锁名单、未读判断或一键解除前必读；拦截放在渲染入口不放在打开 App 的函数上，被锁时聊天组件不挂载，设置始终可用，开关按角色默认关，教学只进私聊场景，锁的状态不进备份 |
| **首次启动确认页与协议正文** | [`docs/legal-consent.md`](./docs/legal-consent.md) | 改首次启动确认页、老用户判定、协议阅读页及其入口，或修改 `legal/` 下的隐私政策与用户协议前必读；确认前应用不挂载，确认记录不进备份、不埋点，正文只用登记过的几种 Markdown 写法 |
| **使用过程中的提示** | [`docs/in-use-notices.md`](./docs/in-use-notices.md) | 改聊天输入框的 AI 标识、自伤求助卡片的匹配与内容、连续使用提醒的计时或开关前必读；三项只在 iOS 安装包里生效；求助匹配只在本机做窄匹配，卡片不进记录、不发给模型、不埋点，提醒只在内存里计时 |
| **出站数据流盘点** | [`docs/data-flows.md`](./docs/data-flows.md) | 新增后端、出站请求或代理路由，改变某条请求带的内容或留存方式，或修改隐私政策（`legal/privacy-policy.md`）前必读；按官方后端、用户自部署后端、第三方三类列出每条数据流带了什么、存不存、iOS 包是否保留 |
| **本地音乐** | [`docs/local-music.md`](./docs/local-music.md) | 改音乐 App 的本地曲库、导入、播放或存储前必读；文件原样存独立的库、不进备份，iOS 包只有这一个音源 |
| **假模型（端到端调试 / 回归）** | [`docs/fake-llm.md`](./docs/fake-llm.md) | 用不花钱、可重复的假回复测私聊、即时对话、定时主动消息和云端代跑前看；场景按模型名 `fake/<场景>` 选，辅助请求自动给空操作回复；先查「每条链路读哪个 API 槽位」，调试面板一键换过去要能一键换回；iOS 安装包设置里的「演示模式」也是它，在本机作答、不联网 |
| **开发调试面板 / 状态栏报错诊断** | [`docs/dev-debug.md`](./docs/dev-debug.md) | 加 dev-only 开关、加捕获日志，或改顶部「查看报错」日志归属、流式断连分类与 URL 脱敏前必读 |
| **彼方 · 书库分类与阅读偏好** | [`docs/kanata-library.md`](./docs/kanata-library.md) | 改书籍归类、批量整理、角色选书轮换、页边批注编辑删除、动态联动或书库备份前必读；按分类模式不得回退全书库，书内改删批注与删动态双向同步，仅未继续往后读时回退书签 |
| **彼方 · 活动选择与自动范围** | [`docs/kanata-activities.md`](./docs/kanata-activities.md) | 改房间/SAR 随机选取、手动子玩法路由或高级排除设置前必读；自动全禁用不得回退，手动可绕过 |
| **记忆系统** | [`docs/memory-system-overview.md`](./docs/memory-system-overview.md) | 涉及长期记忆、月度总结、向量化记忆宫殿、情感空间、剧情事件盒转化与拆盒回退。改记忆相关逻辑前必读；新增拼角色上下文的入口（含云端快照）要在请求副本上自备召回，召回与门牌不落库 |
| **查手机 · 人际关系系统** | [`docs/relationship-system.md`](./docs/relationship-system.md) | 改「查手机」聊天/通讯录、角色联系人/好感、真假甄别、真角色双向对话、虚构 NPC 约束前必读 |
| **好友圈 · 独立 App 与家园手机** | [`docs/friend-feed.md`](./docs/friend-feed.md)、[`docs/friend-feed-weibo.md`](./docs/friend-feed-weibo.md) | 改好友圈入口、生活圈、动态评论、微博或备份前必读；双入口共用数据，角色按 ID 分圈；绑定微博按 RP 身份混排，同步不写记忆；通知提供文本操作格式，微博复用设置代理 |
| **查手机 · 人格模拟与生活记录** | [`docs/persona-sim.md`](./docs/persona-sim.md) | 改「用 TA 的手机活一次」生成、保存、断点续播或完成效果前必读；生成即归档，通知不是唯一剧本，首次到结尾才加情绪效果 |
| **见面 · 观测协议 OBSERVE** | [`docs/date-observe.md`](./docs/date-observe.md) | 改见面（DateApp）的角色观测面板：提示词注入、掉格式解析容错（两层）、全息 HUD 渲染前必读 |
| **银行 / 生活记录 · 收支记账** | [`docs/bank-ledger.md`](./docs/bank-ledger.md) | 改收入、支出、角色代记、预算或 CSV 导出前必读；旧流水默认支出，收入不扣支出预算，全部导出跨月跨年 |
| **彼方 · 信号坠落处（跨用户接龙诗）** | [`docs/signal-poetry.md`](./docs/signal-poetry.md) | 改彼方(VRWorld)「信号坠落处」房间：跨实例合写现代诗、复用漂流瓶后端、`po_poems`/`po_poem_lines` 表与 `/poem/*` 端点、两层容错解析、并发安全前必读 |
| **捏人器 PSD 导入 / 部件投影层** | [`docs/char-creator-psd-import.md`](./docs/char-creator-psd-import.md) | 改捏人器素材管线、部件阴影（正片叠底预转）、PSD 图层组约定前必读 |
| **QQ捏人工坊（神经链接手办柜）** | [`docs/chibi-studio.md`](./docs/chibi-studio.md) | 改小小窝/彼方/520 三处 Q 版形象、捏人器 savedState 还原、`chibiStudio` 字段前必读 |
| **3D 小人 · 服装与衣橱** | [`docs/chibi-clothing-assets.md`](./docs/chibi-clothing-assets.md) | 改 3D 服装建模、肩袖/领口、蒙皮遮挡、版型参数、分类与缩略图前必读；使用当前 48 骨素体，复用认可母版，先查参考再局部制作，保留用户确定的窄肩/A 字袖规则 |
| **3D 小屋 · 家具素材与交互** | [`docs/room3d-furniture-assets.md`](./docs/room3d-furniture-assets.md)、[`docs/room3d-seating-assets.md`](./docs/room3d-seating-assets.md)、[`docs/room3d.md`](./docs/room3d.md) | 导入 GLB / 其他家具、改配色/优化/坐位/浇水前必读；清理图片贴图，自行上色，统一项目木色，拆分桌上摆件并验收 chibi 空间 |
| **角色自定义时区** | [`docs/character-timezone.md`](./docs/character-timezone.md) | **写任何跟时间有关的代码前先扫一眼**：prompt 里的「现在是」、角色作息/夜间判断、日期 key、界面上的钟。分清「角色那边几点」和「用户自己的时间」，别自己手搓时差；关闭聊天时间感知默认停用主动消息 2.0（需显式确认才放行）。文末列了还没接时区的几处（主动消息 + 几块界面上的钟），**正式发版前记得过一遍** |
| **通用 MCP 工具服务器** | [`docs/mcp-client.md`](./docs/mcp-client.md)（开发者）、[`docs/mcp-user-guide.md`](./docs/mcp-user-guide.md)（用户教程，设置「?」弹窗跳转的就是它，改接入行为要同步） | 改用户自配 MCP 接入（设置板块、握手/session、工具循环、`?target=` 代理约定、worker/mcp-proxy）或排查「工具连不上/角色不调工具」前必读；主动消息 2.0 的后台 MCP 路径（配置上云 / fire 时注入 / worker 直连执行）也在这份 |
| **主动消息 2.0（amsg2）** | [`docs/amsg2-overview.md`](./docs/amsg2-overview.md) | 改即时对话、定时主动消息、云端生成与后台整理、频率上限、离开后消息、见面离开提醒、凭据上云、云端数据、救援、中转或设置页前必读；先读总纲里的目标与红线，再从文末导航进子文档。云端与本地生成只允许登记过的差异，其余一律按 bug 处理 |
| **即时对话的聊天图片** | [`docs/amsg2-chat-blobs.md`](./docs/amsg2-chat-blobs.md) | 改即时对话的图片上云、体积上限、`amsg:chat-blob` 的保留与续期或到点填回前必读；图片按内容哈希在云端存一份，缺哪张只听云端的、前端不记已上传清单，填回的图只进本次模型请求、不写回云端状态 |
| **Spark 帖子保留** | [`docs/spark-retention.md`](./docs/spark-retention.md) | 改 Spark 帖子清理、保留设置或 `social_posts` 读写前必读；收藏和自己发的不删也不占名额，老用户默认不限，只在刷新后和改严确认后清，旧备份恢复时清掉设置重新判定 |
| **使用统计** | [`docs/analytics.md`](./docs/analytics.md) | **加任何埋点前必读**。收什么/不收什么的边界、事件名与属性的规矩（属性只能是固定枚举）、构建时门禁与开关、完整事件清单。想加「某功能有多少人开了」看「加新埋点的规矩」第 5 条，别在配置页现场发 |
| **时光契约 / 安卓系统闹钟** | [`docs/android-system-alarm.md`](./docs/android-system-alarm.md) | 改系统时钟联动或 Capacitor 打包前必读；年月日不能转成每周重复，只报告交接结果，插件须重新编译 APK；文首给打包电脑的接入步骤 |
| **界面约定 · 全站通用 UI 规矩** | [`docs/ui-conventions.md`](./docs/ui-conventions.md) | **写或改任何界面前先扫一眼**：不写人人想得到的操作说明和冗余副标题，界面不出现开发用语和英文占位；系统界面跟主题色、按钮分主次危险三层；开关、勾选、返回键用 `components/os/` 的公共积木；弹窗打开时悬浮球不能点；自理安全区的 App 顶栏用 `--chrome-top`、深色顶栏声明 `data-statusbar-tone`；没配置也展示样式、图片失败用自己的兜底 |
| **不可逆操作与二次确认** | [`docs/destructive-confirmations.md`](./docs/destructive-confirmations.md) | 改删除、清空、重置、覆盖或 AI 重生成按钮前必读；禁用原生 `confirm()`，统一用 `useConfirmDialog` / `<BeautyConfirmDialog>` / 行内两步，含高价值渔获阈值、单击归档例外与确认后再埋点规矩 |
| **性能约定 · 热路径只读用得到的数据** | [`docs/performance.md`](./docs/performance.md) | 改启动装载、定时轮询、聊天回复期间的界面刷新与流式预览、语音回填、群聊背景或记忆整理的取数前必读；少读必须与读全量结果相同，做不到的保留全量；启动要读新的资源键先登记，新增语音写入路径要让回填记账失效 |
| **GitHub Actions 与 PR 自动打标签** | [`docs/github-actions.md`](./docs/github-actions.md) | 改 `.github/workflows/`、`.github/labeler.yml` 或 `scripts/pr-size-labeler.mjs` 前必读；PR 工作流用 `pull_request` 并跳过只读外部 fork，新增标签先建仓库 Label 再写规则，静态站部署不得全局忽略被前端 `?raw` 打包的 `docs/` 与 `legal/` |
| **二改 / 加 App / 数据流 / 后端 Worker** | [`README.md`](./README.md) 「给想二改的人」一节、[`docs/modding-guide.md`](./docs/modding-guide.md) | 新增 App、build badge、sfworker 代理替换、开源协议；改 LICENSE、用户协议或首页声明里的二改口径时，几处与二改指南保持一致 |

> README 的「给想二改的人」区域信息量很大（数据流、ContextBuilder、sfworker 清单），动后端 / 加功能前先扫一遍。

用户定位、隐私区域、地点查询与位置提示词：先读 [`docs/user-location.md`](./docs/user-location.md)。命中隐私圈不得查地图；定位请求不得通过 Worker／代理转发；原始坐标不进提示词、日志或 Worker 状态。个人备份包含已保存的隐藏地点中心、地图 Key 与按用户的角色授权，不包含设备实时坐标或查询缓存。

## 什么时候改版本号

[`utils/appVersion.ts`](./utils/appVersion.ts) 里的 `APP_VERSION`（形如 `v3.0 (Ambient Presence)`）是手工维护的，**只有大功能更新才动它**：加了新 App、新系统，或者一整套用户能直接感知到的新玩法。

性能优化、bug 修复、文案调整、重构这些都不算，做完就是做完了，既不用改版本号，也不用在收尾时问一句「要不要顺便升个版本」。拿不准就照这条判断：用户在设置页看到版本号变了，能不能说出多了什么新东西——说不出来就是不该改。

它有三个用处：设置页底部显示的就是它；统计还拿版本号那半截当标签，面板按它切分数据；网页更新也看版本号那半截，变了才给正在用的人弹「新版本已准备好」，没变的更新等下次打开或刷新时悄悄换上。版本号跟着大功能走，标签才对得上「哪一版铺开到什么程度、这版的人在用什么」；小修小补也跳版本的话，标签会碎成一堆没法比的小格子。括号里的代号只在界面上显示，不进标签。构建 hash（`BUILD_LABEL`）是自动生成的，不用管。
