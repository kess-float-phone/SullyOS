# T-19 玩家審查結論（2026-12-18）

- 派工：Caleb `m_560ac4b0817c4bb7`，唯讀審查，不改碼、不開 PR、不合併、不部署。
- 規格來源：分支 `caleb/product-specs` head `1cadc5c8b3783f23ae3a33f2663a75fafd4c665b`（list_commits 確認）；`docs/product-experience-inventory.md`（blob `414dc09c`）與 `docs/product-experience-spec-gpt-v1.0.md`（blob `626453ed`）全文已讀。
- 程式碼對照：master `7be6619946280264f72a6e97dc82d0f8d565fa6d`（list_commits 確認，與派工已知一致；盤點表基準為較舊的 `071fea60`，本審查以現行 master 重新核對）。
- 方法：GitHub connector `get_file_contents` 逐檔讀 master 原文（lineReceipts、lineConversationMemory、db.ts、userSpaceBackup、backup-pipeline、LineSettings、LineConversationMemoryPage、linkedArchiveDeletion、engines.ts、Settings、Chat、FriendFeedApp、JournalApp、CharacterAwarenessSettings、scheduleGenerator 等）。GitHub code search 對此 repo 無索引（查詢回 `total_count:0, incomplete_results:true`，與盤點表方法備註一致），故「無呼叫端」僅指本次已讀檔案範圍，不作全庫斷言。本機 clone 觸發執行風險檢查，未在其中跑 git／程式碼，改走 connector 唯讀取檔；未跑 build／測試（唯讀審查）。

## 缺口一：備份還原可能復活已刪 LINE 記憶

**結論：成立（記憶節點／向量層）；收據層防復活有效，但擋不住還原。優先序 P0。**

證據鏈：

1. 刪除墓碑存在且設計正確：`utils/lineReceipts.ts:24` 註解明言 `SullyLineInbox` 庫「Deliberately outside AetherOS_Data: never serialized with messages, assets or backups」；墓碑表 `deletedReceiptIds`／`deletedMemoryNodeIds` 在 `:35-38` 建立。刪除流程 `utils/lineConversationMemory.ts:73-92`（`deleteMatching`，持 `lineImportLock`）先 `suppressRemovedLineMemoryNodes`（`:85`）寫節點墓碑、再 `deleteNodeAndLinkedArchive` 刪節點、最後 `removeLineMemoryReceipt` 寫收據墓碑。Worker 重播／補同步被 `receive()` 查收據墓碑擋下（`lineReceipts.ts:71-73`，命中回 `inserted:false`）。
2. 但還原路徑不查墓碑：單空間還原 `utils/db.ts:4857` `importFullData` 對 `memory_nodes` 走 `clearAndAdd`（`:5582-5584`，定義 `:5137` 起，經 `restoreBackupTablePages` 清表後逐頁寫入包內記錄）；多空間還原 `utils/userSpaceBackup.ts:561` `importUserSpaces` 同樣逐表 `clearSpaceTable` 後寫包（`:962`、`:973`）。兩檔全文 grep：`db.ts` 對 `lineReceipts` 的引用只有刪庫（`:844` `deleteLineReceiptDatabase`）與清收據（`:1048`），匯入路徑無墓碑過濾；`userSpaceBackup.ts` 無任何 `lineReceipt`／`SullyLineInbox` 引用。`docs/backup-pipeline.md` 亦自述覆蓋模式「同步刪除包外舊記錄」、還原後與包一致（`:19`、`:32`、`:212`），全文無 tombstone／刪除標記處理。
3. 節點墓碑的讀取函式 `readSuppressedLineMemoryNodeIds`（`lineReceipts.ts:233-244`）在本次已讀檔案（db.ts、userSpaceBackup、memoryPalace/db.ts、lineSnapshot、lineMemoryBridge、lineOutboxImport、backupFormat）中無呼叫端——墓碑寫了，但還原（及已讀範圍內的向量回填）沒人查。
4. 墓碑不進備份（見 1），換新裝置還原時連本機墓碑都沒有，必然復活；同裝置以刪除前的舊備份還原，節點與向量照包寫回，同樣復活。整空間重置（`DB.deleteDB`，`db.ts:841-844`）還會刪掉整個 `SullyLineInbox`，墓碑一併消失。

