/**
 * 交換日記回信的專用唯讀取回：只對本機登記的原 job 發一次 GET，收完整份才交回。
 * 沒有模型網址、body、API key 可傳，也就不會改送模型。任何取不到的情況都拋 LlmRelayError，登記保留。
 * ack 只在 2xx 完整回覆時提供，不自動呼叫；宿主確定日記存好才呼叫。
 */
import { LlmRelayError, findExchangeReplyJob, type LlmRelayTarget } from './llmRelay';
import type { LlmRelayFrame } from './llmRelayProtocol';

/** Worker 每 10 秒一次心跳；這麼久沒動靜就放棄。 */
const SILENCE_MS = 35_000;
/** 整次取件上限；Worker 那側生成最多 14 分鐘。 */
const TOTAL_MS = 15 * 60_000;
/** 與 worker/amsg/src/llmRelay.ts 的回覆上限一致（UTF-16 碼元）。 */
const MAX_TEXT_CHARS = 20_000_000;
/** 每碼元在 JSON 中最多佔 6 位元組，另留 8 MB 給分格、標頭與心跳。 */
const MAX_STREAM_BYTES = MAX_TEXT_CHARS * 6 + 8_000_000;

interface RecoverInput {
  operation: { id: string; spaceId: string; charId: string; diaryId: string };
  target: LlmRelayTarget | null;
  fetch: typeof fetch;
  signal?: AbortSignal;
}

interface Reply { status: number; type: string; text: string }

const unavailable = () => new LlmRelayError('目前取不回這次回信的原結果。為避免重複扣款，糯米沒有重新送出；紀錄仍保留在這台裝置。');

/** 收到完整 end 才回傳；斷線、錯誤格、格式不對、逾時、超量一律拋錯。 */
const readReply = async (
  url: string, headers: Record<string, string>, transport: typeof fetch, signal?: AbortSignal,
): Promise<Reply> => {
  const abort = new AbortController();
  let expire: () => void = () => undefined;
  // 另外用 race 收尾：注入的傳輸不理會 signal 時也不會一直等。
  const expired = new Promise<never>((_, reject) => {
    expire = () => { reject(unavailable()); abort.abort(); };
  });
  expired.catch(() => undefined);
  const total = setTimeout(expire, TOTAL_MS);
  let silence = setTimeout(expire, SILENCE_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    if (signal?.aborted) throw unavailable();
    signal?.addEventListener('abort', expire, { once: true });
    const response = await Promise.race([
      transport(url, { headers, cache: 'no-store', redirect: 'error', signal: abort.signal }), expired,
    ]);
    if (response.status !== 200 || response.redirected || !response.body) throw unavailable();
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let bytes = 0;
    let head: { status: number; type: string } | undefined;
    let text = '';
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), expired]);
      if (done) throw unavailable();
      clearTimeout(silence);
      silence = setTimeout(expire, SILENCE_MS);
      bytes += value.byteLength;
      if (bytes > MAX_STREAM_BYTES) throw unavailable();
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const frame = JSON.parse(line) as LlmRelayFrame;
        if (frame.t === 'head' && !head && Number.isInteger(frame.status) && frame.status >= 200 && frame.status <= 599
          && typeof frame.type === 'string') {
          head = { status: frame.status, type: frame.type };
        } else if (frame.t === 'data' && head && typeof frame.text === 'string') {
          text += frame.text;
          if (text.length > MAX_TEXT_CHARS) throw unavailable();
        } else if (frame.t === 'end' && head) {
          return { ...head, text };
        } else {
          throw unavailable();
        }
      }
    }
  } finally {
    signal?.removeEventListener('abort', expire);
    clearTimeout(total);
    clearTimeout(silence);
    void reader?.cancel().catch(() => undefined);
    abort.abort();
  }
};

export const recoverJournalReply = async (
  { operation, target, fetch: transport, signal }: RecoverInput,
): Promise<{ response: Response; ack?: () => void }> => {
  try {
    if (signal?.aborted) throw unavailable();
    const job = target ? await findExchangeReplyJob(operation, target, transport) : null;
    if (!job || signal?.aborted) throw unavailable();
    const { status, type, text } = await readReply(`${job.endpoint}?from=0`, job.headers, transport, signal);
    if (signal?.aborted) throw unavailable();
    const response = new Response([204, 205, 304].includes(status) ? null : text, { status, headers: { 'Content-Type': type } });
    return status >= 200 && status < 300 ? { response, ack: job.ack } : { response };
  } catch (error) {
    // 連線、解析等任何失敗都換成帶「不得重發」記號的錯誤。
    throw error instanceof LlmRelayError ? error : unavailable();
  }
};
