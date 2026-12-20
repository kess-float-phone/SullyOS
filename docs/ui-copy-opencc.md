# 台灣繁體 UI 文案：OpenCC 乾跑與回歸門檻

掃描器只讀原始碼、輸出 JSON 到 stdout；沒有寫回模式，不啟動 App，也不讀取執行時資料、不連線。乾跑建議不是改動許可，不能把報告當取代清單。審閱時先確認文案只由 UI 顯示，以及不與提示詞、資料契約、測試假資料、使用者內容或原生記憶共用；有疑問就保留原文。

## 使用方式

在工作樹根目錄執行。需要 Node.js 18.11+ 和專案的 TypeScript（由 `pnpm install --frozen-lockfile` 安裝）；只有乾跑和合成測試會用 Python/OpenCC。請在獨立 Python 環境安裝 `python -m pip install OpenCC==1.4.2`。`UI_COPY_TYPESCRIPT` 可指定 TypeScript 模組的絕對路徑；`UI_COPY_PYTHON` 可指定 Python 執行檔。工具不會自行安裝套件。

```sh
node scripts/ui-copy-scan.mjs > "$TMPDIR/ui-copy-dry-run.json"
node --test test/ui-copy-scan.test.mjs
```

`--root <目錄>` 可掃描另一份工作樹或合成資料。報告逐筆提供相對路徑、起訖位置（`start`、`end` 為 UTF-16 索引，不含 `end`；`line`、`column` 從 1 起算）、原始切片 `source`、顯示文字 `original`、OpenCC 原結果 `opencc` 及台灣覆寫後的 `suggested`。`changed: true` 可篩出待審項目。`direct` 表示命中結構規則，不代表已證明無其他用途；`review` 是用途可能不明的自訂元件屬性。略過的檔案或含漢字節點只記位置及原因，不複製被排除的原文。

OpenCC 在同一個本機 Python 程序中以 `s2twp.json` 轉換去重後的靜態文字片段；JS 模板的 `${…}` 原樣保留、整段不送入 OpenCC，也不比對門檻詞組。掃描器另將 `手賬` 改為 `手帳`、`賬號` 改為 `帳號`。例如 `默认账号 → 預設賬號 → 預設帳號`、`视频通话 → 視訊通話`。建議是顯示文字，不是可直接貼回 JSX/JS 的原始碼；換行、跳脫字元、HTML 實體、品牌及上下文都要人工確認。

## CI 回歸門檻

```sh
node scripts/ui-copy-scan.mjs --check
node scripts/ui-copy-scan.mjs --check --baseline "$TMPDIR/ui-copy-base.json"
```

`--check` 不需要 Python/OpenCC，只對 `direct` 候選套用 [`ui-copy-policy.json`](../scripts/ui-copy-policy.json) 的明確詞組；未知或有語境歧義的字不設為硬性門檻。退出碼 `0` 表示無違規，`1` 表示有違規，`2` 表示工具或設定錯誤。擴充規則前應審核詞組，並加正、負測試。

`simplified` 規則分兩部分：`characters` 是不在 Big5 內的簡體單字（有測試把關），`terms` 是單字有歧義、整詞才能確定的簡體詞。不以 OpenCC 轉換差異判定簡體；清單外的簡體字會漏過，發現後再加。

PR 工作流程會先執行不依賴 OpenCC 的門檻規格測試，再以 [`ui-copy-baseline.json`](../scripts/ui-copy-baseline.json) 掃描整個工作樹。涵蓋乾跑與 OpenCC 轉換的測試仍需在安裝此套件的環境執行。

基準逐筆記錄既有文案，以同一檔案、同一類文案、同一規則及同一原文扣除數量，不以行號比對。相同文案在同檔同類位置互換仍無法區分。下列情況都會失敗：

- `violations`：基準以外的文案，包括改了內容的舊文案、搬到別檔的舊文案。
- `stale`：基準裡已經用不到的筆數；清掉舊文案時要同批縮小基準。
- `grown`：基準超過 PR 基底實際含有的筆數。

首次產生（在 Bash 或 PowerShell 7 執行，Windows PowerShell 5.1 的 `>` 會寫成 UTF-16）：

```sh
git worktree add --detach ../ui-copy-d51d69ac d51d69ac
node scripts/ui-copy-scan.mjs --check --emit-baseline --root ../ui-copy-d51d69ac > scripts/ui-copy-baseline.json
git worktree remove ../ui-copy-d51d69ac
```

之後每批只縮小基準。先輸出到暫存檔再覆蓋，避免重新導向清空正在讀的基準；退出碼 `1` 表示仍有基準外的文案：

```sh
node scripts/ui-copy-scan.mjs --check --baseline scripts/ui-copy-baseline.json --emit-baseline > "$TMPDIR/ui-copy-baseline.json"
cp "$TMPDIR/ui-copy-baseline.json" scripts/ui-copy-baseline.json
```

## 機械套用

```sh
node scripts/ui-copy-apply.mjs [--dir apps]                  # 乾跑，印出 planHash
node scripts/ui-copy-apply.mjs [--dir apps] --apply --confirm <planHash>
node scripts/ui-copy-apply.mjs --check                       # CI；不需要 Python/OpenCC
```

掃描器本身仍唯讀；只有這支腳本會寫檔。乾跑、套用與 `--check` 預設都只看 `apps`、`components`、`utils`、`context`、`hooks`、`worker`、`constants.tsx`、`App.tsx`；`features` 等其他目錄要用 `--dir` 指定（可重複）。

