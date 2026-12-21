// 交換日記回信的「操作身分」：重開後 prompt 會重組（記憶、時間、設定都可能變），模型網址也可能改，
// 只靠網址＋內容的指紋認不出是同一次回信，會再呼叫一次模型。
//
// 契約：App 產生並保存 operation UUID，連同範圍掛在 init 的私有欄位上：
//   __sullyRelayOperation: { id, spaceId, charId, diaryId }
// 同一 UUID＋同一範圍＋同一 Worker／使用者：只取原 job，不管請求內容。
// 同一 UUID 但任一項不同：不取件、不另送。這些值只留在本機。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmRelay, forwardLlmRelay, matchLlmRelayJob, type LlmRelayStorage } from '../worker/amsg/src/llmRelay';
import { LLM_RELAY_PENDING_KEY } from './llmRelayProtocol';

const URL_ = 'https://api.example.com/v1/chat/completions';
const OTHER_URL = 'https://api.other-model.example.com/v1/chat/completions';

const OPERATION = {
  id: '6f1c2a9e-3b47-4d0a-9c55-0e8f7a1b2c3d',
  spaceId: 'u_space_alpha',
  charId: 'char_nuomi_01',
  diaryId: 'diary_20261220_01',
};
type Operation = typeof OPERATION;

interface Where { base: string; userId: string }
const HOME: Where = { base: 'https://worker.example.com', userId: 'relay-user-a' };

const bodyOf = (text: string) => JSON.stringify({ model: 'm', messages: [{ role: 'user', content: text }] });
const BODY = bodyOf('今天的日記');
const CHANGED_BODY = bodyOf('重開後重新組出的 prompt');

const reply = (operation: Operation = OPERATION, body = BODY) => ({
  method: 'POST',
  headers: { Authorization: 'Bearer sk-fake' },
  body,
  __sullyRelaySource: 'journal.exchange-reply',
  __sullyRelayOperation: { ...operation },
}) as RequestInit;

let upstreamCalls = 0;
/** 送往 Worker 與模型接口的所有東西（網址、header、body）。 */
let wire: string[] = [];
let log: { method: string; id: string }[] = [];
let direct: ReturnType<typeof vi.fn>;
const objects = new Map<string, LlmRelay>();
const record = (url: string, req: RequestInit) => {
  wire.push(JSON.stringify([url, [...new Headers(req.headers)], typeof req.body === 'string' ? req.body : null]));
};

/** 假上游的回覆，預設成功；個別測試可換成拒絕。 */
const answer = (n: number) => new Response(`answer-${n}`);
let upstreamReply = answer;

/** 假 Durable Object；上游一被呼叫就回完整內容。 */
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
        relay = new LlmRelay(storage, (async (url: string, req: RequestInit) => {
          record(url, req);
          return upstreamReply(++upstreamCalls);
        }) as unknown as typeof fetch);
        objects.set(name as string, relay);
      }
      return relay.fetch(request);
    },
  }),
};

/** 任何 /llm-job/ 網址都當成 Worker；其餘是直連模型。 */
const network = (async (input: string, req: RequestInit = {}) => {
  const url = String(input);
  const id = matchLlmRelayJob(new URL(url).pathname);
  if (!id) { log.push({ method: 'DIRECT', id: '' }); return direct(url, req); }
  const method = req.method ?? 'GET';
  log.push({ method, id });
  record(url, req);
  return forwardLlmRelay(new Request(url, { method, body: req.body as string | undefined }), namespace, id);
}) as unknown as typeof fetch;

const tick = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));

/** 每次換一份新模組，相當於 App 重開。where 給 null 表示這次拿不到後台。 */
async function boot(where: Where | null = HOME, net: typeof fetch = network) {
  vi.resetModules();
  const mod = await import('./llmRelay');
  return mod.createLlmRelayTransport(net, {
    resolveTarget: async () => where && { base: where.base, headers: { 'X-Client-Token': 't', 'X-User-Id': where.userId } },
  });
}

