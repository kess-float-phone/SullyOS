# T-11／T-13 獨立複驗
基準：SullyOS master 071fea60b9f862170eb6bc15495060ed87e3cfa1；受審提交 160d2b26b5445c03ef757a3ea1e9ecd933428825。
任務訊息：T-11 m_3835364585884a8f、T-13 m_f5272b841dc2401a。受審提交只新增兩份 notes；本回報也只驗原始碼和文件，未呼叫正式 API／D1、未改產品程式、未跑 build 或部署。

## T-11 原生功能盤點
狀態：CHANGES_REQUIRED（文件措辭；不等於產品缺陷）。14 項盤點的 86 個不重複檔案與 6 個目錄都存在，目錄以固定提交的子檔或匯入核對。主要入口可作盤點索引，但下列擴充判斷須修。

| 位置 | 查證與影響 | 建議修正 |
|---|---|---|
| 共通、README 193–198 | README 寫 App.tsx renderApp，實際 switch 在 components/PhoneShell.tsx:1031–1038；README 共五步 | 改文件的第 4 步位置，保留第 5 步為角色生成與世界書契約，不說四步 |
| #2 聊天室 | apps/GroupChat.tsx:579、1294、1317 走 buildGroupWorldbookRequest、buildGroupSharedScene 和 buildCoreContext；「一律 buildCharacterRequest」會誤導群聊接線 | 私聊依現有請求入口；群聊保留原生多人世界書、共享情境及角色區塊 |
| #5 社群 | docs/friend-feed.md:38 明定嗶嗶／好友圈當前為單一 public scope；舊圈封存；「按角色 ID 分圈」把身分／可見性和現行分圈混為一談 | 保留雙入口共資料及原生可見性，不重新建分圈 |
| #8 行程 | utils/dailySchedule.ts:68、docs/character-timezone.md:52,85：角色沒設時區會用裝置時間，使用者本地假日也是依裝置時區 | 寫為角色時區優先，補例外 |
| #9 通知 | docs/ios-native-push.md:29,73 的精簡承載適用 iOS APNs 路徑，不能概括全部傳輸 | 寫清楚限定 iOS 原生顯示承載 |
| #10 API 設定 | components/settings/DecisionModelSettings.tsx:11、docs/api-slots.md:7,24：決策模型仍有專用表單，沒有對話預設連動；不能寫成所有 API 面板都用同一編輯器 | ApiSlotEditor 適用對話型 API；保留決策模型現有設定 |
| #14 PWA | worker/sw-keep-alive.ts:118–144 同時攔截 fetch、處理靜態資源快取及舊版清理；「只做保活與通知」會讓維護誤刪原生行為 | 補快取與版本清理，勿將 Service Worker 與音訊振盪器當成同一條路 |

校正後以固定提交逐條回看連結，不要求修改原生功能。

## T-13 LINE Worker 路由對照
狀態：App 尚未接這 11 組 method＋path 的結論 VERIFIED；「全 repo 字面 grep 0」文句需更精確。
- 路由入口 worker/line/src/index.ts:1432 → worker/line/src/engines.ts:559–669；共有 11 組 method＋path、10 個不同 path（location-state 有 GET 和 POST）。
- 獨立掃描固定提交的 2,748 個非測試、非 Worker 原始碼檔，找完整路徑與可拆寫的端點字幹；九個非 weather 字幹無呼叫。utils/realtimeWorldCore.ts:134 的 /weather 字面命中是對 OpenWeatherMap 送出 HTTPS，非 LINE Worker；封存預覽也有字面命中。utils/braveLocale.test.ts 是直接匯入 Worker 函式測試，不是 App 發出該路由。
- 不把「11 組路由未接」讀成「原生功能不存在」：App 已有日記、行程、位置、天氣、搜尋、社群與其他 LINE 主動訊息／Threads API，應沿相容接點，不做第二套。這份盤點也不是五引擎遺失原稿。
