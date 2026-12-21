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
import { beginJournalExchange } from './journalExchange';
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
/** 有值時，假上游回這個 2xx 內文取代正常回信。 */
let upstreamBody: string | undefined;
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
          return new Response(upstreamBody ?? JSON.stringify({ choices: [{ message: { content: JSON.stringify({ text }) } }] }),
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

const openPage = async (App: React.ComponentType = JournalApp) => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(App)));
};

/** 模擬整頁重新載入：App 與它的模組狀態（互斥鎖、代收的 inUse、DB 連線）全部重建，只留本機儲存。 */
const reloadApp = async () => {
  vi.resetModules();
  const [app, context, relay] = await Promise.all([
    import('../apps/JournalApp'), import('./context'), import('./llmRelay'),
  ]);
  vi.spyOn(context.ContextBuilder, 'buildCharacterRequest').mockImplementation(async (_input, messages) => messages as never);
  vi.stubGlobal('fetch', relay.createLlmRelayTransport(network, { resolveTarget: async () => TARGET }));
  return app.default;
};

/** DB 跨測試共用：清掉別篇，列表第一篇就是本案例的日記。 */
const onlyDiary = async (id: string) => {
  for (const item of await DB.getDiariesByCharId(CHAR.id)) await DB.deleteDiary(item.id);
  const diary = { ...DIARY, id };
  await DB.saveDiary(diary as never);
  return diary;
};
const diaryById = async (id: string) => (await DB.getDiariesByCharId(CHAR.id)).find(item => item.id === id)!;
const cardsOf = async (id: string) =>
  (await scoreCards()).filter(card => card.metadata?.deliveryId === `journal-exchange:${id}`);
const recordOf = (id: string) =>
  localStorage.getItem(`sullyos_notice_journal_exchange_operation_v1:${SESSION_SPACE_ID}:${id}`);
const toasted = (part: string) => vi.waitFor(() => expect(
  (os.value.addToast as ReturnType<typeof vi.fn>).mock.calls.some(([text]) => String(text).includes(part)),
).toBe(true), { timeout: 5_000 });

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
  upstreamBody = undefined;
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
    let interrupted = false;
    const saveSpy = vi.spyOn(DB, 'applyDiaryReply').mockImplementation(() => {
      interrupted = true;
      return new Promise<never>(() => undefined); // 不寫入、不返回：等同頁面在這一刻消失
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

    // 頁面關掉時那次寫入還懸著：重新載入模組，等同整頁重開。
    await openPage(await reloadApp());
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
    let interrupted = false;
    const saveSpy = vi.spyOn(DB, 'applyDiaryReply').mockImplementation(() => {
      interrupted = true;
      return new Promise<never>(() => undefined);
    });
    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await vi.waitFor(() => expect(interrupted).toBe(true), { timeout: 5_000 });
    await closePage();
    saveSpy.mockRestore();
    await breakRelay();
    const App = await reloadApp();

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
      await openPage(App);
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

  it('日記交易真的中止：不 ack；重新載入模組後取回同一 job、沿用聊天卡，存好才清', async () => {
    const diary = await onlyDiary('diary_abort');
    const realPut = IDBObjectStore.prototype.put;
    let aborted = 0;
    const putSpy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: any, key?: IDBValidKey) {
      const request = realPut.call(this, value, key);
      if (value?.id === diary.id && value.charPage) { aborted++; this.transaction.abort(); }
      return request;
    });

    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await toasted('日記沒有存好');

    expect(aborted).toBe(1);
    expect((await diaryById(diary.id)).charPage).toBeUndefined();
    expect([count('POST'), count('DELETE'), modelCalls]).toEqual([1, 0, 1]);
    expect(recordOf(diary.id)).not.toBeNull();
    const cards = await cardsOf(diary.id);
    expect(cards).toHaveLength(1);
    const jobUrls = () => new Set(requests.filter(item => item.url.includes('/llm-job/')).map(item => item.url.split('?')[0]));
    expect(jobUrls().size).toBe(1);

    await closePage();
    putSpy.mockRestore();
    const App = await reloadApp();
    // 目前設定改成演示模式：取回不得落到演示、原生或直連（那些都只能從全域 fetch 對模型網址發出）。
    setApi('https://demo.sullyos.invalid/v1', 'fake/demo');

    await openPage(App);
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await vi.waitFor(() => expect(count('DELETE')).toBe(1), { timeout: 5_000 });

    const saved = await diaryById(diary.id);
    expect(saved.charPage!.text).toBe('answer-1');
    expect(saved.chatCardMessageId).toBe(cards[0].id);
    expect((await cardsOf(diary.id)).map(card => card.id)).toEqual([cards[0].id]);
    expect([count('POST'), modelCalls]).toEqual([1, 1]);
    expect(jobUrls().size).toBe(1);
    expect(requests.filter(item => !item.url.startsWith(`${TARGET.base}/`))).toEqual([]);
    expect(recordOf(diary.id)).toBeNull();
  }, 30_000);

  it('回信寫入日記出錯：不 ack、紀錄保留', async () => {
    const diary = await onlyDiary('diary_readback');
    vi.spyOn(DB, 'applyDiaryReply').mockRejectedValueOnce(new Error('寫入失敗'));

    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await toasted('寫入失敗');

    expect([count('POST'), count('DELETE'), modelCalls]).toEqual([1, 0, 1]);
    expect(recordOf(diary.id)).not.toBeNull();
    expect(await cardsOf(diary.id)).toHaveLength(1);
  }, 20_000);

  it('聊天卡片寫入失敗：日記不寫、不 ack，再按一次取回同一 job', async () => {
    const diary = await onlyDiary('diary_card_fail');
    vi.spyOn(DB, 'saveMessageOnceWithResult').mockRejectedValueOnce(new Error('卡片寫入失敗'));

    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await toasted('卡片寫入失敗');

    expect((await diaryById(diary.id)).charPage).toBeUndefined();
    expect(await cardsOf(diary.id)).toHaveLength(0);
    expect([count('POST'), count('DELETE'), modelCalls]).toEqual([1, 0, 1]);
    expect(recordOf(diary.id)).not.toBeNull();

    await click(() => button('邀請 TA 交換日記'));
    await toasted('對方已回覆');

    expect((await diaryById(diary.id)).charPage!.text).toBe('answer-1');
    expect(await cardsOf(diary.id)).toHaveLength(1);
    expect([count('POST'), count('DELETE'), modelCalls]).toEqual([1, 1, 1]);
    expect(recordOf(diary.id)).toBeNull();
  }, 20_000);
});

