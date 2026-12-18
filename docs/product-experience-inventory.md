# 產品體驗與原生融合盤點（DRAFT）

- **盤點對象**：`kess-float-phone/SullyOS`，master `071fea60b9f862170eb6bc15495060ed87e3cfa1`（Merge pull request #6，2026-12-17T17:20:41Z）
- **對照**：Kess 2026-12-18 07:49「產品體驗與原生融合追加審查」六大區塊（第 6 區塊「驗收方式」是流程，不盤點）
- **盤點時間**：2026-12-18 08:05–08:20（Asia/Taipei）
- **方式**：唯讀。所有檔案皆以 `gh api …/contents/<path>?ref=071fea60b9f862170eb6bc15495060ed87e3cfa1` 直接讀取，未改程式碼、未開 PR、未部署。GitHub code search 對此 repo 無索引（連已知存在的 `scheduleGenerator`、`awayMessage` 都回傳空結果），故結論只來自直接讀檔；未讀到的呼叫端／接線一律標「未確認」，不猜。本地 `~/workspace/sullyos/` 為舊快照，未用作證據。`/tmp` 僅 512MB，放不下完整 clone（約 2.6GB），故未做全庫 grep。
- **狀態定義**：已完成＝機制與 UI 皆存在且可驗證；部分完成＝機制存在但有缺口（缺 UI、缺分層、缺接線或只覆蓋一半）；尚未實作＝找不到對應機制；與原生重複＝已有原生功能做同一件事，另建了一套；未確認＝以本次讀檔範圍無法判定。

## 摘要計數

| 區塊 | 已完成 | 部分完成 | 尚未實作 | 與原生重複 | 未確認 | 小計 |
|---|---:|---:|---:|---:|---:|---:|
| 1. LINE 私聊與記憶 | 4 | 3 | 2 | 0 | 1 | 10 |
| 2. 設定介面 | 3 | 1 | 1 | 0 | 0 | 5 |
| 3. 角色設定 | 3 | 5 | 1 | 0 | 1 | 10 |
| 4. 原生功能融合 | 12 | 1 | 0 | 1 | 0 | 14 |
| 5. 玩家體驗 | 1 | 5 | 1 | 0 | 1 | 8 |
| 6. 驗收方式 | —（流程，不盤點） | | | | | 0 |
| **合計** | **23** | **15** | **5** | **1** | **3** | **47** |

## 1. LINE 私聊與記憶

