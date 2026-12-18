# T-52（P1-1）：Worker 記憶綁定隔離與遷移提案

狀態：供 Caleb 先審。基底 `29c7da1be62cd5490bc9f560ed84f2bbd1f57aa3`；本切片不接線、不移轉或刪除正式資料、不改 App 原生記憶引擎。

## 現況與範圍

- `worker/line/src/proactive.ts`：現行 `memory_items` 以全域 `id` 當主鍵；同 ID 可更新舊列，而 `listMemoryItems`、`listMemoryContext` 未按綁定隔離。影響既有 `/memory-sync` GET/POST 和主動決策。
- `worker/line/src/engines.ts`：生活狀態讀取；人格決策的 remember、社群分享記住笑點寫入。跨模型請求的操作應保存開始時的綁定，不能到寫入時重讀並改掛到新綁定。社群外部傳送及日記本身不在此切片擴張。
- `worker/line/src/db.ts` 已有 `line_bot_config.memory_epoch`；首次鎖定擁有者、管理員重設擁有者或角色換綁會輪轉，重存同一角色不應另自創世代。不重用 LINE 原生匯入的 cutover 作為本表遷移證據。固定基底全庫檢索未發現第一方 App 呼叫 `/memory-sync`；通用部署或第三方舊客戶端仍可能呼叫，不能假定不存在。

## 建議契約

1. 以同一獨立 Worker/D1 部署為資料邊界，邏輯鍵採 `(character_id, memory_epoch, id)`，同 ID 可在不同角色或世代獨立存在；不讓舊列佔住新綁定的 ID。索引以 `character_id, memory_epoch` 起首，支援時間增量及 active context。保留對外原始 `id`，不把複合儲存鍵當成跨裝置或 App 記憶 ID。
2. 所有讀、更新、刪除及插入同時比對當前設定列與請求／作業開始時綁定。來源是已驗證 Worker 連線／服務端設定，不信任 item 自填欄位；每一 SQL statement 自身需有當前綁定條件，不可只靠先 SELECT 再非條件式 UPDATE/INSERT。換綁在既有設定更新中輪轉 epoch，失效不需掃表。缺綁定、世代不符或 schema 未備妥，不回退全域查詢。
3. `/memory-sync` 維持原路由；建議用由已驗證連線取得、與目前 character/epoch 關聯的不透明綁定版本，GET/POST 都比對，避免尚未送達的舊裝置批次寫進新空間，讀取游標也不得跨 epoch 沿用。舊呼叫者缺版本應明確拒絕該記憶讀寫，不應自動歸屬當前角色；相容訊息及是否需要啟用前通知既有外部客戶端待 Caleb 確認。
4. 區分三種情形：①其他角色或歸屬不明列：不讀、不寫、不自動歸屬；②世代已失效：靠 epoch 自然排除，不改成刪除，換回同角色也不恢復舊列；③明確永久刪除：只在可信身分範圍保留最小刪除標記，不能以較晚的 active upsert 復活，與其他角色同 ID 無關。現行 `status=deleted` 可被後續更新翻回 active；永久刪除不可沿用此行為。待 Caleb 定案永久標記的跨世代身分（例如經驗證擁有者與角色範圍，含換回同角色）與合法重新建立的 ID 規則；既有歸屬不明刪除列不得擅自回填或全域封鎖所有同 ID。

## 遷移、回滾及驗收

- 候選遷移：先把舊 `memory_items` 留在隔離的 legacy/quarantine 表，原表名建立具複合主鍵且欄位非空的新表；不將任何無法證明原始綁定的舊列寫入新版，不刪舊表或舊資料。此為同一條 Worker 記憶路徑換表，非第二個可用記憶系統。執行前先確認 D1 支援的原子遷移方式、索引命名與 schema 探測。正式切換不可讓舊 Worker 與 scoped 表同時提供記憶讀寫，否則舊版本仍會無條件讀整張表；回滾需先停用受影響的記憶讀寫，不直接退到未限定範圍的舊程式，不還原舊資料可見性。由 Caleb 審查並處理正式切換。
- 隔離驗收：同 ID 跨角色／世代並存、A→B→A、兩次換綁前後的舊批次、同角色重存不輪轉、擁有者重設、request 開始後輪轉、GET/context 皆無外溢、未綁定無寫入、legacy 不回填、永久刪除遇重送不復活且不影響其他角色；保留去重、時間排序、delta 與 unfinished 優先。另驗舊 schema/新版 schema、意外中斷、舊 Worker 不可在切換後讀 scoped 表。正式 PR 再跑方案對應測試、Worker bundle 和 App build。
- 本切片僅來源盤點及草案；無正式查詢、遷移、CI 或可上線的聲明。Caleb 核准遷移／相容邊界後，從本分支續做。

## Caleb 定案後的實作與發版邊界

