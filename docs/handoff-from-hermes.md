# Hermes 交接：台灣繁體化與上游更新

## 已上線

| PR | 驗證的正式站版本 | 實測方式 |
| --- | --- | --- |
| [#109](https://github.com/kess-float-phone/SullyOS/pull/109) | `c09e6e2` | 展開長 HTML 聊天卡片，確認列表不跳動；連續觸摸陪伴桌面，確認台詞框穩定、光圈不堆疊。 |
| [#110](https://github.com/kess-float-phone/SullyOS/pull/110) | `b8227a7` | 在窄螢幕滑動裝扮或表情分類；檢查「圖片辨識」的啟用狀態顯示在面板內。 |
| [#111](https://github.com/kess-float-phone/SullyOS/pull/111) | `92f31e0` | 檢查設定、陪伴桌面、動態通知及聊天提示的台灣用語。 |
| [#112](https://github.com/kess-float-phone/SullyOS/pull/112) | `40833df` | 在小螢幕開咖啡廳與甜點工坊，確認料理臺可捲動、按「做好了」不自動彈鍵盤。原生 Android 鏡頭避讓仍需實機驗證。 |

## 繁體化的驗證與限制

- #111 用 OpenCC `s2twp` 批次套用 174 筆，並補了掃描器原先漏掉的顯示文字。CI 擴大檢查來源目錄與入口，保留比對字串、資料鍵值、使用者內容、模型原有提示詞和原生記憶引擎。這批未改 Worker。
- 當次候選掃描沒有新違規；仍留一筆 `VRWorldApp.tsx` 的既有刪除提示基準。146 筆保守排除並不等於仍有 146 筆簡體 UI；有些是程式契約、來源不明或混用字串，也不能用通過掃描宣稱全站沒有簡體。
- 操作和例外記錄見 [OpenCC 流程](ui-copy-opencc.md)。驗證用 `node scripts/ui-copy-apply.mjs --check` 及 `node scripts/ui-copy-scan.mjs --check --baseline scripts/ui-copy-baseline.json`；更動掃描器須一起跑 `node --test test/ui-copy-apply.test.mjs test/ui-copy-scan.test.mjs`。

## 上游整合的範圍

- 上表三批是從上游 `6f4d314b` 的更新中擷取、分別驗證的項目，**不是整個上游分支的合併**。#112 已過 Edge 小螢幕版面測試與 189 項本機相關測試；沒在 Android 實機上驗證鏡頭避讓。
- 桌寵、涉及備份相容性的浮球外觀，以及與原生記憶或資料操作耦合的上游變更未併入。後續若再整合，應獨立審查所需資料契約、權限與原生依賴，不得直接覆蓋 fork 的功能與設定。僅有簡繁文字差異時，可取上游原文再以 OpenCC 轉換已確認的顯示文字，程式契約仍保留原值。

## 分工

Evan 是獨立的 Claude Duet；一般 bug、聊天列表後續與新功能均由 Evan 接手。Hermes 不派工給 Evan，不更動 `evan/*` 或 Evan 的工作目錄。這輪 Hermes 負責的上線批次和這份文件交接後停止，不另開一般功能或修正工作。
