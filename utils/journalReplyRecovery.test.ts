// 交換日記回信的「專用唯讀取回」契約。
//
//   recoverJournalReply({ operation, target, fetch, signal? }): Promise<{ response: Response; ack?: () => void }>
//
//   operation  目前這次回信的 { id, spaceId, charId, diaryId }
//   target     呼叫端已用現有 resolver 取得的 Worker；拿不到時是 null
//   fetch      注入的傳輸，不碰全域 fetch
//   signal     可選；取消只中止這次取件，不清登記、不刪後台結果
//
// 本機登記（現有 transport 寫下的那份）的操作、範圍、Worker／使用者全部相符，才 GET 原 job。
// 這條路沒有模型網址、body、API key 可傳，也就沒有「改送模型」這個選項。
// 「唯讀」指不送新請求、ack 之前不清任何東西；原 job 若只排入還沒開始，第一次 GET 仍會啟動它。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmRelay, forwardLlmRelay, matchLlmRelayJob, type LlmRelayStorage } from '../worker/amsg/src/llmRelay';
import { recoverJournalReply } from './journalReplyRecovery';
import { createLlmRelayTransport, type LlmRelayTarget } from './llmRelay';
import { LLM_RELAY_PENDING_KEY, LLM_RELAY_RETENTION_MS } from './llmRelayProtocol';

const MODEL_URL = 'https://api.example.com/v1/chat/completions';
const EXCHANGE_KEY = 'sullyos_notice_journal_exchange_reply_progress_v1';
const OPERATION = {
  id: '6f1c2a9e-3b47-4d0a-9c55-0e8f7a1b2c3d',
  spaceId: 'u_space_alpha',
  charId: 'char_nuomi_01',
  diaryId: 'diary_20261220_01',
};
const OTHER = { ...OPERATION, id: 'b2d94c10-7e6a-4f3b-8a21-5d0c9e4f6a78', diaryId: 'diary_20261221_01' };
const TARGET: LlmRelayTarget = { base: 'https://worker.example.com', headers: { 'X-Client-Token': 't', 'X-User-Id': 'relay-user-a' } };
const BLOCKED = { name: 'LlmRelayError', __sullyNoResend: true };

// 型別層的入口限制（由 tsc 檢查）：多出任何欄位（url、body、apiKey…）這裡就編不過。
const INPUT_KEYS: Record<keyof Parameters<typeof recoverJournalReply>[0], true> = { operation: true, target: true, fetch: true, signal: true };
void INPUT_KEYS;

interface Call { method: string; url: string; headers: Record<string, string>; body: unknown }
let calls: Call[] = [];
let upstreamCalls = 0;
let upstreamReply: () => Response;
const objects = new Map<string, LlmRelay>();
const globalFetch = vi.fn(async () => { throw new Error('不得使用全域 fetch'); });

/** 假 Durable Object，裡面是現有的 Worker 程式；上游是假的。 */
const namespace = {
  idFromName: (name: string) => name,
  get: (name: unknown) => ({
    fetch: (request: Request) => {
      let relay = objects.get(name as string);
      if (!relay) {
        const data = new Map<string, unknown>();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const storage: LlmRelayStorage = {
          get: async key => structuredClone(data.get(key)) as never,
          put: async (key, value) => { data.set(key, structuredClone(value)); },
          deleteAll: async () => { data.clear(); },
          deleteAlarm: async () => { clearTimeout(timer); },
          setAlarm: async at => { clearTimeout(timer); timer = setTimeout(() => void relay!.alarm(), Math.max(0, at - Date.now())); },
        };
        relay = new LlmRelay(storage, (async () => { upstreamCalls++; return upstreamReply(); }) as unknown as typeof fetch);
        objects.set(name as string, relay);
      }
      return relay.fetch(request);
    },
  }),
};

