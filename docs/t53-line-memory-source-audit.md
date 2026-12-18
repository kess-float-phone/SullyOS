# T-53（P1-2）LINE 來源衍生記憶盤點
基底：0847b912e95d5e55ae992db1839c49c2da68cb13。此提交僅盤點，未接線、未操作正式資料，不能視為 T-53 完成。

| 路徑 | ID／來源證據 | 可安全處理範圍 |
| --- | --- | --- |
| App 原生匯入（utils/lineMemoryBridge.ts、utils/lineReceipts.ts） | 原生節點 ID 與本機收據關聯，非 Worker memory_items 的 ID。收據含驗證過的 eventId、scope、角色及重播指紋。 | 既有刪除保留節點墓碑、處理明確關聯的 archive、不以相似字串猜歸屬。沒有證據能把節點 ID 當 Worker item ID。 |
| App LINE 快照（utils/lineSnapshot.ts） | line:<characterId> 是 snapshotId，不是事件或 memory_items ID。現有 replayTombstones 來自刪除／排除指紋；排除恢復後可從快照移除。 | 此路徑應繼續保護原始 owner-DM 對話；不等於 Worker 主動訊息的 memory_items 已過濾，不應把所有快照項目當衍生 ID。 |
| 既有 Worker（worker/line/src/engines.ts） | remember 的 decision-${kind}-${uuid()} 僅留 source，沒有 eventId 或 relatedId。固定基底僅由 /decision-dry-run 路由呼叫，沒有第一方 App 呼叫者；不能因此推定無外部歷史資料。joke-${postId} 是社群貼文／分享，不是 LINE 事件。 | 沒有正向關聯證據的舊摘要只能保留現有隔離，不可按文字、時間、類型或整個前綴猜刪。 |
| Worker memory-sync（#62） | 全庫追查沒有第一方 App 寫入；line:<eventId> 是伺服器文件的 ID 範例。POST 墓碑比對單一明確 item ID，不會展開前綴或 relatedId。 | 僅能刪來源可證明的精確 ID；若將來有多個衍生 ID，須由寫入端建立精確來源映射，不能由刪除端猜。 |

## 接線前的兩項決策
1. App 已有排除後「恢復納入」（lineReceipts.ts:435–489）；#62 永久墓碑沒有解除入口。原生行為不能悄悄變成永久刪除；先決定暫時排除的 Worker 語意，以及無來源舊摘要如何處置。
2. /line-sync/binding 能核對角色與收件 scope，/memory-sync/binding 僅回不透明 token，未返回可與該收件比對的 scope。不能在 409、重新綁定或換擁有者之後重取 token 重送舊刪除。接線需證明命令與原事件屬於同一個已驗證擁有者、角色及 Worker；未證明就保留待確認、不送永久命令。

## 隔離驗收
- 合成精確 ID 一次及重送後保持墓碑；其他角色、其他擁有者與相似 ID 不受影響。
- 原始事件、可追溯摘要、回覆及已排除的重播需分別核對；未知來源保留、不猜刪。
- 測試已刪，以及排除→恢復；測試離線、刪除同步失敗、409、換綁與延遲重播；不要把本機完成標成 Worker 已完成。
- 保留糯米原生記憶核心不變，不碰正式 D1，不搶先接線。不為既無來源映射的資料補寫或清除歷史。

## 基底實測
- 0847b912：`lineConversationMemory` 12/12、`lineMemoryBackup` 13/13、Worker `memoryScope` 8/8，共 33/33。僅驗既有行為，尚非新接線的驗收。沒有執行對外請求或正式切換。
- 下一次先讀 Caleb 對排除語意及來源追蹤的決策，再從此分支接續；建置與新接線測試在可執行安全範圍確認後補齊。

## 接續：來源綁定 transport（基底 master 8c3a9685）
- Caleb 定案：永久刪除沿用 #62，不可逆；排除須另有可恢復的狀態；無來源舊摘要保留。只用寫入當時建立的精確事件／項目映射，不推測、不補歷史。
- 新增 App 的無接線 transport：以原始角色、本機綁定版本、Worker URL 與收據 scope 發送精確 ID；先由 Worker 核對同一設定快照，必須回傳相同 scope 才能 POST。離線可重試；409、換綁、舊 Worker 不回 scope 均等待確認，不換 token 重送。Worker 在 POST 再核對 scope，沿用 epoch 防護及既有精確墓碑。
- 這一片未連到設定頁或本機刪除事件，沒有改變運行中的 App 行為。下一步：確認可追溯的衍生寫入端，在該端原子保存來源映射；實作可回復排除與抗亂序命令；再接既有收據刪／排除／恢復，補本機持久化待同步與端到端合成測試。不得以舊摘要或原文建立新記憶，未確認來源不映射。
- 測試：App transport 4、Worker scope 9、對話記憶 12、備份 13，共 38/38。沒有使用正式 D1、正式 API、部署或合併主分支。