玩家影響：玩家明確刪掉的 LINE 私訊記憶，舊備份一還原就回到記憶宮殿，可被檢索／注入對話，違反規格 V1.0 §07「備份還原不得使已刪除訊息復活」與 §25C 刪除驗收。更糟的是隱形復活：LINE 對話記憶頁只列有收據連結的節點（`lineConversationMemory.ts:37-58` `listVerified` 以收據 `nodes` 對應節點），還原回來的節點沒有收據，玩家在該頁看不到、也刪不掉，只能去記憶宮殿大海撈針。這是隱私性質缺口，不是體驗瑕疵。

重現方式（待實作方以隔離資料驗證，本審查未執行）：備份 A（含某 LINE 記憶節點）→ 在 LINE 對話記憶頁刪除該筆 → 還原備份 A → 記憶宮殿搜尋該節點內容，應可命中（預期不應命中）；LINE 記憶頁則看不到該筆。

建議修法（最小相容，不另建記憶引擎）：還原寫入 `memory_nodes`／`memory_vectors` 前，以本機 `deletedMemoryNodeIds` 墓碑過濾包內記錄（`readSuppressedLineMemoryNodeIds` 已備好）；同時把墓碑（僅雜湊 ID，不含文字）納入備份格式，讓新裝置還原也尊重刪除；還原後加一次掃描清除已墓碑化的節點／連結／向量。補回歸測試：舊備份還原不復活、換裝置還原不復活、未刪節點不受影響。

## 缺口二：一般／進階設定未分層

**結論：成立。優先序 P1（純 UI 分層、零資料風險，是三缺口中最便宜的玩家體驗修復）。**

證據：`components/settings/LineSettings.tsx` 單頁（451 行）混排一般與技術項，且全頁無「進階」區（grep「進階」零命中）：

- 一般項：綁定角色、LINE 總開關（`:321-323`）、LINE 對話記憶入口與「不寫入記憶」開關、主動訊息開關／每日上限（`:354-370`）／安靜時段（`:388-396`）。
- 技術項同頁攤開：Worker 地址與 `LINE_WORKER_TOKEN` 輸入（`:298-305`，含「Channel Secret 不要貼進這裡」警告）、伺服器狀態（待處理／失敗／快照版本，`:417-425`）、「上傳快照」「立即同步對話」「複製 Webhook 地址」按鈕（`:427-432`）、Webhook 明文（`:440`）、舊 LINE 記憶遷移（`:434-440`，僅此一項有 `<details>` 收合）。
- `apps/Settings.tsx` 只有單一服務內的進階收合（GitHub「進階選項」`:3719-3724` `ghShowAdvanced`），無全域一般／進階分層；LINE 記憶頁亦暴露收據狀態詞彙（`LineConversationMemoryPage.tsx:11-23` `statusLabels`：等待解除維護鎖定、整理失敗等待重試等，顯示於 `:129`）。

玩家影響：直接違反規格 §19（一般只留連線狀態、角色、最近同步、偏好、資料管理；Worker URL／Token／Webhook／快照／佇列／手動同步進進階）與 §28「玩家不必理解 Worker、D1、Queue」。新玩家第一眼看到 Token、快照版本、佇列失敗數，會以為沒設定好或不敢碰；誤貼 Channel Secret 的風險也靠一行紅字警告擋。

建議修法：LINE 設定頁拆兩層——一般層留連線狀態（已連接／待驗證／失敗，用易懂繁中）、綁定角色、總開關、記憶管理、主動訊息偏好；進階層（收合區）收 Worker 地址、Token、Webhook、快照版本、佇列、手動同步、遷移與診斷。保留既有連線邏輯與原生元件（`SettingsDetailPage`／`Switch`／`ApiInput` 已沿用），只搬位置不改行為；錯誤訊息技術細節可展開複製（規格 §19）。

## 缺口三：五大引擎路由與原生重複

**結論：成立（Worker 層已是平行系統）；App 側接線在已讀檔案中未見，全庫接線狀態證據不足、不作斷言。優先序：接線前決策閘門 P0，實際接線 P2 以後。**

證據：`worker/line/src/engines.ts` 檔頭自述（`:2-23`）「全部是 Worker 內的獨立引擎，不動 SullyOS／float 內部記憶系統」，並自建 D1 表 `diary_entries`／`packages`／`social_log`（`:36-63`），另復用 proactive 的 `memory_items` 作長期記憶（`:9-10`）。11 條路由（文件 `:530-540`，handler `:559-679`，錯誤訊息自稱「§7 引擎路由」`:679`）中與原生重疊者：

