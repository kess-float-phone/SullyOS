/**
 * 交換日記回信的操作紀錄（只給 JournalApp）。
 *
 * 後台代收的結果可能已經到手、日記卻還沒寫進去頁面就沒了。這裡記住「這篇日記有一次回信還在後台」，
 * 重開後只取回原結果；日記回讀確認存好才 ack。沒走代收（直連、原生、假模型）的那次不留紀錄。
 * 紀錄按使用者空間＋日記分鍵；Worker 與後台使用者由代收傳輸的登記比對。
 */
import type { DiaryEntry } from '../types';
import { fetchLlm } from './anthropicApi';
import { DB } from './db';
import { recoverJournalReply } from './journalReplyRecovery';
import { isAnthropicEndpoint } from './llmEndpoint';
import { isLlmRelayConfigured, resolveLlmRelayTarget } from './llmRelay';
import { assembleUpgradedResponse } from './streamUpgrade';
import { SESSION_SPACE_ID } from './userSpaces';

/** sullyos_notice_ 前綴：裝置狀態，不進備份。 */
const KEY_PREFIX = 'sullyos_notice_journal_exchange_operation_v1:';

interface Operation { id: string; spaceId: string; charId: string; diaryId: string }
interface Stored extends Operation {
    /** 原請求的網址：取回時用它判斷回覆格式，不會對它發請求。 */
    url: string;
    /** 代收傳輸回報：後台可能有這次的結果，取回前不得另送。 */
    outstanding: boolean;
}

export interface OpenJournalExchange {
    state: 'open';
    id: string;
    /** 有值代表上一次回信還在後台：只能用它取回，不得另送。 */
    recover?: () => Promise<Response>;
    /** 新送請求時併進 fetch init。 */
    relayInit: Record<string, unknown>;
    /** 回覆已完整收到卻讀不出內容：重取只會拿到同一份，清掉讓使用者能重試。 */
    discard: () => void;
    /** 請求階段結束（成功或失敗都要叫，可重複）。 */
    release: () => void;
    /** DB.saveDiary 之後呼叫：回讀確認日記含本次回信、聊天卡片也寫完整才 ack。 */
    commit: (diary: DiaryEntry) => Promise<void>;
}

export type JournalExchange =
    | OpenJournalExchange
    /** 同一篇正在本頁或另一個分頁生成。 */
    | { state: 'busy' }
    /** 代收開著但瀏覽器沒有 Web Locks：擋不住另一個分頁同時送出，所以不送。 */
    | { state: 'unsafe' }
    /** 別處已經寫好回信，目前畫面是舊的。 */
    | { state: 'done'; diary: DiaryEntry };

const busy = new Set<string>();

const webLocks = () => typeof navigator !== 'undefined' && navigator.locks?.request ? navigator.locks : undefined;

/** 有 Web Locks 就跨分頁互斥；沒有時只擋得住本頁。 */
const acquire = async (name: string): Promise<(() => void) | null> => {
    if (busy.has(name)) return null;
    busy.add(name);
    let held = true;
    let unlock = () => {};
    const release = () => {
        if (!held) return;
        held = false;
        busy.delete(name);
        unlock();
    };
    const locks = webLocks();
    if (!locks) return release;
    return new Promise(resolve => {
        void locks.request(name, { ifAvailable: true }, lock => {
            if (!lock) { release(); resolve(null); return undefined; }
            return new Promise<void>(done => { unlock = done; resolve(release); });
        }).catch(() => { release(); resolve(null); });
    });
};

const read = (key: string): Stored | null => {
    try {
        const value = JSON.parse(localStorage.getItem(key) || 'null');
        return typeof value?.id === 'string' ? value : null;
    } catch { return null; }
};

/** 只改自己那一筆；別的操作已經覆蓋時不動。 */
const update = (key: string, id: string, next: Stored | null) => {
    if (read(key)?.id !== id) return;
    if (next) localStorage.setItem(key, JSON.stringify(next));
    else localStorage.removeItem(key);
};