/** 停在聊天卡片寫入之前，讓測試在這個空檔模擬另一個分頁的操作。 */
const holdCardWrite = () => {
  const real = DB.saveMessageOnceWithResult;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const spy = vi.spyOn(DB, 'saveMessageOnceWithResult').mockImplementation(async (...args) => {
    await gate;
    return real(...args);
  });
  return { spy, release };
};

/** 邀請回信後，Worker 收下了 job，第一次 GET 還沒到 Worker 頁面就沒了：模型尚未被呼叫。 */
const submitThenLosePage = async () => {
  const lossy = (async (input: string, init: RequestInit = {}) => {
    if ((init.method ?? 'GET') === 'GET' && String(input).includes('/llm-job/')) {
      requests.push({ method: 'GET-lost', url: String(input) });
      return new Promise<Response>(() => undefined);
    }
    return network(input, init);
  }) as unknown as typeof fetch;
  vi.stubGlobal('fetch', createLlmRelayTransport(lossy, { resolveTarget: async () => TARGET }));
  await openPage();
  await openCharPage();
  await click(() => button('邀請 TA 交換日記'));
  await vi.waitFor(() => expect(count('GET-lost')).toBe(1), { timeout: 5_000 });
  await closePage();
};

const reopenAndInvite = async () => {
  const App = await reloadApp();
  await openPage(App);
  await openCharPage();
  await click(() => button('邀請 TA 交換日記'));
};

describe('交換日記回信：Worker 收下但還沒開始', () => {
  it('收下時不呼叫模型；重開後的取回 GET 才啟動同一個 job，只呼叫一次', async () => {
    const diary = await onlyDiary('diary_stashed');
    await submitThenLosePage();
    expect([count('POST'), modelCalls]).toEqual([1, 0]);
    expect(recordOf(diary.id)).not.toBeNull();

    await reopenAndInvite();
    await vi.waitFor(() => expect(count('DELETE')).toBe(1), { timeout: 5_000 });

    expect([count('POST'), modelCalls]).toEqual([1, 1]);
    expect((await diaryById(diary.id)).charPage!.text).toBe('answer-1');
    expect(await cardsOf(diary.id)).toHaveLength(1);
    expect(recordOf(diary.id)).toBeNull();
  }, 30_000);
});