const network = (async (input: string, init: RequestInit = {}) => {
  const url = String(input);
  const method = init.method ?? 'GET';
  calls.push({ method, url, headers: Object.fromEntries(new Headers(init.headers)), body: init.body });
  const jobId = matchLlmRelayJob(new URL(url).pathname);
  if (!jobId) throw new Error(`不得直連：${url}`);
  return forwardLlmRelay(new Request(url, { method, body: init.body as string | undefined }), namespace, jobId);
}) as unknown as typeof fetch;

const tick = () => new Promise(resolve => setTimeout(resolve, 60));
const registered = () => localStorage.getItem(EXCHANGE_KEY);
const methods = () => calls.map(call => call.method);

/**
 * 用現有 transport 交件後讓頁面「消失」，留下真實格式的登記。
 * started=false：GET 沒送到 Worker，原 job 只排入、還沒開始。
 */
async function abandon(operation = OPERATION, started = true): Promise<string> {
  const before = calls.length;
  const dying = ((input: string, init?: RequestInit) => {
    if (init?.method === 'POST') return network(input, init);
    if (started) void network(input, init).catch(() => undefined);
    return new Promise<Response>(() => undefined);
  }) as unknown as typeof fetch;
  const send = createLlmRelayTransport(dying, { resolveTarget: async () => TARGET });
  void send(MODEL_URL, {
    method: 'POST', headers: { Authorization: 'Bearer sk-fake' }, body: JSON.stringify({ model: 'm', messages: [] }),
    __sullyRelaySource: 'journal.exchange-reply', __sullyRelayOperation: { ...operation },
  } as RequestInit).catch(() => undefined);
  await tick();
  const jobId = matchLlmRelayJob(new URL(calls.slice(before).find(call => call.method === 'POST')!.url).pathname)!;
  calls = [];
  return jobId;
}

const recover = (operation = OPERATION, target: LlmRelayTarget | null = TARGET, net: typeof fetch = network) =>
  recoverJournalReply({ operation: { ...operation }, target, fetch: net });

const onlyGetOf = (jobId: string): Call => ({
  method: 'GET', url: `${TARGET.base}/llm-job/${jobId}?from=0`,
  headers: { 'x-client-token': 't', 'x-user-id': 'relay-user-a' }, body: undefined,
});

