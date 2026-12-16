# Fork 接線：LINE 跟隨原有對話 API

LINE 綁定的角色使用 App 既有 `resolveDialogueApi`：角色另設則用角色 API，否則跟全局。它沿用已有的 API 預設與存放處。沒有 LINE 專用模型設定頁；沒有隨附的模型 key，也不用 Worker 環境中的模型 key。未同步有效組合時不呼叫模型。

- App 的 `utils/lineProvider.ts` 沿用 LINE 綁定和 Worker bearer。模型 key 不進 LINE 快照或其指紋，而是透過 HTTPS 獨立同步到綁定角色的 `/line-provider`。只有現有模型欄位存放使用者的原始設定；沒有新備份來源。
- Worker 的 `worker/line/src/provider.ts` 只接受部署者明許的 HTTPS origins（`LINE_PROVIDER_ALLOWED_ORIGINS`），加密寫入 D1。部署者為 `LINE_PROVIDER_ENCRYPTION_KEY` 提供 32 位元組隨機值的 base64，這是資料加密材料而非模型 API key。連線確認成功後才算切換；離線並不代表舊配置已撤下。
- 保留既有 Queue、回覆及主動訊息；LINE 模型傳輸同原本使用 OpenAI 相容 `/chat/completions`，但改從生效的配置同時取 endpoint、model、key。不要讓公開脆草稿自動借用私聊模型 key；其生成停用至有獨立授權的接法。
- 基底：fork `kess-float-phone/SullyOS` 的 `d7da4aa243da89cfd340a1aefad7a0fca260b57e`，LINE 源碼再套部署差異 `96732336`（Worker `2b8c1166`）。合併 [原上游](https://github.com/qegj567-cloud/SullyOS) 時保留上述邊界，只重接最小呼叫點。別用舊的生成 bundle 部署，依現有 `pnpm run build:workers` 重建，或用 `wrangler.toml` 的 TypeScript 入口。
