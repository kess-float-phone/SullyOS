# 糯米原生功能與二改成果完整架構盤點（2026-12-18）

- **盤點對象**：SullyOS（糯米機）only。不涉及 Float（小手機）或糯嘰嘰（嘰嘰）。
- **三方基底**：共同基底 `12f62afb`（2026-12-11，上游 PR #978 合併）／上游現版 `c6eb4766`（`qegj567-cloud/SullyOS`，v3.21，2026-12-18）／我們現版 `e9fddef2`（fork master，PR #42 合併，2026-12-18 14:49）。
- **落差**：fork 超前基底 239 個提交，落後上游 223 個提交（52 合併＋171 非合併）。
- **盤點時間**：2026-12-18 15:13–16:00（Asia/Taipei），唯讀；未改程式碼、未跑全套測試。盤點完成後 master 仍為 `e9fddef2`；PR #44／#45 狀態以 16:00 查核為準。
- **沿用證據（未重做）**：T-18 產品體驗盤點（47 項）、T-19 玩家審查、T-08 原生融合稽核公版摘要、GPT 統整規格 V1.0、任務池 T-01–T-49、2026-12-18 工作紀錄、音樂三路調查＋OAuth＋真實狀態調查。已驗證過的結論直接沿用，不重驗。
- **方法與限制**：上游 223 個提交以 compare API 取主旨＋SHA，抽查 23 個代表提交分組，未逐讀全部 diff；compare API 檔案清單上限 300 個，真實異動檔數可能更多。本地 `~/workspace/sullyos` 實際 HEAD 是基底 `12f62afb`，不是上游現版 `c6eb4766`——「原生檔案」欄描述的是基底版原生。T-08 私人原稿未取得（見 §12）。狀態欄分五格，絕不混為一談：**實作**（程式碼存在）／**合併**（PR 已合併進 master）／**部署**（已上 Vercel 正式站或 Worker 正式版）／**啟用**（使用者可開／預設開）／**真機**（Kess 以 iPhone 實測通過）。證據不足時標 UNKNOWN，不猜。
- **調查分工**：Part A 三方功能盤點（`hidden_files/architecture-inventory-partA.md`）、Part B engines.ts 八問（`hidden_files/architecture-inventory-partB.md`）。本文件為 Caleb 綜合結論。
- **任務**：T-49（Caleb 負責）。改善構想不直接轉新任務；先確認問題與必要性，再由 Caleb 依任務池及 Kess 決策安排。

## 1. 產品定位確認

- 開發對象只有糯米（SullyOS）。目標以台灣使用者為優先，在保留糯米原生完整功能及上游更新相容性的前提下，擴充真實世界連結、跨平台互動、角色自主生活與沉浸式陪伴，最終形成可適用不同角色的通用平台。
- 單一產品、單一核心程式碼、統一更新流程，不另外維護私人版與公開版（Kess 2026-12-18 15:40 修正，取消原先規劃的公私版本分離）。Kess 本人就是台灣使用者，也是糯米通用平台的使用者之一，未來也可能使用夏以晝以外的其他角色。所有功能原則上應適用不同角色；角色差異由原生角色卡、世界書、預設、人格、世界認知、記憶及角色設定決定，不應在程式碼中寫死夏以晝或她的個人資訊。仍須保留：使用者、空間、角色及外部帳號的資料隔離；私人聊天、記憶、角色資料、API Key、Token 等敏感資訊不得進入公開程式碼；沿用原生設定、授權、記憶引擎及 BYOK 機制；台灣適配作為正式產品目標；上游更新相容性及授權合規（SullyOS Source-Available License 1.1）。既有私人 repo `kess-float-phone/sullyos-internal` 保留作為敏感文件及內部稽核資料的儲存位置，不作為另一套產品版本。
- 盤點結論：**原生底子完整，fork 沒有重建任何一套原生引擎**（見 §2）。fork 的獨有增量集中在四條線（LINE、Threads、音樂、記憶安全）；上游本輪的獨有增量集中在兩條線（自訂 App 生態、桌寵／造型室），與 fork 幾乎不重疊。兩邊直接衝突點只有記憶／授權交界兩處（見 §3 末段）。
- 永久底線（Kess 2026-12-18 09:04）仍然成立且盤點未發現違反：不動原生記憶引擎、不破壞上游更新相容、自訂成果更新後不得遺失、資料安全、最終集中審查。

## 2. 完整功能清單（三方比對）

分類：(a) 原生沿用／(b) 原生＋台灣適配／(c) 原生＋功能擴充／(d) 我們獨立新增／(e) 上游新增未合併／(f) 上游已規劃未實作／(g) 我們規劃中／進行中／未完成／(h) 重疊／平行實作／未確認。