beforeEach(() => {
  localStorage.clear();
  objects.clear();
  calls = [];
  upstreamCalls = 0;
  upstreamReply = () => new Response('answer', { headers: { 'Content-Type': 'application/json' } });
  globalFetch.mockClear();
  vi.stubGlobal('fetch', globalFetch);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => {
  expect(globalFetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe('取件前先驗身分', () => {
  it.each([
    ['操作 id', { id: OTHER.id }, TARGET],
    ['使用者空間', { spaceId: 'u_space_beta' }, TARGET],
    ['角色', { charId: 'char_other_02' }, TARGET],
    ['日記', { diaryId: OTHER.diaryId }, TARGET],
    ['空白欄位', { diaryId: '' }, TARGET],
    ['Worker', {}, { ...TARGET, base: 'https://other-worker.example.com' }],
    ['後台使用者', {}, { ...TARGET, headers: { ...TARGET.headers, 'X-User-Id': 'relay-user-b' } }],
    ['拿不到後台', {}, null],
  ])('%s不符：一個請求都不發，登記不動', async (_label, operation, target) => {
    await abandon();
    const before = registered();
    await expect(recover({ ...OPERATION, ...operation }, target)).rejects.toMatchObject(BLOCKED);
    expect(calls).toEqual([]);
    expect(registered()).toBe(before);
  });

  it('沒有登記、只有舊鍵的登記：不發請求、不認領', async () => {
    const legacy = JSON.stringify([{ fp: 'legacy', id: '0d7b5a11-2c64-4e8f-b1a9-3f6c8d2e4b70', at: Date.now() }]);
    localStorage.setItem(LLM_RELAY_PENDING_KEY, legacy);
    await expect(recover()).rejects.toMatchObject(BLOCKED);
    expect(calls).toEqual([]);
    expect(localStorage.getItem(LLM_RELAY_PENDING_KEY)).toBe(legacy);
  });
});

describe('只對既有 job GET', () => {
  it('已做完的 job：原樣回覆，沒 ack 就不清，可以再取一次', async () => {
    const jobId = await abandon();
    const before = registered();
    for (let round = 0; round < 2; round++) {
      calls = [];
      const { response } = await recover();
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/json');
      expect(await response.text()).toBe('answer');
      await tick();
      expect(calls).toEqual([onlyGetOf(jobId)]);
    }
    expect(registered()).toBe(before);
    expect(upstreamCalls).toBe(1);
  });

  it('只排入、還沒開始的 job：GET 會啟動同一份工作一次，不是重送', async () => {
    const jobId = await abandon(OPERATION, false);
    expect(upstreamCalls).toBe(0);
    const { response } = await recover();
    expect(await response.text()).toBe('answer');
    expect(calls).toEqual([onlyGetOf(jobId)]);
    expect(upstreamCalls).toBe(1);
  });

  it.each([403, 429, 500])('上游回 %i：原樣交回、不給 ack、不直連、不清', async status => {
    upstreamReply = () => new Response('{"error":"unsupported_country_region_territory"}', { status });
    const jobId = await abandon();
    const before = registered();
    const { response, ack } = await recover();
    expect(response.status).toBe(status);
    expect(await response.text()).toBe('{"error":"unsupported_country_region_territory"}');
    expect(ack).toBeUndefined();
    await tick();
    expect(calls).toEqual([onlyGetOf(jobId)]);
    expect(registered()).toBe(before);
  });
});

describe('取不到：報不可重發的錯，不送模型、不清登記', () => {
  const failing: [string, typeof fetch][] = [
    ['連不上後台', (async () => { throw new TypeError('offline'); }) as unknown as typeof fetch],
    ['Worker 回 500', (async () => new Response('', { status: 500 })) as unknown as typeof fetch],
    ['串流沒收到 end 就斷', (async () => new Response('{"t":"head","status":200,"type":"text/plain"}\n{"t":"data","text":"半"}\n')) as unknown as typeof fetch],
    ['Worker 回錯誤格', (async () => new Response('{"t":"error","message":"lost"}\n')) as unknown as typeof fetch],
    ['Worker 回 404', (async () => new Response('{"state":"missing"}', { status: 404 })) as unknown as typeof fetch],
  ];

  it.each(failing)('%s', async (_label, answer) => {
    await abandon();
    const before = registered();
    const net = vi.fn(answer);
    await expect(recover(OPERATION, TARGET, net)).rejects.toMatchObject(BLOCKED);
    await tick();
    // 重試幾次由實作決定，但每一次都只能是 GET。
    expect(net).toHaveBeenCalled();
    for (const [, init] of net.mock.calls) expect([init?.method ?? 'GET', init?.body]).toEqual(['GET', undefined]);
    expect(registered()).toBe(before);
  });
});

describe('取消：只中止這次取件，登記保留', () => {
  const recoverWith = (signal: AbortSignal, net: typeof fetch) =>
    recoverJournalReply({ operation: { ...OPERATION }, target: TARGET, fetch: net, signal });

  it('呼叫前已取消：任何網路之前就停，之後仍可取回同一個 job', async () => {
    const jobId = await abandon(OPERATION, false);
    const before = registered();
    const cancelled = new AbortController();
    cancelled.abort();
    const net = vi.fn(network);

    await expect(recoverWith(cancelled.signal, net)).rejects.toMatchObject(BLOCKED);
    await tick();
    expect(net).not.toHaveBeenCalled();
    expect(upstreamCalls).toBe(0);
    expect(registered()).toBe(before);

    // 對照：同一份登記換成未取消的 signal 就取得到。
    const { response } = await recoverWith(new AbortController().signal, network);
    expect(await response.text()).toBe('answer');
    expect(calls).toEqual([onlyGetOf(jobId)]);
  });

  it('GET 收到一半、還沒 end 就取消：立刻拒絕並中止傳輸，只 GET 不 DELETE，之後仍可取回同一個 job', async () => {
    const jobId = await abandon();
    const before = registered();

    // 只給 head 與半份 data 就停住；傳輸本身不理會 signal，收尾得靠取回端自己。
    let stalled: () => void = () => undefined;
    const waiting = new Promise<void>(resolve => { stalled = resolve; });
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) {
          controller.enqueue(new TextEncoder().encode('{"t":"head","status":200,"type":"text/plain"}\n{"t":"data","text":"半"}\n'));
          return undefined;
        }
        stalled(); // 第一塊已被讀走，接下來沒有資料。
        return new Promise<void>(() => undefined);
      },
    });
    const net = vi.fn(async (_input: string, _init?: RequestInit) => new Response(body));

    // abandon 用完真計時器才換假的：下面數到的只有取回端自己的計時器。
    vi.useFakeTimers();
    let outcome: unknown = 'pending';
    try {
      const cancel = new AbortController();
      void recoverWith(cancel.signal, net as unknown as typeof fetch)
        .then(value => { outcome = value; }, error => { outcome = error; });
      await waiting;
      const sent = net.mock.calls[0][1]!.signal!;
      expect(outcome).toBe('pending');
      expect(sent.aborted).toBe(false);
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      cancel.abort();
      await vi.advanceTimersByTimeAsync(0); // 不推進時間，35 秒靜默逾時不會幫忙收尾。

      expect(outcome).toMatchObject(BLOCKED);
      expect(sent.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(net.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url]))
        .toEqual([['GET', onlyGetOf(jobId).url]]);
      expect(registered()).toBe(before);
    } finally {
      // 斷言失敗時取件可能還掛著：用假時間讓它逾時收掉，再還原計時器。
      if (outcome === 'pending') await vi.advanceTimersByTimeAsync(35_000);
      vi.useRealTimers();
    }

    calls = [];
    const { response } = await recoverWith(new AbortController().signal, network);
    expect(await response.text()).toBe('answer');
    expect(calls).toEqual([onlyGetOf(jobId)]);
    expect(upstreamCalls).toBe(1);
    expect(registered()).toBe(before);
  });
});

