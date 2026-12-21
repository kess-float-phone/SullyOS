// @vitest-environment jsdom
// 交換日記回信：完整結果已到手、日記落地前頁面被關掉，重開只能取回同一個 job。
// 掛載真正的 JournalApp，走真正的 DB（fake-indexeddb）、代收 transport 與 Worker 程式；只有上游模型是假的。
// 本檔只驗重開後的結果，不指定 App 用什麼方式保存 job 身分。
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const os = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../context/OSContext', () => ({ useOS: () => os.value }));
vi.mock('./analytics', async importOriginal => ({
  ...(await importOriginal<typeof import('./analytics')>()),
  trackEvent: vi.fn(),
}));

import JournalApp from '../apps/JournalApp';
import { ActiveMsgStore } from './activeMsgStore';
import { LlmRelay, forwardLlmRelay, matchLlmRelayJob, type LlmRelayStorage } from '../worker/amsg/src/llmRelay';
import { ContextBuilder } from './context';
import { DB } from './db';
import { createLlmRelayTransport } from './llmRelay';
import { SESSION_SPACE_ID } from './userSpaces';

const CHAR = { id: 'char_reopen', name: '糯米', avatar: '', description: '', systemPrompt: '角色背景' };
const DIARY = {
  id: 'diary_reopen', charId: CHAR.id, date: '2026-12-20', timestamp: 1, isArchived: false, autoSync: true,
  userPage: { text: '今天很好', paperStyle: 'grid', stickers: [] },
};
const TARGET = { base: 'https://worker.example.com', headers: { 'X-Client-Token': 't', 'X-User-Id': 'relay-user-a' } };

let requests: { method: string; url: string }[] = [];
let modelCalls = 0;
const objects = new Map<string, LlmRelay>();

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
        relay = new LlmRelay(storage, (async () => {
          const text = `answer-${++modelCalls}`;
          return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ text }) } }] }),
            { headers: { 'Content-Type': 'application/json' } });
        }) as unknown as typeof fetch);
        objects.set(name as string, relay);
      }
      return relay.fetch(request);
    },
  }),
};

/** 只認代收端點：任何直連模型都會直接丟錯。 */
const network = (async (input: string, init: RequestInit = {}) => {
  const url = String(input);
  const method = init.method ?? 'GET';
  requests.push({ method, url });
  if (url === `${TARGET.base}/config-check`) return Response.json({ success: true, data: { llmRelay: true } });
  const jobId = matchLlmRelayJob(new URL(url).pathname);
  if (!jobId) throw new Error(`不得直連：${url}`);
  return forwardLlmRelay(new Request(url, { method, body: init.body as string | undefined }), namespace, jobId);
}) as unknown as typeof fetch;

let host: HTMLDivElement;
let root: Root | undefined;

const setApi = (baseUrl: string, model: string) => {
  os.value = { ...os.value, apiConfig: { baseUrl, model, apiKey: 'sk-fake' } };
};

const openPage = async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(JournalApp)));
};

const closePage = async () => {
  if (!root) return;
  await act(async () => root!.unmount());
  root = undefined;
  host.remove();
};

const click = async (find: () => Element | null | undefined) => {
  const element = await vi.waitFor(() => {
    const found = find();
    expect(found).toBeTruthy();
    return found as HTMLElement;
  });
  await act(async () => element.click());
};

const button = (text: string) =>
  Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === text);

const openCharPage = async () => {
  await click(() => host.querySelector('.sully-journal-entry'));
  // 有回信的日記打開時已在角色頁，再按一次頁籤無害。
  await click(() => button(CHAR.name));
};

const storedDiary = async () => (await DB.getDiariesByCharId(CHAR.id)).find(item => item.id === DIARY.id)!;
const scoreCards = async () => (await DB.getMessagesByCharId(CHAR.id, true)).filter(item => item.type === 'score_card');
const count = (method: string) => requests.filter(item => item.method === method).length;

beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  objects.clear();
  requests = [];
  modelCalls = 0;
  os.value = {
    characters: [CHAR], activeCharacterId: CHAR.id, userProfile: { name: '訪客' }, theme: {}, characterGroups: [],
    memoryPalaceConfig: undefined, addToast: vi.fn(), updateCharacter: vi.fn(), closeApp: vi.fn(),
  };
  setApi('https://api.example.com/v1', 'model-a');
  // 取件走 App 真正的 resolver，讀本機設定。
  await ActiveMsgStore.saveGlobalConfig({
    enabled: true, workerUrl: TARGET.base, serverToken: 't', userId: 'relay-user-a', useRelay: false,
  });
  // 不依賴執行環境有沒有 Web Locks；沒有時的行為在 journalExchange.test.ts 驗。
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_name: string, _options: unknown, run: (lock: object) => unknown) => run({}) },
  });
  vi.spyOn(ContextBuilder, 'buildCharacterRequest').mockImplementation(async (_input, messages) => messages as never);
  // 與 OSContext 相同的接法：全域 fetch 交給代收 transport。
  vi.stubGlobal('fetch', createLlmRelayTransport(network, { resolveTarget: async () => TARGET }));
  await DB.saveDiary(DIARY as never);
});