| 項目 | 狀態 | 證據 | 備註 |
|---|---|---|---|
| 1.1 連續 LINE 訊息折疊／展開 | 尚未實作 | `apps/Chat.tsx:3798`（`collapsedCount`）、`apps/Chat.tsx:4143-4150`（「載入較早的訊息」按鈕）只有歷史視窗（未載入的舊訊息），不是連續訊息折疊；`components/settings/LineConversationMemoryPage.tsx:140-145` 只有單筆原文過長時的 `<details>` 展開。 | LINE 訊息依設計不顯示為 App 私聊氣泡，故折疊的落點應是「LINE 對話記憶」頁；該頁目前是逐筆清單，無連續訊息分組／折疊。 |
| 1.2 單筆刪除 | 已完成 | `components/settings/LineConversationMemoryPage.tsx:134-135`（每筆「刪除」按鈕＋確認）；`utils/lineConversationMemory.ts:94-95`（`deleteLineConversationMemory`）；`apps/Chat.tsx:3196-3213`（`handleDeleteMessage`，「刪除這則訊息？」確認對話框）。 | LINE 記憶刪除與聊天訊息刪除是兩條路，前者同時清記憶節點（見 1.7、1.8）。 |
| 1.3 批次刪除 | 部分完成 | 「清除全部」存在：`components/settings/LineConversationMemoryPage.tsx:122-123`（「清除全部」按鈕）、`utils/lineConversationMemory.ts:96-97`（`deleteAllLineConversationMemories`，以 `exact=true` 核對清單未變更才執行）。但無「任意多選」批次刪除（只有單筆或全部）。`apps/Chat.tsx` 無使用者批次刪除，只有重骰自動刪上一輪（`apps/Chat.tsx:1916-1939`）。 | 需求的「批次刪除」若指多選任意筆，缺多選 UI；若指全部清除，已完成。 |
| 1.4 單筆排除記憶（把某筆 LINE 訊息排除在記憶外） | 尚未實作 | 只有全域開關「LINE 對話不寫入記憶」（`components/settings/LineSettings.tsx` 內 `toggleMemoryImport`，寫入 `memoryImportEnabled`）；`utils/lineReceipts.ts:79` 的 `excluded` 是系統在收件時依規則判定（非擁有者私訊文字），不是使用者動作；記憶頁按鈕只有重新整理／清除全部／刪除，無排除操作。 | 已排除／已拒收的狀態有顯示（見 1.10），但使用者無法對單筆已收訊息按「不匯入」。 |
| 1.5 Chat.tsx 原生訊息管理重用 | 部分完成 | `apps/Chat.tsx` 有單筆刪除（3196）、重骰（1908-1939）、編輯／複製（4658）、校準；但全檔無 `linkedArchiveDeletion`、`deleteNodeAndLinkedArchive`、`askLinkedArchiveDeletion` 呼叫（grep 零命中）。 | 聊天訊息刪除只刪訊息（`DB.deleteMessage`），不同步刪其連結的記憶節點；記憶側刪除才走 linkedArchiveDeletion（見 1.7）。 |
| 1.6 歷史管理 | 已完成 | `apps/Chat.tsx:3798`（`collapsedCount = totalMsgCount - displayMessages.length`）、`apps/Chat.tsx:4143-4150`（「載入較早的訊息 (N)」）、`historyWindowRange`（3799-3800）。 | 視窗化載入舊訊息，非折疊（見 1.1）。 |
| 1.7 linkedArchiveDeletion 機制 | 已完成 | `utils/memoryPalace/linkedArchiveDeletion.ts`（103 行）：`deleteNodeAndLinkedArchive`（:22，同一事務刪節點＋連結的日度檔案快照，可選刪本地向量）、`askLinkedArchiveDeletion`（:69，詢問是否同步刪神經連結日度記憶備份）、`LINKED_ARCHIVE_DELETED` 事件（:8）。LINE 記憶刪除已重用它：`utils/lineConversationMemory.ts:5`（import）、`:83-84`（`deleteNodeAndLinkedArchive(node, 'delete', { lineLocalVector: true })`）。 | 機制本身完整；缺的是 Chat.tsx 訊息刪除未接它（見 1.5）。 |
| 1.8 持久化刪除標記（重播／重試／補同步不復活） | 已完成 | `utils/lineReceipts.ts:203-222`（`removeLineMemoryReceipt`：先寫 `deletedReceiptIds` 墓碑再刪收據）、`:224-244`（`suppressRemovedLineMemoryNodes`：寫 `deletedMemoryNodeIds` 墓碑，「不存文字、向量、token 或 URL」）；收件時查墓碑拒絕重插：`utils/lineReceipts.ts:68-73`（`receive()` 讀 `deletedReceiptIds`，命中回傳 `inserted: false`）；刪除流程以 `navigator.locks`（`lineImportLock`）擋併發匯入重加：`utils/lineConversationMemory.ts:77-78`。 | 收據層防復活已驗證。節點層見 1.9。 |
| 1.9 備份還原不復活已刪訊息 | 未確認 | `utils/lineReceipts.ts:24` 註解：`SullyLineInbox` 庫（含 `deletedReceiptIds`、`deletedMemoryNodeIds` 兩座墓碑表）「Deliberately outside AetherOS_Data: never serialized with messages, assets or backups」——墓碑不進備份。`docs/backup-pipeline.md` 全文無 `deleted`／`tombstone`／`suppression` 字樣。本次讀檔範圍內，`readSuppressedLineMemoryNodeIds`（`utils/lineReceipts.ts:233`）在 `utils/memoryPalace/db.ts`、`utils/lineOutboxImport.ts`、`utils/lineSnapshot.ts` 皆無呼叫。 | 墓碑不備份＋還原路徑是否查即時墓碑未建立：以刪除前的舊備份還原，已刪的 LINE 記憶節點是否復活，無法判定。這是本盤點最關鍵的未確認項。 |
| 1.10 訊息同步／原生記憶生成／記憶檢索／Worker 上下文同步四態區分 | 部分完成 | 訊息同步：`utils/lineSnapshotSync.ts`（362 行；debounce 3000ms :54、重試延遲 :56、10 分鐘間隔 :58、指紋 :108）＋ `utils/lineSnapshot.ts` 的 `syncLineMessages`。原生記憶生成：`utils/lineMemoryBridge.ts:71`（`runLineMemoryBridge`）→ 記憶宮殿 `importExternalMemoryText`，收據狀態顯示於記憶頁（`components/settings/LineConversationMemoryPage.tsx:9-23` 的 `statusLabels`：已寫入／等待寫入／整理中／整理失敗等待重試／不匯入／收據已逾期／已清除等）。Worker 上下文同步：快照上傳＋伺服器狀態（`components/settings/LineSettings.tsx` 伺服器狀態區：待處理／失敗／快照版本／最近錯誤）。 | 四種機制皆存在，但未在同一處以四態並列顯示；記憶檢索（BM25／向量召回）無狀態 UI；`getLineSnapshotSyncStatus`（`utils/lineSnapshotSync.ts:140`）的 UI 呼叫端本次未定位。 |