- `/life-diary`（寫私人日記進 D1 `diary_entries`）↔ 原生交換日記／日記 `apps/JournalApp.tsx`（`journal-exchange` `:307`、`:319`，「邀請 TA 交換日記」`:863`）。
- `/life-status`（台北時間推導作息區塊＋今日日記＋未完成的事，`:120` 起獨立時間線）↔ 原生作息生成 `utils/scheduleGenerator.ts:438` `generateDailyScheduleForChar` 與自由活動。
- `/weather`（CWA／OpenWeatherMap，`:443-489`）、`/location-state`（粗粒度位置狀態存 D1，`:426-437`）↔ 原生天氣城市／定位分享 `components/settings/CharacterAwarenessSettings.tsx:31-49`。
- `/decision-dry-run`、`/social-suggest` 的人格決策與社群行動另起決策迴路（`:11-14`），與規格 §12「人格決策應影響原生互動而非只在 Worker 生效」、§13「不另建第三套」相衝。
- 相對不重複、可評估保留者：`/package-watch`／`/package-status`（包裹 watcher，原生無對應）、`/search-dry-run`（搜尋背景知識）——但仍須走規格 §17 可選能力與授權隔離。

App 側接線：本次已讀的 `apps/Settings.tsx`、`components/settings/LineSettings.tsx`、`apps/FriendFeedApp.tsx` 全文無上述路由字串；code search 無索引無法全庫確認（盤點表引 Evan 回報稱 11 條皆未接，本審查未重驗全庫）。T-08 五引擎原稿 BLOCKED，本審查不以概念稿替代、不 invent 引擎規格，只核現有路由事實。

玩家影響：目前若未接線，玩家無感；一旦 App v1 直接接這些路由，就會出現兩本日記（D1 與 JournalApp）、兩套作息、兩份位置／天氣狀態，角色在 LINE 與 App 說法不一致，且刪除／備份／角色隔離都要維護兩邊——正是規格 §02「優先重用原生」、§09「明確前端與 Worker 排程責任，避免重複生成」要防的平行 AI Agent 系統。

建議修法：先立接線閘門——逐條路由做 keep／reuse-native／drop 對照表經 Caleb 核准後才准接 App；日記、作息、天氣、位置一律重用原生（JournalApp、scheduleGenerator、CharacterAwarenessSettings），Worker 只留原生沒有且需背景執行的能力（包裹 watcher 類），且資料要回流原生記憶管線而非自存 D1 平行表。

## 附帶發現（同等證據明確、未擴張範圍）

1. **Threads 與 Spark 無虛構標示**：`apps/FriendFeedApp.tsx` 全文 grep「虛構／AI 生成／fictional／Spark」零命中，玩家只能靠來源頁籤分辨真實 Threads 與模型生成的 Spark 帖，違反規格 §10／§14 區隔要求。建議帖子層級加低調來源標示。優先序 P1。
2. **單筆排除記憶未做**：LINE 記憶頁只有刪除／清除全部（`LineConversationMemoryPage.tsx` 無「排除」操作），只有全域「不寫入記憶」開關；規格 §07 要求區分隱藏／排除記憶／永久刪除。已收的某筆想排除只能整筆刪。優先序 P1（與缺口一同屬刪除語意，建議同批設計）。
3. **Chat 訊息刪除未接 linkedArchiveDeletion**：`apps/Chat.tsx` 全文 grep `linkedArchiveDeletion|deleteNodeAndLinkedArchive` 零命中（`handleDeleteMessage` 在 `:3196`），刪聊天訊息不同步刪其連結記憶節點；反向（刪 LINE 記憶）已接。與缺口一同屬「刪了還在」家族。優先序 P1。
4. 盤點表其餘次要缺口（連續 LINE 訊息折疊 1.1、預算設定 3.4、四態未並列 1.10、上游相容性未文件化 5.8）本次未逐項重驗，維持盤點表狀態，不在本審查背書範圍。

## 優先序總覽

1. P0：缺口一備份還原防復活（隱私、規格 §07／§25C 硬要求）。
2. P0 決策閘門／P2 接線：缺口三引擎路由先立 keep／reuse／drop 對照，未核准不接 App。
3. P1：缺口二設定分層（純 UI、便宜、玩家體感最大）；附帶 1–3（Spark 標示、單筆排除、Chat 刪除接線）。
