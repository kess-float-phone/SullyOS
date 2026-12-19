/**
 * 模型請求代發：App 把一次已經拼好的模型請求交過來，由這裡收完整份回覆先存著，
 * 手機切到後台、斷線或重開之後，接著收同一份，不重新呼叫模型。契約見 utils/llmRelayProtocol.ts。
 *
 * 沿用即時對話的起跳器（INSTANT_TICK）那個 Durable Object 類別，一次請求一個實例，
 * 實例名帶 `llm:` 前綴，跟任務 uuid 不會撞。不新增綁定，也不碰 D1。
 *
 *   POST    收下請求，只放記憶體（含金鑰，不寫儲存），還沒開始。
 *   GET     第一次來取才開始：生成跑在 alarm 裡（獨立執行，15 分鐘），與這條連線無關；
 *           之後從第 from 個字元接著送。
 *   DELETE  收完了或使用者按了停止：中斷並清空。
 *
 * 「先收下、來取才開始」讓 App 在收下那步失敗時可以放心改走直連：模型一定還沒被呼叫過。
 * 一旦開始就只呼叫一次：執行途中實例被回收，記成 lost 告訴 App，不自己重打。
 */
import {
  LLM_RELAY_MAX_BODY, LLM_RELAY_RETENTION_MS, isRelayableModelUrl, parseLlmRelayRequest,
  type LlmRelayFrame, type LlmRelayRequest,
} from '../../../utils/llmRelayProtocol';

export interface LlmRelayStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm?(): Promise<void>;
}

type Phase = 'stashed' | 'running' | 'done';
interface SavedState { phase: Phase; head?: { status: number; type: string }; parts?: number; error?: string }