## 2. 設定介面

| 項目 | 狀態 | 證據 | 備註 |
|---|---|---|---|
| 2.1 LineSettingsEntry | 已完成 | `components/settings/LineSettings.tsx:20`（`export function LineSettingsEntry`，顯示「LINE 接入」＋已設定／未設定狀態）。 | 由 `apps/Settings.tsx:3413` 掛入設定清單。 |
| 2.2 LineSettingsPages | 已完成 | `components/settings/LineSettings.tsx:47`（`export function LineSettingsPages`，451 行）。內容：Worker 地址、LINE_WORKER_TOKEN、綁定角色、LINE 總開關、LINE 對話記憶（入口＋「LINE 對話不寫入記憶」開關）、LINE 主動訊息（開關／每日上限／發送間隔／安靜時段／立即測試）、伺服器狀態、上傳快照／立即同步對話／複製 Webhook、舊 LINE 記憶遷移（`<details>`）、Webhook 明文、擁有者說明。 | 單一頁面，未分層（見 2.4）。 |
| 2.3 lineSnapshotSync | 已完成 | `utils/lineSnapshotSync.ts`（362 行）：`LINE_SNAPSHOT_SYNC_DEBOUNCE_MS = 3000`（:54）、`LINE_SNAPSHOT_SYNC_RETRY_DELAYS_MS`（:56）、`LINE_SNAPSHOT_SYNC_INTERVAL_MS = 10 分鐘`（:58）、`computeLineSnapshotFingerprint`（:108）、`getLineSnapshotSyncStatus`（:140）、`markLineSnapshotDirty`（:287）、`requestLineSnapshotSync`（:302）、`initLineSnapshotSync`／`shutdownLineSnapshotSync`（:323／:341）。 | 快照同步機制完整；其狀態是否在 UI 顯示見 1.10。 |
| 2.4 一般設定 vs 進階設定分層 | 尚未實作 | `components/settings/LineSettings.tsx` 全頁無「進階」區：Worker 地址、Token、快照、佇列（待處理／失敗）、手動同步、Webhook 全在同一頁。`apps/Settings.tsx` 只有「單一服務內」的進階收合：GitHub「進階選項」（`apps/Settings.tsx:3719-3724`，`ghShowAdvanced`）、ElevenLabs 進階（`apps/Settings.tsx:960`、`3161-3165`），無全域一般／進階分層。 | 需求要求一般設定只留連線狀態、綁定角色、聊天顯示、記憶管理、通知偏好，技術資訊進進階設定——目前未做。 |
| 2.5 外部服務入口統一分類（止 Settings.tsx 膨脹） | 部分完成 | LINE 與主動訊息已收在「擴充套件連線」區（`apps/Settings.tsx:3339`，`ActiveMsgSettingsEntry` :3411、`LineSettingsEntry` :3413；自訂網路代理亦在同區 :3426）。但 Threads 設定在嗶嗶 App 內（「連線 Threads」，`apps/FriendFeedApp.tsx:149`）、MCP 獨立 modal（`apps/Settings.tsx:4332`）、GitHub 備份獨立 modal（:3632）。`apps/Settings.tsx` 共 4480 行／299,094 bytes。 | 部分統一，未全部分類；檔案本身已大，新增入口仍直接長在同一檔。 |