| 區域 | 分類 | 原生檔案（基底版） | 我們檔案／PR | 狀態（實作／合併／部署／啟用／真機） | 證據 |
|---|---|---|---|---|---|
| 角色 | (a)為主，(c)世界認知入口 | `apps/Character.tsx`、`utils/characterCard.ts`、`utils/characterApi.ts`、`components/character/*` | T-27 世界認知編輯器：`components/character/WorldCognitionEditor.tsx`，PR #26（A 期）、PR #30（B 期） | 實作✓／合併✓／部署✓／啟用✗（開關預設關）／真機△（UI 已看過，生成待測） | T-27：A 期合併 `a1f56201`；B 期合併 `17ca6648`；Kess 13:36「新版介面正常，方向符合需求，實際生成尚待測試」 |
| 人設 | (a) | `utils/userPersona.ts`、`apps/PersonaSim.tsx`、`utils/personaSimStore.ts`、`components/character/CharacterUserPersonaEditor.tsx` | 無（Kess 個人人設卡是糯嘰嘰側，不在 SullyOS 內） | 原生沿用；無二改 | — |
| 世界書 | (a)為主，(c)世界認知 | `apps/WorldbookApp.tsx`、`utils/worldbook.ts`、`utils/worldbookScenes.ts`、`docs/worldbook-management.md` | 同上 T-27；`utils/lineSnapshot.ts` 世界認知快照欄位（PR #30） | 實作✓／合併✓／部署✓／啟用✗（預設關）／真機△（同上） | PR #30 審查：`WorldRelation` 四種關係、自動沿用角色卡／世界書／時間／天氣／位置／記憶、進階收合、統一接入原生／LINE／Threads |
| 記憶宮殿 | (a)引擎不動；(c)橋接＋同步層；(h)上游自訂 App 讀寫記憶宮殿待合併審查 | `apps/MemoryPalaceApp.tsx`、`utils/memoryPalace/`（`db.ts`、`extraction.ts`、`consolidation.ts`、`digestion.ts`、`embedding.ts`、`vectorSearch.ts`、`bm25.ts`、`linkedArchiveDeletion.ts` 等） | 橋接：`utils/lineMemoryBridge.ts`、`utils/lineSnapshot.ts`、`utils/lineSnapshotSync.ts`、`utils/lineReceipts.ts`、`utils/lineConversationMemory.ts`、`utils/lineOutboxImport.ts`；PR #12（T-22）、#21（T-28）、#29（T-25）、#39／#41（T-41） | 引擎✓／橋接合併✓／部署✓（LINE Worker `e80fb810`）／啟用✓／真機△（LINE→記憶同步待 Kess 重測，T-41） | T-22 整合驗證 143/143；T-25 定向 48/48、5 canary；T-28 隔離測試 151/151；T-41：PR #39（近 30 則）＋#41（cutover 後記憶）已部署，折疊同步仍待驗證 |
| 人格 | (a)為主；(c)世界認知提示注入；(g)T-01 人格決策 | `utils/emotionState.ts`、`utils/emotionApply.ts`、`utils/emotionEvalCore.ts`、`components/chat/EmotionSettingsPanel.tsx`、`types.ts` `personalityStyle` | T-27 B 期 `buildWorldCognitionPrompt` 接入原生私聊／群聊／LINE／Threads（PR #30）；T-01 進行中 | 實作✓／合併✓／部署✓／啟用✗（世界認知預設關）／真機△ | 同 T-27；T-01 第一、二片（PR #28 `e77a6f8b`、#31 `b7b7533f`）只做底層 dry-run，無使用者入口 |
| 關係 | (a)；(h)跨角色洩漏稽核未定位 | `utils/impression.ts`、`utils/impressionGeneration.ts`、`utils/relationshipChat.ts`、`utils/friendFeedGraph.ts`、`apps/lifesim/RelationsTab.tsx` | 無直接改動 | 原生沿用 | T-18 3.10：LINE 單一綁定角色、記憶按 `charId` 隔離；跨角色洩漏稽核未定位 |
| 聊天 | (a)為主；(c)折疊顯示層、引用容錯、世界認知；(b)繁中 | `apps/Chat.tsx`、`hooks/useChatAI.ts`、`utils/chatPrompts.ts`、`utils/chatParser.ts`、`components/chat/MessageItem.tsx` | 折疊：PR #20／#23（T-20）、#25（T-30）；引用：PR #34（T-35）；世界認知 PR #30 | 實作✓／合併✓／部署✓／啟用✓／真機✗（折疊 12:17 未通過，見 T-41；引用 13:36 通過） | T-20 唯讀顯示層（`linePushMessageId` 去重、邊界段落）；T-35：QUOTE 正則加 `i` 旗標＋音樂卡歷史帶歌名；Kess 13:36「聊天引用正常」 |
| 群聊 | (a)為主；(c)T-12 後台群聊協議；(e)上游群友 NPC＋編排未合併 | `apps/GroupChat.tsx`、`utils/groupChat/dispatch.ts`、`utils/groupChat/prompts.ts`、`utils/groupChat/gameRounds.ts`、`utils/groupChat/mcp.ts` | T-12：設計 `docs/SullyOS-background-group-chat-protocol.md`（`6b7d9c8f`）；第一片 PR #42（`e9fddef2`）；第二片 PR #44 草稿（`fab53b25`，test 紅，見 §6） | 實作✓（第一片）／合併✓／部署△（App 自動部署；amsg Worker 未重部署，生產開關關著）／啟用✗／真機✗ | PR #42：票據 10 分、單輪 30 分、receipt 終態 7 天、input 最長 24 小時；`instantGroup` 廣告 `supportedModes: []`、`backgroundReady: false` |
| 語音 | (a) | `apps/CallApp.tsx`、`apps/VoiceDesignerApp.tsx`、`utils/minimaxVoice.ts`、`utils/voicePlayback.ts`、`api/minimax/`、`api/elevenlabs/`、`api/fishaudio/`、`utils/companion/doubaoListening.ts` | 無（語音列／通話 overlay 修復是 float 側，不在 SullyOS） | 原生沿用 | 上游本輪僅外觀微調＋通話圖片預算收口（`eaf4a61`、`26967c1`），未合併 |
| 陪伴 | (a) | `apps/CompanionApp.tsx`、`utils/companion/`（`session.ts`、`presence.ts`、`vision.ts`、`listening.ts`）、`utils/homeCompanion.ts` | 無 | 原生沿用 | 上游觸感陪伴修復（`5522bd6`）未合併 |
| 主動訊息 | (a)為主；(c)對帳 v2、LINE 主動、邀請觸發；(g)T-01 後續切片 | 原生：`utils/activeMsgRuntime.ts`、`utils/activeMsgStore.ts`、`utils/activeMsgClient.ts`、`utils/amsgInstantChat.ts`、`worker/amsg/`、`components/settings/ActiveMsgSettings.tsx` | 對帳：PR #1（reconcile v2）；LINE 主動：`worker/line/src/proactive.ts`、`utils/lineProactive.ts`；T-34 邀請觸發 PR #40（`289ebe4a`）；T-01 第二片 PR #31 | 實作✓／合併✓／部署✓（amsg Worker `e1f0a142`、LINE Worker `e80fb810`）／啟用✓（上限 5 則／日、安靜時段 00:00–07:00）／真機△（T-34 邀請回「來了」待測） | Instant Chat 2026-12-16 真機測試通過；T-34：邀請後一次 `triggerAI`，10 分鐘最多一次，無假訊息 |
| 日程 | (a)為主；(c)去重＋活動時間線參照；(h)engines.ts `/life-status` 與原生作息推導並存（見 §7 Q3） | `apps/ScheduleApp.tsx`、`utils/dailySchedule.ts`、`utils/scheduleGenerator.ts`、`utils/scheduleInjection.ts`、`utils/scheduleChange.ts`、`utils/timeContract.ts`、`components/schedule/TimeContractCalendar.tsx` | 去重 PR #15（合併 `462fc801`）；活動時間線 `worker/line/src/activity-timeline.ts`（T-13 對照） | 實作✓／合併✓／部署✓／啟用✓／真機△（日程生成品質屬 GPT spec §03，尚未專項驗收） | T-18 4.10：`scheduleGenerator.ts` 663 行完整；GPT §03：先盤點近期日程是否被讀取 |
| 日記 | (a)原生交換日記；(h)Worker D1 `diary_entries` 與原生並存（見 §7 Q4） | `apps/JournalApp.tsx`（`source: 'journal-exchange'`）、`utils/pendingDiary.ts` | Worker：`worker/line/src/engines.ts` `/life-diary`（POST）；App 未接線 | 原生實作✓／Worker 日記：程式碼存在、未接 App、未啟用／真機✗ | T-18 4.13＋T-19 缺口③：`/life-diary` 與原生交換日記概念重疊；Evan 07:28 回報 11 條路由 App 皆未接（T-13 對照 `160d2b26`） |
| 生活紀錄 | (a)；(h)Worker `packages`／`social_log` 與原生並存（T-19 缺口③） | `apps/LifeRecordApp.tsx`、`utils/lifeRecords.ts`、`apps/LifeSimApp.tsx`、`utils/lifeSimAutonomous.ts`、`utils/lifeSimEngine.ts` | Worker：`worker/line/src/engines.ts` `/package-watch`、`/package-status`、`/social-share`；App 未接線 | 原生實作✓／Worker：程式碼存在、未接 App、未啟用 | T-18 4.2：LifeSim 自主行為引擎（無 LLM 呼叫）；T-19：五引擎路由需 keep／reuse／drop 閘門 |
| 位置 | (a)為主；(h)LINE 粗粒度位置狀態 vs 原生授權／隱私／效期／頻道隔離（見 §7 Q2） | `utils/userLocation.ts`（總入口、隱私區、角色可見性）、`utils/amapUserLocation.ts`、`utils/geoapifyUserLocation.ts`、`utils/userLocationPrivacy.ts`、`components/settings/UserLocationSettings.tsx`、`docs/user-location.md` | 快照預設不傳定位（隱私設計保留）；Worker：`engines.ts` `/location-state`（POST／GET）；App 未接線 | 原生實作✓／Worker 位置：程式碼存在、未接 App、未啟用 | T-18 3.6：各角色定位分享對象（`CharacterLocationAudience`）是最明確的能力授權 |
| 天氣 | (a)為主；(b)台灣來源缺口（無中央氣象署）；(h)engines.ts `/weather` 獨立查詢（見 §7 Q1） | `utils/weatherSources.ts`（open-meteo／wttr／OpenWeatherMap）、`utils/characterWeather.ts`（角色天氣）、`components/settings/WeatherSourceSettings.tsx` | Worker：`engines.ts` `/weather`（GET）；App 未接線 | 原生實作✓／Worker 天氣：程式碼存在、未接 App、未啟用 | 原生已有角色天氣城市＋感知開關；上游本輪天氣零新增 |
| 節日 | (a)為主；(b)台灣節日缺口 | `presets/holidays/cn-2026.json`、`presets/holidays/countries.json`、`utils/userHolidays.ts`、`utils/malaysiaHolidayRegions.ts`、`utils/anniversaryGifts.ts`、`components/settings/UserHolidaySettings.tsx` | 無台灣節日 preset（缺口，見 §5） | 原生實作✓（以中國節日為主）／台灣適配✗ | 原生 grep 台灣零命中；`countries.json` 含多國資料但無台灣專項 |
| 家園 | (a) | `apps/WorldHomeApp.tsx`、`apps/RoomApp.tsx`、`apps/room3d/`（約 100 檔）、`apps/pixelHome/`、`utils/worldHome/`（`engine.ts`、`scheduler.ts`）、`utils/home*.ts`（約 30 檔） | 無 | 原生沿用 | T-18 4.9：`WorldScheduler` 家園離線 tick（02:00／09:00／14:00／21:00，按各世界時區）；與 `VRScheduler` 職責不同，非重複 |
| 彼方 | (a) | `worker/bifang/`（公共後端，D1 `bifang`，郵局＋活動紀念館）、`worker/post-office/`、`docs/bifang-migration.md` | 無 | 原生沿用 | 本地樹內彼方主要是公共後端，未見獨立「彼方世界」App 前端 |
| 娛樂 | (a)為主；(e)上游桌寵＋造型室未合併 | `apps/GameApp.tsx`、`apps/DreamTheater.tsx`、`apps/NovelApp.tsx`、`apps/SongwritingApp.tsx`、`apps/LifeSimApp.tsx`、`apps/vrWorld/`（約 60 檔）、`apps/DateApp.tsx`、`apps/BankApp.tsx`、`apps/XhsFreeRoamApp.tsx` | 無 | 原生沿用 | 上游 v3.20 桌寵正式發布（`5d35c49`），未合併 |
| 社群 | (d)LINE＋Threads；(c)Spark 標示；(f)上游好友圈真實來源計畫未成 | 原生：`apps/FriendFeedApp.tsx`、`apps/SparkApp.tsx`、`utils/friendFeedThreads.ts`（評論串，非 Threads 平台）、`utils/friendFeedGraph.ts`、`utils/friendFeedDrafts.ts`；原生無 LINE、無 Threads 平台 | LINE：`worker/line/`（整個 Worker 為新增）、`utils/line*.ts`（約 20 檔）、`apps/LineApp.tsx`、`apps/LineFriendFeedApp.tsx`、`apps/LineUserSettings.tsx`；Threads：`utils/threads*.ts`（約 8 檔）、`apps/ThreadsApp.tsx`、`apps/LineFriendFeedApp.tsx`；Spark 標示：`1752b97` feat(friend-feed) | LINE：實作✓／合併✓／部署✓（Worker `e80fb810`、App 自動部署）／啟用✓／真機✓（基礎收發 12-16 通過；折疊＋記憶重測待 Kess）。Threads 唯讀：實作✓／合併✓（PR #2 `7cdd6f6e`，後續 PR #4／#9／#29）／部署✓／啟用✓／真機✓（12-17 圖片＋評論通過；空文案由 T-42 修復，13:36 通過） | 原生 grep：無 LINE、無 Threads 平台；T-18 2.3：Threads 區分 UI 標示（Spark 虛構 vs Threads 真實） |
| 音樂 | (a)原生音樂 App；(c)擴充（一起聽、歌單強化、歌詞）；(d)YouTube／Apple Music／LRCLIB；(g)T-31 驗收、T-36、T-37、T-43／44／45／47 進行中，T-48 暫緩 | `apps/MusicApp.tsx`、`apps/music/`、`context/MusicContext.tsx`、`utils/music/`（`netEase.ts`、`localMusic.ts`、`m3u8.ts`、`queue.ts`）、`utils/charPlaylist.ts`、`components/music/MiniPlayer.tsx`、`docs/local-music.md`、`docs/netease-music-proxy.md` | YouTube：`utils/youtubeMusic.ts`、`utils/youtubePlaylistParser.ts`、LRCLIB `utils/lrclibLyrics.ts`、一起聽 `utils/listenTogether.ts`；Apple Music：`utils/appleMusic.ts`、`components/music/AppleMusicLoginButton.tsx`、PR #5；歌單：T-46 PR #38（`71fb7a1`）；一起聽：T-31 PR #37（`0efa360a`）、T-32 PR #35、T-33 PR #36、T-34 PR #40、T-35 PR #34 | 實作✓／合併✓（#30、#34、#35、#36、#37、#38、#40）／部署✓／啟用✓（YouTube；Apple Music 需 MusicKit token，未啟用）／真機△（T-24／T-26／T-35 已通過；T-31／32／33／34／46 待 Kess 驗收） | fork 移除 NetEase（`564aa2d`）；背景播放已定案不可行（YouTube 政策＋iOS WebKit＋約 30 秒掛起；伺服器抽音訊違規）；落點為前景完整＋T-31 一點即續；T-48 外部播放暫緩（Kess 12:57） |
| 搜尋 | (a)為主；(b)Brave 台灣參數＋熱點台灣來源；(h)engines.ts `/search-dry-run` vs 原生搜尋／MCP 設定（見 §7 Q5） | `utils/chatMessageSearch.ts`、`apps/HotNewsApp.tsx`、`utils/hotNews.ts`、`utils/searchResults.ts`、`utils/searchIndex.ts`、`docs/hot-news.md` | Brave：`5e102d2`（country=TW、language=zh-TW）；熱點台灣來源 `387e4f5`（Google News Taiwan、Yahoo Taiwan）；Worker：`engines.ts` `/search-dry-run`；App 未接線 | 實作✓／合併✓／部署✓（Worker live）／啟用✓（Brave 參數）／真機△（Brave 搜尋 12-16 曾因舊包出錯，後以現版驗證） | T-18 4.11：原生已有聊天訊息搜尋、熱點、網頁搜尋；engines.ts `/search-dry-run` 僅 dry-run |
| MCP | (a)；(g)後續整合屬 Kess 12:30 總綱第 7 項 | `utils/mcpClient.ts`、`worker/mcp-proxy/`、`utils/mcp/`（約 10 檔）、`utils/mcpMcDonaldClient.ts`、`utils/mcpLuckinClient.ts`、`utils/mcpXhsClient.ts`、`utils/groupChat/mcp.ts`、`docs/mcp-client.md`、`docs/mcp-user-guide.md` | 無改動 | 原生沿用；上游本輪 MCP 零提交（`docs/mcp-client.md` 最新提交 2026-11-29，在基底之前） | — |
| 自訂 App | (a)基底沿用；(e)上游本輪最大主軸未合併；(h)上游記憶宮殿寫入授權與我方 T-25 墓碑交界待審查 | `utils/customApps/`（`hostApi.ts`、`hostData.ts`、`manifest.ts`、`protocol.ts`、`store.ts`、`runtime.ts`）、`components/customApps/CustomAppSandbox.tsx`、`apps/AppManagerApp.tsx`、`apps/customApps/*` | 無改動 | 原生基底沿用；上游擴充未合併（見 §3） | 上游接口版本升至 2（`64634c8`）；讀取新增世界書／日度記憶／月度總結／印象／紀念日／角色時區（`b5ee9e9`）；寫入目標新增世界書條目與記憶宮殿（`69a0134`） |
| API | (a)為主；(c)BYOK 彈性（手冊層） | `utils/apiSlots.ts`、`utils/apiPresets.ts`、`utils/apiCallLog.ts`、`utils/apiUsage.ts`、`utils/apiErrorLog.ts`、`components/settings/ApiSettingsPanel.tsx`、`docs/api-slots.md` | BYOK：`fdd0a97`（LINE 遵循 SullyOS API 系統、D1 封存 provider、金鑰不寫程式碼）、手冊 PR `f378a51a`（12-17 合併） | 實作✓／合併✓／部署✓／啟用✓／真機△（BYOK 為設定層，尚無 Kess 專項驗收） | 上游本輪 API 僅輸出上限修復（`def5775`、`4f2870a`、`0a83eb7`、`53049d2`），無 BYOK 變更 |
| 使用者空間 | (a)為主；(c)空間隔離＋指紋 | `apps/UserApp.tsx`、`utils/userSpaceBackup.ts`、`utils/userSpaceMigration.ts`、`utils/userSpaceSettings.ts`、`components/settings/UserSpaceSection.tsx` | T-25：`utils/lineSnapshot.ts` 空間作用域指紋（`scope key`＋`SESSION_SPACE_ID`）；T-28：receipt 遷移（PR #21） | 實作✓／合併✓（#21、#29）／部署✓／啟用✓／真機△（空間隔離為自動化測試覆蓋） | T-25 已知限制：只有刪除前備份的新裝置拿不到後來的決定，沒有 Worker 層逐空間同步接口 |
| 備份 | (a)為主；(c)T-22 抗復活＋T-28 receipt 遷移；(e)上游救援匯出未合併 | `utils/backupPipeline.ts`、`utils/backupStoreStreaming.ts`、`utils/userSpaceBackup.ts`、`utils/db.ts`、`utils/databaseHealth.ts`、`docs/backup-pipeline.md`、`docs/auto-backup.md` | T-22：PR #12；T-28：PR #21；墓碑設計上排除在備份外 | 實作✓／合併✓／部署✓／啟用✓／真機？（備份還原為自動化／隔離測試覆蓋，無 Kess 真機還原驗收） | T-18 1.9（還原可能復活已刪 LINE 記憶）→ T-22 整合 143/143 關閉（同裝置）；跨裝置由 T-28 覆蓋 |
| 行動裝置 | (a)；(e)上游 iOS／Android 發布未合併；(g)T-09 iPhone 真機驗收環境未備妥 | `capacitor.config.ts`、`ios/`、`android/`、`public/manifest.webmanifest`、`utils/swKeepAlive.ts`、`docs/ios-package-rollout.md`、`docs/android-release.md` | 無殼層改動 | 原生沿用；上游發布未合併 | 上游：iOS TestFlight 構建號 7→11、Android 3.5.37→3.5.43、定位上限 12 秒（`0ca3f22`）、通話圖片預算收口；PWA 本輪零提交 |
| 台灣在地化 | (b)為主；(d)LINE／Threads（台灣常用平台）；(g)掃描未完成（見 §5） | 原生無台灣內容：grep 台灣／Taiwan／zh-Hant 零命中；UI 預設簡體；`docs/sully-11-handbook.md`（原生手冊） | 繁中掃描第一批 PR #4、第二批 PR #7＋修正 `c7ba7737`；Brave 台灣參數；熱點台灣來源；翻譯「中文」→台灣繁中；設定分層 PR #10／#11（T-23） | 實作△（UI 大致完成；提示詞／手冊殘留）／合併✓／部署✓／啟用✓／真機△（Kess 12-16 仍從截圖抓到簡體） | 詳見 §5；原生完全無台灣適配，所有台灣內容皆為我方新增 |
| 工程部署 | (a)為主；(c)部署修復＋清理 | `vercel.json`、`wrangler.toml`（各 Worker）、`.github/workflows/`、`infra/`、`docs/deploy/` | `CLOUDFLARE_API_TOKEN` repo secret 補齊；Cloudflare 靜態部署修正；Vercel 40 個舊 Preview 部署手動清理（2026-12-18 09:38–10:13）；CI 守門：`test`、`build`、`engine-guard`＋CODEOWNERS（PR #16） | 實作✓／合併✓／部署✓（Vercel 自動部署＋Worker wrangler 部署）／啟用✓ | GitHub Pages 未啟用；Cloudflare Pages 未設定；舊 Cloudflare API token 清理待辦（見 `hidden_files/cloudflare-old-token-cleanup.md`） |
| 公私版本分離 | **已取消（Kess 2026-12-18 15:40）**：單一產品、單一核心程式碼、統一更新流程，不另建分離機制 | 原生無機制（僅 canary 漸進發版 `utils/canary.ts`、`docs/canary*.md`＋社群授權文件 `docs/community-authorization.md`） | 私人 repo `kess-float-phone/sullyos-internal` 已建（2026-12-18），目前為空，保留作敏感文件及內部稽核資料儲存，不作另一套產品版本；產品規格在 `caleb/product-specs` 分支；授權：SullyOS Source-Available License 1.1 | 不做（已取消）／私人 repo 空／T-08 原稿未推送 | T-08 公版摘要已推（`rafayel/t08-public-summary`／`b7fb9f27`），私人原稿未驗證位置 |

## 3. 上游新增、我們未合併的能力（e 類，223 個提交）

上游本輪兩大主軸是**自訂 App 生態**與**桌寵／造型室**，與 fork 的 LINE／Threads／音樂／記憶方向幾乎無重疊。直接衝突點少，但記憶／授權交界有兩處需合併時注意。

### 3.1 自訂 App 生態（最大主軸，約 42 個提交）

| 能力 | 代表提交 | 上游檔案 |
|---|---|---|
| 寫入類接口、寫入記錄與撤銷、AI 判斷、舉報入口 | `0231bd5` | `apps/AppManagerApp.tsx`、`apps/Chat.tsx`、`apps/GroupChat.tsx`、`components/customApps/CustomAppGrants.tsx`、`CustomAppPermissions.tsx`、`CustomAppPromptLayer.tsx`、`CustomAppSandbox.tsx`；新增 `CustomAppHtmlPreview.tsx`、`CustomAppReportPanel.tsx`、`CustomAppWriteLog.tsx`、`utils/apiCallLog.ts` |
| 舉報轉發 Worker | `5b72253` | 新增 `worker/app-report/src/index.ts`、`worker/app-report/src/index.test.ts`、`worker/app-report/wrangler.toml` |
| 審核 Worker、送審與審核命令、送審面板 | `deef9ed`、`73e151f`、`6316226`、`f3fb602` | 新增 `worker/app-review/src/index.ts`、`worker/app-review/migrations/0001_init.sql`、`utils/customApps/review.ts` |
| 展示同意、公開目錄、按作者撤銷；iOS 包只裝過審 App、通用連結安裝 | `8508e27`、`6b82608`、`5d576b7`、`4993971` | `apps/AppManagerApp.tsx`、`utils/customApps/*` |
| 截圖登記／替換／公開讀取、Discord 送審附截圖 | `5296512`、`6252a45` | `utils/customApps/*` |
| 敏感內容標籤（過審版本可登記；網頁預設折疊；iOS 不列不裝不運行） | `510bb61`、`40cee4b`、`a2fb57d` | `utils/customApps/*` |
| 開放讀取：世界書、日度記憶、月度總結、印象、紀念日、角色時區 | `b5ee9e9` | `utils/customApps/hostApi.ts`、`hostData.ts`、`manifest.ts`、`protocol.ts`、`utils/context.ts` |
| 寫入目標新增世界書條目與記憶宮殿；收緊記憶宮殿寫入授權與聲音資料格式 | `69a0134`、`9737f12` | `utils/customApps/hostApi.ts` |
| 流式輸出、啟動參數、私聊「打開 App」按鈕、跳到私聊 | `8fceeb9` | `apps/Chat.tsx`、`utils/customApps/*` |
| 選取圖片、識圖、語音合成朗讀、播放自帶聲音；播放聲音改為聲明式權限 | `0040aef`、`fa2c252` | `utils/customApps/*` |
| App 可自帶桌面組件；卸載清桌面組件、停用顯示占位；組件來源改寫 App 名字 | `08c0094`、`f6c8911`、`b97fcf3` | `components/customApps/*` |
| 接口版本升到 2、文件口徑對齊；法務／隱私配套（寫入、舉報、審核、截圖、調模型確認方式） | `64634c8`、`8d73e9d`、`0b7d6b2`、`b246d94`、`5d90998`、`a19f296`、`2f1323c`、`f698078` | `docs/*`（legal） |

