// @vitest-environment jsdom
// 交換日記回信的操作紀錄：沒走代收不留標記、同篇互斥、舊畫面不重生、日記回讀確認後才 ack。
// 傳輸回報（__sullyRelayOnOutstanding）用真正的代收 transport 驗。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiaryEntry } from '../types';
import { DB } from './db';
import { beginJournalExchange, type OpenJournalExchange } from './journalExchange';
import { createLlmRelayTransport } from './llmRelay';
import { ActiveMsgStore } from './activeMsgStore';
import { SESSION_SPACE_ID } from './userSpaces';

const URL_ = 'https://api.example.com/v1/chat/completions';
const PREFIX = 'sullyos_notice_journal_exchange_operation_v1:';
const PAGE = { text: '今天很好', paperStyle: 'grid', stickers: [] };

let sequence = 0;
const newDiary = async (): Promise<DiaryEntry> => {
  const diary: DiaryEntry = {
    id: `diary_op_${++sequence}`, charId: 'char_op', date: '2026-12-20', timestamp: 1, isArchived: false, userPage: PAGE,
  };
  await DB.saveDiary(diary);
  return diary;
};
// 用 Storage 的 length／key()：test-setup 的記憶體版 localStorage 用 Object.keys 列不出內容。
const records = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
  .filter(key => key.startsWith(PREFIX));
const rawRecord = (diary: DiaryEntry) =>
  JSON.parse(localStorage.getItem(`${PREFIX}${SESSION_SPACE_ID}:${diary.id}`) || 'null');
const open = async (diary: DiaryEntry) => {
  const exchange = await beginJournalExchange(diary, URL_);
  expect(exchange.state).toBe('open');
  return exchange as OpenJournalExchange;
};
const report = (exchange: OpenJournalExchange, value: boolean) =>
  (exchange.relayInit.__sullyRelayOnOutstanding as (value: boolean) => void)(value);