## 3. 角色設定

| 項目 | 狀態 | 證據 | 備註 |
|---|---|---|---|
| 3.1 全域設定—服務連線 | 已完成 | `apps/Settings.tsx`：「API 設定」（:2905）、「擴充套件連線」（:3339，LINE＋主動訊息入口）、MCP modal（:4332）。 | 連線類入口齊全，分散見 2.5。 |
| 3.2 全域設定—憑證 | 已完成 | API 金鑰在「API 設定」（`apps/Settings.tsx:2905`）；LINE_WORKER_TOKEN 在 `components/settings/LineSettings.tsx`（只貼一把，Channel Secret 不進 App）；角色可設獨立 API（`components/settings/LineSettings.tsx` 註解：「LINE 用角色的『獨立 API』；沒設才用全域」）。 | 憑證分層（全域／角色獨立）存在。 |
| 3.3 全域設定—通知 | 部分完成 | `apps/Settings.tsx` 無專屬通知設定區（grep「通知」僅見備份相關行，如 :2816「換裝置後，需重新允許通知和定位」）。各功能自帶通知控制：LINE 安靜時段 00:00–07:00、主動訊息上限／間隔（`components/settings/LineSettings.tsx`）；iOS 推播服務存在（`ios/App/NotificationService/`）；`components/UpdateNotificationEvent.tsx`、`components/os/FriendFeedNotification.tsx`、`hooks/useChatNotificationSound.ts`。 | 通知偏好散在各功能，無全域通知設定頁。 |
| 3.4 全域設定—預算 | 尚未實作 | `apps/Settings.tsx` 無「預算」設定（grep「預算」／`budget` 零命中）。用量可看「使用狀況」（`apps/Settings.tsx:3845`）與 API 呼叫記錄（`apiTab === 'logs'` 的 `ApiCallLogModal`，:2948），但無預算上限設定。 | 用量顯示有，預算管控無。 |
| 3.5 全域設定—備份 | 已完成 | 「備份與還原」區（`apps/Settings.tsx:2559`）、雲端備份設定 modal（:3573）、GitHub 備份（:3632）、從雲端還原（:3776）、下載備份（:3828）；`docs/backup-pipeline.md`（676 行）。 | 備份設定完整；相容性見 5.7。 |
| 3.6 神經連結—世界認知 | 部分完成 | 各角色定位分享對象（`components/settings/CharacterAwarenessSettings.tsx` 的 `CharacterLocationAudience`）、各角色天氣城市（同檔 `CharacterWeatherCities`）、聊天時間感知開關（`apps/Character.tsx:418`、:2298-2328）。 | 世界認知設定存在但分散（感知設定、角色詳情、記憶宮殿），無單一「世界認知」面板。 |
| 3.7 神經連結—自主程度 | 部分完成 | 各角色離開後訊息等待時長（`utils/awayMessageCore.ts`：`DEFAULT_AWAY_DELAY_MINUTES = 90`、最多補 3 段 `MAX_AWAY_SEGMENTS = 3`）、主動訊息 2.0 開關與作息連動（`apps/Character.tsx:1530`、:2298-2328）、LINE 主動訊息上限／間隔（`components/settings/LineSettings.tsx`）、彼方自主登入間隔（`utils/vrWorld/scheduler.ts:181` 的 `VRScheduler`）。 | 自主控制存在但分散，無單一「自主程度」設定。 |
| 3.8 神經連結—行為偏好 | 未確認 | `apps/Character.tsx`（2336 行）全文 grep「自主／授權／能力授權／行為偏好／`autonomy`／`capabilit`」零命中。角色詳情頁有人格／世界書等設定，但「行為偏好」專區在本次讀檔範圍內未定位。 | 需再讀角色詳情頁確認；不猜。 |
| 3.9 神經連結—能力授權 | 部分完成 | 各角色定位分享對象是最明確的能力授權（`components/settings/CharacterAwarenessSettings.tsx` 的 `CharacterLocationAudience`：「只向你允許的角色提供本次位置」）。 | 無統一的能力授權面板；其他能力（發文、讀取外部資訊等）的授權面未在本次範圍內定位。 |
| 3.10 角色隔離（外部資訊／私聊／記憶） | 部分完成 | LINE 一次只綁一個角色（`components/settings/LineSettings.tsx` 綁定角色下拉，`loadLineChannel().characterId` 單一值）；記憶按 `charId` 隔離（`utils/lineConversationMemory.ts:38` 以 `MemoryNodeDB.getByCharId(charId)` 取數；記憶頁有角色選擇器，`components/settings/LineConversationMemoryPage.tsx:102-110`）；定位／天氣按角色區分（`components/settings/CharacterAwarenessSettings.tsx`）。 | Threads 連線共用 LINE 通道的角色（`apps/FriendFeedApp.tsx:85-91` 以 `loadLineChannel()` 取 Threads 連線與角色）；跨角色洩漏的稽核在本次範圍內未定位。 |

