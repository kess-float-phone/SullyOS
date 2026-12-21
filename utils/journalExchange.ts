/**
 * 交換日記回信的操作紀錄（只給 JournalApp）。
 *
 * 後台代收的結果可能已經到手、日記卻還沒寫進去頁面就沒了。這裡記住「這篇日記有一次回信還在後台」，
 * 重開後只取回原結果；回信寫進日記並回讀確認後才 ack。沒走代收（直連、原生、假模型）的那次不留紀錄。
 * 紀錄按使用者空間＋日記分鍵；Worker 與後台使用者由代收傳輸的登記比對。
 *
 * 從開始到存好都握著同一把鎖，同一篇不會有第二次回信插進來。回信只寫進日記目前那一份的角色頁
 * （DB.applyDiaryReply），別處改過的使用者頁不會被送出時的舊內容蓋掉；日記已被刪就不寫回。
 */
import type { DiaryEntry, DiaryPage } from '../types';
import { fetchLlm } from './anthropicApi';
import { DB } from './db';
import { recoverJournalReply } from './journalReplyRecovery';
import { isAnthropicEndpoint } from './llmEndpoint';
import { findExchangeReplyJob, isLlmRelayConfigured, resolveLlmRelayTarget } from './llmRelay';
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
    /** 送出時使用者頁內文的摘要：寫回時用來判斷期間有沒有被改過。 */
    sent?: string;
    /** 完整收到的回覆讀不出內容：使用者再按一次才放棄它、重新請 TA 寫。 */
    malformed?: boolean;
}

export interface OpenJournalExchange {
    state: 'open';
    id: string;
    /** 有值代表上一次回信還在後台：只能用它取回，不得另送。 */
    recover?: () => Promise<Response>;
    /** 新送請求時併進 fetch init。 */
    relayInit: Record<string, unknown>;
    /** 回覆已完整收到卻讀不出內容：先留著，使用者再按一次才放棄並重寫。 */
    markMalformed: () => void;
    /** 請求階段結束（成功或失敗都要叫，可重複）；沒有留在後台的結果就清掉紀錄。不放鎖。 */
    release: () => void;
    /** 寫卡片前讀日記目前那一份；已被刪就放棄這次回信，回 null。 */
    latest: () => Promise<DiaryEntry | null>;
    /** 回信寫進日記目前那一份、回讀卡片確認後才 ack。日記已被刪回 null。 */
    commit: (patch: { charPage: DiaryPage; chatCardMessageId?: number }) => Promise<{ diary: DiaryEntry; edited: boolean } | null>;
    /** 整次結束才呼叫（finally）：放鎖。 */
    close: () => void;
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

const webLocks = () => typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function' ? navigator.locks : undefined;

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

const digest = async (text: string) => {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const workerFetch = ((input, init) => fetch(input, init)) as typeof fetch;

/**
 * 放掉某次操作留在後台的結果：只刪本機登記相符的那個 job。拿不到後台時拋錯，紀錄留著下次再清，
 * 不然後台結果和本機登記會一直留著。
 */
const releaseOriginal = async ({ id, spaceId, charId, diaryId }: Stored) => {
    const target = await resolveLlmRelayTarget(workerFetch)().catch(() => null);
    if (!target) {
        if (await isLlmRelayConfigured().catch(() => true)) throw new Error('暫時連不上後台，清不掉上一次的回信結果。請稍後再試');
        return; // 代收已關：沒有後台可清，本機登記到期自然清掉。
    }
    (await findExchangeReplyJob({ id, spaceId, charId, diaryId }, target, workerFetch))?.ack();
};

export const beginJournalExchange = async (entry: DiaryEntry, url: string): Promise<JournalExchange> => {
    const key = `${KEY_PREFIX}${SESSION_SPACE_ID}:${entry.id}`;
    const unlock = await acquire(key);
    if (!unlock) return { state: 'busy' };
    try {
        const stored = await storedDiary(entry.charId, entry.id);
        let record = read(key);
        // 日記已含那次回信（寫完了但沒來得及確認）：先放掉後台那份再作廢紀錄。
        // 回信讀不出內容、使用者又按了一次：同樣放掉，重新請 TA 寫。
        if (record && (stored?.exchangeOperationId === record.id || record.malformed)) {
            if (record.outstanding) await releaseOriginal(record);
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
            record = {
                id: crypto.randomUUID(), spaceId: SESSION_SPACE_ID, charId: entry.charId, diaryId: entry.id, url,
                outstanding: false, sent: await digest(entry.userPage.text),
            };
            // 寫不進去就在送出前拋錯：沒有紀錄的回信中斷後會重送。
            localStorage.setItem(key, JSON.stringify(record));
        }
        const current = record!;
        const { id, spaceId, charId, diaryId } = current;
        let ack: (() => void) | undefined;
        const drop = () => update(key, id, null);
        const settle = () => { ack?.(); drop(); };
        const relayInit = {
            __sullyRelayOperation: { id, spaceId, charId, diaryId },
            __sullyRelayOnDelivered: (confirm: () => void) => { ack = confirm; },
            __sullyRelayOnOutstanding: (outstanding: boolean) => update(key, id, { ...(read(key) ?? current), outstanding }),
        };

        // 走專用取件：只對 Worker GET 原 job。不能用模型網址呼叫全域 fetch，外層可能在代收之前
        // 就改走原生 HTTP、假模型或直連，把取回變成一次新送出。
        const recover = async () => {
            const target = await resolveLlmRelayTarget(workerFetch)().catch(() => null);
            const result = await recoverJournalReply({ operation: { id, spaceId, charId, diaryId }, target, fetch: workerFetch });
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
            markMalformed: () => {
                // 沒拿到 ack 代表結果不在後台（直連等），沒什麼可留。
                if (ack) update(key, id, { ...(read(key) ?? current), outstanding: true, malformed: true });
            },
            release: () => {
                if (!read(key)?.outstanding) drop();
            },
            latest: async () => {
                const diary = await storedDiary(charId, diaryId);
                // 日記已被刪：回信沒有地方放，不寫回、放掉後台那份。
                if (!diary) settle();
                return diary ?? null;
            },
            commit: async ({ charPage, chatCardMessageId }) => {
                const diary = await DB.applyDiaryReply(diaryId, {
                    charPage, exchangeOperationId: id, ...(chatCardMessageId ? { chatCardMessageId } : {}),
                });
                if (!diary) { settle(); return null; }
                // updateMessageMetadata 不等交易完成：回讀卡片，內文與 metadata 要是同一份。
                if (diary.chatCardMessageId) {
                    const card = await DB.getMessageById(diary.chatCardMessageId);
                    if (!card || card.content !== JSON.stringify(card.metadata?.scoreCard)) {
                        throw new Error('日記卡片沒有存好，請再試一次');
                    }
                }
                const edited = !!current.sent && current.sent !== await digest(diary.userPage.text);
                settle();
                return { diary, edited };
            },
            close: () => {
                if (!read(key)?.outstanding) drop();
                unlock();
            },
        };
    } catch (error) {
        unlock();
        throw error;
    }
};
