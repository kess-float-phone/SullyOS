# 整合聊天（通訊）

一個外殼、四個分頁，內容都接原生功能，不另存聊天資料，也不碰記憶引擎。

## 桌面與名稱

- 桌面顯示名是「通訊」（`utils/launcherDisplayNames.ts`）。`constants.tsx` 的 `name` 仍是「糯米聊天」：使用統計的「打开糯米聊天」靠它，改了就斷成兩個事件。
- 通訊在底欄（`DOCK_APPS`），聊天未讀數掛在它上面。聊天、群聊、嗶嗶列在 `LAUNCHER_HIDDEN_APP_IDS`，五種桌面外觀和方圖遷移推布局時都略過它們。App 本身照常：從通訊、通知、懸浮球捷徑都進得去，舊布局裡的格子原樣留在資料裡。
- 新手引導第 5 步圈的是通訊（`[data-launcher-item="chat_hub"]`）。神經連結仍在桌面。

| 分頁 | 內容來源 |
|---|---|
| 訊息 | `ChatInbox`（`hub` 參數帶分類與搜尋）；點進去是原生 Chat／GroupChat |
| 聯絡人 | `characters`，依拼音首字母分組（`utils/chatHubContacts.ts`）；右側按鈕開神經連結的該角色 |
| 動態 | 原生 `FriendFeedApp`，沿用它的 App 鎖 |
| 主頁 | 存錢罐本月結餘、貼圖庫、裝扮與設定入口；開關直接讀寫原生偏好 |

## 返回

`utils/chatHub.ts` 記住目前分頁與「從哪裡打開」，只在記憶體。回桌面或改走原本的合併列表就結束。

- 從分頁打開的 App 要經過 `ChatHubApp` 裡包過的 `openApp`，關閉時才回到原分頁。
- `ChatHubReturn` 換掉裡面 App 的 `closeApp`。系統返回先問該 App 自己的處理，不處理才回整合聊天。
- 聊天室、群聊只要工作階段還在就回整合聊天；從桌面直接打開的不算。
- 直接打開到 App 裡某一頁（`launchFromChatHub(appId, entry)`，捷徑的 `characterId` 優先、再來 `entryId`），離開那一頁就回通訊，不先回 App 首頁。各 App 在離開那一頁的地方看 `chatHubEntry(appId)`：設定的主動訊息 2.0（`amsg2`）、個人檔案的手辦櫃（`figures`）、外觀的聊天裝扮（`sharing`）、神經連結的該角色、群聊的「建立群聊」視窗（`create`，建好後 `clearChatHubEntry`）。從通訊新增入口時要一起接。

## 深淺色與強調色

深色跟隨系統（`prefers-color-scheme`），和「外觀」裡的深色模式無關。底色是純中性灰，不用全黑、不偏藍，測試會擋。

- `ChatHubTone` 在 `<html>` 設 `data-chat-hub`，並輸出 `buildChatHubCss` 的樣式；離開就移除，所以原生入口完全不變。
- 聊天室：把 Tailwind 的中性色與淺彩色類別換成深色版。比重只比單一類別高一點，使用者以 `.sully-chat-root` 開頭的裝扮 CSS 仍然優先。自己畫好底色的卡片（`.sully-chat-card-face` 帶內嵌 `background`）保留原配色。
- 一起聽的卡片用 `var(--hub-listen-*, 原色)`，只有深色會換。
- 嗶嗶：`apps/friendFeedDark.css` 逐條覆蓋寫死的淺色。嗶嗶新增寫死的顏色時，這裡要一起補。
- 內建氣泡跟強調色；自製氣泡不動。
- 強調色存在 `theme.chatHubAccent`，跟其他外觀一起保存與備份，只收 `#rrggbb`。預設中性灰。文字用的強調色會自動調到看得清楚。

從分頁打開的其他 App（存錢罐、設定、外觀、神經連結等）維持它們原本的外觀。
