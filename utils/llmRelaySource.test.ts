// 後台代收的防重送改成「宿主顯式 opt-in」：只有宿主程式在 init 上掛了固定來源值的請求走新保護。
// 沒掛、掛了不認得的值的請求（含原生記憶、私聊）完整沿用 29dd0bf 的 POST/GET/fallback 與舊登記。
//
// 介面：init.__sullyRelaySource。不進 body／header，不從 __sullyMeta 或環境標籤推斷。
// 登記邊界：同一份 payload，舊登記與有來源的登記互不認領、刪除、重打。
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmRelay, forwardLlmRelay, matchLlmRelayJob, type LlmRelayStorage } from '../worker/amsg/src/llmRelay';
import { LLM_RELAY_PENDING_KEY } from './llmRelayProtocol';

const SOURCE = 'journal.exchange-reply';
const URL_ = 'https://api.example.com/v1/chat/completions';
const BASE = 'https://worker.example.com';
const BODY = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: '嗨' }] });

const legacy = (extra: Record<string, unknown> = {}) =>
  ({ method: 'POST', headers: { Authorization: 'Bearer sk' }, body: BODY, ...extra }) as RequestInit;
const marked = (extra: Record<string, unknown> = {}) => legacy({ __sullyRelaySource: SOURCE, ...extra });

interface Row { fp: string; id: string; at: number }
const rows = () => JSON.parse(localStorage.getItem(LLM_RELAY_PENDING_KEY) || '[]') as Row[];
const tick = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));

let upstreamCalls = 0;
let log: { method: string; id: string }[] = [];
let posted: string[] = [];
let direct: ReturnType<typeof vi.fn>;
const objects = new Map<string, { data: Map<string, unknown>; relay: LlmRelay }>();

/** 假 Durable Object；上游一被呼叫就回完整內容。 */
const namespace = {
  idFromName: (name: string) => name,
  get: (name: unknown) => ({
    fetch: (request: Request) => {
      let entry = objects.get(name as string);
      if (!entry) {
        const data = new Map<string, unknown>();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const created = { data } as { data: Map<string, unknown>; relay: LlmRelay };
        const storage: LlmRelayStorage = {
          get: async key => structuredClone(data.get(key)) as never,
          put: async (key, value) => { data.set(key, structuredClone(value)); },
          deleteAll: async () => { data.clear(); },
          deleteAlarm: async () => { clearTimeout(timer); },
          setAlarm: async at => { clearTimeout(timer); timer = setTimeout(() => void created.relay.alarm(), Math.max(0, at - Date.now())); },
        };
        created.relay = new LlmRelay(storage, (async () => new Response(`answer-${++upstreamCalls}`)) as unknown as typeof fetch);
        objects.set(name as string, entry = created);
      }
      return entry.relay.fetch(request);
    },
  }),
};

const network = (async (input: string, req: RequestInit = {}) => {
  const url = String(input);
  if (!url.startsWith(BASE)) { log.push({ method: 'DIRECT', id: '' }); return direct(url, req); }
  const path = new URL(url).pathname;
  const id = matchLlmRelayJob(path)!;
  const method = req.method ?? 'GET';
  log.push({ method, id });
  if (method === 'POST') posted.push(JSON.stringify([req.headers, req.body]));
  return forwardLlmRelay(new Request(url, { method, body: req.body as string | undefined }), namespace, id);
}) as unknown as typeof fetch;

/** DELETE 是收尾清理，不算進取件順序。 */
const methods = () => log.filter(entry => entry.method !== 'DELETE').map(entry => entry.method);

/** 每次換一份新模組，相當於 App 重開。 */
async function boot(net: typeof fetch = network, online = true) {
  vi.resetModules();
  const mod = await import('./llmRelay');
  return mod.createLlmRelayTransport(net, { resolveTarget: async () => online ? { base: BASE, headers: { 'X-Client-Token': 't' } } : null });
}

/** 交件成功後頁面就沒了：Worker 上有工作、本機有登記、沒人取件。 */
async function abandon(request: RequestInit): Promise<string> {
  const dying = ((input: string, req?: RequestInit) =>
    req?.method === 'POST' ? network(input, req) : new Promise<Response>(() => undefined)) as unknown as typeof fetch;
  void (await boot(dying))(URL_, request).catch(() => undefined);
  await tick();
  const id = log.find(entry => entry.method === 'POST')!.id;
  log = [];
  return id;
}