describe('容量：Worker 收得下的回覆要完整取得回', () => {
  /** Worker 的 MAX_RESPONSE_CHARS：回覆原文在這以內都合法。 */
  const WORKER_MAX_CHARS = 20_000_000;
  /** Worker 串流每個 data 格的字元數。 */
  const FRAME_CHARS = 64_000;
  const START = '<開頭>';
  const FINISH = '<結尾>';

  /** 照實際協定的假 Worker：讀一格才產一格，不預先組整條 NDJSON。回覆是 START + unit 重複 + FINISH。 */
  function streamingWorker(length: number, unit: string) {
    const encoder = new TextEncoder();
    const block = unit.repeat(FRAME_CHARS);
    const served = { bytes: 0 };
    function* frames() {
      yield { t: 'head', status: 200, type: 'application/json' };
      yield { t: 'data', text: START };
      for (let left = length - START.length - FINISH.length; left > 0; left -= FRAME_CHARS) {
        yield { t: 'data', text: left < FRAME_CHARS ? block.slice(0, left) : block };
      }
      yield { t: 'data', text: FINISH };
      yield { t: 'end' };
    }
    const net = vi.fn(async (input: string, init: RequestInit = {}) => {
      calls.push({ method: init.method ?? 'GET', url: String(input), headers: Object.fromEntries(new Headers(init.headers)), body: init.body });
      const source = frames();
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          const next = source.next();
          if (next.done) return controller.close();
          const line = encoder.encode(`${JSON.stringify(next.value)}\n`);
          served.bytes += line.byteLength;
          controller.enqueue(line);
        },
      }));
    });
    return { net: net as unknown as typeof fetch, served };
  }

  it.each([
    // 只超過舊的字元上限：串流約 2,400 萬位元組。
    ['超過 800 萬字元的普通回覆', 8_000_001, '記', 0],
    // 只超過舊的位元組上限：U+0001 跳脫成 6 個位元組，字元數仍少於 800 萬。
    ['跳脫後超過 3,200 萬位元組的回覆', 6_000_000, '\u0001', 32_000_000],
  ])('%s：完整取回、只 GET 原 job、不自動清除', async (_label, length, unit, minBytes) => {
    expect(length).toBeLessThanOrEqual(WORKER_MAX_CHARS);
    const jobId = await abandon(OPERATION, false);
    const before = registered();
    const { net, served } = streamingWorker(length, unit);

    const { response, ack } = await recover(OPERATION, TARGET, net);
    const text = await response.text();
    await tick();

    // 只比長度與少量內容，失敗時不把整份回覆印出來。
    expect(response.status).toBe(200);
    expect(text.length).toBe(length);
    expect(text.slice(0, START.length + 3)).toBe(START + unit.repeat(3));
    expect(text.slice(-FINISH.length - 3)).toBe(unit.repeat(3) + FINISH);
    expect(served.bytes).toBeGreaterThan(minBytes);
    expect(ack).toBeTypeOf('function');
    expect(calls).toEqual([onlyGetOf(jobId)]);
    expect(registered()).toBe(before);
    expect(upstreamCalls).toBe(0);
  }, 30_000);
});