## 02:30 備援巡查接續：可逆決策儲存層
- 以本機 SQLite 驗證獨立 sidecar 的比較並更新：恢復時保留 revision，延遲的舊排除不得覆蓋新決策；角色、擁有者或世代改變即拒舊命令。從未寫入、移除或覆蓋 #62 的永久墓碑。
- 檔案：worker/line/src/lineDerivedVisibility.ts、worker/line/src/memoryScope.test.ts。定向測試 15/15（含相容性與兩條新增案例），前一個 checkpoint 的五個 Worker＋App 建置以 6 GiB Node 堆上限完成。sidecar DDL 尚未掛接任何正式路由或建表流程。
- 接續仍須把既有收據的已驗證來源映射到衍生寫入的精確 item ID，讓兩條讀取路徑依映射過濾，接上帶來源的命令／持久佇列及 App 刪除與恢復，補整條鏈與備份相容測試。不可改糯米原生引擎、猜測舊摘要、借用正式資料或提前部署。

## 恢復接續：精確來源映射骨架（未接線）
- 新增可獨立測試的 Worker 寫入層：僅接受呼叫端已驗證事件與原始綁定；D1 batch 原子保存 event ID → item ID 與新衍生內容，不做非原子 fallback。既有未映射項目不可補認、相似 ID 不展開；重送不覆寫內容、墓碑存在時不新增映射。另提供依同一綁定精確查找的函式。
- 隔離 SQLite、App transport、對話記憶、備份定向合計 42/42。包含原子失敗回滾、墓碑優先、舊資料不補認、相似 ID、不同事件與換綁隔離。
- 未掛到任何路由、建表流程、正式 D1 或 App 介面；不是可部署功能。下一步須在實際寫入端驗證來源（含目前環境／角色／擁有者）、防止一般寫入覆蓋已映射 ID，並接上兩條讀取路徑和恢復後的增量行為。永久命令交由 Worker 查證實際映射，不能只相信用戶端 IDs；App 離線待送、刪除／排除／恢復與綁定重確認仍未接。

## 02:58 備援巡查接續：寫入時核對 webhook 來源
- 原子寫入不再只依賴呼叫端聲稱已驗證。在同一個 D1 batch 內，兩條 SQL 都比對 Worker 驗簽後留下的 inbox 事件 ID、owner 私聊文字分類、sender／target 與當前 LINE scope。scope 由實際 Worker generation、資料庫 epoch、owner、角色及現有 cutover 規則算出；呼叫端仍必須保留原綁定，且只交出確實從單一事件衍生的內容。缺少證據（包括事件被清除）不寫新映射。
- 隔離測試：範圍 14/14、App 綁定 transport 4/4；完整 LINE webhook 測試 49/50，唯一的原繁簡提示詞斷言（index.test.ts:711）在未修改基底 65bd293 同樣失敗。合成測試另證實同批移除來源 scope 時不留下映射或內容。
- 仍未啟用路由、讀取或任何 DDL。接線需先限制一般寫入不可改掉已映射 ID；上下文和同步讀取必須共同過濾，恢復還要能被增量同步看見。不可把合併多則事件或含群聊／歷史資料的模型產出硬掛在單一事件上；尚無可證明的呼叫端時不得新增衍生記憶。未操作正式資料、未部署。

## 03:28 備援巡查接續：雙讀取過濾及一般寫入保護（未啟用）
- 同一精確來源 join 可供 Worker 上下文與 active delta 過濾，恢復以決策時間回到後續 active delta，不改原記憶列或永久墓碑。隔離 DDL 的更新防護使一般 upsert 不會覆蓋已映射項目，未映射項目仍可照常更新。測試 45/45。
- 尚未安裝 sidecar 或更新防護，現有兩條呼叫仍維持原查詢。Active delta 不代表既有接收端已撤回本機副本；App 仍須同步決策，並驗證恢復、分頁同毫秒及離線重播。永久事件刪除接線還須攔截刪除後才完成的衍生寫入，不能只刪當下列出的 ID。不得為了接線，把未證實來自單一事件的內容加入 Worker 記憶。
