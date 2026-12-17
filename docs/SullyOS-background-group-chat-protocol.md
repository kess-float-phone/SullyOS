# 後台群聊生成：實作前四項契約（設計補充）

- 任務：m_6e00fe0713bf4e0e、m_97852965f11d4ea5；規格基準 master 071fea60。
- 前置文件：SullyOS-background-group-chat-design.md（fdefcef7）。本文件只補設計與驗收，不修改程式或振盪器、不部署。
- 現況與提案分開：原生單聊 input 目前 7 天；單聊 receipt 的移除去重窗目前 48 小時。下面數值是首版群聊契約，不變更單聊。

## 1. Worker 能力與版本握手

現有 /config-check 的 instantTick、instantBackground 不代表支援群聊。新增獨立 instantGroup capability，回報 protocolMin/Max、supportedModes、observed worker build，以及明確的 backgroundReady。v1 僅可啟用原生兩模式中已通過文字同等性驗證的模式；Worker 應檢查既有 tick 排程綁定、DB/schema 可讀及必要能力，再標 ready；不能只看版本字串或依賴 enabled。App 取雙方共同版本，快取只限同 origin＋使用者＋連線世代（最長 5 分鐘），切帳號、切 Worker 和 Worker 回版本不同時失效。
- 發送前沒有相容能力：明示未支援，維持原前景。POST 驗版本與所有權後才接受。若已經送 POST，只有原 Worker 的明確「未受理」可恢復原前景重新發送；逾時、401/不明結果或升級期間均只查原 roundId，不改走本機，不把私人內容送新 Worker。
- 受理時回原 roundId、群組序號、狀態與期限；狀態／取消端點需在升級兼容現有有效 receipt。關閉新雲端能力只阻擋新受理，不應消失已受理狀態；舊單聊握手不變。

## 2. Group input、receipt 與清理

- 先由既有授權傳輸取得短時送件票據（10 分鐘），綁已驗證使用者、群組、roundId、輸入摘要及基準版本；對受理過的同一 ID 一律讀既有結果。未受理的暫存加密 input 超過 1 小時清掉；已受理的單輪上限 30 分鐘，不以續租讓它無限延長。
- 終態（完成／取消／到期）後先記 receipt，再清 input；即使清理失敗，原生清理工作分批補刪，input 最長 24 小時。活躍任務若接近硬期限先終止任務、寫終態並撤租，再刪資料，不能先刪 Worker 仍要使用的 input。
- receipt 只留歸屬、roundId、輸入摘要、序號、終態、時間及結果引用，不存提示詞／金鑰／對話原文；終態後保留 7 天。結果沿既有 outbox；本機交易成功 ACK，依現有更短限制或最多 7 天保留，加密結果清理後仍可查終態，不可重新生成。
- 已受理 ID 的舊請求到期後只能讀狀態；receipt 被清除且票據過期時回 GONE／請求已過期，不當新任務。到期門檻看 Worker 時鐘、時間可注入測試。沿既有 tick／清理機制與批次上限，群照租戶＋群組＋roundId 收尾，不碰單聊或其他群組。

## 3. 取消與完成的競態

- 以持久化終態及 Worker lease fencing 裁決；不以 UI 按下取消當作服務端已停。受理前，取消可先留下票據範圍的 tombstone，之後重送同 roundId 仍顯示取消。
- 受理後只有原 owner 可取消。取消 CAS 若先勝：改 cancelled、撤租，後續模型回來不得發、不得寫 outbox 或副作用；不能承諾中止已發出的模型請求或免付費。完成 CAS 若先勝：同一交易落地 outbox 與完成 receipt，取消回 already_completed，結果保留供查詢或按原生規則處理，不能把完成說成取消。
- 若設備離線，UI 顯示「取消確認中」，回線先查同輪，不能先刪本機追蹤點。先前成員文字只作 Worker 區段暫存，v1 最終完成才整輪發布；取消前暫存不算已送出，取消後不匯入任何未發布段。模型回應／worker crash 在提交前不明，不在前景補跑整輪。

## 4. 多裝置、同群與衝突

用部署＋所有者＋groupId 當 group sequencer 範圍。採 v1 每群最多一個有效雲端輪次：Worker 交易內先核對基準版本，再取得唯一 active slot、配遞增 groupSeq、寫 receipt 並排入既有 scheduler；不能用裝置時鐘決定順序。相同 roundId／同摘要是去重，不同內容重用 ID 拒絕。同群第二台的不同 roundId 在首輪未終態時回 group_busy／既有輪次序號（不回別人的資料；同一合法 owner 才看狀態），不暗中排隊，也不退回本機同時生成。不同群仍可並行。
- 首輪完成後，第二台必須先回補已發布輪，重新讀群組版本與成員再以新 roundId 送出；舊基準明確回 stale_group_base。取消與到期使 slot 可釋放，不倒退序號。由於舊版前景裝置不受新 Worker scope 控制，接收端仍須核對群組觸發錨點、成員及版本；若無法判定安全合併，標示衝突並保留待處理，不覆寫訊息、不輸入記憶、不自動重跑。
- 群內順序以 groupSeq 與 ordinal 排，跨裝置回補按穩定 ID 去重，本地交易成功後才 ACK。驗收：兩裝置同時 POST（一受理、一 busy）；第一輪取消先勝、完成先勝、崩潰後 lease 回收各跑；舊基準、晚到 outbox、重複 ACK、跨群 ID 碰撞、升降版本、票據到期與離線超過 7 天全部跑；隔離後做 iPhone PWA 切背景、鎖屏與重開測試，再決定移除振盪器。

來源：worker/amsg/src/index.ts（config-check、tick 與 outbox）、instantInput.ts（單聊 input TTL）、instantReceipt.ts（單聊移除窗與原子 receipt）、utils/amsgInstantChat.ts（單聊取消及回補參考）。以上是供 Caleb 定案的設計契約，尚未實作或執行測試。
