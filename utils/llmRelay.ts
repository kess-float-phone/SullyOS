/**
 * 模型請求代發（App 這一側）。
 *
 * 所有文字生成都經過全域 fetch 攔截器，攔截器把真正發請求的那一步換成這裡：請求交給使用者自己的
 * 主動訊息 Worker 代發，這裡邊收邊把原文交還。切到後台、斷線都不影響 Worker 繼續收；回來從斷點接著收，
 * 模型只呼叫一次。契約見 utils/llmRelayProtocol.ts，Worker 那側見 worker/amsg/src/llmRelay.ts。
 *
 * 頁面整個被系統關掉時，還沒收完的登記留在本機：同一份請求（網址＋內容相同）再發時嘗試取回原來那份結果，
 * 不保證取得到。只有交換日記回信（見 EXCHANGE_REPLY）在後台查不到、或拿不到後台時報錯，不重交也不直連；
 * 其他請求沿用原行為：查不到就用同一編號重交，拿不到後台就直連。
 * 收下那步失敗時改走直連；開始之後的失敗一律報錯，不自己重發。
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
/**
 * 宿主在 init 上顯式掛的來源值：有掛的請求，上一筆可能執行過就不重交、不直連；沒掛或不認得的沿用原傳輸。
 * 只留在本機，不進交給 Worker 或模型的 header／body。
 */
const EXCHANGE_REPLY = 'journal.exchange-reply';
type RelaySource = typeof EXCHANGE_REPLY | undefined;
/**
 * 有來源的登記另放一個鍵（sullyos_notice_ 前綴：裝置狀態、不進備份）。還開著的舊版分頁不看 source，
 * 放在原始鍵裡會被它認領、清掉，或被它的 40 筆上限擠掉。
 */
const EXCHANGE_REPLY_PENDING_KEY = 'sullyos_notice_journal_exchange_reply_progress_v1';
/**
 * 交換日記回信的操作身分，宿主掛在 init.__sullyRelayOperation；只在有上面那個來源值時啟用。
 * 重開後 prompt 與模型網址都可能變，有它就只按它認領，不看請求內容。只留在本機，id 不當 Worker 的 job 編號。
 */
interface RelayOperation { id: string; spaceId: string; charId: string; diaryId: string }
/** 四個欄位都是非空字串才算有效，否則當作沒掛。 */
const operationOf = (init: RequestInit | undefined): RelayOperation | undefined => {
  const raw = (init as { __sullyRelayOperation?: Partial<Record<keyof RelayOperation, unknown>> } | undefined)?.__sullyRelayOperation;
  const { id, spaceId, charId, diaryId } = raw ?? {};
  const filled = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
  return filled(id) && filled(spaceId) && filled(charId) && filled(diaryId) ? { id, spaceId, charId, diaryId } : undefined;
};
const sameScope = (a: RelayOperation, b: RelayOperation) => a.spaceId === b.spaceId && a.charId === b.charId && a.diaryId === b.diaryId;
/**
 * 宿主掛在 init.__sullyRelayOnDelivered：有有效操作身分、2xx 且收到完整 end 時，交給它一個 ack，登記與後台結果先留著；
 * 宿主確定日記存好才呼叫 ack 清掉。傳輸層不自己呼叫 ack。只留在本機。
 * 上線阻擋：DB.saveDiary 目前不等 IndexedDB transaction 完成，await 它回來不代表已存好，解決前不能接 ack。
 */
type OnDelivered = (ack: () => void) => void;
/** ctx 是 Worker 地址＋使用者 ID 的摘要，換了任一個就不認領。 */
interface Pending { fp: string; id: string; at: number; source?: string; ctx?: string; op?: RelayOperation }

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

const pendingKey = (source: RelaySource) => source ? EXCHANGE_REPLY_PENDING_KEY : LLM_RELAY_PENDING_KEY;
/** 各來源只讀寫自己的鍵，不按 row.source 過濾。 */
const readPending = (source: RelaySource): Pending[] => {
  try {
    const rows = JSON.parse(localStorage.getItem(pendingKey(source)) || '[]');
    return Array.isArray(rows) ? rows.filter((r): r is Pending => typeof r?.fp === 'string' && typeof r.id === 'string'
      && Date.now() - r.at < LLM_RELAY_RETENTION_MS) : [];
  } catch { return []; }
};
/** 40 筆上限各鍵各算。 */
const writePending = (source: RelaySource, own: Pending[]) => {
  const rows = own.slice(-40);
  try {
    if (rows.length) localStorage.setItem(pendingKey(source), JSON.stringify(rows));
    else localStorage.removeItem(pendingKey(source));
  } catch { /* 寫不進去只是少了重開後接回的機會 */ }
};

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
/** 進行中的 job 與地區擋下的出口，各來源分開記。 */
const relayState = () => ({ inUse: new Set<string>(), directOrigins: new Set<string>() });
const legacyState = relayState();
const exchangeReplyState = relayState();