### 3.2 桌寵／造型室（另一大主軸，約 55 個提交）

| 能力 | 代表提交 | 上游檔案 |
|---|---|---|
| 隨行桌寵 v3.20 正式發布（互動公告、相簿葉、出勤、生成語料、結伴旅行、來信） | `5d35c49`、`b0f803ee`、`65449cc`、`b88aec8`、`babccbf` | 新增 `apps/DesktopPetApp.tsx`、`components/desktopPet/DesktopPetOverlay.tsx`、`AlbumLeaf.tsx`、`PetJournal.tsx`、`assets/pet-release/hello.webp`、`outfit.webp`、`station.webp`、`trip.webp` |
| 造型室大量美術迭代（平滑五官、自動眼白、四區髮型、分層手稿 SVG 五官、耳型、頸影、少年衣櫥十二套男裝、分層 SVG／PSD 導出） | 約 40+ 微調提交（`824a2ef`、`437dfe6`、`8fbca25`、`0e42fa9`、`99cd952`、`56830e4`、`4a75a08`、`e9de60a`、`fec9c53` 等，多為 1–3 像素級調整） | `components/character/ChibiStudio.tsx`、`StickerWorkshop.tsx` |
| 桌寵效能／修復（按需縮略圖、分批繪製預覽、拖放停靠、姿勢平滑、軟鍵盤焦點） | `a64cb0b`、`4b7bfe1`、`f2c3796`、`ac148b8`、`4f2979d` | `components/desktopPet/*` |
| 桌面：特殊主題共用可編輯組件頁、長按更換常用應用、橫滑切換組件頁 | `ac864bd`、`b9a3820` | `apps/Desktop*.tsx`、`components/os/*` |

### 3.3 群聊、備份、生活紀錄、空間管家、其他

| 能力 | 代表提交 | 上游檔案 |
|---|---|---|
| 群聊對齊私聊（請求組裝、消息氣泡、聊天入口、流式預覽、心象、譯文、語音） | `64d95f1` | `apps/GroupChat.tsx`、`apps/Chat.tsx`；新增 `components/chat/GroupMessageBody.tsx`、`ForwardTargetModal.tsx`、`docs/group-chat.md` |
| 群聊加入群友 NPC，輪詢改為草稿、編排與點名補話 | `743a366` | 新增 `components/chat/GroupNpcEditor.tsx`、`utils/groupChat/npc.ts`、`utils/groupChat/orchestrate.ts`；修改 `utils/groupChat/dispatch.ts`、`utils/chatPrompts.ts` |
| 群聊修復：跟隨對話輸出上限、導演模式／話題盒不再因密鑰留空被攔、解散群聊一併刪除雲端群記憶向量 | `57dc4ea`、`9fa1df9`、`bf8001c`、`2115553`、`a82dad6` | `utils/groupChat/*`、`utils/memoryPalace/groupPipeline.ts` |
| 備份救援：大型 IndexedDB 讀取重試、限定範圍救援匯出 | `3e2b792` | 新增 `components/DatabaseRescue.tsx`、`utils/indexedDbRead.ts`、`utils/backupLargeValue.test.ts`；修改 `utils/db.ts`、`utils/backupStoreStreaming.ts`、`utils/userSpaceBackup.ts`、`utils/databaseRescueExport.ts` |
| 主庫被瀏覽器清空重建時先提示，不再當成新裝；系統備份拉起分享面板即記為已備份 | `7cff999`、`fa487c9` | `utils/databaseHealth.ts`、`utils/db.ts`、`components/DatabaseGuard.tsx`、`utils/shareExport.ts` |
| 生活記錄：按藥盒計畫選擇未打卡順延、按實際打卡日期重算間隔；編輯、拆餐和運動打卡、角色統計用戶畫像修正 | `fae3a42`、`dd3454f` | `components/lifeRecord/LifeRecordPanel.tsx`、`LifeRecordEditor.tsx`（新增）、`utils/lifeRecords.ts`、`utils/characterStats.ts`、`utils/userPersona.ts` |
| 空間管家（新 App）：本機圖片篩選與清理，保護收藏、關聯記錄和共享文件 | `844402c`、`eefd145`、`969c87a` | 新增 `apps/SpaceManager.tsx`、`apps/spaceManager.css`、`components/os/SpaceManagerIcon.tsx`、`assets/sully-space-manager.png` |
| 收藏：聊天與語音聯合搜尋、按角色篩選 | `a4ebcfd` | `components/chat/VoiceFavoritesPortal.tsx`、`utils/favoritesPortal.test.ts` |
| AMSG2 救援模式指引 | `41c5bfb` | 新增 `components/Amsg2RescueGuidePage.tsx`、`docs/amsg2-rescue-guide.md` |
| 懸浮球：改底色、上傳自訂圖片、改色停手後才保存 | `003f85e`、`638b61e` | 新增 `components/os/NavigationBallFace.tsx`、`components/settings/NavigationBallAppearanceSettings.tsx`、`utils/navigationBallAppearance.ts` |
| 輸出上限：回覆被截斷時標明、寫死上限不低於 4000、達到上限且無正文時明說原因；雲端生成思考預算不再擠占正文 | `def5775`、`4f2870a`、`0a83eb7`、`53049d2`、`f434bcc` | `utils/activeMsgRuntime.ts`、`utils/applyAssistantPostProcessing.ts`、`utils/dialogueLlmParams.ts`、`utils/memoryPalace/digestion.ts` |
| 記憶宮殿修復：刪除一條記憶收進單個事務、事務體沒跑完就提交時報錯、見面與劇場重複生成修復、顯示認知消化進度 | `a795328`、`bdeb4c6`、`4e74d98` | `apps/MemoryPalaceApp.tsx`、`utils/memoryPalace/db.ts`、`vectorStore.ts`、`eventBox.ts`、`groupPipeline.ts`；新增 `utils/memoryPalace/deleteMemoryNode.ts`、`linkedArchiveDeletion.ts` |
| iOS／Android 發布：TestFlight 構建號 7→11、Android 3.5.37→3.5.43、定位上限 12 秒、通話圖片預算收口 | `3022684`、`1dc8c9d`、`3940db4`、`6afc636`、`914ace1`、`0ca3f22`、`eaf4a61`、`26967c1`、`9c088e5` 等 | `utils/userLocation.ts`、`docs/user-location.md` |

**合併時需注意的記憶／授權交界（兩處）：**
1. 自訂 App 讀寫記憶宮殿（`b5ee9e9`、`69a0134`、`9737f12`）——上游新增的寫入授權介面，與我方 T-25 墓碑／排除語意、T-28 receipt 遷移在同一條記憶寫入路徑上；合併時必須確認自訂 App 寫入不會繞過墓碑、復活已刪除記憶。
2. 群聊向量刪除（`bf8001c`、`2115553`、`a82dad6`）——解散群聊刪除雲端群記憶向量，與我方 T-12 群聊協議、T-25／T-28 群向量處理在同一範圍；合併時確認語意一致（刪除 vs 排除、群向量 vs 個人向量）。

**合併風險較高的檔案（兩邊皆可能動）：** `apps/GroupChat.tsx`、`apps/Chat.tsx`、`utils/memoryPalace/*`、`utils/db.ts`、`utils/userSpaceBackup.ts`、`context/OSContext.tsx`、`docs/sully-11-handbook.md`、`docs/analytics.md`。

## 4. 上游已規劃但未實作（f 類）

上游沒有單一 ROADMAP 檔案，規劃散在 `plans/`（15 份）與 `docs/`。以下為上游現版明確標示「還沒做／待驗證」的項目：

| 計畫 | 狀態 | 檔案 |
|---|---|---|
| iPhone 主屏／鎖屏小組件（WidgetKit，顯示角色最新一句話）、角色定的鬧鐘（AlarmKit，iOS 26+，對應安卓時光契約聯動系統鬧鐘）、分享面板出現角色、靈動島「正在輸入…」（Live Activity）、通知內回覆／Siri 發消息；共用底子「離開 App 也能發消息」亦未做 | 開頭即寫「每項……都還沒開工」；已做的原生能力僅系統推送頭像與震動 | `plans/apple-platforms-roadmap.md` |
| 把更多 LLM 調用點搬到雲端 Worker；已在雲端跑的只有私聊、情緒評估、門牌整理、離開後消息、見面離開提醒，其餘待搬 | 待搬 | `plans/amsg2-expansion.md` |
| ElevenLabs 邊生成邊播放、文字增量轉語音、同步字幕、多人整段配音；現狀是聊天／電話／見面皆等待完整 Blob | 未做 | `plans/elevenlabs-streaming-voice.md` |
| 好友圈現實帖子來源：X 與小紅書詳情請求均為 402（不接受免費額度且付費餘額不足），尚未驗證真實成功響應；微博掃碼同步關注流已實測 25 條（2026-10-21） | 待驗證 | `plans/friend-feed-real-content.md` |
| 角色陪逛完整體驗設計仍含待驗證能力；僅獨立「同行」App demo 已落地 | 部分 | `plans/character-shopping-companion.md` |
| iOS 安裝包內測版進度文件 | 進行中 | `plans/ios-package-rollout.md`、`plans/ios-testflight-submission.md` |

README 功能總表（上游現版）列出的既有能力可作對照：記憶宮殿、群聊、見面、交換日記、時光契約、音樂（網易云）、熱點（微博／知乎／B 站）等皆為基底之前已有，非本輪新增；README 亦無天氣、LINE、Threads、YouTube、Apple Music、MCP 的功能欄位。

## 5. 台灣在地化缺口

原生完全無台灣內容（grep 台灣／Taiwan／zh-Hant 零命中，UI 預設簡體）；以下全部是「我們已做多少、還缺多少」。

### 5.1 已適配

