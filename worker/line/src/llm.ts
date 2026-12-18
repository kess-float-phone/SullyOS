// worker/line/src/llm.ts
// 呼叫使用者在 App 同步的 OpenAI 相容 chat/completions。
// 生成參數照 hooks/useChatAI.ts 的 buildDialogueRequestBase：
// model / temperature / max_tokens 取快照的 dialogueApi（不要在 Worker
// 寫死另一套），stream: false，第一版不做工具循環。
// [[RECALL]] 等標籤不執行：prompt 已註明不要輸出，輸出端再過濾一次。

import type { LineEnv, LineSnapshot } from './types';
import { readLineProvider, type LineProvider } from './provider';
import { isLineNativeActionTag, stripLineDiaryBlocks } from './nativeActions';

export interface DialogueRequestBody {
  model: string;
  messages: Array<{ role: string; content: unknown }>;
  temperature?: number;
  max_tokens: number;
  stream: boolean;
  [key: string]: unknown;
}

/**
 * 與前端 resolveDialogueLlmParams 同一套取值（簡化版）：
 * - maxTokens 缺省 8000（utils/characterApi.ts dialogueMaxTokens）。
 * - temperature 缺省 0.85。
 * - 思考參數只在 claude 系模型＋開思考時帶（gemini-3.1 不帶），
 *   與前端 withThinkingModelSuffix / shouldSendThinkingParams 同判定。
 */
export const buildDialogueRequestBody = (
  dialogueApi: LineSnapshot['dialogueApi'],
  thinkingActive: boolean,
  messages: Array<{ role: string; content: unknown }>,
): DialogueRequestBody => {
  const api = dialogueApi || {};
  const maxTokens = Number.isFinite(api.maxTokens) && (api.maxTokens as number) > 0
    ? Math.floor(api.maxTokens as number)
    : 8000;
  const model = api.model || '';
  const isClaude = /^claude-/i.test(model);
  const thinking = thinkingActive && isClaude && maxTokens > 1024;
  const body: DialogueRequestBody = {
    model,
    messages,
    ...(thinking ? {} : { temperature: api.temperature ?? 0.85 }),
    max_tokens: maxTokens,
    stream: false,
  };
  if (thinking) {
    const thinkingParam = { type: 'enabled', budget_tokens: Math.min(4000, maxTokens - 1) };
    body.model = `${model}-thinking`;
    (body as Record<string, unknown>).extraBody = {
      thinking: thinkingParam, reasoning_effort: 'medium', extra_body: { thinking: thinkingParam },
    };
  }
  return body;
};

/** 模型輸出後處理：去掉 [[...]] 資料標籤（LINE 上不該出現），保留正文。
 *  keepNativeActions：原生動作標籤（日程、日記、音樂）留給呼叫方剝出來當動作（T-01-1／T-01-2，
 *  見 nativeActions.ts）；不留時日記連正文整段拿掉，不能只剝標籤把日記貼到 LINE 上。 */
export const stripModelControlTags = (text: string, keepNativeActions = false): string =>
  (keepNativeActions ? text : stripLineDiaryBlocks(text))
    .replace(/\[\[[^\]\n]{1,80}\]\]/g, tag => keepNativeActions && isLineNativeActionTag(tag) ? tag : '')
    .replace(/\n{3,}/g, '\n\n').trim();

export type LlmFailureKind = 'timeout' | 'server' | 'auth' | 'rate_limited' | 'client' | 'empty' | 'network';

export class LlmError extends Error {
  kind: LlmFailureKind;
  status?: number;
  retryAfterMs?: number;
  constructor(kind: LlmFailureKind, message: string, status?: number, retryAfterMs?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export interface LlmCallResult {
  text: string;
  attempts: number;
}

/**
 * 調一次模型（含重試）。單次呼叫 90 秒逾時；5xx／逾時指數退避最多 2 次
 *（間隔 5 秒、20 秒）；仍失敗由呼叫方記 failed，絕不用罐頭訊息回她。
 * 90 秒：[热红酒] gemini-3.1-pro-preview 長上下文生成常超過 50 秒，
 * 50 秒會把一次還算得完的呼叫切掉，燒掉整輪重試（曾因此 5 分鐘才回）。
 * 401（key 失效）與其餘 4xx 不重試；429 照 Retry-After 等一次再試。
 */
export async function callLineChat(
  env: Pick<LineEnv, 'DB' | 'LINE_PROVIDER_ENCRYPTION_KEY' | 'LINE_PROVIDER_ALLOWED_ORIGINS'>,
  characterId: string,
  buildBody: (model: string) => DialogueRequestBody,
  fetchFn: typeof fetch = fetch,
  options?: { retryDelays?: number[]; publicThreads?: boolean; keepNativeActions?: boolean },
): Promise<LlmCallResult> {
  if (options?.publicThreads) throw new LlmError('auth', 'threads_provider_not_authorized');
  let provider: LineProvider | null;
  try { provider = await readLineProvider(env, characterId); }
  catch { throw new LlmError('auth', 'line_provider_unavailable'); }
  if (!provider) throw new LlmError('auth', 'line_provider_not_configured');
  return callConfiguredChat(provider, buildBody(provider.model), fetchFn, options);
}

export async function callConfiguredChat(
  provider: LineProvider,
  body: DialogueRequestBody,
  fetchFn: typeof fetch = fetch,
  options?: { retryDelays?: number[]; keepNativeActions?: boolean },
): Promise<LlmCallResult> {
  const { apiKey, baseUrl } = provider;
  const delays = options?.retryDelays ?? [5000, 20000];
  let lastError: LlmError | null = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);
      let response: Response;
      try {
        response = await fetchFn(`${baseUrl}/chat/completions`, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('Retry-After') || '0') * 1000;
        if (attempt < delays.length) {
          await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : delays[attempt]);
          continue;
        }
        throw new LlmError('rate_limited', 'line_provider_rate_limited', 429);
      }
      if (response.status === 401 || response.status === 403) {
        throw new LlmError('auth', 'line_provider_auth_failed', response.status);
      }
      if (response.status >= 500) {
        if (attempt < delays.length) {
          await sleep(delays[attempt]);
          continue;
        }
        throw new LlmError('server', 'line_provider_server_error', response.status);
      }
      if (!response.ok) {
        throw new LlmError('client', 'line_provider_request_failed', response.status);
      }
      const data = await response.json() as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const raw = data.choices?.[0]?.message?.content;
      const text = typeof raw === 'string'
        ? raw
        : Array.isArray(raw)
          ? raw.map(part => (typeof part === 'string' ? part : (part as { text?: string })?.text || '')).join('')
          : '';
      if (!text.trim()) throw new LlmError('empty', '模型回傳為空');
      if (text.includes(apiKey)) throw new LlmError('client', 'line_provider_sensitive_output');
      return { text: stripModelControlTags(text, options?.keepNativeActions), attempts: attempt + 1 };
    } catch (error) {
      if (error instanceof LlmError) {
        // auth / client / empty 不重試（empty 只有在最後一次才算失敗——
        // 這裡直接拋出：空回應重試通常也拿不到更好結果，且會燒額度）。
        if (error.kind === 'auth' || error.kind === 'client' || error.kind === 'empty') throw error;
        lastError = error;
        if (attempt >= delays.length) throw error;
        continue;
      }
      const isAbort = (error as { name?: string })?.name === 'AbortError';
      lastError = new LlmError(isAbort ? 'timeout' : 'network', isAbort ? 'line_provider_timeout' : 'line_provider_network_error');
      if (attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError ?? new LlmError('network', '模型呼叫失敗');
}