const STATE_KEY = 'llm:state';
const partKey = (index: number) => `llm:part:${index}`;
/** Durable Object 單一值上限 2 MB；中文一字 3 位元組。 */
const PART_CHARS = 500_000;
const MAX_RESPONSE_CHARS = 20_000_000;
const STASH_TTL_MS = 10 * 60_000;
/** alarm 牆鐘上限 15 分鐘，留時間存結果。 */
const RUN_LIMIT_MS = 14 * 60_000;
const HEARTBEAT_MS = 10_000;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export class LlmRelay {
  private job: LlmRelayRequest | null = null;
  private head: { status: number; type: string } | null = null;
  private text = '';
  private ended: { error?: string } | null = null;
  private running = false;
  private cancelled = false;
  private abort: AbortController | null = null;
  private readonly waiters = new Set<() => void>();
  private readonly storage: LlmRelayStorage;
  private readonly fetchFn: typeof fetch;

  constructor(storage: LlmRelayStorage, fetchFn: typeof fetch = (input, init) => fetch(input, init)) {
    this.storage = storage;
    this.fetchFn = fetchFn;
  }

  async owns(): Promise<boolean> {
    return this.running || this.job !== null || !!(await this.storage.get<SavedState>(STATE_KEY))?.phase;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === 'POST') return this.stash(await request.text());
    if (request.method === 'DELETE') {
      await this.discard();
      return new Response(null, { status: 204 });
    }
    const from = Number(new URL(request.url).searchParams.get('from') ?? 0);
    return this.open(Number.isSafeInteger(from) && from >= 0 ? from : 0);
  }

  private async stash(raw: string): Promise<Response> {
    const saved = await this.storage.get<SavedState>(STATE_KEY);
    // 同一個編號再交一次：已經開始或做完的不動，免得呼叫兩次。
    if (saved && saved.phase !== 'stashed') return reply(202, { state: saved.phase });
    const job = parseLlmRelayRequest(raw);
    if (!job) return reply(400, { error: 'bad-request' });
    this.job = job;
    this.cancelled = false;
    this.ended = null;
    this.head = null;
    this.text = '';
    await this.storage.put(STATE_KEY, { phase: 'stashed' } satisfies SavedState);
    await this.storage.setAlarm(Date.now() + STASH_TTL_MS);
    return reply(202, { state: 'stashed' });
  }

  private async open(from: number): Promise<Response> {
    let saved = await this.storage.get<SavedState>(STATE_KEY);
    if (saved?.phase === 'stashed') {
      if (!this.job) {
        await this.storage.deleteAll();
        saved = undefined;
      } else {
        saved = { phase: 'running' };
        this.running = true;
        await this.storage.put(STATE_KEY, saved);
        await this.storage.setAlarm(Date.now());
      }
    }
    if (!saved) return reply(404, { state: 'missing' });
    if (saved.phase === 'running' && !this.running && !this.ended) await this.markLost();
    else if (saved.phase === 'done' && !this.ended) await this.load(saved);
    return new Response(this.stream(from), {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform' },
    });
  }

  private async load(saved: SavedState): Promise<void> {
    let text = '';
    for (let i = 0; i < (saved.parts ?? 0); i++) text += (await this.storage.get<string>(partKey(i))) ?? '';
    this.text = text;
    this.head = saved.head ?? null;
    this.ended = saved.error ? { error: saved.error } : {};
  }

  private async markLost(): Promise<void> {
    this.ended = { error: 'lost' };
    await this.storage.put(STATE_KEY, { phase: 'done', error: 'lost' } satisfies SavedState);
    await this.storage.setAlarm(Date.now() + LLM_RELAY_RETENTION_MS);
  }

  private stream(from: number): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let offset = from;
    let headSent = false;
    let closed = false;
    let beat: ReturnType<typeof setInterval> | undefined;
    let pump: () => void = () => undefined;
    const finish = () => { closed = true; clearInterval(beat); this.waiters.delete(pump); };
    return new ReadableStream<Uint8Array>({
      start: controller => {
        const send = (frame: LlmRelayFrame) => controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
        pump = () => {
          if (closed) return;
          try {
            if (this.head && !headSent) { headSent = true; send({ t: 'head', ...this.head }); }
            while (offset < this.text.length) {
              const chunk = this.text.slice(offset, offset + 64_000);
              offset += chunk.length;
              send({ t: 'data', text: chunk });
            }
            if (this.ended) {
              send(this.ended.error ? { t: 'error', message: this.ended.error } : { t: 'end' });
              finish();
              controller.close();
            }
          } catch { finish(); }
        };
        this.waiters.add(pump);
        beat = setInterval(() => { try { controller.enqueue(encoder.encode('\n')); } catch { finish(); } }, HEARTBEAT_MS);
        pump();
      },
      cancel: () => finish(),
    });
  }

  private wake(): void { for (const waiter of [...this.waiters]) waiter(); }

  /** 只在 alarm 裡呼叫。絕不往外拋：拋了平台會自動重跑 alarm。 */
  async alarm(): Promise<void> {
    const saved = await this.storage.get<SavedState>(STATE_KEY);
    const job = this.job;
    if (saved?.phase === 'running') {
      if (job) { this.job = null; await this.run(job); }
      else if (!this.running) await this.markLost();
      return;
    }
    this.job = null;
    await this.storage.deleteAll();
  }

  private async run(job: LlmRelayRequest): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    let overtime = false;
    const limit = setTimeout(() => { overtime = true; abort.abort(); }, RUN_LIMIT_MS);
    let error: string | undefined;
    try {
      const response = await this.fetchFn(job.url, {
        method: 'POST', headers: job.headers, body: job.body, signal: abort.signal, redirect: 'manual',
      });
      this.head = { status: response.status, type: response.headers.get('content-type') || 'application/json' };
      this.wake();
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      while (reader) {
        const { done, value } = await reader.read();
        this.text += done ? decoder.decode() : decoder.decode(value, { stream: true });
        if (this.text.length > MAX_RESPONSE_CHARS) throw new Error('response too large');
        this.wake();
        if (done) break;
      }
    } catch (cause) {
      error = overtime ? 'overtime' : `upstream: ${cause instanceof Error ? cause.message.slice(0, 200) : 'failed'}`;
    } finally {
      clearTimeout(limit);
    }
    if (this.cancelled) return; // 已被 DELETE 清掉
    this.ended = error ? { error } : {};
    this.wake();
    try {
      let parts = 0;
      for (let at = 0; at < this.text.length; at += PART_CHARS) {
        await this.storage.put(partKey(parts++), this.text.slice(at, at + PART_CHARS));
      }
      if (!this.cancelled) {
        await this.storage.put(STATE_KEY, {
          phase: 'done', ...(this.head ? { head: this.head } : {}), parts, ...(error ? { error } : {}),
        } satisfies SavedState);
        await this.storage.setAlarm(Date.now() + LLM_RELAY_RETENTION_MS);
      }
      // App 邊收邊存，存到一半它可能已經取完並刪除；別把內容留下來。
      if (this.cancelled) await this.clear();
    } catch (cause) {
      console.warn('[amsg:llm-relay] 結果沒存下來，只剩記憶體裡這份', cause instanceof Error ? cause.name : 'error');
    }
    this.running = false;
  }

  private async clear(): Promise<void> {
    await this.storage.deleteAlarm?.();
    await this.storage.deleteAll();
  }

  private async discard(): Promise<void> {
    this.cancelled = true;
    this.job = null;
    this.running = false;
    this.abort?.abort();
    if (!this.ended) { this.ended = { error: 'cancelled' }; this.wake(); }
    await this.clear();
  }
}

interface RelayNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

export const matchLlmRelayJob = (pathname: string): string | null =>
  /\/llm-job\/([0-9a-f]{8}-[0-9a-f-]{27})$/.exec(pathname)?.[1] ?? null;

/** 驗過共享密鑰之後才呼叫。網址在這裡再驗一次，避免變成任意網址的跳板。 */
export async function forwardLlmRelay(request: Request, namespace: unknown, jobId: string): Promise<Response> {
  const ns = namespace as RelayNamespace | undefined;
  if (!ns || typeof ns.idFromName !== 'function') return reply(503, { error: 'not-configured' });
  const method = request.method.toUpperCase();
  if (method !== 'POST' && method !== 'GET' && method !== 'DELETE') return reply(405, { error: 'method' });
  const url = new URL(request.url);
  let body: string | undefined;
  if (method === 'POST') {
    body = await request.text();
    if (body.length > LLM_RELAY_MAX_BODY) return reply(413, { error: 'too-large' });
    const job = parseLlmRelayRequest(body);
    if (!job || !isRelayableModelUrl(job.url) || new URL(job.url).host === url.host) return reply(400, { error: 'bad-request' });
  }
  const stub = ns.get(ns.idFromName(`llm:${jobId}`));
  return stub.fetch(new Request(`https://llm-relay.internal/llm-job${url.search}`, { method, ...(body !== undefined ? { body } : {}) }));
}