/** 交件、Worker 做完，但頁面沒拿到回覆就沒了。回傳原 job 編號。 */
async function abandon(): Promise<string> {
  const dying = ((input: string, req?: RequestInit) => {
    const sent = network(input, req);
    if (req?.method === 'POST') return sent;
    void sent.catch(() => undefined);
    return new Promise<Response>(() => undefined);
  }) as unknown as typeof fetch;
  void (await boot(HOME, dying))(URL_, reply()).catch(() => undefined);
  await tick();
  const id = log.find(entry => entry.method === 'POST')!.id;
  expect(upstreamCalls).toBe(1);
  log = [];
  return id;
}

/** 回原 Worker／使用者重開：只能 GET 原 job，模型沒有多呼叫。 */
async function expectOriginal(id: string, url = URL_, body = BODY) {
  log = [];
  const response = await (await boot())(url, reply(OPERATION, body));
  expect(await response.text()).toBe('answer-1');
  expect(log.filter(entry => entry.method !== 'DELETE')).toEqual([{ method: 'GET', id }]);
  expect(direct).not.toHaveBeenCalled();
}

/** 擋下：不取件、不另送、不直連。 */
async function expectBlocked(send: typeof fetch, url: string, init: RequestInit, calls = 1) {
  const outcome = await send(url, init).then(r => r.text()).then(text => ({ text }), (error: unknown) => ({ error }));
  expect.soft(outcome).toMatchObject({ error: { name: 'LlmRelayError', __sullyNoResend: true } });
  expect.soft(log).toEqual([]);
  expect.soft(direct).not.toHaveBeenCalled();
  expect.soft(upstreamCalls).toBe(calls);
}