// 回信從開始到寫進日記都握著鎖；只寫進日記目前那一份的角色頁；格式壞掉要等使用者再按才放掉。
describe('交換日記回信：寫回時的邊界', () => {
  it('等卡片時第二次邀請是 busy；日記被刪就不寫回，放掉後台那份', async () => {
    const diary = await onlyDiary('diary_gap_delete');
    const { spy, release } = holdCardWrite();
    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 5_000 });

    const second = await beginJournalExchange(diary as never, 'https://api.example.com/v1/chat/completions');
    expect(second.state).toBe('busy');

    await DB.deleteDiary(diary.id);
    await act(async () => release());
    await toasted('這篇日記已經刪除');

    expect(await diaryById(diary.id)).toBeUndefined();
    expect(await cardsOf(diary.id)).toHaveLength(0);
    expect(count('DELETE')).toBe(1);
    expect(recordOf(diary.id)).toBeNull();
  }, 20_000);

  it('等卡片時另一處改了使用者頁：保留改過的內容，回信照樣寫進去並提醒', async () => {
    const diary = await onlyDiary('diary_gap_edit');
    const { spy, release } = holdCardWrite();
    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 5_000 });

    await DB.saveDiary({ ...diary, userPage: { ...diary.userPage, text: '另一個分頁改過' } } as never);
    await act(async () => release());
    await toasted('依你送出時的內容寫的');

    const saved = await diaryById(diary.id);
    expect([saved.userPage.text, saved.charPage!.text]).toEqual(['另一個分頁改過', 'answer-1']);
    expect(count('DELETE')).toBe(1);
    expect(recordOf(diary.id)).toBeNull();
  }, 20_000);

  it('送出後日記被改過，重開取回：保留改過的內容並提醒', async () => {
    const diary = await onlyDiary('diary_gap_stale');
    await submitThenLosePage();
    await DB.saveDiary({ ...diary, userPage: { ...diary.userPage, text: '送出後改過' } } as never);

    await reopenAndInvite();
    await toasted('依你送出時的內容寫的');

    const saved = await diaryById(diary.id);
    expect([saved.userPage.text, saved.charPage!.text]).toEqual(['送出後改過', 'answer-1']);
    expect([count('POST'), count('DELETE'), modelCalls]).toEqual([1, 1, 1]);
    expect(recordOf(diary.id)).toBeNull();
  }, 30_000);

  it('取回的回覆格式壞掉：不 DELETE、紀錄保留；再按一次才放掉原 job 重寫', async () => {
    const diary = await onlyDiary('diary_gap_malformed');
    upstreamBody = '{"choices":[]}';
    await submitThenLosePage();

    await reopenAndInvite();
    await toasted('格式讀不出來');

    expect((await diaryById(diary.id)).charPage).toBeUndefined();
    expect(await cardsOf(diary.id)).toHaveLength(0);
    expect([count('POST'), count('DELETE'), modelCalls]).toEqual([1, 0, 1]);
    expect(recordOf(diary.id)).not.toBeNull();
    const firstJob = requests.find(item => item.method === 'POST')!.url.split('?')[0];

    upstreamBody = undefined;
    await click(() => button('邀請 TA 交換日記'));
    await toasted('對方已回覆');

    expect([count('POST'), count('DELETE'), modelCalls]).toEqual([2, 2, 2]);
    expect(requests.find(item => item.method === 'DELETE')!.url.split('?')[0]).toBe(firstJob);
    expect((await diaryById(diary.id)).charPage!.text).toBe('answer-2');
    expect(recordOf(diary.id)).toBeNull();
  }, 30_000);

  it('日記寫入後、卡片確認失敗就重開：重寫前先放掉原 job', async () => {
    const diary = await onlyDiary('diary_gap_marker');
    vi.spyOn(DB, 'getMessageById').mockResolvedValueOnce(null); // commit 的卡片回讀
    await openPage();
    await openCharPage();
    await click(() => button('邀請 TA 交換日記'));
    await toasted('日記卡片沒有存好');

    const firstId = (await diaryById(diary.id)).exchangeOperationId;
    expect(firstId).toBeTruthy();
    expect(recordOf(diary.id)).toContain(firstId);
    expect(count('DELETE')).toBe(0);
    const firstJob = requests.find(item => item.method === 'POST')!.url.split('?')[0];
    await closePage();

    const App = await reloadApp();
    await openPage(App);
    await openCharPage();
    await click(() => host.querySelector('[data-testid="journal-rewrite-character-page"]'));
    await click(() => Array.from(document.body.querySelectorAll('button'))
      .find(item => item.textContent?.trim() === '重新寫'));
    await vi.waitFor(() => expect(count('DELETE')).toBe(2), { timeout: 5_000 });

    expect([count('POST'), modelCalls]).toEqual([2, 2]);
    expect(requests.find(item => item.method === 'DELETE')!.url.split('?')[0]).toBe(firstJob);
    await vi.waitFor(async () => expect((await diaryById(diary.id)).charPage!.text).toBe('answer-2'));
  }, 30_000);
});
