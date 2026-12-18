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