beforeEach(() => {
  localStorage.clear();
  objects.clear();
  upstreamCalls = 0;
  upstreamReply = answer;
  wire = [];
  log = [];
  direct = vi.fn(async () => new Response('direct'));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

describe('同一個交換日記操作', () => {
  it.each([
    ['prompt 變了', URL_, CHANGED_BODY],
    ['模型網址變了', OTHER_URL, BODY],
  ])('重開後%s：只 GET 原 job，上游一次', async (_label, url, body) => {
    const id = await abandon();
    await expectOriginal(id, url, body);
    expect(upstreamCalls).toBe(1);
  });

  it('拿不到後台、prompt 也變了：不直連，恢復後仍取原 job', async () => {
    const id = await abandon();
    await expectBlocked(await boot(null), URL_, reply(OPERATION, CHANGED_BODY));
    await expectOriginal(id, URL_, CHANGED_BODY);
  });

  it('operation UUID 與範圍不出本機：Worker 與模型接口都看不到', async () => {
    const id = await abandon();
    await expectOriginal(id);
    const sent = wire.join('\n');
    for (const value of Object.values(OPERATION)) expect(sent).not.toContain(value);
    expect(sent).not.toContain('__sully');
  });
});

describe('同一 UUID 但範圍或後台不同', () => {
  const changes: [string, Partial<Operation>, Partial<Where>][] = [
    ['使用者空間', { spaceId: 'u_space_beta' }, {}],
    ['角色', { charId: 'char_other_02' }, {}],
    ['日記', { diaryId: 'diary_20261219_01' }, {}],
    ['Worker', {}, { base: 'https://other-worker.example.com' }],
    ['後台使用者', {}, { userId: 'relay-user-b' }],
  ];
  const cases = changes.flatMap(([label, operation, where]) => [
    [label, '內容相同', operation, where, BODY] as const,
    [label, '內容不同', operation, where, CHANGED_BODY] as const,
  ]);

  it.each(cases)('換了%s、%s：不取件也不另送，原操作之後仍取得回', async (_label, _content, operation, where, body) => {
    const id = await abandon();
    await expectBlocked(await boot({ ...HOME, ...where }), URL_, reply({ ...OPERATION, ...operation }, body));
    await expectOriginal(id);
  });
});

// 確認契約：init.__sullyRelayOnDelivered(ack) 只留在本機。回覆完整收完時交給 App 一個 ack；
// App 確定日記已存好才呼叫。呼叫之前，Worker 結果與本機登記都要留著。
type Ack = () => void | Promise<void>;
const EXCHANGE_KEY = 'sullyos_notice_journal_exchange_reply_progress_v1';
const registeredOperations = (): string[] =>
  (JSON.parse(localStorage.getItem(EXCHANGE_KEY) || '[]') as { op?: Operation }[]).map(row => row.op?.id ?? '');

/** 送出並把回覆整個讀完。acks 是這次收到的確認函式。 */
async function deliver(operation: Operation = OPERATION, body = BODY) {
  const acks: Ack[] = [];
  const init = { ...reply(operation, body), __sullyRelayOnDelivered: (ack: Ack) => { acks.push(ack); } } as RequestInit;
  const text = await (await (await boot())(URL_, init)).text();
  await tick();
  return { text, acks };
}

describe('App 確認保存成功之前', () => {
  it('回覆已讀完、未確認：結果與登記都留著；重開後同操作只 GET，上游一次', async () => {
    const first = await deliver();
    expect(first.text).toBe('answer-1');
    const id = log.find(entry => entry.method === 'POST')!.id;
    expect.soft(first.acks).toHaveLength(1);
    expect.soft(log.filter(entry => entry.method === 'DELETE')).toEqual([]);
    expect.soft(registeredOperations()).toEqual([OPERATION.id]);

    log = [];
    const again = await deliver(OPERATION, CHANGED_BODY);
    expect(again.text).toBe('answer-1');
    expect(log).toEqual([{ method: 'GET', id }]);
    expect(upstreamCalls).toBe(1);
    expect(again.acks).toHaveLength(1);
    expect(registeredOperations()).toEqual([OPERATION.id]);
    expect(direct).not.toHaveBeenCalled();
  });

  it('確認後只清同一操作：另一操作與舊鍵原封不動', async () => {
    const legacy = JSON.stringify([{ fp: 'legacy-fingerprint', id: '0d7b5a11-2c64-4e8f-b1a9-3f6c8d2e4b70', at: Date.now() }]);
    localStorage.setItem(LLM_RELAY_PENDING_KEY, legacy);
    const other = { ...OPERATION, id: 'b2d94c10-7e6a-4f3b-8a21-5d0c9e4f6a78', diaryId: 'diary_20261221_01' };
    const otherBody = bodyOf('另一篇日記');

    const target = await deliver();
    const targetId = log.find(entry => entry.method === 'POST')!.id;
    log = [];
    await deliver(other, otherBody);
    const otherId = log.find(entry => entry.method === 'POST')!.id;
    expect(registeredOperations()).toEqual([OPERATION.id, other.id]);
    expect(target.acks).toHaveLength(1);

    log = [];
    await target.acks[0]();
    await tick();
    expect(log).toEqual([{ method: 'DELETE', id: targetId }]);
    expect(registeredOperations()).toEqual([other.id]);
    expect(localStorage.getItem(LLM_RELAY_PENDING_KEY)).toBe(legacy);

    log = [];
    const kept = await deliver(other, otherBody);
    expect(kept.text).toBe('answer-2');
    expect(log).toEqual([{ method: 'GET', id: otherId }]);
    expect(upstreamCalls).toBe(2);
  });
});

// 明確「取回」：init.__sullyRelayRecoverOnly === true，只搭有效的交換日記操作身分，只留在本機。
// 只能取原 job；取不到就報不可重發的錯，不 POST、不直連。沒掛旗標的新送沿用上面各路徑。
const recover = (operation: Operation = OPERATION, body = BODY) =>
  ({ ...reply(operation, body), __sullyRelayRecoverOnly: true }) as RequestInit;

describe('只取回（__sullyRelayRecoverOnly）', () => {
  it('原 job 正常：只 GET，上游一次，旗標不出本機', async () => {
    const id = await abandon();
    const response = await (await boot())(URL_, recover(OPERATION, CHANGED_BODY));
    expect(await response.text()).toBe('answer-1');
    expect(log.filter(entry => entry.method !== 'DELETE')).toEqual([{ method: 'GET', id }]);
    expect(upstreamCalls).toBe(1);
    expect(direct).not.toHaveBeenCalled();
    expect(wire.join('\n')).not.toContain('__sully');
  });

  it.each([
    ['後台可用', HOME, URL_],
    ['拿不到後台', null, URL_],
    ['網址不能代發', HOME, 'http://localhost:11434/v1/chat/completions'],
  ])('沒有任何登記、%s：不 POST、不直連、不叫上游', async (_label, where, url) => {
    await expectBlocked(await boot(where), url, recover(), 0);
  });

  it('只有別的操作的登記：不領走、不另送', async () => {
    await abandon();
    const next = { ...OPERATION, id: 'b2d94c10-7e6a-4f3b-8a21-5d0c9e4f6a78', diaryId: 'diary_20261221_01' };
    await expectBlocked(await boot(), URL_, recover(next));
  });

  it('有登記但拿不到後台：擋下，恢復後仍取原 job', async () => {
    const id = await abandon();
    await expectBlocked(await boot(null), URL_, recover());
    await expectOriginal(id);
  });

  it('Worker 回 404：只 GET 一次；登記清掉後再取回也不 POST', async () => {
    const id = await abandon();
    objects.clear();
    const error = { name: 'LlmRelayError', __sullyNoResend: true };
    await expect((await boot())(URL_, recover())).rejects.toMatchObject(error);
    expect(log).toEqual([{ method: 'GET', id }]);
    expect(direct).not.toHaveBeenCalled();
    expect(upstreamCalls).toBe(1);

    log = [];
    await expectBlocked(await boot(), URL_, recover());
  });

  it('原 job 的結果是上游拒絕地區：不直連、不另送', async () => {
    upstreamReply = () => new Response('{"error":{"code":"unsupported_country_region_territory"}}', { status: 403 });
    const id = await abandon();
    await expect((await boot())(URL_, recover())).rejects.toMatchObject({ name: 'LlmRelayError', __sullyNoResend: true });
    expect(log.filter(entry => entry.method !== 'DELETE')).toEqual([{ method: 'GET', id }]);
    expect(direct).not.toHaveBeenCalled();
    expect(upstreamCalls).toBe(1);
  });

  it.each([
    ['沒有來源值', { __sullyRelaySource: undefined }],
    ['操作身分無效', { __sullyRelayOperation: { ...OPERATION, diaryId: '' } }],
  ])('%s：旗標不生效，照常新送', async (_label, override) => {
    const response = await (await boot())(URL_, { ...recover(), ...override } as RequestInit);
    expect(await response.text()).toBe('answer-1');
    expect(log.filter(entry => entry.method === 'POST')).toHaveLength(1);
    expect(direct).not.toHaveBeenCalled();
  });
});

describe('不同的操作', () => {
  it('UUID 不同、prompt 恰好相同：另開新 job，不領走前一篇的結果', async () => {
    const id = await abandon();
    const next = { ...OPERATION, id: 'b2d94c10-7e6a-4f3b-8a21-5d0c9e4f6a78', diaryId: 'diary_20261221_01' };
    const response = await (await boot())(URL_, reply(next));
    expect(await response.text()).toBe('answer-2');
    expect(log.filter(entry => entry.method === 'POST')).toHaveLength(1);
    expect(log.map(entry => entry.id)).not.toContain(id);
    await expectOriginal(id);
    expect(upstreamCalls).toBe(2);
  });
});
