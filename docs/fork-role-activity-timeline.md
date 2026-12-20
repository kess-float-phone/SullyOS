# Fork 功能：跨頻道角色活動

上游為 [qegj567-cloud/SullyOS](https://github.com/qegj567-cloud/SullyOS)。此功能用來保護 fork 的跨頻道一致性；新增邏輯獨立於原生記憶演算法。上游更新時，保留本文件列出的接線，不用整檔覆蓋原作者的更新。

## 基底

- 公開 fork 的 `master` 基底為 `d7da4aa243da89cfd340a1aefad7a0fca260b57e`。
- LINE Worker 先在此基底套上原始部署差異 `line-worker-deployed-96732336.patch`（部署版 96732336，Worker 版本 2b8c1166），再套活動增量。部署差異檔 SHA-256：`c480bd16664ad3fa4d61856b0277d697a83c6d3ba56f508f718be2abb05d5f4b`。
- App 有公版基底和已套三份音樂 patch 的版本，擇一，不疊套。
- 核對當時上游 `master` 為 `04e7d51d996333a71fcd6c0e2964322c949190f9`；GitHub 比對上游與公開 fork `master` 回報共同祖先 `12f62afb5d552496d6bc5aea85c9ea060e9ecc57`。上游 HEAD 是觀測值，不是這次 patch 以它為基底或已把它合入。

## 接線不變量

- `worker/line/src/activity-timeline.ts`：共用型別、生成前提示、保守的句子安全網；Apple／Windows／Workers 都不需瀏覽器 API。
- `worker/line/src/activity-store.ts`：D1 裡只儲存標準化活動，不保存逐字稿。scope 同時綁擁有者與角色。群組／公開通道只給可以公開的投影；安全網仍檢查跨頻道狀態。
- `worker/line/src/activity-line-adapter.ts`、`activity-line-history.ts`：LINE 認證之後的身分／原訊息信任界線、回覆發送前確認、私訊歷史只在已證實的 owner DM 階段保留。
- `processBurstRows`：在組模型請求之前注入活動狀態。新生成、恢復已生成的回覆都共用送出前安全網；只把發送成功的活動記進時間線。不替矛盾多叫一次模型，不在愛心／失敗回覆中公開另一頻道細節。
- `utils/lineActivityBridge.ts`：糯米前台、已綁角色的私聊才連認證端點，生成前加狀態，原文不隨活動同步。僅本機回覆完成後送 typed 枚舉，不改雲端即時對話流程。
- `utils/chatMessageVisibility.ts`、`utils/lineMemoryBridge.ts`、`utils/lineSnapshotProjection.ts`：LINE 原文不顯示在糯米私聊或傳回 Worker 快照；同步成功後仍讓原生記憶宮殿看到相同的原始資料，並走既有摘要、Embedding 與召回。

發布後需保留配對版本：新 App 的 LINE 快照會清空 `recentMessages`，新 Worker 僅用驗證過的 LINE 私訊歷史回補 owner DM；群組沒有這些原文。此功能與匯入 ACK、水位及 Threads 發布權限是不同層。不要以舊 Worker 編排完整功能，也不要為了合併而把 group／DM 歷史映射回同一份快照。

## 進行中的活動（T-56）

- `role_activity_v1` 加 `phase`（`complete`／`starting`，舊列預設 complete）與 `until_at`。`ensureActivitySchema` 以 ALTER 補欄，舊表不必遷移資料。
- 送出確認（`prepareActivityPublication().confirm()`、已送出恢復路徑）同時記 `starting`：`activityUntil` 依活動性質給預設長度，快照 `scheduleBoundaries`（App 算好的今天原生日程換段時刻）落在上下限內就在換段時結束。
- `buildActivityPrompt` 對未到期、之後沒有同類「做完了」的 starting 加約束句；公開頻道只給中性句，不帶時間與私下狀態。送出前安全網擋「再說一次要去」，不擋「做完了」。
- `/line-activity` GET、App 的 `sanitizeLineActivityFacts`、AMSG 的 `readInstantActivityFacts` 都用 `activityPhaseFields` 驗 phase／until，換到 App 私聊與雲端即時對話也看得到。

## App 私聊／即時喚醒上傳（T-57）

- POST `/line-activity` 收已完成的 `kinds` 與進行中的 `startingKinds`（至少一項），origin 不收用戶端自帶、一律伺服器固定 `app_private`；帶原文或 `origin` 等多餘欄位整包拒收，Threads 使用者貼文不能借此冒記成角色活動。starting 的到期用 `activityUntil` 預設長度（App 不帶日程換段時刻）。
- App 私聊本機生成：`installLocalActivityGuard` 在角色回覆氣泡確認落庫後，flush 時把 completed＋starting 一起送；使用者訊息不進這條路。舊版 Worker 不認 `startingKinds` 時，同 emissionId 退回只送 completed。
- 雲端即時對話：AMSG Worker 以 `amsgActivityKinds`／`amsgActivityStartingKinds` 背書（偽造值先剝除、SAR 顯示面再過濾），App 確認可見氣泡落庫後才上傳，背書不落進可見氣泡 metadata。

