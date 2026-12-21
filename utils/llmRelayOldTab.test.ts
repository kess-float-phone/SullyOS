// 新舊版分頁同時開著：舊版（29dd0bf）只認 fp/id/at，不看 source，也不知道新欄位。
// 只要交換日記回信的登記放在舊 key 裡，舊分頁就讀得到、取走、清掉，或被它的 40 筆上限擠掉。
//
// 下面的 oldTab 是照 29dd0bf 的登記行為手寫的模擬，不是載入舊版原始碼。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmRelay, forwardLlmRelay, matchLlmRelayJob, type LlmRelayStorage } from '../worker/amsg/src/llmRelay';
import { LLM_RELAY_RETENTION_MS } from './llmRelayProtocol';
import { collectStartupTraceReports, TASK_TRACE_KINDS } from './taskTraceReport';
import { isTaskTraceKey } from './taskTrace';
import { createSpaceStorage, isSharedSpaceKey } from './userSpaces';
import { privateLocalExcluded } from './userSpaceBackup';
import { canMigrateLocalKey } from './independentUserRemap';

// 兩個鍵名都寫死：舊版的鍵已經在使用者裝置上，不能跟著常數改。
const OLD_KEY = 'amsg2_llm_relay_pending_v1';
const NEW_KEY = 'sullyos_notice_journal_exchange_reply_progress_v1';

const SOURCE = 'journal.exchange-reply';
const URL_ = 'https://api.example.com/v1/chat/completions';
const BASE = 'https://worker.example.com';
const BODY = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: '嗨' }] });

const legacy = () => ({ method: 'POST', headers: { Authorization: 'Bearer sk' }, body: BODY }) as RequestInit;
const marked = () => ({ ...legacy(), __sullyRelaySource: SOURCE }) as RequestInit;