/**
 * 給專用取回（utils/journalReplyRecovery.ts）的窄入口。查詢本身唯讀：只認交換日記自己的鍵裡，
 * 操作、範圍、Worker／使用者全部相符的登記。ack 由呼叫端決定何時呼叫，只清仍相符的那一筆與它的 job。
 * 不看 inUse：它只代表本頁有人在收，取回只 GET，不影響那一邊。
 */
export const findExchangeReplyJob = async (
  operation: RelayOperation, target: LlmRelayTarget, transport: typeof fetch,
): Promise<{ endpoint: string; headers: Record<string, string>; ack: () => void } | null> => {
  // 先複製一份：呼叫端之後改動傳入的物件，不影響比對與 ack。
  const wanted = operationOf({ __sullyRelayOperation: operation } as RequestInit);
  const base = target.base;
  const headers = { ...target.headers };
  const userId = headers['X-User-Id'];
  if (!wanted || !userId?.trim() || userId !== userId.trim()) return null;
  // 不允許 URL 解析器默默修正反斜線、空白或分隔符號；保留合法的 Worker 路徑前綴。
  const authority = /^https:\/\/([^/]+)/i.exec(base)?.[1];
  if (!authority || /[?#\\\s]/.test(base) || authority.includes('@')) return null;
  try { if (!new URL(base).hostname) return null; } catch { return null; }
  const ctx = await fingerprint(base, userId);
  const matches = (row: Pending) => row.ctx === ctx && row.op?.id === wanted.id && sameScope(row.op, wanted);
  const id = readPending(EXCHANGE_REPLY).find(matches)?.id;
  // 編號會拼進網址，只收 randomUUID 的格式。
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return null;
  const endpoint = `${base}/llm-job/${id}`;
  const ack = () => {
    const key = pendingKey(EXCHANGE_REPLY);
    try {
      // 確認保存只移除這筆，不能順便篩掉過期列或套用新增登記的 40 筆上限。
      const rows: unknown = JSON.parse(localStorage.getItem(key) || '[]');
      if (!Array.isArray(rows)) return;
      const index = rows.findIndex(row => row?.id === id && matches(row));
      if (index < 0) return;
      rows.splice(index, 1);
      if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
      else localStorage.removeItem(key);
    } catch { return; } // 無法確認或更新本機登記時，不刪 Worker 結果。
    void transport(endpoint, { method: 'DELETE', headers, redirect: 'error', keepalive: true }).catch(() => undefined);
  };
  return { endpoint, headers, ack };
};

export interface LlmRelayDeps {
  /** 沒開、連不上或 Worker 太舊時回 null。 */
  resolveTarget: () => Promise<LlmRelayTarget | null>;
}

/** 包一層傳輸：能代發就代發，不能就原樣走 direct。 */
export const createLlmRelayTransport = (direct: typeof fetch, deps: LlmRelayDeps, purpose?: string): typeof fetch => async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
  const body = init?.body;
  const source: RelaySource = (init as { __sullyRelaySource?: unknown } | undefined)?.__sullyRelaySource === EXCHANGE_REPLY
    ? EXCHANGE_REPLY : undefined;
  const { inUse, directOrigins } = source ? exchangeReplyState : legacyState;
  const operation = source ? operationOf(init) : undefined;
  // 只取回：只准拿這個操作的原 job，任何會送出新請求的路（含直連）都改成報錯。沒有有效操作身分時不生效。
  const recoverOnly = !!operation && (init as { __sullyRelayRecoverOnly?: unknown }).__sullyRelayRecoverOnly === true;
  const onDelivered = (init as { __sullyRelayOnDelivered?: unknown } | undefined)?.__sullyRelayOnDelivered;
  // 告訴宿主後台是否可能留著這個操作的結果：登記時 true；改走直連、或結果已定案且不必取回時 false。
  // 取件 404、斷線、逾時不回報，宿主維持原狀。
  const onOutstanding = (init as { __sullyRelayOnOutstanding?: unknown } | undefined)?.__sullyRelayOnOutstanding;
  const outstanding = (value: boolean) => {
    if (!operation || typeof onOutstanding !== 'function') return;
    try { (onOutstanding as (value: boolean) => void)(value); } catch { /* 宿主維持原紀錄 */ }
  };
  const registeredRows = () => operation ? readPending(source).filter(row => row.op?.id === operation.id) : [];
  // 這個操作已有登記時，不論這次的請求長什麼樣都不能走下面的直連。
  if (!recoverOnly && !registeredRows().length && (!url || typeof body !== 'string' || body.length > LLM_RELAY_MAX_BODY * 0.8 || (init?.method || 'GET').toUpperCase() !== 'POST'
    || (purpose && DIRECT_PURPOSES.has(purpose)) || !isRelayableModelUrl(url) || directOrigins.has(new URL(url).origin))) return direct(input, init);
  const target = await deps.resolveTarget().catch(() => null);
  // 交換日記兩個鍵都要看：原始鍵裡可能還有舊版寫下的登記。
  if (!recoverOnly && !target && !(source && (readPending(source).length || readPending(undefined).length))) return direct(input, init);

  const signal = init?.signal;
  const hiddenAtStart = hiddenCount;
  if (!source && signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  let ctx: string | undefined;
  if (source && target) ctx = await fingerprint(target.base, target.headers['X-User-Id'] ?? '');
  const fp = await fingerprint(url, String(body));
  // 從這裡到 inUse.add 之間不得插入 await，否則並行的兩筆會接到同一個 job。
  // 拿不到後台時（只有交換日記會走到這）無從比對 ctx，取件中的也算：只用來擋下直連，不會拿那個 job 去取件。
  const registered = registeredRows();
  const resumed = operation
    ? registered.find(row => sameScope(row.op!, operation) && (!target || (row.ctx === ctx && !inUse.has(row.id))))
    : readPending(source).find(row => row.fp === fp && (!target || (row.ctx === ctx && !inUse.has(row.id))));
  if (registered.length && !resumed) {
    throw new LlmRelayError('這次回信已有一筆請求可能執行過，但目前不能取回（正在取件，或日記、角色、後台設定與送出時不同）。為避免重複扣款，糯米沒有重新送出。');
  }
  if (recoverOnly && !resumed) {
    throw new LlmRelayError('找不到這次回信可取回的原請求。這次只取回結果，糯米沒有送出新請求。');
  }
  // 原始鍵對交換日記唯讀：相符就擋，不認領、不改、不刪。沒帶操作身分的登記對有操作身分的請求也一樣。
  if (source && !resumed && (readPending(undefined).some(row => row.fp === fp)
    || (operation && readPending(source).some(row => !row.op && row.fp === fp)))) {
    throw new LlmRelayError('有一筆舊請求可能已經執行，但目前無法確認是否屬於這篇日記。為避免重複扣款，糯米沒有重新送出。');
  }
  if (!target) {
    // 上一筆可能已經執行過：拿不到後台時不能直連，登記留著等恢復後取回。
    if (resumed) throw new LlmRelayError('目前無法連到後台取回上一筆結果。為避免重複扣款，糯米沒有重新送出；請確認後台連線或代收設定後再試。');
    return direct(input, init);
  }
  if (source && signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  const id = resumed?.id ?? crypto.randomUUID();
  inUse.add(id);
  const endpoint = `${target.base}/llm-job/${id}`;
  const unregister = () => writePending(source, readPending(source).filter(row => row.id !== id));
  const forget = () => { inUse.delete(id); unregister(); };
  const discard = () => { void direct(endpoint, { method: 'DELETE', headers: target.headers, keepalive: true }).catch(() => undefined); };
  const remove = () => { forget(); discard(); outstanding(false); };
  // ack 可能很晚、重複才被呼叫：只認當下仍是同一操作＋同一 job 的登記，也不碰 inUse（那時可能是新一次取件佔著）。
  const ack = () => {
    if (!operation || !readPending(source).some(row => row.id === id && row.op?.id === operation.id && sameScope(row.op, operation))) return;
    unregister();
    discard();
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
  // 只放一次：收尾後再被呼叫，不能把新一次取件的 inUse 放掉。
  let released = false;
  const cleanup = () => {
    if (released) return;
    released = true;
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
          // 舊登記查不到，分不出是從沒送到、還是跑完後已清掉：不能重交。登記已取不到件，順手清掉。
          if (source && resumed) {
            forget();
            throw new LlmRelayError('後台已找不到上一筆請求的結果。上一筆有可能已經執行過，為免重複扣款，不會自動再送；請確認後再決定是否重新送出。');
          }
          // 本輪剛交出去就查不到：同一個編號重新交一次。看過它開始就不行，那代表結果丟了。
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
      if (failures > MAX_FAILURES) throw new LlmRelayError(source
        ? '連不上你的後台，暫時取不回這次的回覆。網路恢復後重試同一個動作會嘗試取回，但不保證後台仍留有結果；為避免重複扣款，沒有自動重發。'
        : '連不上你的後台。這份回覆還留在後台，網路恢復後重試同一個動作會接回，不會重新呼叫模型。');
      if (failures > 1) await sleep(Math.min(8_000, 500 * 2 ** failures));
    }
  }

  const frameSource = frames();
  const next = async () => (await Promise.race([frameSource.next(), stopSignal])).value as LlmRelayFrame | undefined;
  let succeeded = false;
  /** 已交出 ack：之後串流被取消也不清登記與結果。 */
  let held = false;
  /** 收尾的那一格回 true；失敗直接拋。 */
  const settle = (frame: LlmRelayFrame | undefined): boolean => {
    if (frame && frame.t !== 'end' && frame.t !== 'error') return false;
    cleanup();
    if (frame?.t === 'end' && succeeded && operation && typeof onDelivered === 'function') {
      held = true;
      // 回呼出錯不影響已收完的回覆；沒 ack 就繼續留著。
      try { (onDelivered as OnDelivered)(ack); } catch { /* 留著 */ }
      return true;
    }
    remove();
    if (frame?.t === 'error') throw failureOf(frame.message);
    return true;
  };

  let head: Extract<LlmRelayFrame, { t: 'head' }>;
  try {
    if (!resumed) {
      // 先登記再交：交出去之後頁面就算被關掉，也留得下線索。
      writePending(source, [...readPending(source), { fp, id, at: Date.now(), source, ctx, op: operation }]);
      outstanding(true);
      if (!await stash()) {
        cleanup();
        forget();
        outstanding(false);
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
    succeeded = head.status >= 200 && head.status < 300;
    if ([400, 403, 451].includes(head.status)) {
      let text = '';
      for (;;) {
        const frame = await next();
        if (frame?.t === 'data') text += frame.text;
        else if (settle(frame)) break;
      }
      if (regionBlocked(head.status, text)) {
        if (recoverOnly) throw new LlmRelayError('原請求被模型接口以所在地區為由拒絕。這次只取回結果，糯米沒有改用直連重新送出。');
        // 按操作取回的舊工作可能是送到別的模型網址，不能拿這次的網址記成被擋。
        if (!(operation && resumed)) directOrigins.add(new URL(url).origin);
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
      // end 已收到但內容還沒讀完時取消，仍會走到這裡。
      if (held) return;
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

/** 只讀本機設定、不連線：代收有可能啟用時回它的地址與標頭。 */
const configuredTarget = async (): Promise<LlmRelayTarget | null> => {
  const [{ ActiveMsgStore }, { isAmsg2WorkerActive }] = await Promise.all([import('./activeMsgStore'), import('./amsgGlobalGate')]);
  const config = await ActiveMsgStore.getGlobalConfig();
  if (!isAmsg2WorkerActive(config) || config.llmRelayEnabled === false || !config.serverToken
    || isRelayActive(config.useRelay, config.relayToken)) return null;
  const base = resolveWorkerFetchBase(config.workerUrl, false);
  if (!/^https:/.test(base)) return null;
  return { base, headers: { 'X-Client-Token': config.serverToken, 'X-User-Id': config.userId } };
};
/** 不問 Worker 支不支援：探測這次失敗、下一次可能成功。 */
export const isLlmRelayConfigured = async (): Promise<boolean> => !!await configuredTarget();

/** 開著主動訊息 2.0、設了共享密鑰、Worker 認得代發、開關沒關。開中轉時不走：金鑰不經第三方。 */
export const resolveLlmRelayTarget = (direct: typeof fetch) => async (): Promise<LlmRelayTarget | null> => {
  const configured = await configuredTarget();
  if (!configured) return null;
  const { base, headers } = configured;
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