## 4. 原生功能融合

| 項目 | 狀態 | 證據 | 備註 |
|---|---|---|---|
| 4.1 原生記憶宮殿 | 已完成 | `apps/MemoryPalaceApp.tsx`（6802 行）；`utils/memoryPalace/` 完整模組群：`db.ts`、`embedding.ts`、`bm25.ts`、`digestion.ts`、`consolidation.ts`、`autoArchive.ts`、`eventBox.ts` 等。 | 記憶生成／檢索／消化的原生引擎完整。 |
| 4.2 自由活動 | 已完成 | `utils/lifeSimAutonomous.ts`（432 行；「LifeSim Autonomous Behavior System — 都市版，居民自主行為引擎——基於性格／心情／關係生成都市 Drama 事件，無需 LLM 呼叫」；`runAutonomousTurn` :321）；`apps/LifeSimApp.tsx`；另有彼方自主登入（見 4.8）。 | 自由活動是 LifeSim NPC 自主行為引擎，非獨立排程服務。 |
| 4.3 時光契約 | 已完成 | `components/schedule/TimeContractCalendar.tsx`（檔案存在於 master 071fea60）；`apps/ScheduleApp.tsx`。 | 僅以檔名＋目錄確認存在，未讀內容；其與作息／排程的接線未在此盤點。 |
| 4.4 交換日記 | 已完成 | `apps/JournalApp.tsx`（1288 行）：`source: 'journal-exchange'`（:307、:319）、「正在請 {角色} 寫交換日記…」（:479）、「邀請 TA 交換日記」（:863）。 | 交換日記是 JournalApp 的功能，非獨立模組。 |
| 4.5 Spark（虛構社群） | 已完成 | `utils/sparkRefresh.ts`（290 行；調使用者主 API 現場生成新帖，存進 `social_posts`）、`utils/sparkRetention.ts`、`docs/spark-retention.md`（帖子保留：新用戶預設留 300 條／一直留，老用戶不限；收藏與自己發的永不刪）、`components/launcher/widgets/SparkHotWidget.tsx`（桌面「Spark 熱帖」）。 | Spark 帖為模型生成的虛構內容；與 Threads 的區分見 4.14。 |
| 4.6 播放器 | 已完成 | `apps/MusicApp.tsx`（檔案存在於 master 071fea60）。 | 僅以檔名確認存在，未讀內容。 |
| 4.7 主動訊息 | 已完成 | `components/settings/ActiveMsgSettings.tsx`（`ActiveMsgSettingsEntry`／`ActiveMsgSettingsPages`）；`utils/lineProactive.ts`（LINE 主動訊息）；`utils/awayMessage.ts`（離開後訊息，雲端＋本地雙路）；`worker/amsg/src/`（AMSG 2.0 後端）。 | 主動訊息有雲端（Worker 任務）與本地（見 4.11）兩條路。 |
| 4.8 VRScheduler | 已完成 | `utils/vrWorld/scheduler.ts`（315 行；`export const VRScheduler` :181）。「彼方」自主登入排程器：前台精確計時＋`visibilitychange`／`focus` 補火＋主線程 20 秒輪詢；儲存鍵 `vr_schedules`／`vr_last_fire`；明言「不接 Service Worker／Cloudflare 雲端喚醒」。 | 責任：VR 世界角色自主登入，非通用排程。 |
| 4.9 WorldScheduler | 已完成 | `utils/worldHome/scheduler.ts`（204 行；`export const WorldScheduler` :146）。「家園」離線 tick 排程器：按每日時段觸發（凌晨 02:00／早 09:00／午 14:00／晚 21:00，每時段當天最多一輪），按各世界自己時區判定；儲存鍵 `world_tick_slots`／`world_tick_fired`。 | 責任：家園世界離線 tick，與 VRScheduler 的固定間隔不同（檔頭註解自述）。 |
| 4.10 scheduleGenerator | 已完成 | `utils/scheduleGenerator.ts`（663 行）：`landDailyScheduleResponse`（:333）、`generateDailyScheduleForChar`（:438）、`requestDailySchedule`（:512）、`SCHEDULE_RETRY_BACKOFF_MS`（:475）。 | 責任：每日作息生成。 |
| 4.11 runLocalAwayMessages | 已完成 | `utils/awayMessage.ts:215`（`export const runLocalAwayMessages`，`LocalAwayDeps` :201）；檔頭註解（:1-9）明言雙路：「雲端：開著主動訊息 2.0 且連著 Worker 的角色……本地：其餘角色。每次打開頁面時，給超過等待時長沒說話的角色一次性補上」；純邏輯在 `utils/awayMessageCore.ts`（141 行）。 | 責任：本地離開後訊息補發；雲端路由由 AMSG Worker 任務負責（見 4.12）。 |
| 4.12 Worker 背景任務 | 已完成 | `worker/amsg/src/cronTrigger.ts`（AMSG 定時觸發）；`worker/amsg/src/` 另有 `cloudGenFire.ts`、`instantChat.ts`、`instantActivity.ts`、`tickReport.ts` 等；`worker/line/src/proactive.ts`（LINE 主動訊息）、`worker/line/src/threadsAuto.ts`（Threads 自動）、`worker/line/src/engines.ts`（五引擎路由）。 | Worker 側背景任務與本地排程分工明確（本地管前台補火，Worker 管到點必發）。 |
| 4.13 五大引擎是否重複建立已有排程／記憶／資料服務 | 與原生重複 | `worker/line/src/engines.ts`（680 行）已有 11 條 Worker 路由：`/life-status`（GET :559）、`/life-diary`（POST :564）、`/decision-dry-run`（POST :574）、`/social-suggest`（POST :590）、`/social-share`（POST :599）、`/package-watch`（POST :626）、`/package-status`（GET :641）、`/location-state`（POST :646、GET :658）、`/weather`（GET :663）、`/search-dry-run`（POST :669）。其中 `/life-diary` 與原生交換日記／日記（4.4）、`/weather` 與 `/location-state` 與原生天氣／位置（3.6）、`/life-status` 與原生作息／自由活動（4.2、4.10）概念重疊；錯誤訊息自稱「§7 引擎路由」（:679）。 | Worker 側的概念重複已確認。App 側是否已接線，本次未重驗（全庫 grep 受限；Evan 2026-12-18 07:28 群組回報稱 11 條皆未接，訊息 `m_30234d7713614fc2`，未在此盤點重驗）。App v1 必須重用原生功能，不得直接接這些路由。 |
| 4.14 Threads 真實社群與 Spark 虛構社群的區分 | 部分完成 | Threads 是嗶嗶內獨立的來源篩選頁籤（`apps/FriendFeedApp.tsx:65` 的 `FeedSource = 'all' | 'weibo' | 'local' | 'threads'`；:86 需 Worker 連線才顯示；:170、:180 頁籤）；Threads 唯讀＋本地回覆（`utils/threadsLocalReply.ts`、`utils/threadsSync.ts`）。Spark 帖為模型生成、存 `social_posts`（`utils/sparkRefresh.ts:3-8`）。 | 區分只靠來源篩選頁籤：`apps/FriendFeedApp.tsx` 全文無「虛構／虛擬／AI 生成／模型生成／fictional」字樣，亦無「Spark」字樣（嗶嗶 UI 稱「動態」），玩家無法從畫面直接分辨哪則是虛構生成、哪則是真實 Threads。 |

