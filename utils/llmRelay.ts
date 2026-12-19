/**
 * 模型請求代發（App 這一側）。
 *
 * 所有文字生成都經過全域 fetch 攔截器，攔截器把真正發請求的那一步換成這裡：請求交給使用者自己的
 * 主動訊息 Worker 代發，這裡邊收邊把原文交還。切到後台、斷線都不影響 Worker 繼續收；回來從斷點接著收，
 * 模型只呼叫一次。契約見 utils/llmRelayProtocol.ts，Worker 那側見 worker/amsg/src/llmRelay.ts。
 *
 * 頁面整個被系統關掉時，還沒收完的登記留在本機：同一份請求（網址＋內容相同）再發時接回原來那份結果。
 * 收下那步失敗時模型一定還沒被呼叫，改走直連；開始之後的失敗一律報錯，不自己重發。
 */
import { isRelayActive, resolveWorkerFetchBase } from './amsgRelay';
import { subscribePageForeground } from './pageForeground';
import { LLM_RELAY_MAX_BODY, LLM_RELAY_PENDING_KEY, LLM_RELAY_RETENTION_MS, LLM_RELAY_SUPPORT_KEY, isRelayableModelUrl, type LlmRelayFrame } from './llmRelayProtocol';

/** 等幾秒就放棄的小判斷，多一趟路反而會逾時；中斷了也幾乎不花錢。 */
const DIRECT_PURPOSES: ReadonlySet<string> = new Set(['测试连接', '记忆召回路由']);
const CONNECT_TIMEOUT_MS = 20_000;
/** Worker 每 10 秒一次心跳；這麼久沒動靜就是連線死了。 */
const SILENCE_MS = 35_000;
const MAX_FAILURES = 8;
/** 回到前台的這段時間內觸發的取消，是後台期間積下來的逾時計時器，不是使用者按的。 */
const STALE_TIMER_MS = 1_500;

export interface LlmRelayTarget { base: string; headers: Record<string, string> }
interface Pending { fp: string; id: string; at: number }

/** 帶這個記號的錯誤不得自動重發：模型可能已經跑過。 */
export class LlmRelayError extends Error {
  readonly __sullyNoResend = true;
  constructor(message: string) { super(message); this.name = 'LlmRelayError'; }
}

let hiddenCount = 0;
let lastHiddenAt = 0;
let lastVisibleAt = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenCount++; lastHiddenAt = Date.now(); } else lastVisibleAt = Date.now();
  });
}
const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

const readPending = (): Pending[] => {
  try {
    const rows = JSON.parse(localStorage.getItem(LLM_RELAY_PENDING_KEY) || '[]');
    return Array.isArray(rows) ? rows.filter((r): r is Pending => typeof r?.fp === 'string' && typeof r.id === 'string'
      && Date.now() - r.at < LLM_RELAY_RETENTION_MS) : [];
  } catch { return []; }
};
const writePending = (rows: Pending[]) => {
  try {
    if (rows.length) localStorage.setItem(LLM_RELAY_PENDING_KEY, JSON.stringify(rows.slice(-40)));
    else localStorage.removeItem(LLM_RELAY_PENDING_KEY);
  } catch { /* 寫不進去只是少了重開後接回的機會 */ }
};
const inUse = new Set<string>();

