import { describe, expect, it } from 'vitest';
import type { Message } from '../types';
import { foldLineChatMessages, type LineRecordEntry } from './lineChatDisplay';

const msg = (id: number, line = false): Message => ({
    id, charId: 'c', role: id % 2 ? 'user' : 'assistant', type: 'text', content: String(id), timestamp: id,
    ...(line ? { metadata: { source: 'line' } } : {}),
} as Message);
// 1 2 是 LINE（開頭）、3 原生、4 5 6 LINE（中間）、7 原生、8 LINE（結尾）
const chat = [msg(1, true), msg(2, true), msg(3), msg(4, true), msg(5, true), msg(6, true), msg(7), msg(8, true)];
const ids = (list: Message[]) => list.map(m => m.id);

describe('私聊 LINE 訊息呈現', () => {
    it('折疊：開頭、中間、結尾的連續 LINE 訊息各收成一列，原生訊息和順序不動', () => {
        const { messages, folds } = foldLineChatMessages(chat, 'fold', new Set());
        expect(ids(messages)).toEqual([3, 7]);
        expect([...folds]).toEqual([
            [0, { key: '1', count: 2, open: false }],
            [1, { key: '4', count: 3, open: false }],
            [2, { key: '8', count: 1, open: false }],
        ]);
    });

    it('展開一段只放回那一段，折疊列留在原位可以再收合', () => {
        const { messages, folds } = foldLineChatMessages(chat, 'fold', new Set(['4']));
        expect(ids(messages)).toEqual([3, 4, 5, 6, 7]);
        expect(folds.get(1)).toEqual({ key: '4', count: 3, open: true });
        expect(folds.get(5)).toEqual({ key: '8', count: 1, open: false });
    });

    it('搜尋定位或閃爍到段內的訊息時，那段自動攤開', () => {
        const { messages } = foldLineChatMessages(chat, 'fold', new Set(), m => m.id === 5);
        expect(ids(messages)).toEqual([3, 4, 5, 6, 7]);
    });

    it('隱藏只拿掉 LINE 訊息，完整顯示原樣交回', () => {
        expect(ids(foldLineChatMessages(chat, 'hide', new Set()).messages)).toEqual([3, 7]);
        expect(foldLineChatMessages(chat, 'hide', new Set()).folds.size).toBe(0);
        const full = foldLineChatMessages(chat, 'full', new Set());
        expect(full.messages).toBe(chat);
        expect(full.folds.size).toBe(0);
    });

    it('沒有 LINE 訊息時原樣交回，不另建陣列', () => {
        const plain = [msg(3), msg(7)];
        expect(foldLineChatMessages(plain, 'fold', new Set()).messages).toBe(plain);
    });
});

const rec = (at: number, eventId: string | null = null): LineRecordEntry =>
    ({ id: 'r' + at, at, eventId, speaker: eventId ? null : 'user', text: eventId ? null : '原文' + at });
const native = [msg(10), msg(20), msg(30)];
const window = (records: LineRecordEntry[], older = false, newer = false) => ({ records, older, newer });

describe('直接在 LINE 上聊的唯讀紀錄', () => {
    it('依時間插在對應的原生氣泡之間，收合成「期間有 N 則」，不放進私聊訊息', () => {
        const { messages, folds, records } = foldLineChatMessages(native, 'fold', new Set(), undefined,
            window([rec(5), rec(12), rec(15), rec(18), rec(35)]));
        expect(ids(messages)).toEqual([10, 20, 30]);
        expect([...folds]).toEqual([
            [0, { key: 'r5', count: 1, open: false }],
            [1, { key: 'r12', count: 3, open: false }],
            [3, { key: 'r35', count: 1, open: false }],
        ]);
        expect(records.size).toBe(0);
    });

    it('展開時紀錄原地出現在那個位置，保留時間、發送者和原文', () => {
        const { records } = foldLineChatMessages(native, 'fold', new Set(['r12']), undefined, window([rec(12), rec(15)]));
        expect(records.get(1)?.map(r => [r.at, r.speaker, r.text])).toEqual([[12, 'user', '原文12'], [15, 'user', '原文15']]);
    });

    it('私聊裡的 LINE 氣泡和紀錄相鄰時算成同一段；透過 LINE 傳送的那則不重複計', () => {
        const chatWithPush = [msg(10), { ...msg(20, true), metadata: { source: 'line', linePush: true, linePushMessageId: 'lp_1' } } as Message, msg(30)];
        const { folds, messages, records } = foldLineChatMessages(chatWithPush, 'fold', new Set(['r15']), undefined,
            window([rec(15), rec(20, 'lp_1'), rec(25)]));
        expect(folds.get(1)).toEqual({ key: 'r15', count: 3, open: true });
        expect(ids(messages)).toEqual([10, 20, 30]);
        expect(records.get(1)?.map(r => r.at)).toEqual([15]);
        expect(records.get(2)?.map(r => r.at)).toEqual([25]);
    });

    it('上面還有沒載入的私聊時，最前面那段先不畫，載入後數量才完整', () => {
        const partial = foldLineChatMessages(native, 'fold', new Set(), undefined, window([rec(5), rec(15)], true));
        expect([...partial.folds]).toEqual([[1, { key: 'r15', count: 1, open: false }]]);
        const loaded = foldLineChatMessages([msg(2), ...native], 'fold', new Set(), undefined, window([rec(5), rec(15)]));
        expect(loaded.folds.get(1)).toEqual({ key: 'r5', count: 1, open: false });
    });

    it('下面還有較新的私聊時，最後那段同樣先不畫', () => {
        const { folds } = foldLineChatMessages(native, 'fold', new Set(), undefined, window([rec(25), rec(35)], false, true));
        expect([...folds]).toEqual([[2, { key: 'r25', count: 1, open: false }]]);
    });

    it('完整顯示直接列出紀錄，隱藏則不畫紀錄', () => {
        const full = foldLineChatMessages(native, 'full', new Set(), undefined, window([rec(15)]));
        expect(full.folds.size).toBe(0);
        expect(full.records.get(1)?.length).toBe(1);
        expect(foldLineChatMessages(native, 'hide', new Set(), undefined, window([rec(15)])).records.size).toBe(0);
    });
});