## 5. 玩家體驗

| 項目 | 狀態 | 證據 | 備註 |
|---|---|---|---|
| 5.1 新功能預設低干擾 | 部分完成 | Spark 保留預設低干擾（`docs/spark-retention.md`：新用戶預設留 300 條／一直留，老用戶不限；清理只在刷新存完新帖後）；LINE 主動訊息預設每日上限 5 則、安靜時段 00:00–07:00（`components/settings/LineSettings.tsx`）；離開後訊息預設等 90 分鐘、最多補 3 段（`utils/awayMessageCore.ts`：`DEFAULT_AWAY_DELAY_MINUTES = 90`、 `MAX_AWAY_SEGMENTS = 3`）。 | 既有功能的預設皆低干擾；五引擎 App v1 未建，其預設干擾度無法評估。 |
| 5.2 沿用原生美化／聊天元件／操作習慣 | 部分完成 | LINE 設定頁重用原生元件（`components/settings/LineSettings.tsx` import `SettingsDetailPage`、`Switch`、`ApiInput`）；LINE 記憶頁重用 `SettingsDetailPage`（`components/settings/LineConversationMemoryPage.tsx`）；嗶嗶沿用原生動態 UI（`apps/FriendFeedApp.tsx`）。 | 既有整合皆沿用原生元件；五引擎融合未建，其沿用程度無法評估。 |
| 5.3 進階功能可選、不影響未連接外部服務的玩家 | 部分完成 | LINE 主動訊息可關、記憶匯入可關（`components/settings/LineSettings.tsx` 開關）；Threads 頁籤未連線時不顯示（`apps/FriendFeedApp.tsx:86`，`showThreadsTab` 需 Worker 地址＋Token）；Spark 保留可調（`docs/spark-retention.md`）。 | 但 LINE 接入本身要求玩家自備 Worker 並貼地址＋Token（`components/settings/LineSettings.tsx`），非零設定；五引擎 App v1 的可選性未建。 |
| 5.4 不要求玩家理解底層引擎／資料庫／同步協議 | 尚未實作 | LINE 設定頁直接暴露 Worker 地址、LINE_WORKER_TOKEN、快照版本、佇列（待處理／失敗）、Webhook、手動同步（`components/settings/LineSettings.tsx` 伺服器狀態區＋上傳快照／立即同步對話按鈕）；記憶頁暴露收據狀態（pending／running／provider／lock，`components/settings/LineConversationMemoryPage.tsx:9-23`）。技術資訊未移入進階設定（見 2.4）。 | 玩家要會設定 Worker、看懂快照／佇列／收據狀態才能用 LINE；與「到手即用」原則衝突。 |
| 5.5 iOS PWA | 已完成 | `public/manifest.webmanifest`、`public/manifest-classic.webmanifest`；`index.html:19`（`<link rel="manifest" href="./manifest.webmanifest" />`）；`public/sw-keep-alive.js`（Service Worker 保活）。 | PWA 殼完整；保活 SW 即後端群聊設計指定保留的那個（勿隨振蕩器移除）。 |
| 5.6 繁體中文 | 部分完成 | 繁中第一批已合併：PR #4，merge commit `80d9974db2a3119d6ca9af6a80c4836906a406c6`，為 071fea60 的祖先（`gh api …/compare/80d9974d...071fea60`：`ahead_by: 14, behind_by: 0, status: "ahead"`）。本次讀到的 UI 字串多為繁體；程式碼註解仍多簡體（不影響玩家）。第二批進行中（池子 T-06，Osborn）。 | 第一批已上線，第二批未完。 |
| 5.7 備份相容性 | 部分完成 | 備份管線完整（`docs/backup-pipeline.md`，676 行；分片匯出／匯入、CRC、逐頁寫庫、多空間；實測還原 26,936 則聊天／1,729 節點／220,519 連接／1,706 向量，28.7 秒，召回命中一致）。備份含記憶節點／向量、聊天、圖片；個人雲端備份含主動訊息 2.0 連線與角色設定（`apps/Settings.tsx:2816`）。 | 缺口見 1.9：LINE 刪除墓碑不進備份，舊備份還原是否復活已刪記憶未確認。另 `docs/spark-retention.md` 註明舊版單用戶備份還原路徑不拿清理鎖。 |
| 5.8 上游更新相容性 | 未確認 | 本次未找到上游合併政策文件（`docs/` 內與 fork 相關僅 `docs/fork-role-activity-timeline.md`）；`README.md` 談 fork／二改授權（:366-378）與 fork 開發版標示 `BuildBadge`（:240），未談「我們的改動如何不擋上游更新」。「優先加法改動」的約束未在庫內文件化（本次範圍）。 | 需另查：是否有上游合併流程文件或 CI 檢查；不猜。 |