const deliver = (exchange: OpenJournalExchange, ack: () => void) =>
  (exchange.relayInit.__sullyRelayOnDelivered as (ack: () => void) => void)(ack);

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('操作紀錄', () => {
  it('沒走代收（直連、原生）：請求結束後不留標記，下次是新的操作', async () => {
    const diary = await newDiary();
    const first = await open(diary);
    first.release();
    expect(records()).toEqual([]);
    first.close();
    const second = await open(diary);
    expect(second.recover).toBeUndefined();
    expect(second.id).not.toBe(first.id);
    second.close();
  });

  it('後台可能有結果：留著，下次只能用同一操作取回', async () => {
    const diary = await newDiary();
    const first = await open(diary);
    report(first, true);
    first.release();
    first.close();
    const second = await open(diary);
    expect(second.id).toBe(first.id);
    expect(second.recover).toBeTypeOf('function');
    second.close();
    expect(records()).toHaveLength(1);
  });

  it('同一篇生成中到寫好卡片前：第二次都是 busy', async () => {
    const diary = await newDiary();
    const first = await open(diary);
    expect((await beginJournalExchange(diary, URL_)).state).toBe('busy');
    first.release();
    expect((await beginJournalExchange(diary, URL_)).state).toBe('busy');
    first.close();
    (await open(diary)).close();
  });

  it('別處已寫好回信、手上是舊畫面：不開新操作', async () => {
    const diary = await newDiary();
    await DB.saveDiary({ ...diary, charPage: PAGE });
    expect(await beginJournalExchange(diary, URL_)).toMatchObject({ state: 'done', diary: { charPage: PAGE } });
    expect(records()).toEqual([]);
  });

  it('回信寫進日記目前那一份後才 ack 一次', async () => {
    const diary = await newDiary();
    const exchange = await open(diary);
    const ack = vi.fn();
    report(exchange, true);
    deliver(exchange, ack);
    exchange.release();
    expect(ack).not.toHaveBeenCalled();
    expect(rawRecord(diary)).toMatchObject({ id: exchange.id, diaryId: diary.id, outstanding: true });
    const result = await exchange.commit({ charPage: PAGE });
    expect(result).toMatchObject({ edited: false, diary: { charPage: PAGE, exchangeOperationId: exchange.id } });
    expect(ack).toHaveBeenCalledOnce();
    expect(records()).toEqual([]);
    exchange.close();
  });

  it('使用者頁在生成期間被改：保留改後內容，回報 edited', async () => {
    const diary = await newDiary();
    const exchange = await open(diary);
    const edited = { ...diary, userPage: { ...PAGE, text: '改過了' } };
    await DB.saveDiary(edited);
    const result = await exchange.commit({ charPage: PAGE });
    expect(result).toMatchObject({ edited: true, diary: { userPage: { text: '改過了' }, charPage: PAGE } });
    exchange.close();
  });

  it('日記在生成期間被刪：不寫回、ack 並清掉紀錄', async () => {
    const diary = await newDiary();
    const exchange = await open(diary);
    const ack = vi.fn();
    report(exchange, true);
    deliver(exchange, ack);
    exchange.release();
    await DB.deleteDiary(diary.id);
    expect(await exchange.latest()).toBeNull();
    expect(await exchange.commit({ charPage: PAGE })).toBeNull();
    expect(ack).toHaveBeenCalled();
    expect(records()).toEqual([]);
    expect((await DB.getDiariesByCharId(diary.charId)).some(item => item.id === diary.id)).toBe(false);
    exchange.close();
  });

  it('回覆讀不出內容：紀錄留著；下次按才放掉後台那份重寫', async () => {
    const diary = await newDiary();
    const exchange = await open(diary);
    report(exchange, true);
    deliver(exchange, vi.fn());
    exchange.markMalformed();
    exchange.close();
    expect(rawRecord(diary)).toMatchObject({ id: exchange.id, outstanding: true, malformed: true });
    const next = await open(diary);
    expect(next.id).not.toBe(exchange.id);
    expect(next.recover).toBeUndefined();
    next.close();
  });

  it('卡片 metadata 沒寫進去：不 ack、紀錄保留', async () => {
    const diary = await newDiary();
    const exchange = await open(diary);
    const ack = vi.fn();
    report(exchange, true);
    deliver(exchange, ack);
    exchange.release();
    const { id: cardId } = await DB.saveMessageOnceWithResult(`journal-exchange:${diary.id}`, {
      charId: diary.charId, role: 'system', type: 'score_card', content: '{"text":"new"}', metadata: { scoreCard: { text: 'old' } },
    });
    await expect(exchange.commit({ charPage: PAGE, chatCardMessageId: cardId })).rejects.toThrow('卡片沒有存好');
    expect(ack).not.toHaveBeenCalled();
    expect(rawRecord(diary)).toMatchObject({ id: exchange.id, outstanding: true });

    await DB.updateMessageMetadata(cardId, () => ({ scoreCard: { text: 'new' } }));
    await exchange.commit({ charPage: PAGE, chatCardMessageId: cardId });
    expect(ack).toHaveBeenCalledOnce();
    expect(records()).toEqual([]);
    exchange.close();
  });

  it('沒有 Web Locks 且代收有設定：不開新操作；已在後台的仍可取回', async () => {
    vi.stubGlobal('navigator', {});
    const diary = await newDiary();
    const first = await open(diary);
    report(first, true);
    first.close();
    await ActiveMsgStore.saveGlobalConfig({
      enabled: true, workerUrl: 'https://worker.example.com', serverToken: 't', userId: 'u', useRelay: false,
    });
    const resumed = await open(diary);
    expect(resumed.recover).toBeTypeOf('function');
    resumed.close();
    const other = await newDiary();
    expect((await beginJournalExchange(other, URL_)).state).toBe('unsafe');
    expect(rawRecord(other)).toBeNull();
    await ActiveMsgStore.saveGlobalConfig({ workerUrl: '' });
  });

  it('日記已存好但紀錄沒清到：重寫開新的操作，不重取舊回信', async () => {
    const diary = await newDiary();
    const first = await open(diary);
    report(first, true);
    first.close();
    const saved = { ...diary, charPage: PAGE, exchangeOperationId: first.id };
    await DB.saveDiary(saved);
    const second = await open(saved);
    expect(second.recover).toBeUndefined();
    expect(second.id).not.toBe(first.id);
    second.close();
  });
});

describe('代收傳輸回報後台是否留著結果', () => {
  const run = async (respond: (method: string) => Response) => {
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    const reports: boolean[] = [];
    const network = (async (input: string, init: RequestInit = {}) =>
      String(input).includes('/llm-job/') ? respond(init.method ?? 'GET') : new Response('direct')) as unknown as typeof fetch;
    const send = createLlmRelayTransport(network, {
      resolveTarget: async () => ({ base: 'https://worker.example.com', headers: { 'X-User-Id': 'u' } }),
    });
    await send(URL_, {
      method: 'POST', body: '{}',
      __sullyRelaySource: 'journal.exchange-reply',
      __sullyRelayOperation: { id: crypto.randomUUID(), spaceId: 's', charId: 'c', diaryId: 'd' },
      __sullyRelayOnOutstanding: (value: boolean) => reports.push(value),
    } as RequestInit).then(response => response.text()).catch(() => undefined);
    return reports;
  };
  const frames = (...list: unknown[]) => new Response(list.map(frame => `${JSON.stringify(frame)}\n`).join(''));

  it('交件失敗改走直連：撤回', async () => {
    expect(await run(() => new Response(null, { status: 500 }))).toEqual([true, false]);
  });

  it('Worker 回報失敗：撤回，使用者可以自己重試', async () => {
    expect(await run(method => method === 'POST' ? new Response(null, { status: 202 })
      : method === 'GET' ? frames({ t: 'error', message: 'lost' }) : new Response(null, { status: 204 }))).toEqual([true, false]);
  });

  it('取件查不到：不撤回', async () => {
    expect(await run(method => new Response(null, { status: method === 'POST' ? 202 : 404 }))).toEqual([true]);
  });
});
