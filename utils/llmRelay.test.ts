// 後台代收：App 端的傳輸直接接 Worker 端的真實作（假的 Durable Object 儲存與 alarm），
// 驗證切後台、斷線、頁面重開、實例回收時都接得回來，而且模型最多只被呼叫一次。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmRelay, forwardLlmRelay, matchLlmRelayJob, type LlmRelayStorage } from '../worker/amsg/src/llmRelay';
import { LLM_RELAY_PENDING_KEY, isRelayableModelUrl } from './llmRelayProtocol';
import { waitToResendLocalGen } from './localGenInterruption';

const URL_ = 'https://api.example.com/v1/chat/completions';
const BASE = 'https://worker.example.com';
const BODY = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: '嗨' }] });
const init = (extra: RequestInit = {}): RequestInit => ({ method: 'POST', headers: { Authorization: 'Bearer sk-secret' }, body: BODY, ...extra });

/** 一個假上游：呼叫次數、手動吐字。 */
function makeUpstream(status = 200) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const calls: RequestInit[] = [];
  const encoder = new TextEncoder();
  const fetchFn = (async (_url: string, req: RequestInit) => {
    calls.push(req);
    const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    req.signal?.addEventListener('abort', () => { try { controller.error(new Error('aborted')); } catch { /* 已結束 */ } });
    return new Response(stream, { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { calls, fetchFn, push: (text: string) => controller.enqueue(encoder.encode(text)), raw: (bytes: Uint8Array) => controller.enqueue(bytes), end: () => controller.close() };
}

/** 假 Durable Object：儲存留得住，evict() 只丟記憶體。alarm 到期就跑，跟請求無關。 */
function makeNamespace(fetchFn: typeof fetch) {
  interface Entry { data: Map<string, unknown>; relay: LlmRelay; timer?: ReturnType<typeof setTimeout>; storage: LlmRelayStorage }
  const objects = new Map<string, Entry>();
  const open = (name: string): Entry => {
    let entry = objects.get(name);
    if (!entry) {
      const data = new Map<string, unknown>();
      const created = { data } as Entry;
      created.storage = {
        get: async key => structuredClone(data.get(key)) as never,
        put: async (key, value) => { data.set(key, structuredClone(value)); },
        deleteAll: async () => { data.clear(); },
        deleteAlarm: async () => { clearTimeout(created.timer); },
        setAlarm: async at => { clearTimeout(created.timer); created.timer = setTimeout(() => void created.relay.alarm(), Math.max(0, at - Date.now())); },
      };
      created.relay = new LlmRelay(created.storage, fetchFn);
      objects.set(name, created);
      entry = created;
    }
    return entry;
  };
  return {
    objects,
    evict() { for (const entry of objects.values()) entry.relay = new LlmRelay(entry.storage, fetchFn); },
    idFromName: (name: string) => name,
    get: (id: unknown) => ({ fetch: (request: Request) => open(id as string).relay.fetch(request) }),
  };
}

let doc: EventTarget & { visibilityState: string };
let direct: ReturnType<typeof vi.fn>;
let openConnections: AbortController[] = [];
let workerDown = false;
let postDown = false;
let log: string[] = [];

/** 網路：往 Worker 的走真的路由，cut() 斷掉手上所有連線但不影響 Worker。 */
const makeNetwork = (namespace: ReturnType<typeof makeNamespace>) => (async (input: string, req: RequestInit = {}) => {
  const url = String(input);
  if (!url.startsWith(BASE)) { log.push('direct-model'); return direct(url, req); }
  const method = req.method ?? 'GET';
  log.push(method);
  if (workerDown || (postDown && method === 'POST')) throw new TypeError('Load failed');
  const line = new AbortController();
  openConnections.push(line);
  req.signal?.addEventListener('abort', () => line.abort());
  const response = await forwardLlmRelay(new Request(url, { method, body: req.body as string | undefined }), namespace, matchLlmRelayJob(new URL(url).pathname)!);
  if (!response.body) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      line.signal.addEventListener('abort', () => { void reader.cancel(); try { c.error(new TypeError('Load failed')); } catch { /* 已結束 */ } });
      void (async () => {
        try { for (;;) { const { done, value } = await reader.read(); if (line.signal.aborted) return; if (done) { c.close(); return; } c.enqueue(value); } } catch { /* 已斷 */ }
      })();
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}) as unknown as typeof fetch;
const cut = () => { const lines = openConnections; openConnections = []; lines.forEach(line => line.abort()); };
const setVisibility = (state: 'hidden' | 'visible') => { doc.visibilityState = state; doc.dispatchEvent(new Event('visibilitychange')); };
const pending = () => JSON.parse(localStorage.getItem(LLM_RELAY_PENDING_KEY) || '[]') as unknown[];
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
/** 交換日記回信的登記在另一個鍵。 */
const replyPending = () => JSON.parse(localStorage.getItem('sullyos_notice_journal_exchange_reply_progress_v1') || '[]') as unknown[];

/** 每次換一份新模組，相當於 App 重開。 */
async function boot(network: typeof fetch, purpose?: string) {
  vi.resetModules();
  const mod = await import('./llmRelay');
  return mod.createLlmRelayTransport(network, { resolveTarget: async () => ({ base: BASE, headers: { 'X-Client-Token': 't' } }) }, purpose);
}

beforeEach(() => {
  localStorage.clear();
  openConnections = [];
  workerDown = false;
  postDown = false;
  log = [];
  direct = vi.fn(async () => new Response('direct'));
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

describe('後台代收', () => {
  it('正常一輪：原樣交還狀態與內容，模型只呼叫一次，收完 Worker 上不留東西', async () => {
    const upstream = makeUpstream(429);
    const ns = makeNamespace(upstream.fetchFn);
    const response = boot(makeNetwork(ns)).then(send => send(URL_, init()));
    await tick(60);
    const bytes = new TextEncoder().encode('{"好":1}');
    upstream.raw(bytes.slice(0, 3)); upstream.raw(bytes.slice(3)); upstream.end();
    const got = await response;
    expect(got.status).toBe(429);
    expect(await got.text()).toBe('{"好":1}');
    await tick();
    expect(upstream.calls).toHaveLength(1);
    expect((upstream.calls[0].headers as Record<string, string>).authorization).toBe('Bearer sk-secret');
    expect(pending()).toEqual([]);
    expect([...ns.objects.values()].every(entry => entry.data.size === 0)).toBe(true);
    expect(direct).not.toHaveBeenCalled();
  });

  it('切到後台被系統斷線，模型在後台寫完，回來接著收，只呼叫一次', async () => {
    const upstream = makeUpstream();
    const network = makeNetwork(makeNamespace(upstream.fetchFn));
    const text = (await boot(network))(URL_, init()).then(r => r.text());
    await tick(60);
    upstream.push('前半');
    await tick();
    setVisibility('hidden');
    workerDown = true;
    cut();
    upstream.push('後半'); upstream.end();
    await tick(50);
    workerDown = false;
    setVisibility('visible');
    expect(await text).toBe('前半後半');
    expect(upstream.calls).toHaveLength(1);
  });

  it('後台期間到期的逾時計時器不會丟掉結果', async () => {
    const upstream = makeUpstream();
    const controller = new AbortController();
    const text = (await boot(makeNetwork(makeNamespace(upstream.fetchFn))))(URL_, init({ signal: controller.signal })).then(r => r.text());
    await tick(60);
    setVisibility('hidden'); cut();
    await tick();
    setVisibility('visible');
    controller.abort(new Error('timeout 120000ms'));
    upstream.push('完整'); upstream.end();
    expect(await text).toBe('完整');
    expect(upstream.calls).toHaveLength(1);
  });

  it('頁面整個被關掉：重開後同一份請求接回原結果，收完的下一次才重新生成', async () => {
    const upstream = makeUpstream();
    const ns = makeNamespace(upstream.fetchFn);
    const network = makeNetwork(ns);
    void (await boot(network))(URL_, init()).then(r => r.text()).catch(() => undefined);
    await tick(60);
    upstream.push('寫好的'); upstream.end();
    setVisibility('hidden'); workerDown = true; cut();
    await tick();
    ns.evict(); // Worker 那邊也換了一個實例，只剩存下來的
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', doc);
    workerDown = false;
    localStorage.setItem(LLM_RELAY_PENDING_KEY, JSON.stringify(pending())); // 登記跨重開留著
    const reopened = await boot(network);
    expect(await (await reopened(URL_, init())).text()).toBe('寫好的');
    expect(upstream.calls).toHaveLength(1);
    const again = reopened(URL_, init()).then(r => r.text());
    await tick(60);
    upstream.push('新的'); upstream.end();
    expect(await again).toBe('新的');
    expect(upstream.calls).toHaveLength(2);
  });

  it('生成途中 Worker 被回收：報錯，不重打，也不觸發攔截器的自動重發', async () => {
    const upstream = makeUpstream();
    const ns = makeNamespace(upstream.fetchFn);
    const failed = (await boot(makeNetwork(ns)))(URL_, init()).then(r => r.text()).catch(e => e);
    await tick(60);
    ns.evict();
    cut();
    const error = await failed;
    expect(String(error.message)).toContain('沒有自動重發');
    expect(upstream.calls).toHaveLength(1);
    expect(direct).not.toHaveBeenCalled();
    expect(await waitToResendLocalGen({ at: 0, purpose: '其他', hidden: true } as never, error)).toBe(false);
  });

  it('交不出去時模型還沒被呼叫過，改走直連', async () => {
    const upstream = makeUpstream();
    postDown = true;
    const response = await (await boot(makeNetwork(makeNamespace(upstream.fetchFn))))(URL_, init());
    expect(await response.text()).toBe('direct');
    expect(upstream.calls).toHaveLength(0);
    expect(direct).toHaveBeenCalledTimes(1);
    expect(pending()).toEqual([]);
  });

  it('使用者按停止：Worker 上那筆也中斷；等太久放棄的留著，同一請求再發時接回', async () => {
    const upstream = makeUpstream();
    const ns = makeNamespace(upstream.fetchFn);
    const send = await boot(makeNetwork(ns));
    const stop = new AbortController();
    const stopped = send(URL_, init({ signal: stop.signal })).then(r => r.text()).catch(e => e);
    await tick(60);
    stop.abort();
    expect((await stopped).name).toBe('AbortError');
    await tick();
    expect(upstream.calls[0].signal?.aborted).toBe(true);
    expect(pending()).toEqual([]);

    const slow = new AbortController();
    const gaveUp = send(URL_, init({ signal: slow.signal })).then(r => r.text()).catch(e => e);
    await tick(60);
    slow.abort(new Error('timeout 120000ms'));
    expect((await gaveUp).message).toContain('timeout');
    upstream.push('遲到的'); upstream.end();
    await tick();
    expect(await (await send(URL_, init())).text()).toBe('遲到的');
    expect(upstream.calls).toHaveLength(2);
  });

  it('Worker 所在地區被模型商擋下時改由本機直連', async () => {
    const upstream = makeUpstream(403);
    const response = (await boot(makeNetwork(makeNamespace(upstream.fetchFn))))(URL_, init());
    await tick(60);
    upstream.push('{"error":{"code":"unsupported_country_region_territory"}}'); upstream.end();
    expect(await (await response).text()).toBe('direct');
  });

  it('快速小判斷、非文字請求照舊直連', async () => {
    const network = makeNetwork(makeNamespace(makeUpstream().fetchFn));
    await (await boot(network, '记忆召回路由'))(URL_, init());
    await (await boot(network))('https://api.example.com/v1/embeddings', init());
    expect(log).toEqual(['direct-model', 'direct-model']);
  });
});

describe('重開後的舊登記', () => {
  /** 可以真的關掉的頁面：關掉後它發的請求永遠沒有下文，不會在背景搶著取件或刪除。 */
  function closablePage(network: typeof fetch) {
    let closed = false;
    const fetchFn = ((input: string, req?: RequestInit) => closed ? new Promise<Response>(() => undefined) : network(input, req)) as unknown as typeof fetch;
    return { fetchFn, close: () => { closed = true; } };
  }

  /** 交換日記回信的來源記號：404 不重交、拿不到後台不直連，只對它生效。 */
  const replyInit = () => init({ __sullyRelaySource: 'journal.exchange-reply' } as RequestInit);

  /** 送出、Worker 收完、頁面沒取到就被關掉；之後 Worker 上那筆被清掉。回傳重開後的傳輸。 */
  async function reopenAfterJobGone() {
    const upstream = makeUpstream();
    const ns = makeNamespace(upstream.fetchFn);
    const network = makeNetwork(ns);
    const oldPage = closablePage(network);
    void (await boot(oldPage.fetchFn))(URL_, replyInit()).then(r => r.text()).catch(() => undefined);
    await tick(60);
    oldPage.close(); setVisibility('hidden'); cut();
    upstream.push('寫好的'); upstream.end();
    await tick();
    expect(upstream.calls).toHaveLength(1);
    expect(replyPending()).toHaveLength(1);
    await [...ns.objects.values()][0].relay.alarm(); // 做完的那筆走清除 alarm
    // 舊頁面已經不在：它的 document 保持 hidden，新頁面換一份。
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', new EventTarget());
    log = [];
    return { upstream, send: await boot(network) };
  }

  it('舊 pending 取件遇 404：不重交、不直連，模型維持只呼叫一次', async () => {
    const { upstream, send } = await reopenAfterJobGone();
    let failure: unknown;
    const done = send(URL_, replyInit()).then(r => r.text()).catch(e => { failure = e; });
    await tick(60);
    // 現行程式會重交並開始第二次生成；讓它收得完，紅燈落在斷言而不是逾時。
    if (upstream.calls.length > 1) { upstream.push('重跑的'); upstream.end(); }
    await done;
    expect.soft(log).not.toContain('POST');
    expect.soft(log).not.toContain('direct-model');
    expect.soft(upstream.calls).toHaveLength(1);
    // OSContext 的通用 catch 靠這個記號擋住「回前台再發一次」。
    expect(failure).toMatchObject({ name: 'LlmRelayError', __sullyNoResend: true });
    expect((failure as Error).message).toContain('上一筆有可能已經執行過');
    // 取不到件的登記清掉；清完這一輪也不能接著直連或重交。
    await tick(60);
    expect(replyPending()).toEqual([]);
    expect(log).toEqual(['GET']);
    expect(direct).not.toHaveBeenCalled();
  });

  /** 兩種「這次無法驗證 Worker」的情況。 */
  const unverifiable: [string, () => Promise<null>][] = [
    ['回 null', async () => null],
    ['噴錯', async () => { throw new Error('config unavailable'); }],
  ];
  /** 重開一頁，但拿不到後台。 */
  async function bootWithoutWorker(network: typeof fetch, resolveTarget: () => Promise<null>) {
    vi.resetModules();
    const mod = await import('./llmRelay');
    return mod.createLlmRelayTransport(network, { resolveTarget });
  }

  it.each(unverifiable)('舊 pending 仍在、resolveTarget %s：不直連、保留登記，恢復後取同一個 job', async (_label, resolveTarget) => {
    const upstream = makeUpstream();
    const ns = makeNamespace(upstream.fetchFn);
    const network = makeNetwork(ns);
    const oldPage = closablePage(network);
    void (await boot(oldPage.fetchFn))(URL_, replyInit()).then(r => r.text()).catch(() => undefined);
    await tick(60);
    oldPage.close(); setVisibility('hidden'); cut();
    upstream.push('寫好的'); upstream.end();
    await tick();
    const before = replyPending();
    expect(before).toHaveLength(1);
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', new EventTarget());
    log = [];

    const blind = await bootWithoutWorker(network, resolveTarget);
    let failure: unknown;
    await blind(URL_, replyInit()).catch(e => { failure = e; });
    expect.soft(failure).toMatchObject({ name: 'LlmRelayError', __sullyNoResend: true });
    expect.soft(direct).not.toHaveBeenCalled();
    expect.soft(log).toEqual([]);
    expect.soft(replyPending()).toEqual(before);

    log = [];
    const recovered = await boot(network);
    expect(await (await recovered(URL_, replyInit())).text()).toBe('寫好的');
    expect(log).toContain('GET');
    expect(log).not.toContain('POST');
    expect(log).not.toContain('direct-model');
    expect([...ns.objects.keys()]).toHaveLength(1);
    expect(upstream.calls).toHaveLength(1);
  });

  it.each(unverifiable)('沒有舊登記、resolveTarget %s：照原本路徑直連一次', async (_label, resolveTarget) => {
    const send = await bootWithoutWorker(makeNetwork(makeNamespace(makeUpstream().fetchFn)), resolveTarget);
    expect(await (await send(URL_, init())).text()).toBe('direct');
    expect(log).toEqual(['direct-model']);
    expect(direct).toHaveBeenCalledTimes(1);
    expect(pending()).toEqual([]);
  });

  it('沒有舊登記、POST 從未成功送達：照原本路徑直連一次', async () => {
    const upstream = makeUpstream();
    postDown = true;
    const response = await (await boot(makeNetwork(makeNamespace(upstream.fetchFn))))(URL_, init());
    expect(await response.text()).toBe('direct');
    expect(log).not.toContain('GET');
    expect(log.filter(entry => entry === 'direct-model')).toHaveLength(1);
    expect(upstream.calls).toHaveLength(0);
  });

  it('模型接口自己回 404：原樣交還，不當成後台工作遺失', async () => {
    const upstream = makeUpstream(404);
    const response = (await boot(makeNetwork(makeNamespace(upstream.fetchFn))))(URL_, init());
    await tick(60);
    upstream.push('{"error":"model not found"}'); upstream.end();
    const got = await response;
    expect(got.status).toBe(404);
    expect(await got.text()).toBe('{"error":"model not found"}');
    expect(log.filter(entry => entry === 'POST')).toHaveLength(1);
    expect(log).not.toContain('direct-model');
    expect(upstream.calls).toHaveLength(1);
  });

  it('重開後取件暫時斷線：只用同一編號續 GET，不重交', async () => {
    const upstream = makeUpstream();
    const ns = makeNamespace(upstream.fetchFn);
    const network = makeNetwork(ns);
    const oldPage = closablePage(network);
    void (await boot(oldPage.fetchFn))(URL_, init()).then(r => r.text()).catch(() => undefined);
    await tick(60);
    oldPage.close(); setVisibility('hidden'); cut();
    upstream.push('寫好的'); upstream.end();
    await tick();
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', new EventTarget());
    workerDown = true;
    log = [];
    const text = (await boot(network))(URL_, init()).then(r => r.text());
    await tick(50); // 第一次 GET 失敗
    workerDown = false;
    expect(await text).toBe('寫好的');
    expect(log.filter(entry => entry === 'GET').length).toBeGreaterThanOrEqual(2);
    expect(log).not.toContain('POST');
    expect(log).not.toContain('direct-model');
    expect([...ns.objects.keys()]).toHaveLength(1);
    expect(upstream.calls).toHaveLength(1);
  });
});

describe('要不要走後台', () => {
  const config = { userId: 'u', workerUrl: 'https://worker.example.com', serverToken: 't', enabled: true } as Record<string, unknown>;
  const resolve = async (network: typeof fetch, overrides: Record<string, unknown> = {}) => {
    vi.resetModules();
    vi.doMock('./activeMsgStore', () => ({ ActiveMsgStore: { getGlobalConfig: async () => ({ ...config, ...overrides }) } }));
    const mod = await import('./llmRelay');
    return mod.resolveLlmRelayTarget(network)();
  };
  const answer = (llmRelay: boolean) => vi.fn(async () => Response.json({ success: true, data: { llmRelay } })) as unknown as typeof fetch;
  const offline = vi.fn(async () => { throw new TypeError('Load failed'); }) as unknown as typeof fetch;
  afterEach(() => { vi.doUnmock('./activeMsgStore'); });

  it('沒開 2.0、沒設密鑰、關掉開關、Worker 太舊、第一次就問不到：都走直連', async () => {
    expect(await resolve(answer(true), { enabled: false })).toBeNull();
    expect(await resolve(answer(true), { serverToken: '' })).toBeNull();
    expect(await resolve(answer(true), { llmRelayEnabled: false })).toBeNull();
    expect(await resolve(answer(false))).toBeNull();
    expect(await resolve(offline)).toBeNull();
  });

  it('確認過一次之後，重開 App 那一下問不到也照樣走後台；換了地址不算數', async () => {
    expect(await resolve(answer(true))).toMatchObject({ base: 'https://worker.example.com' });
    expect(await resolve(offline)).toMatchObject({ base: 'https://worker.example.com' });
    expect(await resolve(offline, { workerUrl: 'https://other.example.com' })).toBeNull();
  });
});

describe('Worker 端', () => {
  it('金鑰與提示詞不寫進儲存；同一編號重交、重取不會呼叫第二次', async () => {
    const upstream = makeUpstream();
    const ns = makeNamespace(upstream.fetchFn);
    const id = crypto.randomUUID();
    const call = (method: string, body?: string) => forwardLlmRelay(new Request(`${BASE}/llm-job/${id}`, { method, body }), ns, id);
    const job = JSON.stringify({ url: URL_, headers: { Authorization: 'Bearer sk-secret' }, body: BODY });
    expect((await call('POST', job)).status).toBe(202);
    const first = await call('GET');
    await tick();
    expect(JSON.stringify([...[...ns.objects.values()][0].data])).not.toMatch(/sk-secret|嗨/);
    expect((await call('POST', job)).status).toBe(202);
    const second = await call('GET');
    upstream.push('甲'.repeat(600_000)); upstream.end();
    const lines = (await second.text()).split('\n').filter(Boolean).map(line => JSON.parse(line));
    await first.text();
    expect(lines.filter(f => f.t === 'data').map(f => f.text).join('')).toHaveLength(600_000);
    await tick();
    ns.evict();
    expect((await (await call('GET')).text()).match(/甲/g)).toHaveLength(600_000);
    expect(upstream.calls).toHaveLength(1);
    await call('DELETE');
    expect((await call('GET')).status).toBe(404);
  });

  it('不是公網模型端點的一律拒絕，收下後沒人來取也不會呼叫', async () => {
    for (const url of ['http://api.example.com/v1/chat/completions', 'https://127.0.0.1/v1/chat/completions', 'https://localhost/v1/messages', 'https://api.example.com/v1/models', 'https://u:p@a.com/v1/messages']) {
      expect(isRelayableModelUrl(url)).toBe(false);
    }
    expect(isRelayableModelUrl('https://api.anthropic.com/v1/messages')).toBe(true);
    const upstream = makeUpstream();
    const ns = makeNamespace(upstream.fetchFn);
    const id = crypto.randomUUID();
    const post = (url: string) => forwardLlmRelay(new Request(`${BASE}/llm-job/${id}`, { method: 'POST', body: JSON.stringify({ url, headers: {}, body: '{}' }) }), ns, id);
    expect((await post('https://api.example.com/admin')).status).toBe(400);
    expect((await post(`${BASE}/v1/messages`)).status).toBe(400);
    expect((await post(URL_)).status).toBe(202);
    await tick();
    expect(upstream.calls).toHaveLength(0);
  });
});