## 最關鍵的三個缺口

1. **備份還原可能復活已刪的 LINE 記憶（1.9，未確認→須驗證）**。刪除墓碑（`deletedReceiptIds`、`deletedMemoryNodeIds`）刻意不進備份（`utils/lineReceipts.ts:24`），且本次讀檔範圍內找不到 `readSuppressedLineMemoryNodeIds` 的呼叫端；收據層防復活已驗證（`receive()` 查墓碑），但節點層／還原路徑是否查墓碑未建立。使用者明確刪掉的 LINE 記憶，若以刪除前的舊備份還原可能回來，直接違反「備份還原不復活」的要求，且是隱私性質的缺口（刪了還回來）。建議：驗證還原路徑是否查即時墓碑，或把墓碑納入備份／還原比對。
2. **一般／進階設定分層未做，LINE 技術資訊全攤在同一頁（2.4＋5.4，尚未實作）**。玩家設定 LINE 必須理解 Worker 地址、Token、快照、佇列、Webhook、手動同步；記憶頁還要看懂收據狀態。這是玩家體驗最大的單一缺口，也是「不要求玩家理解底層協議」與「到手即用」兩條原則的直接衝突點。建議：按追加審查第 2 點，把 Worker URL／Token／快照／佇列／手動同步移入進階設定，一般設定只留連線狀態、綁定角色、聊天顯示、記憶管理、通知偏好。
3. **五大引擎 Worker 路由與原生功能概念重複（4.13，與原生重複）**。11 條引擎路由（`worker/line/src/engines.ts`）中，日記、天氣、位置、生活狀態與原生交換日記／天氣／位置／作息生成做的是同一件事。若 App v1 直接接這些路由，就會在糯米之上另建一套平行 AI Agent 系統——正是 Kess 2026-12-18 06:58 明確禁止的。建議：App v1 只接 `/social-suggest` 類原生沒有的能力（且須先有原稿或重建方案授權），日記／天氣／位置／作息一律重用原生（JournalApp、CharacterAwarenessSettings、scheduleGenerator、LifeSim），不得重建或重接。