describe('持久化後 ack', () => {
  it('只清這個操作與它的 job；重複呼叫沒有第二次作用', async () => {
    const jobId = await abandon();
    await abandon(OTHER);
    const [, otherRow] = JSON.parse(registered()!) as unknown[];
    const { response, ack } = await recover();
    await response.text();
    expect(methods()).toEqual(['GET']);
    expect(ack).toBeTypeOf('function');

    calls = [];
    ack!();
    ack!();
    await tick();
    expect(calls.map(call => [call.method, call.url])).toEqual([['DELETE', `${TARGET.base}/llm-job/${jobId}`]]);
    expect(JSON.parse(registered()!)).toEqual([otherRow]);
  });

  /** 不屬於這次取件的原始列；expired=true 代表已超過保存期限。 */
  const unrelated = (n: number, expired = false) => ({
    fp: `unrelated-${n}`, id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    at: Date.now() - (expired ? LLM_RELAY_RETENTION_MS + 60_000 : 0),
    ctx: 'other-ctx', op: { ...OTHER },
  });

  /** GET 成功拿到 ack。 */
  async function fetched() {
    const jobId = await abandon();
    const { response, ack } = await recover();
    await response.text();
    expect(ack).toBeTypeOf('function');
    const [row] = JSON.parse(registered()!) as Record<string, unknown>[];
    calls = [];
    return { jobId, row, ack: ack! };
  }

  it.each([
    ['過期列', () => [unrelated(1, true)], () => [unrelated(2, true)]],
    ['超過 40 筆', () => Array.from({ length: 45 }, (_, n) => unrelated(n + 1)), () => [unrelated(46)]],
  ])('GET 後登記多了%s：ack 只清同一筆，其他原始列的值與順序不變', async (_label, before, after) => {
    const { jobId, row, ack } = await fetched();
    const head = before();
    const tail = after();
    localStorage.setItem(EXCHANGE_KEY, JSON.stringify([...head, row, ...tail]));

    ack();
    await tick();
    expect(JSON.parse(registered()!)).toEqual([...head, ...tail]);
    expect(calls.map(call => [call.method, call.url])).toEqual([['DELETE', `${TARGET.base}/llm-job/${jobId}`]]);
  });

  it.each([
    ['操作', { op: { ...OPERATION, id: OTHER.id } }],
    ['範圍', { op: { ...OPERATION, diaryId: OTHER.diaryId } }],
    ['Worker／使用者', { ctx: 'other-ctx' }],
    ['job', { id: '00000000-0000-4000-8000-000000000999' }],
  ])('舊 ack 延遲執行時%s已換：原始登記一字不動、不 DELETE', async (_label, change) => {
    const { row, ack } = await fetched();
    localStorage.setItem(EXCHANGE_KEY, JSON.stringify([unrelated(1, true), { ...row, ...change }]));
    const before = registered();

    ack();
    await tick();
    expect(registered()).toBe(before);
    expect(calls).toEqual([]);
  });
});

