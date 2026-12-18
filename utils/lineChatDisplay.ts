import type { Message } from '../types';

/** 私聊裡 LINE 訊息的呈現方式。只決定畫不畫，不碰同步、記憶、搜尋、去重和排序。 */
export type LineChatDisplay = 'fold' | 'hide' | 'full';
export const LINE_CHAT_DISPLAYS: readonly LineChatDisplay[] = ['fold', 'hide', 'full'];

export const isLineChatMessage = (message: Message): boolean => message.metadata?.source === 'line';

export interface LineFold { key: string; count: number; open: boolean }

/**
 * 連續的 LINE 訊息收成一列「期間有 N 則 LINE 訊息」，開頭和結尾的也一樣。
 * folds 以 messages 的位置為鍵：那一列畫在 messages[位置] 之前（位置等於長度時畫在最後）。
 * 收合時整段不在 messages 裡；展開或段內有 keepOpen 的訊息（定位、閃爍）時整段照常保留。
 */
export function foldLineChatMessages(
    source: readonly Message[], mode: LineChatDisplay, open: ReadonlySet<string>,
    keepOpen: (message: Message) => boolean = () => false,
): { messages: Message[]; folds: Map<number, LineFold> } {
    const folds = new Map<number, LineFold>();
    if (mode === 'full' || !source.some(isLineChatMessage)) return { messages: source as Message[], folds };
    if (mode === 'hide') return { messages: source.filter(message => !isLineChatMessage(message)), folds };
    const messages: Message[] = [];
    for (let i = 0; i < source.length;) {
        if (!isLineChatMessage(source[i])) { messages.push(source[i++]); continue; }
        let end = i;
        while (end < source.length && isLineChatMessage(source[end])) end++;
        const run = source.slice(i, end);
        const key = String(run[0].id);
        const expanded = open.has(key) || run.some(keepOpen);
        folds.set(messages.length, { key, count: run.length, open: expanded });
        if (expanded) messages.push(...run);
        i = end;
    }
    return { messages, folds };
}
