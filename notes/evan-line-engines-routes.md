# LINE Worker 五引擎 11 條路由 × App 對照（master 071fea60，唯讀）

結論：11 條全部未接。App（apps/、components/、utils/ 非測試檔）沒有任何地方呼叫這些路徑；唯一從 App 端碰到 engines.ts 的是測試 utils/braveLocale.test.ts:3 直接 import searchBackground（驗 Brave 參數，不是打路由）。
路由入口：worker/line/src/index.ts:1432 → engines.ts handleEnginesRequest（https://github.com/kess-float-phone/SullyOS/blob/071fea60b9f862170eb6bc15495060ed87e3cfa1/worker/line/src/index.ts#L1432）

| # | 路由 | Worker 位置 | App 呼叫 | 糯米現成對應（供參考） |
|---|---|---|---|---|
| 1 | GET /life-status | engines.ts:559 | 未接 | 行程 utils/dailySchedule.ts:59、apps/ScheduleApp.tsx；日記 apps/JournalApp.tsx |
| 2 | POST /life-diary | engines.ts:564 | 未接 | 日記 apps/JournalApp.tsx、utils/pendingDiary.ts |
| 3 | POST /decision-dry-run | engines.ts:574 | 未接 | 主動訊息 utils/lineProactive.ts（另一套，非此路由） |
| 4 | POST /social-suggest | engines.ts:590 | 未接 | Threads 同步 utils/threadsSync.ts、apps/FriendFeedThreadsPanel.tsx |
| 5 | POST /social-share（真發 LINE，需 confirm） | engines.ts:599 | 未接 | — |
| 6 | POST /package-watch | engines.ts:626 | 未接 | 無對應 |
| 7 | GET /package-status | engines.ts:641 | 未接 | 無對應 |
| 8 | POST /location-state | engines.ts:646 | 未接 | 使用者位置 utils/userLocation.ts:22、:119 |
| 9 | GET /location-state | engines.ts:658 | 未接 | 同上 |
| 10 | GET /weather | engines.ts:663 | 未接 | 天氣 utils/weatherSources.ts、utils/realtimeWorldCore.ts:19、utils/characterWeather.ts:8 |
| 11 | POST /search-dry-run | engines.ts:669 | 未接 | 搜尋 utils/realtimeFetchCore.ts:72 performSearch |

查法：在 master 071fea60 對每個路徑字串 grep 全 repo（排除 node_modules、worker/），App 端 0 筆。
附註：我先前寫的未推送草稿（只接 /social-suggest 等）已撤回，存 line-engines-wip.patch，未 commit。
