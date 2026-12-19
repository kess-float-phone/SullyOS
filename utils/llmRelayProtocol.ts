/** 模型請求代發的契約（App ⇄ 使用者自己的 Worker）。兩邊都會打包，不 import 任何東西。 */

/** 上傳上限（字元）。帶圖的大請求超過就留在本機發。 */
export const LLM_RELAY_MAX_BODY = 24_000_000;
/** 結果保留多久等 App 來取；取完就刪。 */
export const LLM_RELAY_RETENTION_MS = 24 * 60 * 60_000;

/** App 端：還沒收完的代發（localStorage）。只描述這台裝置的進度，不進備份。 */
export const LLM_RELAY_PENDING_KEY = 'amsg2_llm_relay_pending_v1';

/** App 端：上次確認支援代收的 Worker 地址。同樣不進備份。 */
export const LLM_RELAY_SUPPORT_KEY = 'amsg2_llm_relay_support_v1';

export interface LlmRelayRequest { url: string; headers: Record<string, string>; body: string }

/** 每行一個 JSON；空行是心跳。data 的 text 依序相接就是上游回應原文，斷線後用已收字元數續傳。 */
export type LlmRelayFrame =
  | { t: 'head'; status: number; type: string }
  | { t: 'data'; text: string }
  | { t: 'end' }
  | { t: 'error'; message: string };

/** 只代發公網 HTTPS 的模型生成端點。 */
export const isRelayableModelUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password
      && url.hostname.includes('.') && !/^[\d.]+$/.test(url.hostname) && !url.hostname.startsWith('[')
      && !/\.(?:local|localhost|internal|lan|test)$/i.test(url.hostname)
      && /\/(?:chat\/completions|messages)\/?$/.test(url.pathname);
  } catch { return false; }
};

export const parseLlmRelayRequest = (raw: string): LlmRelayRequest | null => {
  try {
    const value = JSON.parse(raw) as Partial<LlmRelayRequest> | null;
    if (!value || typeof value.url !== 'string' || typeof value.body !== 'string'
      || !value.headers || typeof value.headers !== 'object') return null;
    const headers: Record<string, string> = {};
    for (const [name, content] of Object.entries(value.headers)) {
      if (typeof content === 'string' && !/^(?:host|content-length|connection|cookie|cf-.*|x-forwarded-.*)$/i.test(name)) headers[name] = content;
    }
    return { url: value.url, headers, body: value.body };
  } catch { return null; }
};
