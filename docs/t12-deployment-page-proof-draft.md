# T-12：部署身分與逐頁補收隔離草案

狀態：提案，供 Caleb 定案。沿用 native ACK / capabilities fixture；沒有正式路由、環境變數、D1 遷移或 gate 改動。

## 部署身分配置與保留

- 使用每個 AMSg 安裝唯一、不可含使用者資訊的隨機 UUID v4（候選非秘密 binding `AMSG_GROUP_DEPLOYMENT_ID`）。由安裝流程一次配置；不設通用預設、不從 URL、Worker 名稱、bundle 版本或請求資料推算。
- 目前 `selfUpdate.ts::rebuildBindings` 將既有非秘密 binding 原樣保留；這是 self-update 的候選，不代表 Wrangler 手動部署、從零部署、搬遷或回滾已驗證。一般程式更新保留 UUID；更換獨立資料邊界或複製到另一環境時發新 UUID。舊 UUID 不借給新環境。
- 缺值、格式不合、功能未開、未通過既有連線驗證都不提供部署身分，App 不建立正式群聊補收。現行 `backgroundReady: false` 不變，單聊不依賴此值。

## 每頁 native outbox 與 ACK

- 只綁既有 SDK client 成功初始化及已驗證 `/capabilities` 得到的 UUID，連同 owner、Worker、App 使用者空間與連線世代，不另外讀全域設定換 client。
- 每一頁 native GET 的信封都要有服務端產生的 `deploymentId`，放在 SDK 已解密並驗證完整性的資料裡；不從群聊訊息內欄位、單獨探測或另一趟請求推認。舊版、未加密、缺值或不符的頁不交給群聊 dispatcher；空白頁也應含證據，不以空白當驗證通過。
- 同一頁先驗信封與當前綁定，才執行現有逐筆群聊驗證；每筆仍檢查封包與既有群聊 messageId、owner 與群組權威範圍。IndexedDB 交易提交後才能呼叫原 client ACK，服務端在既有 adapter 進原生寫入前比對群聊 ID 所帶的部署範圍；換部署不銷帳。一般私聊保留原路徑，不新增收件系統。
- SDK 2.11.0 會保留解密後的額外資料欄位。服務端 4.0.0 現有 native GET 不會發這個欄位：接線前須定案用上游可維護的擴充點，在現有信封加欄位；不先複製 GET、繞過原生判定或開 gate。
- 最小隔離驗收：同 client 逐頁、空頁有證據、未加密/缺證據/更換來源時從該頁起停止群聊寫入與 ACK、原部署重送不重複銷帳。沒有正式部署或真機驗收的主張。
