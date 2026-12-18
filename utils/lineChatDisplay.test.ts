import { describe, expect, it } from 'vitest';
import type { Message } from '../types';
import { foldLineChatMessages } from './lineChatDisplay';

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