afterEach(async () => {
  await closePage();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('交換日記回信：日記落地前中斷', () => {
  it('重開後取回同一個 job：不重送、不重複呼叫模型、不新增第二張聊天卡片', async () => {
    // ── 第一次生成：回信收完整、卡片已提交，含回信的日記還沒寫入時頁面被關掉 ──
    const realSaveDiary = DB.saveDiary;
    let interrupted = false;
    const saveSpy = vi.spyOn(DB, 'saveDiary').mockImplementation(diary => {
      if (!diary.charPage) return realSaveDiary(diary);
      interrupted = true;
      return new Promise<void>(() => undefined); // 不寫入、不返回：等同頁面在這一刻消失
    });

    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await vi.waitFor(() => expect(interrupted).toBe(true), { timeout: 5_000 });

    // 情境本身成立（目前程式也應通過）。
    expect([count('POST'), modelCalls]).toEqual([1, 1]);
    expect((await storedDiary()).charPage).toBeUndefined();
    expect(await scoreCards()).toHaveLength(1);
    const firstCardId = (await scoreCards())[0].id;
    const deletesBeforeDiaryCommitted = count('DELETE');

    await closePage();
    saveSpy.mockRestore();

    // ── 重開：模型網址、模型名、角色提示詞都已改變 ──
    setApi('https://other-model.example.com/v1', 'model-b');
    os.value = { ...os.value, characters: [{ ...CHAR, systemPrompt: '改過的角色背景' }] };

    await openPage();
    await openCharPage();
    // 若實作在打開日記時就自動取回，按鈕不會出現。
    const invite = button('邀請 TA 交換日記');
    if (invite) await act(async () => invite.click());
    await vi.waitFor(async () => expect((await storedDiary()).charPage).toBeDefined(), { timeout: 5_000 });

    const diary = await storedDiary();
    const cards = await scoreCards();
    expect({
      deletesBeforeDiaryCommitted,
      jobPosts: count('POST'),
      modelCalls,
      cardCount: cards.length,
      reply: diary.charPage!.text,
      linkedToFirstCard: diary.chatCardMessageId === firstCardId,
    }).toEqual({
      deletesBeforeDiaryCommitted: 0,
      jobPosts: 1,
      modelCalls: 1,
      cardCount: 1,
      reply: 'answer-1',
      linkedToFirstCard: true,
    });
  }, 20_000);

  it.each<[string, () => Promise<unknown>, string[]]>([
    ['缺 Worker', () => ActiveMsgStore.saveGlobalConfig({ workerUrl: '' }), []],
    ['Worker 查不到原 job（404）', async () => objects.clear(), ['GET']],
  ])('%s：不送模型、日記不寫、紀錄保留', async (_label, breakRelay, expected) => {
    // 每個案例各用一篇日記：DB 跨測試共用。
    const diary = { ...DIARY, id: `diary_fail_${expected.length}` };
    const charPageOf = async () => (await DB.getDiariesByCharId(CHAR.id)).find(item => item.id === diary.id)!.charPage;
    for (const item of await DB.getDiariesByCharId(CHAR.id)) await DB.deleteDiary(item.id);
    await DB.saveDiary(diary as never);
    const realSaveDiary = DB.saveDiary;
    let interrupted = false;
    const saveSpy = vi.spyOn(DB, 'saveDiary').mockImplementation(next => {
      if (!next.charPage) return realSaveDiary(next);
      interrupted = true;
      return new Promise<void>(() => undefined);
    });
    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await vi.waitFor(() => expect(interrupted).toBe(true), { timeout: 5_000 });
    await closePage();
    saveSpy.mockRestore();
    await breakRelay();

    // 重開後任何非 GET 或非 Worker 的呼叫都記下：外層的原生、假模型、直連只能從這裡接手。
    const relayFetch = globalThis.fetch;
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal('fetch', (async (input: string, init: RequestInit = {}) => {
      calls.push({ method: init.method ?? 'GET', url: String(input) });
      return relayFetch(input, init);
    }) as unknown as typeof fetch);

    for (let attempt = 0; attempt < 2; attempt++) {
      const toast = os.value.addToast as ReturnType<typeof vi.fn>;
      toast.mockClear();
      await openPage();
      await openCharPage();
      await click(() => button('邀請 TA 交換日記'));
      await vi.waitFor(() => expect(toast.mock.calls.some(([text]) => String(text).includes('失敗'))).toBe(true), { timeout: 5_000 });
      await closePage();
    }

    expect(calls.filter(call => !call.url.startsWith(`${TARGET.base}/`) || call.method !== 'GET')).toEqual([]);
    expect(calls.filter(call => call.url.includes('/llm-job/')).map(call => call.method)).toEqual([...expected, ...expected]);
    expect(modelCalls).toBe(1);
    expect(await charPageOf()).toBeUndefined();
    expect(localStorage.getItem(`sullyos_notice_journal_exchange_operation_v1:${SESSION_SPACE_ID}:${diary.id}`)).not.toBeNull();
  }, 20_000);
});
