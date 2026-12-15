// worker/line/src/llm.ts
// 調橘子汽水 chat/completions（OpenAI 相容端點）。
// 生成參數照 hooks/useChatAI.ts 的 buildDialogueRequestBase：
// model / temperature / max_tokens 取快照的 dialogueApi（不要在 Worker
// 寫死另一套），stream: false，第一版不做工具循環。
// [[RECALL]] 等標籤不執行：prompt 已註明不要輸出，輸出端再過濾一次。

import type { LineSnapshot } from './types';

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

/** 模型輸出後處理：去掉 [[...]] 資料標籤（LINE 上不該出現），保留正文。 */
export const stripModelControlTags = (text: string): string =>
  text.replace(/\[\[[^\]\n]{1,80}\]\]/g, '').replace(/\n{3,}/g, '\n\n').trim();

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
 * 調一次模型（含重試）。單次呼叫 50 秒逾時；5xx／逾時指數退避最多 2 次
 *（間隔 5 秒、20 秒）；仍失敗由呼叫方記 failed，絕不用罐頭訊息回她。
 * 401（key 失效）與其餘 4xx 不重試；429 照 Retry-After 等一次再試。
 */
export async function callJuziChat(
  env: { JUZI_API_KEY?: string; JUZI_BASE_URL?: string },
  body: DialogueRequestBody,
  fetchFn: typeof fetch = fetch,
  options?: { retryDelays?: number[] },
): Promise<LlmCallResult> {
  const apiKey = env.JUZI_API_KEY;
  if (!apiKey) throw new LlmError('auth', 'JUZI_API_KEY 未設定');
  // OpenAI 相容端點在 /v1（/v1beta 是 Gemini 原生 API，沒有 /chat/completions，
  // 會 404）。2026-12-15 實測：/v1beta/chat/completions → 404，/v1/chat/completions → 401（端點存在）。
  const baseUrl = (env.JUZI_BASE_URL || 'https://juziqishui.org/v1').replace(/\/+$/, '');
  const delays = options?.retryDelays ?? [5000, 20000];
  let lastError: LlmError | null = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 50000);
      let response: Response;
      try {
        response = await fetchFn(`${baseUrl}/chat/completions`, {
          method: 'POST',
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
        throw new LlmError('rate_limited', `橘子汽水限流（429），重試後仍失敗`, 429);
      }
      if (response.status === 401 || response.status === 403) {
        const detail = (await response.text().catch(() => '')).slice(0, 500);
        throw new LlmError('auth', `橘子汽水授權失敗（${response.status}）：${detail}`, response.status);
      }
      if (response.status >= 500) {
        if (attempt < delays.length) {
          await sleep(delays[attempt]);
          continue;
        }
        throw new LlmError('server', `橘子汽水伺服器錯誤（${response.status}），重試後仍失敗`, response.status);
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 500);
        throw new LlmError('client', `橘子汽水請求失敗（${response.status}）：${detail}`, response.status);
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
      return { text: stripModelControlTags(text), attempts: attempt + 1 };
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
      lastError = new LlmError(isAbort ? 'timeout' : 'network', isAbort ? '模型呼叫逾時（50 秒）' : `模型呼叫失敗：${(error as Error)?.message || error}`);
      if (attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError ?? new LlmError('network', '模型呼叫失敗');
}