const fingerprint = async (url: string, body: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${url}\n${body}`));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
};
const isTimeout = (reason: unknown) => (reason as { name?: string } | null)?.name === 'TimeoutError'
  || /time(?:d\s)?\s?out|超时|逾時/i.test(String((reason as { message?: string } | null)?.message ?? ''));
const sleep = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
const whenVisible = (): Promise<void> => isHidden()
  ? new Promise(resolve => { const stop = subscribePageForeground(() => { stop(); resolve(); }); }) : Promise.resolve();

const FAILURES: Record<string, string> = {
  lost: '後台代發途中被平台收回，這次沒有拿到完整回覆。為免重複扣款，沒有自動重發。',
  overtime: '模型超過 14 分鐘還沒回完，後台已停止等待。',
  cancelled: '這次生成已停止。',
};
const failureOf = (code: string) =>
  new LlmRelayError(FAILURES[code] ?? `後台連模型接口時出錯（${code}）。為免重複扣款，沒有自動重發。`);

/** Worker 出口所在地區被模型商擋下：還沒生成，改由這台裝置直連。 */
const regionBlocked = (status: number, text: string) => status === 451 || ((status === 400 || status === 403)
  && /location is not supported|unsupported_country|country, region|not available in your (?:country|region)/i.test(text));
const directOrigins = new Set<string>();

export interface LlmRelayDeps {
  /** 沒開、連不上或 Worker 太舊時回 null。 */
  resolveTarget: () => Promise<LlmRelayTarget | null>;
}

/** 包一層傳輸：能代發就代發，不能就原樣走 direct。 */
export const createLlmRelayTransport = (direct: typeof fetch, deps: LlmRelayDeps, purpose?: string): typeof fetch => async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
  const body = init?.body;
  if (!url || typeof body !== 'string' || body.length > LLM_RELAY_MAX_BODY * 0.8 || (init?.method || 'GET').toUpperCase() !== 'POST'
    || (purpose && DIRECT_PURPOSES.has(purpose)) || !isRelayableModelUrl(url) || directOrigins.has(new URL(url).origin)) return direct(input, init);
  const target = await deps.resolveTarget().catch(() => null);
  if (!target) return direct(input, init);

  const signal = init?.signal;
  const hiddenAtStart = hiddenCount;
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  const fp = await fingerprint(url, body);
  const resumed = readPending().find(row => row.fp === fp && !inUse.has(row.id));
  const id = resumed?.id ?? crypto.randomUUID();
  inUse.add(id);
  const endpoint = `${target.base}/llm-job/${id}`;
  const forget = () => { inUse.delete(id); writePending(readPending().filter(row => row.id !== id)); };
  const remove = () => {
    forget();
    void direct(endpoint, { method: 'DELETE', headers: target.headers, keepalive: true }).catch(() => undefined);
  };

  const payload = JSON.stringify({ url, headers: Object.fromEntries(new Headers(init?.headers)), body });
  const stash = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await direct(endpoint, {
          method: 'POST', headers: { ...target.headers, 'Content-Type': 'application/json' }, body: payload, signal: AbortSignal.timeout(60_000),
        });
        return response.status === 202;
      } catch {
        if (attempt < 2) await sleep(800 * (attempt + 1));
        await whenVisible();
      }
    }
    return false;
  };

  const wasHidden = () => hiddenCount !== hiddenAtStart || isHidden();
  let stopped: unknown;
  let connection: AbortController | null = null;
  let rejectStopped: (reason: unknown) => void = () => undefined;
  const stopSignal = new Promise<never>((_, reject) => { rejectStopped = reject; });
  stopSignal.catch(() => undefined);
  const onAbort = () => {
    // 後台期間積下的逾時不算數：模型還在 Worker 上跑，時間不是使用者在等。
    if (isHidden() || (wasHidden() && (lastVisibleAt <= lastHiddenAt || Date.now() - lastVisibleAt < STALE_TIMER_MS))) return;
    stopped = signal?.reason ?? new DOMException('Aborted', 'AbortError');
    rejectStopped(stopped);
    connection?.abort();
    // 等太久而放棄：結果照樣留在後台，同一個請求再發時接回，錢不白花。使用者按停止才真的中斷。
    if (isTimeout(stopped)) cleanup();
    else remove();
  };
  signal?.addEventListener('abort', onAbort);
  // 回到前台時舊連線多半已經死了卻不報錯，直接換一條。
  let suspended = isHidden();
  const markHidden = () => { if (isHidden()) suspended = true; };
  document.addEventListener('visibilitychange', markHidden);
  const stopForeground = subscribePageForeground(() => { if (suspended) { suspended = false; connection?.abort(); } });
  const cleanup = () => {
    signal?.removeEventListener('abort', onAbort);
    document.removeEventListener('visibilitychange', markHidden);
    stopForeground();
    inUse.delete(id);
  };

  let received = 0;
  let sawJob = false;
  async function* frames(): AsyncGenerator<LlmRelayFrame> {
    let failures = 0;
    let restashed = false;
    let headSeen = false;
    for (;;) {
      if (stopped) throw stopped;
      const current = new AbortController();
      connection = current;
      let timer = setTimeout(() => current.abort(), CONNECT_TIMEOUT_MS);
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => current.abort(), SILENCE_MS); };
      try {
        const response = await direct(`${endpoint}?from=${received}`, { headers: target!.headers, cache: 'no-store', signal: current.signal });
        if (response.status === 404) {
          // 從沒開始過、或隔太久已清掉：同一個編號重新交一次。看過它開始就不行，那代表結果丟了。
          if (sawJob || restashed) throw failureOf('lost');
          restashed = true;
          if (!await stash()) throw new LlmRelayError('連不上你的後台，這次沒有送出。');
          continue;
        }
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        sawJob = true;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          alive();
          failures = 0;
          buffer += decoder.decode(value, { stream: true });
          let newline: number;
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (!line) continue;
            const frame = JSON.parse(line) as LlmRelayFrame;
            if (frame.t === 'head') { if (headSeen) continue; headSeen = true; }
            if (frame.t === 'data') received += frame.text.length;
            yield frame;
            if (frame.t === 'end' || frame.t === 'error') return;
          }
        }
      } catch (error) {
        if (stopped) throw stopped;
        if (error instanceof LlmRelayError) throw error;
      } finally {
        clearTimeout(timer);
        current.abort();
      }
      failures++;
      // 在後台時先試幾次（保活有效的話網路還在）；不行就等回前台，不算進失敗次數。
      if (isHidden() && failures >= 3) { await whenVisible(); failures = 0; continue; }
      if (failures > MAX_FAILURES) throw new LlmRelayError('連不上你的後台。這份回覆還留在後台，網路恢復後重試同一個動作會接回，不會重新呼叫模型。');
      if (failures > 1) await sleep(Math.min(8_000, 500 * 2 ** failures));
    }
  }

  const source = frames();
  const next = async () => (await Promise.race([source.next(), stopSignal])).value as LlmRelayFrame | undefined;
  /** 收尾的那一格回 true；失敗直接拋。 */
  const settle = (frame: LlmRelayFrame | undefined): boolean => {
    if (frame && frame.t !== 'end' && frame.t !== 'error') return false;
    cleanup();
    remove();
    if (frame?.t === 'error') throw failureOf(frame.message);
    return true;
  };

  let head: Extract<LlmRelayFrame, { t: 'head' }>;
  try {
    if (!resumed) {
      // 先登記再交：交出去之後頁面就算被關掉，也留得下線索。
      writePending([...readPending(), { fp, id, at: Date.now() }]);
      if (!await stash()) {
        cleanup();
        forget();
        if (stopped) throw stopped;
        return direct(input, init);
      }
    }
    const first = await next();
    if (first?.t !== 'head') {
      settle(first);
      throw failureOf('lost');
    }
    head = first;
    if ([400, 403, 451].includes(head.status)) {
      let text = '';
      for (;;) {
        const frame = await next();
        if (frame?.t === 'data') text += frame.text;
        else if (settle(frame)) break;
      }
      if (regionBlocked(head.status, text)) {
        directOrigins.add(new URL(url).origin);
        return direct(input, init);
      }
      return new Response(text, { status: head.status, headers: { 'Content-Type': head.type } });
    }
  } catch (error) {
    cleanup();
    throw error;
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const frame = await next();
        if (settle(frame)) controller.close();
        else if (frame?.t === 'data') controller.enqueue(encoder.encode(frame.text));
      } catch (error) {
        cleanup();
        controller.error(error);
      }
    },
    cancel() {
      stopped = new DOMException('Aborted', 'AbortError');
      connection?.abort();
      cleanup();
      remove();
    },
  });
  return new Response([204, 205, 304].includes(head.status) ? null : stream, { status: head.status, headers: { 'Content-Type': head.type } });
};

// ─── 能不能代發 ───────────────────────────────────────

/** 上次確認過支援代收的 Worker 地址。冷啟動第一筆不必等體檢，也不會因為那一下問不到就退回直連。 */
const rememberedBase = (): string | null => { try { return localStorage.getItem(LLM_RELAY_SUPPORT_KEY); } catch { return null; } };
const rememberBase = (base: string | null) => {
  try { if (base) localStorage.setItem(LLM_RELAY_SUPPORT_KEY, base); else localStorage.removeItem(LLM_RELAY_SUPPORT_KEY); } catch { /* 下次再問 */ }
};
let support: { key: string; ok: boolean; at: number } | null = null;
let probing: Promise<void> | null = null;
/** 舊版 Worker 會自己更新，所以「不支援」隔一陣子再問；「支援」也定期背景確認。 */
const RECHECK_MS = 5 * 60_000;
export const forgetLlmRelaySupport = (): void => { support = null; };

/** 開著主動訊息 2.0、設了共享密鑰、Worker 認得代發、開關沒關。開中轉時不走：金鑰不經第三方。 */
export const resolveLlmRelayTarget = (direct: typeof fetch) => async (): Promise<LlmRelayTarget | null> => {
  const [{ ActiveMsgStore }, { isAmsg2WorkerActive }] = await Promise.all([import('./activeMsgStore'), import('./amsgGlobalGate')]);
  const config = await ActiveMsgStore.getGlobalConfig();
  if (!isAmsg2WorkerActive(config) || config.llmRelayEnabled === false || !config.serverToken
    || isRelayActive(config.useRelay, config.relayToken)) return null;
  const base = resolveWorkerFetchBase(config.workerUrl, false);
  if (!/^https:/.test(base)) return null;
  const headers = { 'X-Client-Token': config.serverToken, 'X-User-Id': config.userId };
  const probe = () => probing ??= (async () => {
    try {
      const response = await direct(`${base}/config-check`, { headers, cache: 'no-store', signal: AbortSignal.timeout(4_000) });
      const body = await response.json() as { success?: boolean; data?: { llmRelay?: boolean } };
      if (response.ok && body.success === true) {
        support = { key: base, ok: body.data?.llmRelay === true, at: Date.now() };
        rememberBase(support.ok ? base : null);
      }
    } catch { /* 這一刻問不到：不記結論 */ }
  })().finally(() => { probing = null; });
  if (support?.key !== base && rememberedBase() === base) support = { key: base, ok: true, at: 0 };
  if (support?.key !== base) await probe();
  else if (Date.now() - support.at > RECHECK_MS) { if (support.ok) void probe(); else await probe(); }
  return support?.key === base && support.ok ? { base, headers } : null;
};