- Worker `memory_items` 的邏輯主鍵仍是角色、世代、記憶 ID；實體欄位用 `item_id` 取代舊 `id`，API 仍回 `id`。這讓舊版 Worker 的全域 SELECT、UPDATE、INSERT 即使誤連新表也會失敗。新舊 Worker 仍不得同時服務這條記憶路徑。
- 經原本的 Worker 驗證後，外部同步客戶端用 `GET /memory-sync/binding` 取得不透明版本，每次同步以 `X-Memory-Binding` 送回；缺少回 `428 binding_version_required`，不符回 `409 binding_version_mismatch`。換綁後不可補上新版本重放舊批次，增量游標要重新起算。這是舊客戶端的破壞性變更；目前沒有第一方 App 呼叫這條路徑。原生 LINE 匯入及 App 原生記憶引擎不變。
- 永久刪除用獨立墓碑，鍵為已驗證擁有者、角色、記憶 ID，不含世代；未歸屬舊列不回填。墓碑在場時，同角色同 ID 不可復活，重建請用新 ID。這次不提供取消墓碑入口。日後若核准新增，必須由已驗證擁有者明確操作、不得直接公開被隱藏的舊內容，並留管理紀錄。
- 若設有 `LINE_OWNER_USER_ID`，須與 D1 已鎖定擁有者一致；缺少可信綁定或不一致就不接管舊列。手動還原 D1、移轉環境或換 channel，沿用既有的 `LINE_MEMORY_GENERATION` 輪替規則。
- 正式切換由 Caleb 審查及執行。先用隔離 D1 合成資料驗證；停舊 Worker 的記憶入口及相關背景路徑，將 `LEGACY_MEMORY_MIGRATION` 的 prepared statements 以單一 D1 `batch()` 執行。只隔離舊表、建立新表與墓碑，不複製、不刪舊資料。無舊表的新安裝可以初始化；有 legacy 表但缺新表或墓碑時停止，不猜測補造。不要把測試用的 SQLite BEGIN/COMMIT 傳給 D1。參考 [Cloudflare D1 交易說明](https://developers.cloudflare.com/d1/sql-api/sql-statements/#transactions)。
- 若需停止讀寫，用新版的 `LINE_SCOPED_MEMORY_DISABLED=true`，阻止舊 Worker 接手；停用不恢復舊資料可見性。本次未查詢或操作正式 D1。

## 切換操作手冊（僅供 Caleb 核准及執行）

**放行前**：記錄候選 commit／Worker bundle、目標部署與 D1 綁定、執行者、恢復負責人、核准窗口與 CI 三項結果；若同時有其他 LINE Worker 發版，先對齊最終候選版本並在隔離 D1 重跑。發版說明記載第三方同步客戶端須更新綁定版本協議及 428／409 的處理；依定案不逐一聯絡。備妥受控備份／書籤與保留方式，不把 Token、綁定版本、擁有者 ID 或記憶內容寫入報告。下述正式操作均未執行。

1. **先隔離流量，再切表。** 確認所有能接觸同一份 D1 的舊 Worker 入口、cron、Queue 消費者及在途任務已停用或排空；不能只停 HTTP 路由。記錄確認證據。若無法證實舊版本已退出，停止切換。
2. **唯讀確認結構，不讀正文。** 目標 DB 與預期綁定一致後，只檢查表名、欄位、鍵和索引。只遇到完整舊表，且不存在 `memory_items_legacy_t52`／新版墓碑表時，才使用候選版本的 `LEGACY_MEMORY_MIGRATION` 並由已授權工具以單一 D1 `batch()` 執行；不可拆成數次遠端命令。查到既有完整新版時不重跑；新安裝與半套結構各自處理，不能覆寫任何舊表。失敗先維持停用，確認整批是否回滾，不自動重試。
3. **新版先保持停讀寫。** 核對 legacy 表仍在、新表主鍵為 `(character_id, memory_epoch, item_id)`、墓碑主鍵為 `(owner_user_id, character_id, id)`。載入候選 Worker，記憶停用開關保持 `LINE_SCOPED_MEMORY_DISABLED=true`；用已驗證的 `GET /memory-sync/binding` 確認回 `503 memory_scope_disabled`。不要用正式記憶、真實對話或真實推送驗證。
4. **放行與觀測。** Caleb 核准移除停用開關後，先用已驗證的 metadata 請求確認 `GET /memory-sync/binding` 可用，不保存回傳版本。記錄候選版本、狀態碼、時間與結構檢核結果。舊客戶端缺版本回 428、失效批次回 409、隔離與墓碑行為以隔離合成資料的驗證為準；若出現非預期 5xx、結構或部署不一致，立即回到停用狀態。
5. **失敗只採停用或向前修復。** 重新設 `LINE_SCOPED_MEMORY_DISABLED=true` 並驗證 503；做不到就停止相關流量及背景消費，不讓任何舊 Worker 恢復這條記憶路徑。保留新表、legacy 表及墓碑。不得把隔離舊表改回可讀、直接還原舊版本或把較舊備份覆蓋現行墓碑；正式資料還原須另案核准並驗證刪除記錄不復活。