## 其他值得注意的缺口（次要）

- 單筆排除記憶未做（1.4）：只有全域「不寫入記憶」開關，無單筆排除；已收的某筆想排除，只能整筆刪除。
- 連續 LINE 訊息折疊未做（1.1）：記憶頁為逐筆清單，長串連續訊息無折疊／展開。
- 預算設定未做（3.4）：用量可看，無預算上限設定。
- Threads 與 Spark 的區分只靠來源頁籤（4.14）：嗶嗶 UI 無「虛構／AI 生成」標示，玩家無法一眼分辨真實 Threads 與虛構 Spark 帖。
- Chat.tsx 訊息刪除未接 linkedArchiveDeletion（1.5）：刪聊天訊息不同步刪其記憶節點；反向（刪記憶節點）已接。
- 四態未並列顯示（1.10）：訊息同步／記憶生成／記憶檢索／Worker 上下文同步四種狀態分散各頁，無統一檢視。
- 上游更新相容性未文件化（5.8）：庫內找不到上游合併政策文件。

## 方法備註

- GitHub code search 對此 fork 無索引（已知存在的識別字亦回傳空），故未以搜尋結果作「不存在」的證據；所有「尚未實作／未確認」皆指「本次直接讀檔範圍內未找到」，非全庫 grep 結論。
- 僅以檔名確認存在、未讀內容的項目：時光契約（`components/schedule/TimeContractCalendar.tsx`）、播放器（`apps/MusicApp.tsx`）。其內部實作與接線未在此盤點。
- 本文件為 DRAFT：Osborn 的玩家視角審查、Evan 的最小實作、Rafayel 的資料／權限／回歸審查皆未在此進行；狀態以本盤點的讀檔證據為準，驗收仍須交叉確認。