const storedDiary = async (charId: string, diaryId: string) =>
    (await DB.getDiariesByCharId(charId)).find(item => item.id === diaryId);

export const beginJournalExchange = async (entry: DiaryEntry, url: string): Promise<JournalExchange> => {
    const key = `${KEY_PREFIX}${SESSION_SPACE_ID}:${entry.id}`;
    const unlock = await acquire(key);
    if (!unlock) return { state: 'busy' };
    try {
        const stored = await storedDiary(entry.charId, entry.id);
        let record = read(key);
        // 日記已含那次回信（寫完了但沒來得及清紀錄）：紀錄作廢。
        if (record && stored?.exchangeOperationId === record.id) {
            localStorage.removeItem(key);
            record = null;
        }
        const resume = !!record?.outstanding;
        if (!resume) {
            if (!entry.charPage && stored?.charPage) {
                unlock();
                return { state: 'done', diary: stored };
            }
            // 只取回不受限（只 GET）；新送出才需要跨分頁互斥。讀不到設定也當作開著。
            if (!webLocks() && await isLlmRelayConfigured().catch(() => true)) {
                unlock();
                return { state: 'unsafe' };
            }
            record = { id: crypto.randomUUID(), spaceId: SESSION_SPACE_ID, charId: entry.charId, diaryId: entry.id, url, outstanding: false };
            // 寫不進去就在送出前拋錯：沒有紀錄的回信中斷後會重送。
            localStorage.setItem(key, JSON.stringify(record));
        }
        const current = record!;
        const { id, spaceId, charId, diaryId } = current;
        let ack: (() => void) | undefined;
        const drop = () => update(key, id, null);
        const relayInit = {
            __sullyRelayOperation: { id, spaceId, charId, diaryId },
            __sullyRelayOnDelivered: (confirm: () => void) => { ack = confirm; },
            __sullyRelayOnOutstanding: (outstanding: boolean) => update(key, id, { ...current, outstanding }),
        };

        // 走專用取件：只對 Worker GET 原 job。不能用模型網址呼叫全域 fetch，外層可能在代收之前
        // 就改走原生 HTTP、假模型或直連，把取回變成一次新送出。
        const recover = async () => {
            const http = ((input, init) => fetch(input, init)) as typeof fetch;
            const target = await resolveLlmRelayTarget(http)().catch(() => null);
            const result = await recoverJournalReply({ operation: { id, spaceId, charId, diaryId }, target, fetch: http });
            ack = result.ack;
            // 原回覆照原格式轉換。這裡的傳輸只交回已取得的回覆，網址與 body 不會送出去。
            const converted = await fetchLlm(current.url, {
                method: 'POST',
                body: isAnthropicEndpoint(current.url) ? '{"model":"recover","messages":[{"role":"user","content":"-"}]}' : '{}',
            }, (async () => result.response) as typeof fetch);
            return converted.ok ? assembleUpgradedResponse(converted) : converted;
        };

        return {
            state: 'open',
            id,
            ...(resume ? { recover } : {}),
            relayInit,
            discard: () => { if (ack) { ack(); drop(); } },
            release: () => {
                if (!read(key)?.outstanding) drop();
                unlock();
            },
            commit: async diary => {
                // DB.saveDiary 不等交易完成；之後才開的讀取交易會排在它後面，讀得到才算存好。
                if ((await storedDiary(diary.charId, diary.id))?.exchangeOperationId !== id) {
                    throw new Error('日記沒有存好，請再試一次');
                }
                // updateMessageMetadata 不等交易完成：回讀卡片，內文與 metadata 要是同一份。
                if (diary.chatCardMessageId) {
                    const card = await DB.getMessageById(diary.chatCardMessageId);
                    if (!card || card.content !== JSON.stringify(card.metadata?.scoreCard)) {
                        throw new Error('日記卡片沒有存好，請再試一次');
                    }
                }
                ack?.();
                drop();
            },
        };
    } catch (error) {
        unlock();
        throw error;
    }
};