interface Row { fp: string; id: string; at: number; source?: string; ctx?: string }
const rowsAt = (key: string) => JSON.parse(localStorage.getItem(key) || '[]') as Row[];
const tick = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
const fingerprint = async () => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${URL_}\n${BODY}`)))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');

/** 29dd0bf 的登記讀寫：一個 key、不分來源、整份裁到 40 筆、空了就刪 key。 */
const oldTab = {
  read: (): Row[] => (JSON.parse(localStorage.getItem(OLD_KEY) || '[]') as Row[])
    .filter(r => typeof r?.fp === 'string' && typeof r.id === 'string' && Date.now() - r.at < LLM_RELAY_RETENTION_MS),
  write(rows: Row[]) {
    if (rows.length) localStorage.setItem(OLD_KEY, JSON.stringify(rows.slice(-40)));
    else localStorage.removeItem(OLD_KEY);
  },
  claim: (fp: string) => oldTab.read().find(row => row.fp === fp),
  add: (row: Row) => oldTab.write([...oldTab.read(), row]),
  forget: (id: string) => oldTab.write(oldTab.read().filter(row => row.id !== id)),
};
const oldRow = (fp: string, extra: Partial<Row> = {}): Row => ({ fp, id: crypto.randomUUID(), at: Date.now(), ...extra });

let upstreamCalls = 0;
let log: { method: string; id: string }[] = [];
let direct: ReturnType<typeof vi.fn>;
const objects = new Map<string, LlmRelay>();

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
        relay = new LlmRelay(storage, (async () => new Response(`answer-${++upstreamCalls}`)) as unknown as typeof fetch);
        objects.set(name as string, relay);
      }
      return relay.fetch(request);
    },
  }),
};

const network = (async (input: string, req: RequestInit = {}) => {
  const url = String(input);
  if (!url.startsWith(BASE)) { log.push({ method: 'DIRECT', id: '' }); return direct(url, req); }
  const id = matchLlmRelayJob(new URL(url).pathname)!;
  const method = req.method ?? 'GET';
  log.push({ method, id });
  return forwardLlmRelay(new Request(url, { method, body: req.body as string | undefined }), namespace, id);
}) as unknown as typeof fetch;

/** 每次換一份新模組，相當於新版 App 重開。 */
async function boot(net: typeof fetch = network, online = true) {
  vi.resetModules();
  const mod = await import('./llmRelay');
  return mod.createLlmRelayTransport(net, { resolveTarget: async () => online ? { base: BASE, headers: { 'X-Client-Token': 't' } } : null });
}

/** 新版交件成功後頁面就沒了。回傳 Worker 上那個 job 的編號。 */
async function abandonMarked(): Promise<string> {
  const dying = ((input: string, req?: RequestInit) =>
    req?.method === 'POST' ? network(input, req) : new Promise<Response>(() => undefined)) as unknown as typeof fetch;
  void (await boot(dying))(URL_, marked()).catch(() => undefined);
  await tick();
  const id = log.find(entry => entry.method === 'POST')!.id;
  log = [];
  return id;
}

/** 新版重開後取回：只能 GET 原來那個 job，模型沒有多呼叫。 */
async function expectRecovered(id: string) {
  log = [];
  const response = await (await boot())(URL_, marked());
  expect(await response.text()).toBe('answer-1');
  expect(log.filter(entry => entry.method !== 'DELETE')).toEqual([{ method: 'GET', id }]);
  expect(upstreamCalls).toBe(1);
}

/** 記下對某個 key 的所有寫入與刪除。 */
function watchWrites(key: string) {
  const writes: string[] = [];
  const set = localStorage.setItem.bind(localStorage);
  const remove = localStorage.removeItem.bind(localStorage);
  const setSpy = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => { if (k === key) writes.push('set'); set(k, v); });
  const removeSpy = vi.spyOn(localStorage, 'removeItem').mockImplementation(k => { if (k === key) writes.push('remove'); remove(k); });
  return { writes, restore: () => { setSpy.mockRestore(); removeSpy.mockRestore(); } };
}

beforeEach(() => {
  localStorage.clear();
  objects.clear();
  upstreamCalls = 0;
  log = [];
  direct = vi.fn(async () => new Response('direct'));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('新版交換日記登記與舊分頁隔開', () => {
  it('登記只出現在新 key；舊分頁用相同 fp 認領不到', async () => {
    const id = await abandonMarked();
    const fp = await fingerprint();
    expect.soft(localStorage.getItem(OLD_KEY)).toBeNull();
    expect.soft(oldTab.claim(fp)).toBeUndefined();
    expect.soft(rowsAt(NEW_KEY)).toEqual([expect.objectContaining({ fp, id, at: expect.any(Number) })]);
  });

  it('舊分頁照自己的流程清掉同 fp 的登記後，新版仍取得回原本的回信', async () => {
    const id = await abandonMarked();
    // 舊分頁發同一份請求：認領得到就沿用那個編號，收完刪掉登記與 Worker 上的工作。
    const stolen = oldTab.claim(await fingerprint());
    if (stolen) {
      await (await network(`${BASE}/llm-job/${stolen.id}?from=0`)).text();
      oldTab.forget(stolen.id);
      await network(`${BASE}/llm-job/${stolen.id}`, { method: 'DELETE' });
    }
    expect.soft(stolen).toBeUndefined();
    expect.soft(log).toEqual([]);
    await expectRecovered(id);
  });

  it('舊分頁寫滿超過 40 筆再清空，新版登記不受影響', async () => {
    const id = await abandonMarked();
    for (let i = 0; i < 41; i++) oldTab.add(oldRow(`old-${i}`));
    expect(rowsAt(OLD_KEY)).toHaveLength(40);
    expect.soft(rowsAt(NEW_KEY).map(row => row.id)).toEqual([id]);
    for (const row of oldTab.read()) oldTab.forget(row.id);
    expect(localStorage.getItem(OLD_KEY)).toBeNull();
    expect.soft(rowsAt(NEW_KEY).map(row => row.id)).toEqual([id]);
    await expectRecovered(id);
  });

  it('新版送出到收完，全程不寫也不刪舊 key', async () => {
    oldTab.write([oldRow('unrelated'), oldRow('expired', { at: Date.now() - LLM_RELAY_RETENTION_MS - 1 })]);
    const before = localStorage.getItem(OLD_KEY);
    const watch = watchWrites(OLD_KEY);
    await (await (await boot())(URL_, marked())).text();
    await tick();
    watch.restore();
    expect.soft(watch.writes).toEqual([]);
    expect.soft(localStorage.getItem(OLD_KEY)).toBe(before);
    expect(upstreamCalls).toBe(1);
  });
});

describe('舊 key 裡相符的登記：只讀、擋下、不另送', () => {
  const cases: [string, Partial<Row>, boolean][] = [
    ['舊版格式、連得到後台', {}, true],
    ['舊版格式、拿不到後台', {}, false],
    // 未發布的共用 key 版本寫過帶 source 的登記；一樣只擋，不認領。
    ['帶 source 欄位、連得到後台', { source: SOURCE }, true],
    ['帶 source 欄位、拿不到後台', { source: SOURCE }, false],
  ];
  it.each(cases)('%s', async (_label, extra, online) => {
    oldTab.write([oldRow(await fingerprint(), extra)]);
    const before = localStorage.getItem(OLD_KEY);
    const send = await boot(network, online);
    const watch = watchWrites(OLD_KEY);
    await expect(send(URL_, marked()).then(r => r.text())).rejects.toMatchObject({ name: 'LlmRelayError', __sullyNoResend: true });
    watch.restore();
    expect.soft(watch.writes).toEqual([]);
    expect.soft(localStorage.getItem(OLD_KEY)).toBe(before);
    expect.soft(localStorage.getItem(NEW_KEY)).toBeNull();
    expect.soft(log).toEqual([]);
    expect.soft(upstreamCalls).toBe(0);
  });
});

// 這一組只驗鍵名本身的規則，改生產程式之前就該是綠的。
describe('新 key 是裝置狀態，沿用現有排除規則', () => {
  it('各用戶空間共用、不進備份、不隨遷入獨立用戶', () => {
    expect(isTaskTraceKey(NEW_KEY)).toBe(true);
    expect(isSharedSpaceKey(NEW_KEY)).toBe(true);
    expect(privateLocalExcluded(NEW_KEY)).toBe(true);
    expect(canMigrateLocalKey(NEW_KEY)).toBe(false);
    createSpaceStorage(localStorage, 'u_other').setItem(NEW_KEY, '[]');
    expect(localStorage.getItem(NEW_KEY)).toBe('[]');
  });

  it('不是啟動時讀完即刪的中斷留痕', () => {
    localStorage.setItem(NEW_KEY, '[]');
    expect(TASK_TRACE_KINDS.map(kind => kind.key)).not.toContain(NEW_KEY);
    collectStartupTraceReports();
    expect(localStorage.getItem(NEW_KEY)).toBe('[]');
  });
});