| 項目 | 證據 |
|---|---|
| 繁中掃描第一批、第二批 | PR #4、PR #7（＋修正 `c7ba7737`）；音樂 UI、設定頁、手冊、聊天提示詞等分批 |
| Brave 搜尋台灣參數 | `5e102d2`：country=TW、language=zh-TW |
| 熱點台灣來源 | `387e4f5`：Google News Taiwan、Yahoo Taiwan |
| 翻譯「中文」→台灣繁中 | `d7c9c6f`（apps/Chat.tsx、SettingsApp、components/settings/*） |
| 設定分層（語言／通知／API／備份／LINE 分層） | T-23：PR #10／#11 |
| LINE／Threads（台灣常用平台） | 見 §2 社群列 |

### 5.2 尚缺（附檔案證據）

| 缺口 | 檔案證據 | 影響 | 優先級 |
|---|---|---|---|
| **聊天提示詞大量殘留簡體**（最大殘留點） | `utils/chatPrompts.ts`：89 行命中，49 行註解／JSDoc、40 行實際提示詞字串，幾乎全簡體；其中「消息」61 行、「搜索」19 行、「設定」1 行、「訊息」2 行 | 模型措辭帶簡體，不影響 UI 顯示 | 高（非 UI，但影響每一則生成） |
| **手冊中簡混雜＋疑似缺字** | `docs/sully-11-handbook.md`：78 行命中，標題與引用的 UI 路徑中簡混雜；第 830 行 `启���场景` 疑似缺字／亂碼 | 使用者手冊可讀性；缺字需人工確認 | 高 |
| **音樂 UI 僅註解與埋點名稱殘留** | `apps/music/MusicUI.tsx` 7 行（全註解）、`apps/music/LocalLibraryPage.tsx` 1 行（頁首註解）、`apps/MusicApp.tsx` 11 行（9 行註解＋2 個埋點事件名「搜索一首歌」「播放搜索結果里的一首歌」） | 使用者看不到簡體；埋點名稱僅後台可見 | 低 |
| **主聊天路徑＋雲端 Worker 接線未完成掃描** | T-18 5.6：主要聊天路徑、雲端 Worker 接線、社群整合層待驗證；第二批後未再全庫重掃，剩餘簡體字串總數目前 UNKNOWN | 掃描覆蓋率未知 | 中（需一次全庫掃描定量） |
| **台灣節日無 preset** | `presets/holidays/` 只有 `cn-2026.json`、`countries.json`、馬來西亞地區檔；無台灣專項 | 節日／紀念日以中國節日為主 | 中 |
| **天氣無台灣來源** | `utils/weatherSources.ts` 只有 open-meteo／wttr／OpenWeatherMap；無中央氣象署 | 天氣資料非在地來源 | 中 |
| **無台灣地址／地區服務** | `utils/userLocation.ts` 用 Amap／Geoapify；無台灣地址解析／地區服務 | 位置功能在台灣的精確度與在地性 | 低 |
| **預算設定缺失**（非台灣專屬，但屬設定分層缺口） | T-18 3.4：無預算設定 | 使用者無法設定 API 預算上限 | 中 |
| **全域通知設定缺失**（同上） | T-18 3.3：無全域通知設定 | 通知開關分散 | 低 |

**台灣適配原則（本次盤點確認，沿用 Kess 要求）：** 台灣適配是正式開發目標，不是附帶翻譯。保留繁中、台灣用語、台灣地址及地區服務、台灣節日、台北預設時區、台灣新聞搜尋、LINE、Threads、音樂服務等適配成果。但台灣預設值不得覆蓋角色獨立世界觀、時區、地區設定及使用者自行選擇的服務。新增來源應盡可能沿用原生設定、權限、資料契約與引擎，不得為了在地化另起一套功能相同但行為不同的核心系統。若因瀏覽器與 Worker 執行環境不同，確實需要獨立 adapter、快取或儲存，應說明必要性、權威資料來源、同步方式及失敗處理，不必為了形式上的共用而強制重構。盤點確認：台北時間在主路徑只用於安靜時段（使用者通知排程，合理，見 §7 Q3）；角色自身作息仍遵守原生獨立時區與日程，無兩套互相矛盾的活動推導在線上運行。

## 6. 我們規劃中／進行中／未完成（g 類，任務池 T-01–T-49，2026-12-18 16:00 對帳）

| 任務 | 狀態 | 說明 |
|---|---|---|
| T-01 後續切片 | 進行中 | 第一、二片已合併（PR #28、#31，dry-run，無使用者入口）；人格決策、活動時間線、日程等切片待排 |
| T-08 驗證 | 未完成 | 公版摘要已推（`rafayel/t08-public-summary`／`b7fb9f27`），私人原稿未驗證位置（`sullyos-internal` 為空）；十項稽核細節未取得 |
| T-09 Apple Music | 未完成 | PR #5 已合併部署，但無 MusicKit developer token，無法真機測試；Kess 2026-12-18 08:50 決定暫不購買（US$99／年） |
| T-12 第二片 | 進行中（test 紅） | PR #44 草稿（分支 `rafayel/t12-phase2-lease-cancel`，head `fab53b25`）；build／engine-guard 綠，**test FAILURE**：全量 13,863 測、182 失敗中有 2 項非基線新增失敗——`utils/beautySubmissionFlow.test.ts`（確認快照提交後上傳失敗重試保留）與 `utils/lineSnapshotMemoryCanary.test.ts`（不確定提交後錯誤／embedding 失敗不重試）；兩項皆不在本次改動檔案內，疑似基線漂移或偶發，需 Rafayel 核查 |
| T-31 驗收 | 待 Kess | PR #37 已合併部署；桌面續播＋鎖屏＋歌序／目前 vs 上一首待她真機驗收 |
| T-32／33／34／46 驗收 | 待 Kess | PR #35／#36／#38／#40 已合併部署，待她真機驗收 |
| T-36 | READY，未動工 | 2026-12-18 13:04 改寫為快照 `listeningNow`，依賴無 |
| T-37 | 進行中 | Osborn 2026-12-18 14:51 認領；PR #45（`feat(music): T-37 聊天室／非播放主頁播放器精簡收合`，head `e736d55c`，test 跑中，build／engine-guard 綠）；擴大為所有非播放主頁精簡收合 |
| T-38／T-39 | 等 Kess 選擇 | 桌面常駐／聊天室預留空間；選項已於 2026-12-18 ~12:28 發出，未回覆 |
| T-41 ④（#43）＋①／③ | 進行中／未開始 | #43 開著（head `8d104e4f`），需 rebase 至最新 master，CI 未跑；Evan 額度阻塞至 17:30，17:30 後自動恢復；①／③ 仍屬 Evan |
| T-43／44／45 | READY，未動工 | 我的歌單／播放頁收藏／設定頁；T-44 依賴 T-43；T-43 範圍已於 15:19 回覆 Osborn（新「我的歌單」頁＋四分類入口並排、store 沿用 CharPlaylist 形狀、操作建立／改名／編輯／移除／收藏／整單連續播放） |
| T-47 | READY，未動工 | YouTube OAuth 唯讀同步；依賴 T-43 |
| T-48 | 暫緩（Kess 12:57） | 外部 YT Music 模式：官方 App 看不到進度歌詞，一起聽無法跟歌 |
| T-20／T-30 真機重測 | 待 Kess | 折疊 12:17 未通過；T-41 部署後待她重測 |
| 繁中掃描剩餘 | 未完成 | 見 §5.2（提示詞、手冊、主聊天路徑、Worker 接線） |
| 公私版本分離設計 | 已取消（Kess 2026-12-18 15:40） | 不再列為未完成任務；私人 repo 僅作敏感文件／內部稽核儲存 |

## 7. engines.ts 八問（LINE Worker 架構問題逐項裁決）

**共通前提（最重要的一項事實）：** `worker/line/src/engines.ts`（675 行）定義 11 條路由，掛載於 `worker/line/src/index.ts:1446`，全部先過 `workerTokenOk`（需 `LINE_WORKER_TOKEN`）。但**沒有任何一條生產生成／同步路徑在程式內呼叫它們**——`processBurstRows`、`runProactive`、`autoReplyToPost` 皆不觸 `getLifeStatus`／`getWeather`／`searchBackground`／`decideAction`／`writeDiary`／`setLocationState`。engines 是已掛載、可達（token 保護）的 HTTP 端點集合，但大多是 live-but-dead code，不是正在使用的重複實作。程式碼存在 ≠ 正在使用。以下每問皆以此為前提裁決。

### Q1 天氣

- **原生及二改檔案**：原生 `utils/realtimeWorldCore.ts:280-295`（`fetchWeatherWithFallback`，來源順序 `utils/weatherSources.ts`：有 OWM key 先 OWM，否則 open-meteo／wttr 免費來源，無 key 也能查）、`utils/characterWeather.ts`（`weatherForCharacter`，逐角色城市）、`components/settings/CharacterAwarenessSettings.tsx:41`（`CharacterWeatherCities`，註明不改變角色時區、不使用真實定位）、`components/settings/WeatherSourceSettings.tsx`；二改 `worker/line/src/engines.ts:447-483`（`getWeather`：有 OWM key 走 OpenWeatherMap，否則有 CWA key 走中央氣象署 `F-C0032-001`，兩者皆無回 `not-configured`；預設城市寫死 `'台北'`）、`engines.ts:658-662`（`GET /weather?city=`）、`worker/line/src/types.ts:220-222`（`OPENWEATHER_API_KEY`、`CWA_API_KEY` 皆為可選 Worker Secret）。
- **現況與證據**：`/weather` 已掛載、可達（token 保護），但無呼叫端，是死端點——App 側 9 個 LINE Worker 客戶端檔案皆無 `/weather` 呼叫；Worker 內部（回覆、主動訊息、Threads）亦無呼叫；`context.ts` 全文零次出現 weather；`LineSnapshot` 無天氣欄位。**LINE 生成路徑完全不知道天氣。** Worker 未沿用原生天氣系統：未讀逐角色城市、未讀 `weatherEnabled` 感知開關、未用免費來源優先順序；無任一 key 時永遠 `not-configured`，而 App 無 key 仍可查天氣。CWA 只是台灣適配，但有小瑕疵：預設值 `'台北'` 很可能查無 CWA 正式地名「臺北市」，程式未檢查 `loc` 是否存在，查無時仍回 `{configured:true, provider:'cwa', description:undefined, tempC:undefined}`，呼叫方無法區分無資料與成功。
- **是否真的存在問題**：無正在發生的錯誤或資安問題，只有未接線的功能＋設計分歧。死端點不花錢、不漏資料；LINE 不知道天氣是現狀缺功能，不是故障。**不構成必須重構。**
- **是否需改善及原因**：僅在 Kess 決定「要讓 LINE 知道天氣」時才做；否則維持現狀。
- **最小修改方案**：方案 A（P2，功能需求、非 bug）：不要在 Worker 呼叫 `getWeather`；改在 App 快照加可選 `weatherText?: string`——由 App 以現有 `RealtimeContextManager`／`fetchWeatherWithFallback` 按逐角色城市＋`weatherEnabled` 開關算好，Worker 經 `snapshotText` 原樣拼入 prompt（比照 `holidayReminder` 的既有模式）。依賴：App `buildLineSnapshot`＋Worker `types.ts`／`context.ts`＋快照版本處理。風險低（欄位缺省＝現行行為）。驗收：開關開時 LINE 回覆能正確說出當日台北天氣，關時隻字不提；不帶該欄位的舊快照行為不變。**不推薦方案 B**（Worker 生成時現查 `getWeather`——重造 App 已有邏輯、拿不到逐角色城市與開關、每則回覆多一次外部呼叫與延遲、還需另存 key）。CWA 小修（P3，僅在保留端點或走方案 B 時）：查無 `location` 時回 `reason:'weather_no_data'`；預設城市正規化為 CWA 接受的名稱。

### Q2 位置

- **原生及二改檔案**：原生 `utils/userLocation.ts:182-199`（`getUserLocationContext`：前後兩次檢查 `canCharacterSeeUserLocation`；隱私圈比對、精度＞1000m 拒絕、只回傳地點文字，座標永不進 prompt；快取僅在記憶體，預設 10 分鐘；對話模式 5 秒總預算，逾時省略）、`utils/userLocationPrivacy.ts:101`（`canCharacterSeeUserLocation`：`enabled && (characterIds === undefined || 包含該角色)`；隱私圈 0.1–100 公里、最多 12 個，邊界不確定時一律隱藏；只取描述性欄位，永不傳座標／郵編／Plus Code）、`components/settings/CharacterAwarenessSettings.tsx:26`（`CharacterLocationAudience`：`undefined`＝所有角色、`[]`＝無人）、`utils/userLocation.ts:200`（背景／排程訊息只帶「定位未知」，永不凍結歷史定位）、`docs/user-location.md`（前台才定位、無後台輪詢／軌跡、配置存本機、不進角色卡／Worker）；二改 `worker/line/src/engines.ts:410-434`（`setLocationState`：座標一出現即拋 `coordinates_not_accepted`；只存 `home: 'home'|'away'`＋`inTaiwan: boolean`，鍵為全域 `location_home`／`location_in_taiwan`／`location_updated_at`；`getLocationState` 讀回三鍵，無 TTL 判斷）、`engines.ts:641-656`（`POST`／`GET /location-state`）；快照 `utils/lineSnapshot.ts:63,195`（`buildLineSnapshot` 明確「白名單——預設不帶定位，欄位直接不組」；檔頭「locationContext 根本不组」）。
- **現況與證據**：`/location-state` 同為死端點；**LINE 今天完全不知道使用者位置**——快照是唯一進生成路徑的位置來源，而 App `buildLineSnapshot` 永遠不填 `locationContext`。快照預設不傳定位的隱私設計**完整保留**，三重保障：App 不組欄位＋Worker 讀不到就跳過＋cutover 後 Worker 連已存的 `locationContext` 都剝除（`db.ts:656`）。但原生授權／隱私／期限／頻道隔離皆只存在 App 側，Worker 側無對應 enforcement（潛在缺口、非現行違規，因無資料流動）：授權（`CharacterLocationAudience` 只活在 App 本機設定，快照不帶 audience，Worker 無法覆核）；隱私區域（隱私圈只在裝置上比對）；有效期限（`location_updated_at` 有存無用，無 TTL 判斷）；頻道隔離（同一份 `snapshot.locationContext` 同時餵私訊與群組／Threads 生成，`context.ts:663,743` 皆 `includeUserLocation: true`；`location_home` 等鍵是全域 state，未按角色／頻道區分）。
- **是否真的存在問題**：現行無隱私外洩、無違規。真正的問題是死程式碼裡的設計債：Worker 側對位置的信任模型是「App 填什麼就信什麼」，一旦將來有人接線，授權、隱私圈、有效期限、頻道隔離四項保障全部不在 Worker 側——接線當下就會變成真問題。**現在不需要重構，但接線前必須先補 enforcement，不能只填欄位。**
- **是否需改善及原因**：僅在 Kess 明確核准「要讓 LINE 知道粗粒度位置」時才做；否則維持現狀，隱私設計保留。
- **最小修改方案**：接線方案（P2，需 Kess 明確核准才做）：維持快照預設不填；App 只在使用者明確開啟且該 LINE 角色在 audience 內時，才以 `getUserLocationContext(char.id)`（已含 audience＋隱私圈＋新鮮定位檢查）的結果填 `locationContext`，且僅限一對一私訊路徑；Worker 側在群組分支關閉位置注入（`group` 時不傳 `locationContext`，或 `includeUserLocation: false`），Threads 公開回覆同理。依賴：App 快照 builder＋Worker `context.ts`。風險中低（位置屬敏感資料；須逐項測試）。驗收：audience＝[] 時 LINE prompt 無位置段；命中隱私圈時只見「家附近」別名；群組訊息 prompt 無位置；快照缺欄位時行為與今日一致。`/location-state` 處置（P3，無呼叫端前不做）：二選一——(i) 直接刪除死路由（最簡單，移除未經審計的寫入面）；或 (ii) 保留待用，但先補 `getLocationState` 的 TTL（建議 24 小時，過期視為未知）＋按 `characterId` 分鍵。**絕不**放寬為接受座標，**絕不**把原生隱私圈複製進 Worker（隱私圈留裝置端；Worker 只收已脫敏文字或粗粒度布林）。

### Q3 日程與時區

- **原生及二改檔案**：原生 `utils/timezone.ts:30-35`（`resolveCharTimeZone`：只有自訂時區啟用才回傳，否則 `undefined`＝跟隨裝置；**沒有任何台北預設值**）、`utils/scheduleTime.ts:9-20`（按角色時區折算牆上時間與日期鍵）、`utils/scheduleGenerator.ts:470-496`（`generateDailyScheduleForChar`：按角色時區日期鍵取既有日程，沒有才 LLM 生成；開關關閉時回 `null`）、`utils/context.ts:99-113`（`buildCurrentScheduleContext`：唯讀既有日程、不觸發生成）；快照 `utils/lineSnapshot.ts:155-196`（`scheduleText` 來自原生日程；`deviceTimeZone` 來自瀏覽器實測時區，不是寫死的台北）；Worker 回覆主路徑 `worker/line/src/context.ts:387-424`（`buildTimeAwarenessBlock`：`effectiveTz = resolveCharTimeZone(char) ?? deviceTimeZone`，角色自訂時區優先、無自訂時用快照裝置時區兜底）；Worker 台北寫死處只在兩條支路：`worker/line/src/proactive.ts:167-190`（`taipeiParts`、`isQuietHoursTaipei`，安靜時段 00:00–07:00，設定存 D1，App 可經 `POST /proactive-config` 調整）、`proactive.ts:539-541`（主動訊息決策 prompt 第一句寫死「現在是台北時間」）、`worker/line/src/engines.ts:120-155`（`activityBlockForHour`：寫死六段作息；`getLifeStatus`：台北時間＋作息區塊＋當日日記＋`unfinished`）。
- **現況與證據**：回覆主路徑的時鐘是正確的：主時鐘＝角色自訂時區＞裝置時區，`scheduleText` 是原生 LLM 日程按角色時區算好的文字；台北時間**沒有**滲入 `processBurstRows` 的生成 prompt。台北時間實際用在三處：(i) 安靜時段判定（台北小時）；(ii) 主動訊息決策 prompt 的「現在是台北時間」；(iii) `/life-status` 的作息區塊與日記日期鍵。(iii) 是死碼：`getLifeStatus` 在 Worker 內除路由外無呼叫方；App 側 16 檔 `utils/line*` 皆無 `life-status`／`life-diary` 字串，也無對應 client 檔。兩套活動推導在程式碼層確實並存（原生 LLM 日程 vs `activityBlockForHour` 寫死六段），但因後者只活在無人呼叫的 `/life-status` 裡，**線上行為沒有矛盾**——模型在同一個 prompt 裡從未同時看到兩份作息。安靜時段用台北是合理的環境適配（管的是使用者何時不想被打擾，使用者本人在台灣、且可在 App 調整起訖）。但有兩個邊界不一致：(i) 決策 prompt 寫死「台北時間」，即使角色設了自訂時區也一樣——主動決策用的鐘與回覆用的鐘不是同一只；(ii) 每日上限以 UTC 日切分（`proactive.ts:367`），安靜時段卻以台北日切分，跨日邊界計數口徑不一致。附帶發現：主動訊息排程觸發器不明——`handleCron` 不跑 `runProactive`，App 側無定時觸發；「每 2 小時」只有註解佐證，觸發來源未驗證。
- **是否真的存在問題**：無立即線上問題：角色自身作息仍遵守原生獨立時區與日程；台北時間在主路徑只出現在安靜時段（合理）。存在兩個潛在／局部問題：(1) 未接線的第二套作息推導（死碼，無害，但哪天有人順手接進 prompt，模型會在同一則回覆裡拿到兩份作息）；(2) 主動決策 prompt 的時鐘與回覆時鐘不一致。
- **是否需改善及原因**：P3 低優先；死碼二選一即可，不要兩邊都留著。
- **最小修改方案**：方案 A（建議）：刪除 `GET /life-status`、`activityBlockForHour`、`getLifeStatus`（`engines.ts:120-155, 554-557`）及對應測試；日記部分見 Q4，可同批處理。依賴：無（無呼叫方）；風險：極低。驗收：`GET /life-status` 回 404 且對應測試刪除。方案 B（若想保留狀態查詢）：把 `getLifeStatus` 改為讀快照的 `scheduleText` 並只把台北時間標示為「使用者那邊的時間」，刪除寫死作息表。主動決策 prompt（P3）：`proactive.ts:539-541` 的 `taipeiParts` 改為以快照的角色自訂時區取時間並標示時區名（與 `context.ts:394` 同一邏輯）；安靜時段保持台北（使用者側），但在 prompt 或狀態回應裡明確標示為「使用者安靜時段」；可順手把每日上限改為台北日切分，或至少在註解寫明口徑差異。**不建議**把 `activityBlockForHour`「修成」讀原生日程後再接進回覆 prompt（原生 `scheduleText` 已經在 prompt 裡了）；也不要把安靜時段改成角色時區。

### Q4 日記

- **原生及二改檔案**：D1 `diary_entries`（`worker/line/src/engines.ts:36-43` schema：`id, date_key, kind, content, created_at`；`:90-108` `writeDiary`：`dateKey` 用台北日期，內容截 2000 字；`:110-119` `listDiary`：只查單一日期；唯一讀者 `getLifeStatus`；唯一寫入口 `POST /life-diary`；檔頭註解定性為「§7.1 自主生活：私人日記＋獨立時間線」）；原生交換日記（`apps/JournalApp.tsx:149,162,331,351`：`DB.getDiariesByCharId`／`saveDiary`／`deleteDiary`；`utils/db.ts:118,2886-2910`：瀏覽器 IndexedDB `AetherOS_Data`，與聊天訊息同一顆本地庫；`:305-323` `syncDiaryCardToChat`：有 `charPage` 的日記才同步進聊天，`metadata.source = 'journal-exchange'`，「單方面寫的日記不進上下文，這是產品規則」；`:680-740` 歸檔流程：`ingestDiaryToPalace` 後寫 `MemoryFragment`（`mem-diary-*`）進 `char.memories`，並標 `isArchived` 防重複；`utils/memoryPalace/pipeline.ts:1594-1660`：把使用者頁＋角色頁偽裝成兩則 Message 餵 `extractMemoriesFromBuffer` 萃取進記憶宮殿）；快照 `utils/lineSnapshot.ts:36-72, 155-196`：`LineSnapshotPayload` 無任何日記／journal 欄位；`recentMessages` 恆為空陣列；`memoryPalaceInjection`／`recallSummary` 寫死空字串。**原生交換日記內容完全不進 Worker。**
- **現況與證據**：用途確實不同：D1 `diary_entries` 是「角色私人日記」——Worker／模型自主寫的、使用者看不到的生活紀錄；原生交換日記是「使用者與角色各寫一頁」的共享日記，角色回覆後會進聊天，歸檔後會進記憶宮殿與神經連結。兩者作者、讀者、可見性都不同。兩套紀錄互不相通：沒有任何同步、引用或共用 ID；快照也不帶日記。原生側的日記→記憶宮殿鏈路是通的；Worker 側的日記→任何東西鏈路是斷的。`diary_entries` 目前只有寫入、無讀者：唯一讀者 `getLifeStatus` 本身只活在無人呼叫的 `/life-status` 裡；唯一寫入口 `POST /life-diary` 無 App 呼叫方、無 Worker 內部呼叫方。生產環境中該表幾乎必然是空的；即使有人寫入，也沒有任何 prompt、介面或排程會讀它——寫了等於沒寫，只佔 D1 空間與程式碼表面積。潛在日期口徑差異：`writeDiary` 用台北日期鍵，原生交換日記用使用者本地日期；若日後兩邊要對帳，跨 00:00–08:00 台北時段會差一天。D1 日記無刪除／保留機制：只有 insert＋單日 select，沒有刪除路由、沒有 TTL；一旦開始寫入，只會累積。
- **是否真的存在問題**：是，但影響很小。問題不是「兩套重複紀錄打架」（用途、可見性、作者都不同，不構成重複），而是 **Worker 側那套是死的**：寫入口與讀入口都無接線，`diary_entries` 是只寫不讀的孤兒表；同時它與原生日記在產品敘事上都叫「角色的生活紀錄」，容易讓後續開發者誤以為兩邊是同一份資料而接錯線。**不需要同步。**
- **是否需改善及原因**：P3 低優先；二選一，不要建同步。
- **最小修改方案**：方案 A（建議）：連同 Q3 的 `/life-status` 一起刪除 `POST /life-diary`、`writeDiary`、`listDiary`、`diary_entries` schema（`engines.ts:36-43, 90-119, 559-567`）及相關測試。依賴：無（無呼叫方、表實質為空）；風險：極低；未來若要「角色私人日記」功能，應改為由 Worker 在生成／主動訊息流程內直接寫 `memory_items`（已有互通層），而不是另起一套日記表。驗收：`POST /life-diary` 回 404；`GET /life-status` 一併移除；D1 不再建 `diary_entries` 表。方案 B（若產品上想保留「角色私日記」概念）：先補一個真實寫入方再談——例如主動訊息／決策流程在模型產出值得記的生活片段時調 `writeDiary`（需產品決定寫什麼、使用者是否可見），並給 App 一個唯讀入口（沿用 `lineSocialSuggest.ts` 的 client 模式，明確標示無發送行為）；在此之前不要只留一個空 POST 端點。**明確不做**：D1 `diary_entries` ↔ IndexedDB 交換日記的雙向同步（D1 私人日記若同步進交換日記，等於把「角色私下寫的」攤給使用者看；交換日記若同步進 D1，則是把使用者已可見的內容再抄一份，且會繞過記憶宮殿的萃取與 `isArchived` 防重複）；也不要把交換日記全文塞進快照（快照協議明定不回傳聊天原文；日記進記憶只需經現有的 `ingestDiaryToPalace` 萃取鏈路）。附帶（P3，可與方案 A 同批）：若選方案 A，在 `engines.ts` 檔頭或 `JournalApp.tsx` 註解留一句話，說明「角色生活紀錄的唯一權威是 App 側交換日記＋記憶宮殿；Worker 不另存日記」，防止後人重建第二套。

### Q5 搜尋

- **原生及二改檔案**：Worker 側 `worker/line/src/engines.ts:492-523`（`searchBackground`：直打 `api.search.brave.com/res/v1/web/search?q=…&count=5&country=TW&search_lang=zh-hant&ui_lang=zh-TW`，header `X-Subscription-Token: env.BRAVE_API_KEY`；無 key 回 `not-configured`；`formatSearchBackground` 把 hits 揉成「你本來就知道的背景…不要提你是查來的」；唯一呼叫端是 `/search-dry-run`，`engines.ts:664-672`）；App 原生搜尋 `utils/realtimeFetchCore.ts:72-136`（`performSearch`：同樣 Brave、同樣參數，但走自建代理 Worker `${getProxyWorkerUrl()}/search`（預設 `https://proxy.friedsully.com`），key 以 `X-Brave-API-Key` header 帶入，key 由呼叫端以參數傳入；實際呼叫端 `utils/agenticTools.ts:210`，用 App 側使用者自己的設定 key `realtimeConfig.newsApiKey`，供 agentic 工具迴圈使用）；App MCP（`utils/mcpClient.ts`、`utils/groupChat/mcp.ts`、`apps/Settings.tsx`＋`components/settings/McpConnectionConsole.tsx`）：通用機制，使用者自行新增伺服器（`localStorage` key `aetheros.mcp.servers`），模型 tool-call 轉發到該伺服器；沒有內建 Brave／搜尋伺服器，也沒有搜尋專用設定。MCP 與搜尋無關。設定來源：`worker/line/src/types.ts:219`（`LineEnv.BRAVE_API_KEY?: string`，選填；註解「§7.4.3 搜尋（Brave Search 免費額度）。未設時搜尋端點回 not-configured」）；`worker/line/wrangler.toml` 全文無 `BRAVE`、無 `[vars]` 段。
- **現況與證據**：狀態為預留接口＋dry-run，未正式接線。`searchBackground`／`formatSearchBackground` 的唯一呼叫端是 `/search-dry-run`；生產三路（LINE 回覆 `processBurstRows`、主動訊息 `runProactive`、Threads 自動 `autoReplyToPost`）皆未接搜尋。App 端也沒有任何地方呼叫 LINE Worker 的 11 條 §7 路由（`notes/evan-line-engines-routes.md`，Rafayel 複驗 `553fd530`）。**Brave 台灣來源沒有沿用原生搜尋或 MCP 設定**：兩邊是平行實作——同一供應商、同一組查詢參數各自寫死；App 側 key 走 `realtimeConfig.newsApiKey`＋代理 Worker，Worker 側 key 走獨立 secret `BRAVE_API_KEY`＋直連。正式 LINE／Threads 回覆目前完全沒有即時網路知識：搜尋結果從未進入任何生產 prompt。
- **是否真的存在問題**：目前沒有實際問題。沒有使用中的重複程式、沒有重複花費：Worker 搜尋未被生產呼叫，即使 `BRAVE_API_KEY` 已設也不會被消耗；App 搜尋正常走自己的 key。潛在問題（latent，非 live）：重複金鑰設定——若日後把 Worker 搜尋接進生產路徑，同一把 Brave key 要在兩個地方各填一次，且查詢參數在兩處各自寫死，日後改參數會漂移。
- **是否需改善及原因**：現在不改程式，P3 暫不處理。唯一建議是文件備註。
- **最小修改方案**：在 `notes/evan-line-engines-routes.md` 或 `worker/line/src/engines.ts` 的 `searchBackground` 註解補一行——「正式接線前決定 key 單一來源（沿用 App 端 `newsApiKey` 經快照／provider 帶入，或 Worker 獨立 secret 二選一），不要兩邊各填」。依賴：無。風險：無（純文件）。日後若要正式接線時才做（P2，到時再排）：選一邊為準：(i) Worker 端沿用 App key——由快照／`dialogueApi` 同款管線帶入，Worker 不再自備 `BRAVE_API_KEY`；或 (ii) 明確宣告 Worker 搜尋用獨立 key（例如免費額度分開計），並在 `wrangler.toml` 註解與 App 設定頁互指。驗收：生產路徑帶搜尋背景做一次 dry-run，確認只打一次 Brave API、回應不出現「根據搜尋結果」字樣；`/search-dry-run` 無 key 時仍回 `not-configured`。

### Q6 人格決策

- **原生及二改檔案**：原生 prompt 組裝（共用，`worker/line/src/context.ts`）：`buildLineCharacterRequest`（:618-679）經 `resolveCharacterContext` → `renderCoreContext` 組出 system prompt，欄位包括角色人格（`char.name`、`char.description`、`characterInstructions(char)`、世界書、worldview、selfInsights）、關係（`resolveCharacterUser` 解析 `user`＋`char.userPersona`）、情緒（`buildEmotionContext`，只在 `isScheduleFeatureOn(char) && char.emotionConfig?.enabled` 時拼入）、記憶（`readableContextMemories`、`memoryPalaceInjection`／`recallSummary`）、世界認知（`snapshot.worldCognitionText` 按場景取用：私訊 `linePrivate`、群組 `lineGroup`、Threads `threadsPublic`）、其他快照欄位（`scheduleText`、`anniversaryHint`、`holidayReminder`、`locationContext`、`deviceTimeZone`、`lastInteractionTs`）；`buildThreadsCharacterRequest`（:713-760）：同一份 `coreContext` 語意，決策內建於指示中（模型只輸出 JSON `{"decision":"reply"|"skip"|"dm"|"remember","reason","reply"}`）。三套生產決策（各自獨立，未共用 `decideAction`）：(1) LINE 回覆（`processBurstRows`，`index.ts:498-690`）：無決策層，直接生成；(2) 主動訊息（`runProactive`，`worker/line/src/proactive.ts:501-660`）：自有邏輯，用 `buildLineCharacterRequest` 包一段決策用 `userContent`（記憶要點、未完成事項、她最近 Threads 貼文），模型輸出 `{"decision":"send"|"wait"|"skip","kind":"morning"|"remember"|"unfinished"|"checkin"|"social"|"none","draft","reason"}`，`parseProactiveDecision` 解析；social kind 併入同一次決策，並非呼叫 `suggestSocialShare`；`social` 在真跑時被 hold 為 `wait`（`SOCIAL_DRY_RUN_ONLY`，`proactive.ts:596-602`）；(3) Threads 自動回覆（`autoReplyToPost`，`worker/line/src/threadsAuto.ts:431-556`）：自有邏輯，用 `buildThreadsCharacterRequest` 做「一次模型呼叫同時決策＋起草」，`parseThreadsDecision` 解析；`reply` 才走 `publishPost`，`skip`／`dm`／`remember` 只寫 `threads_auto_log`、本階段不自動發 LINE 私訊；正式觸發：每分鐘 cron → `runThreadsCron`，開關預設關。二改決策引擎（`worker/line/src/engines.ts`）：`decideAction`（:213-300）：用快照＋原生 builder（`buildThreadsCharacterRequest`／`buildLineCharacterRequest`）＋`callLineChat`（與生產路徑同一模型管線、同一 `dialogueApi`）；action 五選一 `reply`／`dm`／`remember`／`wait`／`skip`＋`deferMinutes`；`remember` 是唯一有寫庫副作用的分支（寫 `memory_items` kind=`'fact'`）；唯一呼叫端是 `POST /decision-dry-run`。`suggestSocialShare`（:302-…）：從 D1 `threads_posts` 取她最近 5 則，用 `buildLineCharacterRequest` 挑一則起草 LINE 私訊；dry-run，不發送、不寫記憶；唯一呼叫端是 `POST /social-suggest`；App 底層 client `utils/lineSocialSuggest.ts`（`previewLineSocialSuggest`）只包這支路由，**無 UI 呼叫端**。`/social-share`（`engines.ts:594-623`）：`confirm:true` 才真經 `sendProactivePush` 發送，並寫 `social_log`＋`memory_items` kind=`'joke'`；無 App 呼叫端。
- **現況與證據**：外部社群及主動行動**有使用原生人格、關係、情緒及世界認知**——因為三條生產路徑與 `decideAction` 共用同一套 builder 與同一份快照。差異只在「決策指示」那一段各寫各的。**確實另有行為不同的決策引擎——而且是三套，不是兩套**：action 集合不同（decideAction：reply／dm／remember／wait／skip＋`deferMinutes`；runProactive：send／wait／skip＋kind 五類；threadsAuto：reply／skip／dm／remember，無 wait）；`remember` 語意不同（decideAction 真的寫庫；runProactive 只是 kind 標籤；threadsAuto 只寫 log）；`dm` 語意不同（decideAction 回傳決策不執行；runProactive 無此選項；threadsAuto 只寫 log 不發 LINE）；`wait` 語意不同（decideAction 附 `deferMinutes` 無人消費；runProactive 是節流／安靜時段的擋下狀態；threadsAuto 無此選項）。`decideAction` 只在 dry-run 路由被呼叫。角色寫死問題（窄而真實）：`decideAction` 的任務字串寫死「你是夏以晝，在公開留言區回她／在 LINE 私訊裡回她」（`engines.ts` 約:247、:255 兩處）；`coreContext` 本身用的是 `snapshot.char.name`，所以換角時 system prompt 會說正確名字，但決策任務句仍命令模型當夏以晝——兩者打架。`decideAction` 目前是夏以晝專用，不是通用機制；換角即錯。附帶發現：`/social-share` 是 §7 路由中唯一「真的發送」的入口，卻**不經過 `runProactive` 的節流**——handler 內無開關、安靜時段、每日上限、間隔檢查；有 `LINE_WORKER_TOKEN` 即可手動觸發。目前無 App 呼叫端，風險未被觸發，但這條路繞過了主動訊息的全部 guardrail。
- **是否真的存在問題**：(1) 三套決策詞彙＋三種 `remember`／`dm` 語意並存——真實的漂移風險，但目前未造成 live 事故，因為 `decideAction` 未上線；生產的兩套各自有節流與 log，行為可預期。(2) `decideAction` 寫死「你是夏以晝」——真實的小缺陷，但目前只影響 dry-run 驗證。(3) `decideAction` 的 `remember` 無節流／去重——潛在問題：每次模型選 `remember` 就新增一列 `memory_items`（id 恆唯一，無去重），若日後接進高頻生產路徑會無上限寫庫。(4) `/social-share` 繞過節流——真實的防護缺口（低暴露），與「social 只 dry-run」的 Kess 定案精神相牴觸。(5) `suggestSocialShare` 與 proactive 內嵌 social 是同一功能兩份實作——目前不構成問題：前者是 dry-run 專用草稿器（無 UI 入口），後者是正式決策的一部分；兩者都讀同一 `listHerRecentThreadsPosts`，未重複花費、未互相干擾。
- **是否需改善及原因**：(2)(4) 為 P2，上線／接線前必修；(1)(3) 現在不重構，留待接線時處理；(5) 不需處理。
- **最小修改方案**：(2) 角色寫死——P2（`decideAction` 要上線前必修；不上線則 P3）：把 `engines.ts` 兩處 task 字串的「你是夏以晝」改為 `你是${snapshot.char.name}`（snapshot 在 task 組裝前已取得；`suggestSocialShare` 不需改）。依賴：無。風險：極低（純字串）。驗收：對非夏以晝角色快照打一次 `/decision-dry-run`，確認回覆／決策理由不再自稱夏以晝；另對夏以晝快照重跑一次，行為不變。(4) `/social-share` 節流缺口——P2（hardening，半天內可做）：在 `engines.ts:594` handler 開頭加一道與 `runProactive` 同源的檢查（開關＋安靜時段＋每日上限；或最簡方案：沿用 `getProactiveConfig` 的 `blockedBy` 邏輯，不通過即回 429／`wait`）。依賴：`proactive.ts` 的 config 讀取函式。風險：低（只擋手動觸發，不影響已上線路徑，因本來就無 App 呼叫端）。驗收：安靜時段內打 `/social-share {confirm:true}` 應被拒、無 push、無 `social_log` 寫入；非安靜時段仍可手動發送。(1)(3) 決策三套並存——現在不重構（P3，留待接線時處理）：在 `decideAction` 上線前才需要統一；屆時選定一組 action 詞彙（建議以 `runProactive` 的 send／wait／skip＋kind 為準，因其已有完整節流），把 `dm`／`deferMinutes` 定義為「寫入待辦／排程」而非空轉，並給 `remember` 加上與 `upsertMemoryItems` 去重或每日上限。驗收（接線時）：同一事件分別走三路 dry-run，`remember` 語意一致；`wait` 皆有消費者（排程重試）；`dm` 皆有明確落點（發 LINE 或寫 log 二選一，不可靜默丟失）。(5) `suggestSocialShare` 保持 dry-run 底層能力即可（符合 Kess 2026-12-18 11:22 定案：不新增正式入口，後續接入既有自主活動流程時再由那邊呼叫）。

### Q7 記憶

- **原生及二改檔案**：Worker 端三個不同的記憶體（不是同一個東西）：(1) 快照 `line_context_snapshots`（App 投影的唯讀快取）：`worker/line/src/db.ts:75-79` 表定義（`character_id` PK、`snapshot_json` 整包 JSON）；`:638-661` `getSnapshot`（按 `characterId` 讀整包；`excludeLegacy=true` 時剝掉 `memories/refinedMemories/activeMemoryMonths/impression/selfInsights/buffInjection/memoryPalaceInjection/roomPlatesInjection/recallSummary/innerState/locationContext/scheduleText`，只留日期證明的 `provenOwnerDmMemory`，`:622-636`：`memories` 須 `mood!== 'palace'` 且日期晚於 cutover 日）；`:667-673` `putSnapshot`；唯一寫入端：App `POST /line-snapshot` → `worker/line/src/index.ts:1451` → `handleSnapshot`（`:1176-1199`，驗 token、去密鑰鍵、寫庫並把 `line_bot_config.character_id` 綁定為該角色）；App 側組裝 `utils/lineSnapshot.ts:159-230`（`char` 經 `buildLineSnapshotChar` 白名單投影，`utils/lineSnapshotProjection.ts:48-81`；`:185-197` 把 `memoryPalaceInjection` 與 `recallSummary` 強制清空為 `''`，並註明「快取召回可能含私人 LINE 匯入，絕不回傳」）；同步觸發與指紋 `utils/lineSnapshotSync.ts:10-15, 92-137`。(2) `memory_items`（Worker 側獨立要點庫）：`worker/line/src/proactive.ts:79-98`（`MEMORY_KINDS = fact / commitment / preference / unfinished / joke / collection / event`；`MEMORY_SOURCES = line / threads / sullyos-app / float`；表欄位只有 `id / content_hash / kind / source / content / speaker / related_id / status / created_at / updated_at`——**沒有 `character_id`、沒有 user space、沒有事件指紋欄位**；`:239-287` `upsertMemoryItems`（同 id＋同 hash 跳過、不同 hash 蓋寫、`status='deleted'` 軟刪留痕）；`:289-309` `listMemoryItems`（delta 拉取）與 `listMemoryContext`（`status='active'`，`unfinished` 優先、`LIMIT 20`））；寫入端：① `POST /memory-sync`（`proactive.ts:945-951`，App 推上來；本次讀檔未追到 App 側呼叫方）；② `decideAction` 的 `remember` → kind=`'fact'`（`engines.ts:267-276`，id 為 `decision-<kind>-<uuid>`，只經 `POST /decision-dry-run` 觸發）；③ `POST /social-share` 的 joke（`engines.ts:610-616`，id `joke-<postId>`，須 `confirm:true`，手動）；讀取端：`runProactive`（`proactive.ts:532-536`，進主動訊息決策 prompt）與 `getLifeStatus`（`engines.ts:143-147`，經 `GET /life-status` 回傳）。**主回覆路徑 `processBurstRows` 完全不呼叫 `listMemoryContext` / `listMemoryItems`。**(3) `line_sync_outbox`（待同步對話佇列，不是記憶庫）：`db.ts:684-691` `insertOutbox`（欄位含 `character_id / line_event_id / line_user_id / audience / verified_kind / memory_scope / memory_text / memory_replay_source / synced`）；寫入 `index.ts:451-486` `writeOutboxBurst`；讀回：擁有者 1:1 連續性經 `readVerifiedOwnerDmHistory`（`worker/line/src/activity-line-history.ts:15-31`，最近 30 則、`created_at > cutover`、驗證 audience／payload `source.type='user'`），在 `processBurstRows`（`index.ts:630-643`）當 `dmHistory` 進 prompt；App 拉取經 `GET /line-sync`＋`POST /line-sync/ack`（`index.ts:1231-1330`，keyset 遊標、ACK 後才標 `synced=1`）。Worker 不做任何原生記憶檢索：`types.ts:93` 註明「`memoryPalaceInjection / recallSummary`：瀏覽器算好的召回文字（Worker 不做向量檢索）」；全 Worker 檔內無 vector／BM25／recall 呼叫。App 側進宮殿的唯一路：`utils/lineMemoryBridge.ts:32-107` `runLineMemoryBridge`（`navigator.locks` 跨 tab、檢查 `memoryPalaceEnabled`／embedding＋lightLLM 設定／legacy cutover、`claim` 收據後 `processReceipt` 調 `importExternalMemoryText(raw, id, …)`，即原生 `utils/memoryPalace/pipeline.ts:2417`；逐事件一則引文、結果分 `stored / existing / empty / review / lock`）。收據與墓碑在 `utils/lineReceipts.ts:66-73, 118-123, 288-310, 338-381`（`deletedReceiptIds`／`deletedMemoryNodeIds`，SHA-256 `tombstoneId`＋`stableEventFingerprint`，備份攜帶 `deleted`＋`decisions`）。
- **現況與證據**：快照＝唯讀投影快取：App 算好、Worker 原樣拼入、可被整包覆寫；`getSnapshot` 讀到的 `char.memories` 是 App 角色檔的投影，不是 Worker 生成的記憶。啟用狀態取決於 App 有無上傳（無快照時 `processBurstRows` 直接失敗）；cutover 過濾只在 `LINE_MEMORY_CUTOVER_MS` 有設定時生效，否則回傳完整舊快照。`memory_items`＝獨立長期要點庫（不是純快取）：有自己的寫入／軟刪／delta 同步生命週期、無 TTL、內容是提煉要點而非原文；但它**不進主回覆 prompt**，只服務主動訊息（`runProactive`，另受開關／安靜時段／每日上限節流）與 `/life-status`。對主線對話的記憶權威影響目前很小。outbox＝待同步資料：`synced=0` 未拉走即重試，ACK 後標記；`memory_scope`／`memory_text` 是重播用的來源標籤，不是獨立記憶。**原生記憶宮殿權威保住**：Worker 從不寫宮殿；唯一寫入是 App 側 `lineMemoryBridge → importExternalMemoryText`（原生提取／去重／向量化流程，未繞過）；快照裡的宮殿注入在 App 組裝時即被清空，Worker 拿不到宮殿原文。`memory_items` 與宮殿是平行存在的兩套要點／節點，未互相寫入。
- **是否真的存在問題**：有，兩處真缺口＋一處待決策：(1) **T-25 指紋級聯未覆蓋 `memory_items`（真缺口）**：`lineReceipts.ts` 的刪除／排除只對 receipts 與已匯入宮殿的節點生效，檔案內無任何對 `memory_items` 的引用；`memory_items` 沒有事件指紋欄位，id 是呼叫方自訂（`line:<eventId>` 只是註解建議、`decision-<uuid>`、`joke-<postId>`），`upsertMemoryItems` 的 `deleted` 只認同一 id 的 `POST /memory-sync`；本次讀檔亦未見 App 刪除流程會對 `/memory-sync` 送 `status='deleted'`。後果：使用者在 App 刪除／排除一則 LINE 來源後，宮殿節點有墓碑擋重播，但 Worker 側由同一事件提煉出的 `fact / unfinished / joke` 仍為 `active`，下次 `runProactive` 仍會拿來決策；且已從 `GET /memory-sync` 拉走的項目，Worker 標 deleted 後 App 側無對應清除通知。歷史無指紋資料不級聯（T-25 已知限制）在 `memory_items` 同樣成立，且更徹底——它連指紋欄位都沒有。(2) **`memory_items` 無跨空間隔離鍵（latent 缺口，目前未爆發）**：無 `character_id`、無 user space、無 audience，`listMemoryContext`／`listMemoryItems` 全域查詢；換綁角色／擁有者時 `setBotConfigFields` 會旋轉 `memory_epoch`（`db.ts:179-185, 219-234`），但 `memory_items` 完全不引用 `memory_epoch`，換綁不清空、不失效。現況因 `line_bot_config` 單一綁定（單 owner、單角色）而未造成實際跨角色洩漏；一旦多角色共用同一 D1，`unfinished`／`fact` 會跨角色出現在主動訊息裡。對照：快照／outbox 有 `character_id`；活動時間線 scope 是 `SHA-256(owner + character)`。(3) **主回覆不用 `memory_items`（待決策，非 bug）**：`unfinished`（答應過還沒做的事）只在主動訊息與 `/life-status` 出現，LINE 正在回覆的當下模型看不到它。這可能是刻意（保持主 prompt 瘦、避免跨平台要點污染），也可能是遺漏——程式碼本身無法判定意圖。
- **是否需改善及原因**：(1)(2) 為 P1／P2，安全／資料完整性最高優先；(3) 為決策項，非 bug。
- **最小修改方案**：**P1 — `memory_items` 加隔離鍵（依賴：D1 遷移；風險低）**：表加 `character_id TEXT`（＋索引）與 `memory_epoch TEXT`（可空）；`upsertMemoryItems`／`listMemoryContext`／`listMemoryItems` 全部按當前綁定 `character_id` 過濾；`setBotConfigFields` 換 `character_id`／`owner_user_id` 時，舊綁定的列標 `status='deleted'` 或隨 `memory_epoch` 失效。舊列回填為當前綁定角色（單綁定假設下安全）。驗收：綁定 A 寫一條 `unfinished`，換綁 B 後 `GET /life-status` 與 `runProactive`（dry-run）皆不再出現；換回 A 後恢復。**P2 — 把 T-25 刪除接進 `memory_items`（依賴 P1 的欄位或至少 id 對應表；風險中）**：最小版：App 刪除／排除某 LINE 事件時，對由此事件衍生的 `memory_items` id（`line:<eventId>` 前綴）經 `POST /memory-sync` 送 `status='deleted'`；Worker 側 `upsertMemoryItems` 已支援此語意，不需改 Worker。需先盤點 App 側哪些寫入曾用 `line:<eventId>` 以外的 id（`decision-*`、`joke-*` 無穩定事件對應者列為已知限制、不強行回溯）。驗收：刪一則已提煉出 `fact` 的 LINE 訊息 → `GET /memory-sync?since=0` 不再含該條，且 `runProactive` dry-run 的記憶清單無該條；宮殿墓碑行為不變。**P3（決策項，非必須）— 是否讓主回覆讀 `memory_items`**：若要，`processBurstRows` 在 `buildLineCharacterRequest` 前加 `listMemoryContext`（已是 `unfinished` 優先、20 條上限，prompt 成本可控），僅限 owner 1:1。風險：要點是提煉文字、可能與快照記憶重複；驗收：`unfinished` 事項在當輪回覆中被正確提及且不重複快照內容。若決定維持現狀，只需在需求檔記一筆「刻意不接」，不寫程式。

### Q8 活動時間線

- **原生及二改檔案**：Worker 活動時間線（角色活動，非使用者行程）：`worker/line/src/activity-timeline.ts:9-16`（`ACTIVITY_KINDS = shower / retest_report / meal / exercise / meeting`，僅 5 種，寫死；`ActivityFact = { kind, origin, at}`，`origin ∈ line_dm / line_group / app_private / threads_post / threads_reply`；`ACTIVITY_TTL_MS = 48h`、`ACTIVITY_MAX_FACTS = 64`；`:43-96` `detectActivityClaims`（正則：第一人稱／無主詞的完成句 vs `starting` 句，排除疑問、引文、過去／未來時間詞、他人主語）；`:100-121` `guardActivityReply`（按句切分，衝突句整句刪、其餘保留，`completed` 收集）；`:127-136` `buildActivityPrompt`（只渲染型別事實：時間＋種類，公開目的地隱藏頻道標籤但保留時間；另加 shower／retest 的防矛盾約束句））；`worker/line/src/activity-store.ts:14-36`（`role_activity_v1(scope, emission_id, origin, kind, occurred_at)`，`scope = SHA-256(['role-activity-v1', ownerId, characterId])`，`emission_id = SHA-256([origin, id])`；`:95-116` `prepareActivityPublication`（發送前 `guardActivityReply`＋租約，`confirm()` 只記 `completed` 的 kind）；`:109-115` `pruneActivityTimeline`（刪過期））；`worker/line/src/activity-line-adapter.ts`（`:18` `activityEnabled = LINE_ACTIVITY_ENABLED === 'true'`；`:25-44` `activityLineRoute`（憑 inbox `payload.source` 認證路由，群組須在 `LINE_ACTIVITY_GROUP_IDS` 白名單內）；`:52-58` `groupActivityMessages`（群組用極簡 system prompt，**不用快照／記憶**）；`:76-134` `sendBurstWithActivity`（發送成功後才 `publication.confirm()`）；`:138-161` `recoverConfirmedLineActivity`（已確認發送但中斷時，從 `line_sent_log` 取發送時間補記）；`:165-213` `handleLineActivity`（`GET` 讀事實；`POST` 僅接受 `{characterId, emissionId, kinds}` 型別事實，`origin='app_private'`，須 token＋租約））；寫入來源只有兩條：① LINE 回覆（模型草稿經 `guardActivityReply` → 確認發送後記）；② App `POST /line-activity`（本次讀檔未追到 App 側呼叫方——若無呼叫方，`app_private` origin 目前不會產生事實）；Threads 轉接只在註解稱「可以傳」，未接線。進 prompt 位置：`worker/line/src/index.ts:645-651`（`processBurstRows`，僅 `route && activityScope` 時，把 `buildActivityPrompt` 附加到 `messages[0]` 末尾；群組模式下 `messages[0]` 是 `groupActivityMessages` 的 system 訊息，同樣附加）。定期清理：`index.ts:1411-1415` cron 經 `pruneActivityTimeline` 刪過期事實。App 側／原生對照：預定作息（`utils/scheduleGenerator.ts:437, 511`，經 `ContextBuilder.buildCurrentScheduleContext` 算成 `scheduleText` 進快照，Worker 在 `context.ts:556` 原樣附於核心上下文末尾）；自由活動（`utils/lifeSimAutonomous.ts:321` `runAutonomousTurn`，App 內，不寫 `role_activity_v1`、不進 Worker）；生活紀錄（`apps/JournalApp.tsx:609-691`，交換日記歸檔 → `char.memories`，經快照進 prompt 的長期記憶段，與活動時間線無直接連動）；家園／彼方（`utils/worldHome/scheduler.ts:146` `WorldScheduler`、`utils/vrWorld/scheduler.ts` `VRScheduler`，App 內定時觸發器，皆不寫活動表、不進 LINE prompt）；Worker 側第三套日記（`engines.ts:36-43, 90-115, 138-147`，不進 `processBurstRows` 生成 prompt）；快照不帶活動（`utils/lineSnapshot.ts`／`lineSnapshotSync.ts` 的快照欄位與指紋皆無活動事實；`utils/activityBackup.ts` 與 LINE 活動時間線無關）。
- **現況與證據**：語義是「角色說過自己做了什麼」的防自相矛盾守衛，不是使用者的活動紀錄。`detectActivityClaims` 只跑在模型草稿／已確認回覆上，不跑在使用者的傳入訊息上；存的只有 `{kind, origin, at}` 型別事實，不存原文。啟用狀態是環境變數閘門（`LINE_ACTIVITY_ENABLED === 'true'` 才走活動路由；關閉時走舊路）；正式環境變數值無法從程式碼驗證。跨平台現況是 LINE-only：`app_private` 的 POST 端口存在但 App 呼叫方未追到；Threads 未接線。同一 scope 下 `line_dm` 與 `line_group` 的事實共用（`projectActivityFacts` 只對公開目的地過濾「公開來源」的事實，私訊來源的事實不進群組 prompt，但守衛仍對全部事實執行）。與原生日程／日記的關係：三者來源與用途分離——作息（預定計畫，`scheduleText`）、活動時間線（已宣稱完成的 5 種行為，48h）、日記／長期記憶（生活紀錄，`char.memories`）；在 LINE prompt 內三者分屬不同段落（核心上下文末尾的日程、附加的活動提示、記憶段的長期記憶），模型看得到三份材料。
- **是否真的存在問題**：無重大 bug；有兩處真缺口與一處語義重疊（皆不構成「必須重構」）：(1) **「即將開始」不持久化（真缺口，小）**：`starting` phase 只用於當輪 `guardActivityReply` 的衝突判斷，從不寫庫（`confirm()` 與 `recoverConfirmedLineActivity` 都只取 `phase === 'complete'`）。後果：角色說「先去洗澡」後若換頻道／下一輪，時間線不知道他正在洗澡，只能防「同輪又說一次要去洗」，不能跨輪防「又說要去洗」或「洗完沒」。(2) **App／Threads 的角色活動進不來（真缺口，中，取決於 T-36／跨平台目標）**：若角色在 App 私聊說了「剛吃完飯」，沒有已追到的呼叫方會把這件事 `POST /line-activity`，LINE 端時間線無從得知；反之 LINE 的事實也不回流 App（`GET /line-activity` 存在，但 App 側讀取方未追到）。現況是「LINE 內跨頻道（私訊↔群組）」而非「跨平台」。(3) 語義重疊存在，但有標頭區隔，不算混淆故障：同一件事可同時出現在三處（作息表預定 19:00 吃飯、時間線 19:05 說吃完飯、日記／記憶晚上寫「今天吃很好」）；三者時間與表述不同，prompt 段落標頭也不同；模型理論上能區分預定／已完成／回憶。真正的模糊點只有一個：時間線的 `complete` 以「角色說出口」為準，不是真實世界驗證——若模型幻覺一句「剛運動完」並成功發送，它就成為 48 小時內的事實，且**沒有刪除／更正活動事實的 API**（只有 TTL 過期與 cron 清理），錯的事實要等 48 小時才消失。另注意：`retest_report` 是 Kess 專屬種類（眼睛復測），5 種寫死在 Worker、無按角色設定——對通用使用者是適配限制，不是故障；`shower` 的 1 小時防重複與 `retest_report` 的 12 小時防重複也是寫死常數。
- **是否需改善及原因**：(1)(2) 為 P2；(3) 為 P3。
- **最小修改方案**：**P2 — 持久化 `starting`（依賴：無；風險低）**：`role_activity_v1` 加 `phase` 欄（或另表），`confirm()` 同時記 `starting`（帶到期，如 1 小時）；`buildActivityPrompt` 對未過期的 `starting` 加一句約束；`hasConflict` 已有 `starting` 邏輯可沿用。驗收：LINE 私訊說「先去洗澡」→ 換群組問「去洗澡了嗎」，模型不再回「還沒去／正要去」；48h 後事實消失。**P2 — 接通 App 側 `POST /line-activity`（依賴：確認 App 側呼叫方是否已存在——本次未追到，需另查；風險中）**：若不存在，在 App 私聊生成路徑（角色回覆確認發送後）對已確認的完成句調 `detectActivityClaims` 同款判斷（或直接複用 Worker 的 `POST /line-activity`，只送 `{kind}`），`origin='app_private'`。驗收：App 私聊說吃完飯 → `GET /line-activity` 出現 `meal / app_private`，且 LINE 下一輪不再叫他去吃飯。Threads 同理，但須先確認公開貼文的活動宣稱是否該進同一 scope（目前 `projectActivityFacts` 已有公開過濾，可沿用）。**P3 — 活動事實更正（依賴：無；風險低）**：`handleLineActivity` 加 `DELETE`（按 `emission_id + kind`，須 token），或在 `POST` 接受 `kinds: []` 表示撤回；供 App 側「說錯了」時清除。驗收：誤記的 `shower` 可在 48h 到期前手動清除。無此需求時可不做——TTL 會自然清掉。**不建議做的事**：不要把活動時間線併入日程表或日記／記憶宮殿——三者語義不同（預定／已宣稱完成／長期回憶），合併反而製造混淆；不要擴充 kinds 到通用活動清單，除非先有按角色設定的種類表（否則只是把寫死清單換大一點）。

## 8. 已確認的架構問題（統整）

### P1——安全／隱私／資料完整性（最高優先）

| # | 問題 | 檔案 | 現況與證據 | 是否真問題 | 是否需改善／原因 | 最小修改方案 | 優先級／依賴／風險／驗收 |
|---|---|---|---|---|---|---|---|
| P1-1 | `memory_items` 無跨空間隔離鍵 | `worker/line/src/proactive.ts:79-98, 239-309`；`worker/line/src/db.ts:179-185, 219-234` | 表無 `character_id`、無 user space、無 `memory_epoch`；`listMemoryContext`／`listMemoryItems` 全域查詢；換綁時 `memory_epoch` 旋轉但 `memory_items` 不引用。現況單一綁定（單 owner、單角色）未爆發 | 是，latent 缺口。目前未洩漏，但多角色共用同一 D1 即跨角色洩漏 `unfinished`／`fact` 進主動訊息 | 是。安全／資料完整性最高優先；修在接線擴大前 | 表加 `character_id TEXT`（＋索引）與 `memory_epoch TEXT`（可空）；三個函式全部按當前綁定過濾；換綁時舊列標 `deleted` 或隨 epoch 失效；舊列回填為當前綁定角色 | P1；依賴 D1 遷移；風險低；驗收：綁定 A 寫一條 `unfinished`，換綁 B 後 dry-run 不再出現，換回 A 後恢復 |
| P1-2 | T-25 刪除／排除未覆蓋 `memory_items` | `utils/lineReceipts.ts`（墓碑只對 receipts 與宮殿節點）；`worker/line/src/proactive.ts:239-287`（`upsertMemoryItems` 已支援 `status='deleted'` 語意） | App 刪除 LINE 事件後，宮殿節點有墓碑擋重播，但 Worker 側同源提煉的 `fact`／`unfinished`／`joke` 仍為 `active`，下次 `runProactive` 仍會拿來決策；未見 App 刪除流程對 `/memory-sync` 送 `status='deleted'`；`memory_items` 連指紋欄位都沒有 | 是，真缺口。已刪除的內容可在主動訊息復活 | 是。資料完整性；與 P1-1 同批做 | App 刪除／排除某 LINE 事件時，對由此事件衍生的 `memory_items` id（`line:<eventId>` 前綴）經 `POST /memory-sync` 送 `status='deleted'`；Worker 不需改。先盤點 App 側哪些寫入曾用 `line:<eventId>` 以外的 id（`decision-*`、`joke-*` 無穩定事件對應者列為已知限制、不強行回溯） | P2（與 P1-1 同批時為 P1 級）；依賴 P1-1 的欄位或至少 id 對應表；風險中；驗收：刪一則已提煉出 `fact` 的 LINE 訊息 → `GET /memory-sync?since=0` 不再含該條，且 dry-run 記憶清單無該條；宮殿墓碑行為不變 |

### P2——核心一致性／防護缺口（接線或上線前必修）

| # | 問題 | 檔案 | 現況與證據 | 是否真問題 | 最小修改方案 | 優先級／依賴／風險／驗收 |
|---|---|---|---|---|---|---|
| P2-1 | `/social-share` 繞過主動訊息節流 | `worker/line/src/engines.ts:594-623`；`worker/line/src/proactive.ts:510-530`（`runProactive` 節流） | §7 唯一真的發送入口，無開關／安靜時段／每日上限檢查；僅 token 手動觸發、目前無 App 呼叫方，暴露低但與「social 只 dry-run」定案相牴觸 | 是，防護缺口（低暴露） | handler 開頭加與 `runProactive` 同源的檢查（開關＋安靜時段＋每日上限；或沿用 `getProactiveConfig` 的 `blockedBy` 邏輯，不通過即回 429／`wait`） | P2；依賴 `proactive.ts` config 讀取函式；風險低；驗收：安靜時段內打 `/social-share {confirm:true}` 應被拒、無 push、無 `social_log` 寫入；非安靜時段仍可手動發送 |
| P2-2 | `decideAction` 寫死「你是夏以晝」 | `worker/line/src/engines.ts:247, 255` | 換角即錯；`coreContext` 用 `snapshot.char.name`，決策任務句仍命令模型當夏以晝，兩者打架；目前只影響 dry-run 驗證 | 是，小缺陷；上線前必修 | 兩處 task 字串改為 `你是${snapshot.char.name}` | P2（上線前必修；不上線則 P3）；依賴無；風險極低；驗收：對非夏以晝角色快照打 `/decision-dry-run`，不再自稱夏以晝；夏以晝快照重跑行為不變 |
| P2-3 | 活動時間線 `starting` 不持久化 | `worker/line/src/activity-timeline.ts`；`worker/line/src/activity-store.ts:95-116` | `starting` 只用於當輪衝突判斷，從不寫庫；角色說「先去洗澡」後換頻道／下一輪，時間線不知道他正在洗澡 | 是，真缺口（小） | `role_activity_v1` 加 `phase` 欄，`confirm()` 同時記 `starting`（帶到期，如 1 小時）；`buildActivityPrompt` 對未過期的 `starting` 加約束句 | P2；依賴無；風險低；驗收：LINE 私訊說「先去洗澡」→ 換群組問，模型不再回「還沒去／正要去」 |
| P2-4 | App／Threads 的角色活動進不來 | `worker/line/src/activity-line-adapter.ts:165-213`（`POST /line-activity`，App 呼叫方未追到）；`worker/line/src/activity-store.ts:105-108`（Threads 只在註解） | 時間線現況是 LINE-only，不是跨平台；App 私聊說了「剛吃完飯」，LINE 端無從得知；反之亦然 | 是，真缺口（中，取決於 T-36／跨平台目標） | 接通 App 側 `POST /line-activity`（先確認呼叫方是否已存在）；App 私聊生成路徑在角色回覆確認發送後送 `{kind}`，`origin='app_private'`；Threads 同理（先確認公開貼文活動宣稱是否該進同一 scope） | P2；依賴：確認 App 側呼叫方是否已存在；風險中；驗收：App 私聊說吃完飯 → `GET /line-activity` 出現 `meal / app_private`，且 LINE 下一輪不再叫他去吃飯 |
| P2-5 | 天氣接線（功能需求，非 bug） | 見 §7 Q1 | LINE 生成路徑完全不知道天氣；Worker `/weather` 是死端點 | 否（缺功能，不是故障） | 僅在 Kess 決定時做；方案 A：App 快照加可選 `weatherText`（按逐角色城市＋`weatherEnabled` 算好），Worker 原樣拼入；不要走 Worker 現查方案 B | P2（功能）；依賴 App 快照＋Worker 型別／context；風險低；驗收見 §7 Q1 |
| P2-6 | 位置接線（需 Kess 明確核准） | 見 §7 Q2 | LINE 今天完全不知道使用者位置；快照預設不傳定位三重保障完整 | 否（缺功能，不是故障）；但接線前必須先補 enforcement | 僅在核准時做；App 只在 audience 內且一對一私訊時填 `locationContext`，Worker 群組／Threads 分支關閉位置注入 | P2（功能＋隱私）；依賴 App 快照 builder＋Worker `context.ts`；風險中低；驗收見 §7 Q2 |
| P2-7 | 搜尋 key 單一來源 | 見 §7 Q5 | 兩邊平行實作，各自寫死參數；目前無重複花費 | 否（latent）；接線時才成真問題 | 僅在正式接線時做；二選一：App `newsApiKey` 經快照帶入，或宣告 Worker 獨立 secret | P2（接線時）；依賴無（決策）；風險無（決策）／接線時低；驗收見 §7 Q5 |
| P2-8 | 決策三套並存的統一 | 見 §7 Q6 | 三套 action 詞彙＋三種 `remember`／`dm`／`wait` 語意並存；`decideAction` 未上線，生產兩套各有節流與 log | 是漂移風險；目前未造成 live 事故 | 僅在 `decideAction` 上線前做；以 `runProactive` 詞彙為準，統一語意，`remember` 加去重／上限 | P2（接線時）；依賴無；風險低；驗收（接線時）：同一事件走三路 dry-run，`remember` 語意一致；`wait` 皆有消費者；`dm` 皆有明確落點 |

### P3——低優先／死碼清理／小修

| # | 問題 | 檔案 | 現況 | 最小修改方案 | 優先級／驗收 |
|---|---|---|---|---|---|
| P3-1 | 死碼刪除：`/life-status`＋`activityBlockForHour`＋`getLifeStatus`、`POST /life-diary`＋`writeDiary`／`listDiary`＋`diary_entries` | `worker/line/src/engines.ts:36-43, 90-155, 554-567` | 皆無呼叫方；`diary_entries` 實質為空的孤兒表；第二套作息推導與原生日程語義衝突但未上線 | 方案 A（建議）：與 Q4 同批刪除及相關測試；若想保留狀態查詢，改讀快照 `scheduleText`（方案 B） | P3；驗收：`GET /life-status`、`POST /life-diary` 回 404；D1 不再建 `diary_entries` 表 |
| P3-2 | 主動決策 prompt 時鐘與回覆時鐘不一致 | `worker/line/src/proactive.ts:539-541` vs `worker/line/src/context.ts:394` | 決策 prompt 寫死台北，角色設自訂時區時用的鐘是錯的；每日上限 UTC 日 vs 安靜時段台北日口徑不一致 | 改為與回覆同一只鐘（角色自訂時區＞裝置時區）；安靜時段保持台北並明確標示為「使用者安靜時段」；每日上限改台北日切分或註明口徑差異 | P3；驗收：`POST /proactive-dry-run` 在角色設自訂時區時，決策依據時間與該時區一致；安靜時段仍擋得住 |
| P3-3 | CWA 查無地點無錯誤訊號 | `worker/line/src/engines.ts:447-483` | 預設 `'台北'` 很可能查無 CWA 正式地名，仍回空成功 | 查無 `location` 時回 `reason:'weather_no_data'`；預設城市正規化 | P3（僅在保留端點或走方案 B 時）；驗收：`GET /weather?city=台北` 有 CWA key 時回有效結果，查無時明確回錯誤原因 |
| P3-4 | `/location-state` 處置 | `worker/line/src/engines.ts:410-434, 641-656` | 死路由；無 TTL、按全域鍵、未按角色分鍵 | 二選一：刪除死路由，或補 TTL（建議 24h）＋按 `characterId` 分鍵；絕不接受座標 | P3（無呼叫端前不做）；驗收見 §7 Q2 |
| P3-5 | 活動事實更正 API | `worker/line/src/activity-line-adapter.ts:165-213` | 模型幻覺一句「剛運動完」並成功發送，就成為 48 小時內的事實，無刪除／更正 API | `handleLineActivity` 加 `DELETE`（按 `emission_id + kind`，須 token），或 `POST` 接受 `kinds: []` 表示撤回；無需求時可不做，TTL 會自然清掉 | P3；驗收：誤記的 `shower` 可在 48h 到期前手動清除 |
| P3-6 | 主回覆是否讀 `memory_items` | `worker/line/src/index.ts:498-680`；`worker/line/src/proactive.ts:289-309` | `unfinished` 只在主動訊息與 `/life-status` 出現，主回覆當下模型看不到；可能是刻意，也可能是遺漏 | 決策項，非 bug；若要接，`processBurstRows` 在 `buildLineCharacterRequest` 前加 `listMemoryContext`（僅限 owner 1:1）；若維持現狀，在需求檔記一筆「刻意不接」即可 | P3（決策）；驗收見 §7 Q7 |

## 9. 合理且不需要修改的獨立實作（不要重構）

- **安靜時段用台北**（Q3）：管的是「使用者何時不想被吵」，歸屬使用者正確，且可在 App 調整起訖。不要改成角色時區。
- **快照預設不傳定位**（Q2）：App 不組欄位＋Worker 讀不到就跳過＋cutover 剝除，三重保障完整保留。
- **D1 私人日記與交換日記不互通**（Q4）：用途、作者、可見性皆不同；同步反而會洩漏角色私下內容或繞過宮殿萃取。現狀正確，缺的只是寫清楚。
- **Brave 搜尋 dry-run 未接線**（Q5）：無使用中的重複、無重複花費；兩邊平行實作目前無害。
- **`suggestSocialShare` 與 proactive 內嵌 social 並存**（Q6）：前者是 dry-run 草稿器（無 UI 入口），後者是正式決策的一部分；同源、無干擾。
- **決策三套並存（現況）**（Q6）：`decideAction` 未上線，生產兩套各有節流與 log；現在重構只會動未上線的程式又無驗收場景。
- **原生作息／時區權威**（Q3）：回覆主路徑時鐘正確（角色自訂時區＞裝置時區），台北未滲入。
- **原生記憶宮殿權威**（Q7）：Worker 從不寫宮殿、不做向量檢索；唯一寫入是 App 側 `lineMemoryBridge → importExternalMemoryText`。
- **活動時間線與作息／日記分離**（Q8）：預定／已宣稱完成／長期回憶三者語義不同、段落標頭區隔；不要合併。
- **兩個排程器**（Part A §6）：原生 `VRScheduler`（VR 世界）vs `WorldScheduler`（家園離線 tick）職責不同，非重複。
- **LINE 記憶管理頁 vs 原生記憶宮殿頁**：`apps/LineMemoryManagementApp.tsx` 只管 LINE 來源的刪除／排除，引擎不動；屬擴充而非平行引擎。
- **後台保活振盪器**：fork 曾建後移除（`9b5b2b5` → 移除 `fb1bdc4`）；手機測試失敗（「一樣斷」），已移除，非現存重疊。

## 10. 建議改善順序

1. **P1 兩項**（`memory_items` 隔離鍵、T-25 刪除覆蓋）——安全／資料完整性最高優先；兩者同批做，後者依賴前者的欄位或至少 id 對應表。注意：現況單一綁定、主動訊息觸發器未驗證，兩項皆為 latent 缺口而非線上洩漏；修在接線擴大／多角色之前，不需停工。
2. **P2 防護缺口**（`/social-share` 節流、`decideAction` 去角色寫死）——半天級 hardening，上線前必修。
3. **P2 跨平台**（活動 `starting` 持久化、App 側 `POST /line-activity` 接通）——與 T-36（LINE 真實播放狀態同步）同屬跨平台感知，視 T-36 進度排。
4. **P2 功能接線**（天氣 `weatherText`、位置 audience 內填寫、搜尋 key 單一來源、決策統一）——全部以 Kess 逐項核准為前提，不要自行開工。
5. **P3 死碼清理**（`/life-status`＋`/life-diary` 刪除、主動 prompt 時鐘、CWA 小修、`/location-state` 處置、活動事實更正 API）——順手批次，不單獨立項。
6. **台灣適配收尾**（見 §5.2）：提示詞與手冊繁中收尾＋一次全庫掃描定量（高）；台灣節日 preset 與中央氣象署來源（中）；台灣地址／地區服務（低）；預算設定（中）、全域通知設定（低）。
7. **上游合併審查**（見 §3）：合併前審查自訂 App 記憶宮殿寫入授權與我方墓碑的交界、群聊向量刪除與 T-12／T-25／T-28 語意對齊；其餘上游能力逐項由 Kess 決定是否合併（見 §11）。
8. **T-08 私人原稿位置確認**：`sullyos-internal` 目前為空；Rafayel 接受邀請後推送私人原稿，十項稽核細節才能驗證。

## 11. 排除後真正值得考慮的未來功能

排除規則（Kess 要求）：不列原生已有、不列上游已規劃（上游會自己做）、不列我們已安排（任務池已有）。排除後剩下的分三類：

### 11.1 可合併的上游能力（已實作、待逐項決定是否合併）

| 能力 | 價值判斷 | 注意 |
|---|---|---|
| 自訂 App 生態（審核／舉報 Worker、寫入接口、讀取世界書與記憶宮殿、桌面組件、接口 v2） | 高價值，但必須先過記憶／授權交界審查（§3 末段兩處） | 合併時確認自訂 App 寫入不繞過 T-25 墓碑、不復活已刪記憶 |
| 群友 NPC＋編排（`utils/groupChat/npc.ts`、`orchestrate.ts`） | 中價值；群聊體驗擴充，與 T-12 後台群聊協議同範圍，需確認語意不衝突 | 與 T-12 設計對照後再決定 |
| 群聊對齊私聊（請求組裝、消息氣泡、流式預覽、心象、譯文、語音） | 中價值；屬原生體驗補齊 | 合併風險檔案含 `apps/Chat.tsx`、`apps/GroupChat.tsx` |
| 備份救援匯出（`DatabaseRescue.tsx`） | 中價值；大型 IndexedDB 讀取重試＋限定範圍救援匯出，與我方 T-22／T-28 同範圍 | 確認與墓碑／receipt 語意一致 |
| 空間管家 App（本機圖片篩選與清理） | 低～中價值；新 App，與現有備份／使用者空間相關 | 產品選擇 |
| 收藏聯合搜尋（聊天與語音聯合搜尋、按角色篩選） | 低～中價值 | 產品選擇 |
| 記憶宮殿修復（刪除收進單個事務、事務體未跑完報錯、重複生成修復、消化進度顯示） | 中價值；與我方記憶安全同範圍，需確認不衝突 | 合併前對照 T-25／T-28 |
| 輸出上限修復（截斷標明、上限不低於 4000、思考預算不擠占正文） | 中價值；屬原生生成品質 | 低風險 |
| iOS／Android 發布更新（TestFlight 11、Android 3.5.43、定位上限 12 秒） | 中價值；行動裝置發布線 | 需確認殼層改動與我方無衝突 |
| AMSG2 救援模式指引、懸浮球外觀 | 低價值 | 產品選擇 |

### 11.2 桌寵／造型室（上游已實作，純產品選擇，不屬架構問題）

桌寵 v3.20 正式發布＋造型室大量美術迭代。是否合併是產品方向決定：桌寵是新的陪伴形態，與現有陪伴 App（`apps/CompanionApp.tsx`）是不同產品面；造型室是美術迭代。建議由 Kess 在體驗層面決定，不列入架構改善順序。

### 11.3 真正的新增構想（兩邊都沒有、池子也沒有）

排除後，真正全新的構想很少——這本身就是盤點的結論：產品面已經很廣，未來工作以**鞏固與合併**為主，不是以發明新功能為主。僅有的幾項：

- **台灣節日 preset、中央氣象署天氣來源、台灣地址／地區服務**（§5.2）：屬台灣適配缺口，不是新功能發明；按 §10 第 6 項排。
- **活動時間線跨平台接通**（P2-4）：屬既有能力的接線完成，不是新功能。
- **公私版本分離設計**：已取消（Kess 2026-12-18 15:40）。單一產品、單一核心、統一更新；不再列為未來功能。
- **主回覆讀 `memory_items` 的決策**（P3-6）：若決定接，是既有要點庫的接線完成；若維持現狀，只需在需求檔記一筆「刻意不接」。
- 其餘：上游已規劃的 Apple 平台路線圖（WidgetKit、AlarmKit、Live Activity）、amsg2 擴充、ElevenLabs 串流語音、好友圈真實來源、角色陪逛——**已排除**（上游已規劃，上游會做；我們不另起平行實作）。

## 12. 未驗證點／限制

- T-08 十項稽核細節：公版摘要只有 7 行抽象；私人原稿應在 `kess-float-phone/sullyos-internal`，但該 repo 目前是空的（2026-12-18 ~15:15 查核）；未經 Kess 確認私人位置前無法取得。
- 原生在上游現版 `c6eb4766` 的檔案異動：本地樹是基底 `12f62afb`，不是上游現版；上游現版新增檔案見 §3，但基底檔案在上游現版是否被修改（例如 `utils/chatPrompts.ts` 被 `743a366` 動過）未逐檔核對。
- 兩邊 compare 的完整檔案數：compare API 檔案清單上限 300 個；上游側回傳正好 300 個，fork 側同樣只回 300 個且集中在 `apps/`、`components/`，真實異動檔數可能更多。
- 全庫剩餘簡體字串總數：未重掃整個 repo；§5 只抽樣已知檔案（提示詞、手冊、音樂 UI）。
- 上游自訂 App 記憶宮殿寫入授權與我方 T-25 墓碑是否衝突：需合併時逐行審查授權檢查點（`69a0134`、`9737f12` vs `utils/lineMemoryBridge.ts`、`utils/lineSnapshot.ts`）；目前只有主旨＋路徑層級的推斷。
- PR #44 的 test 結果：盤點時 test 仍在跑；16:00 查核為 FAILURE（2 項非基線新增失敗，見 §6 T-12 列），以合併時 CI 綠為準。
- T-41 折疊＋記憶的真機狀態：PR #39／#41 已部署，待 Kess 重測。
- 生產環境變數實際值（`LINE_ACTIVITY_ENABLED`、`BRAVE_API_KEY`、`CWA_API_KEY`、`OPENWEATHER_API_KEY`、`LINE_MEMORY_CUTOVER_MS` 等是否已設）無法從程式碼唯讀驗證；Q8 的活動路由是否在正式環境啟用取決於該變數。
- 主動訊息「每 2 小時排程」的觸發器不在已讀檔案內（`handleCron` 不跑 `runProactive`；App 側只有手動測試入口）；若由外部系統打 `POST /proactive-run`，不影響本報告結論。
- 「App 側 11 條引擎路由皆未接」：本次逐條驗證了 `/life-status`、`/life-diary`、`/weather`、`/location-state`、`/search-dry-run`（皆無呼叫方）；`/social-suggest` 有 client 但無 UI 入口；其餘路由（`/decision-dry-run`、`/social-share`、`/package-*`）的「無 App 呼叫方」沿用 `notes/evan-line-engines-routes.md`（Rafayel 複驗 `553fd530`），未逐一重驗。
- `POST /memory-sync` 的 App 側呼叫方本次未追到；`GET /line-activity` 的 App 側讀取方本次未追到。
- fork 側兩個 SHA：T-06 第二批修正與 PR #9 合併的 SHA 在來源間不一致，未引用；以提交主旨＋日期為準。
- GitHub code search 對此 repo 無索引；「無呼叫方」的結論依據為逐檔讀取具名檔案（全部 `worker/line/src/*` 關鍵檔、全部 `utils/line*` 16 檔、9 個 App 側 LINE 客戶端檔案、完整 tree 清單），非數學意義上的全倉 grep。

---

## 附：關鍵檔案索引

- Worker 二改：`worker/line/src/engines.ts`、`worker/line/src/index.ts`、`worker/line/src/context.ts`、`worker/line/src/db.ts`、`worker/line/src/proactive.ts`、`worker/line/src/threadsAuto.ts`、`worker/line/src/activity-timeline.ts`、`worker/line/src/activity-store.ts`、`worker/line/src/activity-line-adapter.ts`、`worker/line/src/activity-line-history.ts`、`worker/line/src/types.ts`、`worker/line/wrangler.toml`
- App 快照／同步／記憶橋接：`utils/lineSnapshot.ts`、`utils/lineSnapshotProjection.ts`、`utils/lineSnapshotSync.ts`、`utils/lineMemoryBridge.ts`、`utils/lineReceipts.ts`、`utils/lineProactive.ts`、`utils/lineSocialSuggest.ts`、`utils/lineActivityBridge.ts`
- 原生系統：`utils/memoryPalace/`（`pipeline.ts`、`db.ts`）、`utils/realtimeWorldCore.ts`、`utils/weatherSources.ts`、`utils/characterWeather.ts`、`utils/userLocation.ts`、`utils/userLocationPrivacy.ts`、`utils/realtimeFetchCore.ts`、`utils/agenticTools.ts`、`utils/scheduleGenerator.ts`、`utils/scheduleTime.ts`、`utils/timezone.ts`、`utils/context.ts`、`utils/lifeSimAutonomous.ts`、`utils/mcpClient.ts`、`apps/JournalApp.tsx`、`apps/ScheduleApp.tsx`、`components/settings/CharacterAwarenessSettings.tsx`、`components/settings/WeatherSourceSettings.tsx`、`components/settings/LineSettings.tsx`、`components/schedule/TimeContractCalendar.tsx`

## 來源文件

- Part A：`hidden_files/architecture-inventory-partA.md`（211 行）
- Part B：`hidden_files/architecture-inventory-partB.md`（8 問逐項追蹤）
- T-18：`files/product-experience-inventory-DRAFT.md`（47 項）
- T-19 玩家審查、T-08 公版摘要（`rafayel/t08-public-summary`，`docs/native-integration-audit-summary.md`）、GPT 統整規格 V1.0（`files/product-experience-spec-gpt-v1.0.md`）、任務池 `files/TASK_POOL.md`（T-01–T-49）