收錄掃描器的候選（含自訂元件的顯示屬性），加上 `addToast`／`showToast`／`alert`／`window.confirm` 的字面訊息，以及 `set…Error`／`set…Err`／`set…Notice` 的字面訊息或 `message` 欄位，且靜態片段要命中 `ui-copy-policy.json`。署名、語言名稱與選擇器一律排除；掃描器已判定為提示詞、記憶、埋點或混用的節點也不收。文案若與任何檔案的比對值、case、物件鍵、Map／儲存鍵、型別字面值、純字串陣列相同，或命中同檔搜尋字串，也會排除。

掃描器標為 `rendered` 的文案只進 DOM：直接寫在原生標籤裡的文字與屬性、每個用途都在原生標籤裡的同檔常數，以及從 `useOS`／`useConfirmDialog` 解構的 `addToast`、`requestConfirm` 訊息。別處同名的鍵或比對值碰不到這些文案，因此只比對會讀畫面的檔案（`textContent`／`innerText`／`nodeValue`，或以 `getAttribute` 讀 `title`、`alt`、`placeholder`、`aria-*`）。

跨檔搜尋以 `searched-cross-file` 排除：任一來源檔（含原生記憶，只讀取）以字面字串呼叫 `includes`、`startsWith`、`split`、`replace` 等，或以正則字面值比對，且依賴會被轉換的字，命中的文案就不套用。來源不明的提示訊息、錯誤狀態、自訂元件的屬性與子文字會比對所有檔案；`rendered` 文案只比對上述會讀畫面的檔案。這是字面比對，不追蹤資料流，因此 `失败` 這類短搜尋字串會多擋；`crossFileNeedles` 列出哪個檔案的哪個搜尋字串擋下幾筆，`excluded` 逐筆附上 `needle` 與 `searchedIn`。被擋的文案不算 `--check` 的待處理項目。

仍不涵蓋：經變數、常數或陣列傳入的搜尋字串、`new RegExp(…)`、含插值的搜尋模板，以及只在插值或拼接後才出現的詞。

乾跑的 `excludedSummary` 若有 `opencc-unchanged`、`non-han-changed` 或 `structure-changed`，這幾筆不會寫入，但 `--check` 仍會擋，需依報告的位置人工修改。

## HTML 候選掃描（僅乾跑）

```sh
node scripts/ui-copy-scan-html.mjs
node --test test/ui-copy-scan-html.test.mjs
```

需要專案已安裝的 jsdom，以及上述 Python/OpenCC。只讀 `index.html`、`public/recover.html`、`public/changelogs/2026-12-17-fork.html`，不執行頁內腳本、不載入資源、不寫回，也不屬於 CI 門檻。`--root <目錄>` 可指定另一份工作樹。

前兩份收 `<title>`、body 固定文字、`noscript` 與 `aria-label`；二改更新日誌只收腳本內逐一明列的段落（加上 `<title>`），筆數不符即以退出碼 `2` 停止，需人工複核 allowlist。同筆數的內容調換或改寫無法靠筆數察覺。記憶與署名詞組過濾只是輔助，不能辨識所有換句話說的描述。

未涵蓋：其他 HTML（含原作者更新日誌）、`meta` 內容、`aria-label` 以外的屬性、CSS 產生文字、內嵌或外部腳本產生的文字（含 `startup-recovery.js` 的修復畫面）。不計算 CSS 可見性，只排除 `hidden`、`aria-hidden="true"`、`template`、`textarea`、`script`、`style`。

## 覆蓋範圍

- 批次掃描 `apps/`、`components/`、`context/`、`features/`、`hooks/`、`utils/` 及根目錄入口的 JS/TS/JSX/TSX。抽取回傳 JSX 的文字、簡單條件分支、常見顯示／無障礙屬性，以及從 `useOS`／`useConfirmDialog` 解構的 `addToast` 首參數、`requestConfirm` 的 `title`、`message`、`confirmText`、`cancelText`。支援解構別名，未解析或被區域變數遮蔽的同名函式不收。未指定 `value` 的 `<option>` 文字同時是資料值，不收。
- 略過測試、假模型及 fixture、預設資料、原生平台、提示詞檔、原生記憶檔、明確匯入／轉匯出記憶模組的整個共用檔，以及已辨識為記憶／提示詞的區塊或文案。埋點、比較值、表單值、資料鍵、未知用途與動態內容不轉。掃描以檔案系統為準，不追蹤符號連結，不依賴 Git 或網路。
- Worker 只收通知標題／內文與 `text/plain` 回應本文。圖片端點（同一函式以純 `image/*` 白名單檢查成功回應的 `Content-Type`）的錯誤本文不會顯示，記為 `image-endpoint-error` 後略過。
- 不做跨檔資料流分析或完整 JSX 資料流追蹤。未涵蓋 HTML 文件、DOM 賦值、字典／常數引用、行內 HTML、原生 UI、未登記的 UI 包裝函式或外部套件。對間接共用依賴、同一 render 輸出又被用作資料、名稱無法辨識的原生記憶功能，不能以 AST 候選當安全證明。靜態詞組不等同完整台灣用語或簡繁檢測；OpenCC 沒有提出改動也不代表文案已符合台灣用語。