describe('登記指紋相符，目標本身不合格仍不取件', () => {
  const JOB_ID = '00000000-0000-4000-8000-000000000090';

  /** 與現有 transport 相同的 ctx 算法：SHA-256(base + "\n" + 使用者 ID)。 */
  const contextOf = async (base: string, userId: string) => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${base}\n${userId}`));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  };

  /** 本機合成一筆與 target 完全相符的登記。 */
  async function register(target: LlmRelayTarget): Promise<string> {
    localStorage.setItem(EXCHANGE_KEY, JSON.stringify([{
      fp: 'synthetic', id: JOB_ID, at: Date.now(), source: 'journal.exchange-reply',
      ctx: await contextOf(target.base, target.headers['X-User-Id'] ?? ''), op: { ...OPERATION },
    }]));
    return registered()!;
  }

  /** 假傳輸：一律回完整結果，所以只要有放行就看得出來。 */
  const answering = () => vi.fn(async (_input: string, _init?: RequestInit) =>
    new Response('{"t":"head","status":200,"type":"text/plain"}\n{"t":"data","text":"answer"}\n{"t":"end"}\n'));

  it('合成指紋的算法與現有 transport 寫下的 ctx 一致', async () => {
    await abandon();
    const [row] = JSON.parse(registered()!) as { ctx: string }[];
    expect(row.ctx).toBe(await contextOf(TARGET.base, TARGET.headers['X-User-Id']));
  });

  it.each<[string, Record<string, string>]>([
    ['缺少', { 'X-Client-Token': 't' }],
    ['是空字串', { 'X-Client-Token': 't', 'X-User-Id': '' }],
    ['只有空白', { 'X-Client-Token': 't', 'X-User-Id': ' \t ' }],
  ])('X-User-Id %s：有相符登記也不呼叫 transport，登記保留', async (_label, headers) => {
    const target: LlmRelayTarget = { base: TARGET.base, headers };
    const before = await register(target);
    const net = answering();
    await expect(recover(OPERATION, target, net as unknown as typeof fetch)).rejects.toMatchObject(BLOCKED);
    expect(net).not.toHaveBeenCalled();
    expect(registered()).toBe(before);
  });

  it.each([
    ['帶 query', 'https://worker.example.com?k=v'],
    ['只有問號', 'https://worker.example.com?'],
    ['帶 fragment', 'https://worker.example.com#part'],
    ['只有井號', 'https://worker.example.com#'],
    ['帶使用者名稱', 'https://fake-user@worker.example.com'],
    ['帶使用者名稱與密碼', 'https://fake-user:fake-pass@worker.example.com'],
  ])('base %s：有相符登記也不呼叫 transport，登記保留', async (_label, base) => {
    const target: LlmRelayTarget = { ...TARGET, base };
    const before = await register(target);
    const net = answering();
    await expect(recover(OPERATION, target, net as unknown as typeof fetch)).rejects.toMatchObject(BLOCKED);
    expect(net).not.toHaveBeenCalled();
    expect(registered()).toBe(before);
  });

  it('合法的 HTTPS 路徑前綴：精確 GET 原 job，不跟轉址', async () => {
    const target: LlmRelayTarget = { ...TARGET, base: 'https://worker.example.com/prefix/amsg' };
    const before = await register(target);
    const net = answering();
    const { response } = await recover(OPERATION, target, net as unknown as typeof fetch);
    expect(await response.text()).toBe('answer');
    expect(net).toHaveBeenCalledTimes(1);
    const [url, init] = net.mock.calls[0];
    expect(url).toBe(`https://worker.example.com/prefix/amsg/llm-job/${JOB_ID}?from=0`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(init?.redirect).toBe('error');
    expect(init?.headers).toEqual(TARGET.headers);
    expect(registered()).toBe(before);
  });
});