beforeEach(() => {
  localStorage.clear();
  objects.clear();
  upstreamCalls = 0;
  log = [];
  posted = [];
  direct = vi.fn(async () => new Response('direct'));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

describe('登記邊界', () => {
  it('有來源的請求不認領、不刪除、不重打舊登記', async () => {
    const oldId = await abandon(legacy());
    const [oldRow] = rows();
    const send = await boot();
    await expect(send(URL_, marked())).rejects.toMatchObject({ name: 'LlmRelayError', __sullyNoResend: true });
    expect(methods()).toEqual([]);
    expect(upstreamCalls).toBe(0);
    expect(log.filter(entry => entry.id === oldId)).toEqual([]);
    expect(rows()).toContainEqual(oldRow);
  });

  it('只有相符的舊登記、拿不到後台：不直連，舊登記不動', async () => {
    await abandon(legacy());
    const before = rows();
    const send = await boot(network, false);
    await expect(send(URL_, marked())).rejects.toMatchObject({ name: 'LlmRelayError', __sullyNoResend: true });
    expect(methods()).toEqual([]);
    expect(rows()).toEqual(before);
  });

  it('舊呼叫不認領、不刪除有來源的登記', async () => {
    const sourceId = await abandon(marked());
    const send = await boot();
    expect(await (await send(URL_, legacy())).text()).toBe('answer-1');
    await tick();
    expect(methods()).toEqual(['POST', 'GET']);
    expect(log.filter(entry => entry.id === sourceId)).toEqual([]);
    log = [];
    // 有來源的那筆仍能取回自己的工作。
    expect(await (await (await boot())(URL_, marked())).text()).toBe('answer-2');
    expect(methods()).toEqual(['GET']);
    expect(log[0].id).toBe(sourceId);
  });

  it('舊登記滿 40 筆時，有來源的登記不把任何一筆擠掉', async () => {
    const full = Array.from({ length: 40 }, (_, i) => ({ fp: `old-${i}`, id: crypto.randomUUID(), at: Date.now() }));
    localStorage.setItem(LLM_RELAY_PENDING_KEY, JSON.stringify(full));
    await abandon(marked());
    expect(rows()).toEqual(expect.arrayContaining(full));
  });
});

/** 這些都不算 opt-in。 */
const notOptedIn: [string, () => RequestInit][] = [
  ['沒標記', () => legacy()],
  ['不認得的來源值', () => legacy({ __sullyRelaySource: 'something.else' })],
  ['只有 __sullyMeta', () => legacy({ __sullyMeta: { appId: 'journal', purpose: '交换日记回信' } })],
  ['只在 header 寫了來源值', () => legacy({ headers: { __sullyRelaySource: SOURCE } })],
  ['只在 body 寫了來源值', () => legacy({ body: JSON.stringify({ model: 'm', messages: [], __sullyRelaySource: SOURCE }) })],
];

describe('沒有 opt-in：沿用 29dd0bf', () => {
  it.each(notOptedIn)('%s：舊登記遇 404 照舊用 POST 重交再 GET', async (_label, request) => {
    const id = await abandon(request());
    objects.clear();
    const send = await boot();
    expect(await (await send(URL_, request())).text()).toBe('answer-1');
    await tick();
    expect(methods()).toEqual(['GET', 'POST', 'GET']);
    expect(new Set(log.map(entry => entry.id))).toEqual(new Set([id]));
    expect(rows()).toEqual([]);
  });

  it.each(notOptedIn)('%s：拿不到後台時照舊直連，登記留著', async (_label, request) => {
    await abandon(request());
    const before = rows();
    const send = await boot(network, false);
    expect(await (await send(URL_, request())).text()).toBe('direct');
    expect(methods()).toEqual(['DIRECT']);
    expect(rows()).toEqual(before);
  });
});

describe('有 opt-in：兩個保護', () => {
  it('自己的登記遇 404：不重交、不直連，帶不得重發記號', async () => {
    await abandon(marked());
    objects.clear();
    const send = await boot();
    await expect(send(URL_, marked()).then(r => r.text())).rejects.toMatchObject({ name: 'LlmRelayError', __sullyNoResend: true });
    expect(methods()).toEqual(['GET']);
    expect(direct).not.toHaveBeenCalled();
  });

  it('自己的登記、拿不到後台：報錯不直連，恢復後只用 GET 取同一個工作', async () => {
    const id = await abandon(marked());
    const blind = await boot(network, false);
    await expect(blind(URL_, marked())).rejects.toMatchObject({ name: 'LlmRelayError', __sullyNoResend: true });
    expect(log).toEqual([]);
    expect(await (await (await boot())(URL_, marked())).text()).toBe('answer-1');
    expect(methods()).toEqual(['GET']);
    expect(log[0].id).toBe(id);
  });

  it('來源值只留在本機：不進交給 Worker 的 header 或 body', async () => {
    const send = await boot();
    await (await send(URL_, marked())).text();
    expect(posted).toHaveLength(1);
    expect(posted[0]).not.toContain(SOURCE);
    expect(posted[0]).not.toContain('__sully');
  });
});

describe('交換日記：只有回信 opt-in，記憶回流不更動', () => {
  const source = readFileSync(new URL('../apps/JournalApp.tsx', import.meta.url), 'utf8');
  const archiveStart = source.indexOf('const handleArchiveDiary');
  /** 一個 fetch init 的 __sullyMeta 前後，到 `as RequestInit` 為止。 */
  const initOf = (purpose: string) => {
    const at = source.indexOf(`purpose: '${purpose}'`);
    expect(at).toBeGreaterThan(-1);
    return source.slice(source.lastIndexOf('await fetch(', at), source.indexOf('as RequestInit', at));
  };

  it('回信的請求掛固定來源值', () => {
    expect(initOf('交换日记回信')).toMatch(new RegExp(`__sullyRelaySource:\\s*'${SOURCE.replace('.', '\\.')}'`));
  });

  it('同一個 App 的歸檔總結不掛', () => {
    expect(initOf('日记归档总结')).not.toContain('__sullyRelaySource');
    expect(source.slice(archiveStart)).not.toContain('__sullyRelaySource');
  });

  it('回信前後仍照原順序：落庫、召回、生成、同步聊天卡、存日記', () => {
    const steps = [
      'await saveEntry({ silent: true });',
      'await injectMemoryPalace(selectedChar, undefined, currentEntry.userPage.text);',
      "purpose: '交换日记回信'",
      'await syncDiaryCardToChat(updatedEntry, selectedChar);',
      'await exchange.commit({ charPage, chatCardMessageId: synced.chatCardMessageId });',
    ];
    const from = source.indexOf(steps[0]);
    const positions = steps.map(step => source.indexOf(step, from));
    expect(positions.every(position => position > -1 && position < archiveStart)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});
