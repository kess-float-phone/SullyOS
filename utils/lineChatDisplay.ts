import type { Message } from '../types';

/** 私聊裡 LINE 訊息的呈現方式。只決定畫不畫，不碰同步、記憶、搜尋、去重和排序。 */
export type LineChatDisplay = 'fold' | 'hide' | 'full';
export const LINE_CHAT_DISPLAYS: readonly LineChatDisplay[] = ['fold', 'hide', 'full'];

export const isLineChatMessage = (message: Message): boolean => message.metadata?.source === 'line';

export interface LineFold { key: string; count: number; open: boolean }

/** 只有時間、發送者和原文的唯讀 LINE 紀錄（直接在 LINE 上聊、沒進私聊的那些）。 */
export interface LineRecordEntry { id: string; at: number; eventId: string | null; speaker: 'user' | 'assistant' | null; text: string | null }
export interface LineRecordWindow {
    records: readonly LineRecordEntry[];
    /** 畫面之前／之後還有沒載入的私聊：邊界外那段的數量算不準，交給載入後再畫。 */
    older: boolean;
    newer: boolean;
}

/** LINE 同步收進新紀錄後廣播，私聊重讀唯讀紀錄。 */
export const LINE_RECORD_CHANGED_EVENT = 'sully-line-record-changed';

type Item = { message: Message } | { record: LineRecordEntry };
const isLineItem = (item: Item) => 'record' in item || isLineChatMessage(item.message);

/** 唯讀紀錄依時間插進私聊原生順序；私聊本身的順序不變。 */
function mergeRecords(source: readonly Message[], window?: LineRecordWindow): Item[] {
    const items: Item[] = source.map(message => ({ message }));
    if (!window?.records.length) return items;
    if (!source.length && (window.older || window.newer)) return items;
    const pushed = new Set(source.flatMap(message => {
        const id = message.metadata?.linePushMessageId;
        return typeof id === 'string' ? [id] : [];
    }));
    const first = source[0]?.timestamp ?? -Infinity, last = source.at(-1)?.timestamp ?? Infinity;
    const records = window.records.filter(record => !(record.eventId && pushed.has(record.eventId))
        && !(window.older && record.at < first) && !(window.newer && record.at > last));
    const merged: Item[] = [];
    let r = 0;
    for (const message of source) {
        while (r < records.length && records[r].at < message.timestamp) merged.push({ record: records[r++] });
        merged.push({ message });
    }
    while (r < records.length) merged.push({ record: records[r++] });
    return merged;
}

/**
 * 連續的 LINE 訊息（私聊裡的 LINE 氣泡和唯讀 LINE 紀錄）收成一列「期間有 N 則 LINE 訊息」，開頭和結尾的也一樣。
 * folds、records 以 messages 的位置為鍵：畫在 messages[位置] 之前（位置等於長度時畫在最後），同一位置先畫折疊列。
 * 收合時整段不畫；展開或段內有 keepOpen 的訊息（定位、閃爍）時整段照常畫。
 * 貼著未載入邊界（window.older／newer）的那段先不畫，載入更多後數量才完整。
 */
export function foldLineChatMessages(
    source: readonly Message[], mode: LineChatDisplay, open: ReadonlySet<string>,
    keepOpen: (message: Message) => boolean = () => false, window?: LineRecordWindow,
): { messages: Message[]; folds: Map<number, LineFold>; records: Map<number, LineRecordEntry[]> } {
    const folds = new Map<number, LineFold>();
    const records = new Map<number, LineRecordEntry[]>();
    if (mode === 'hide') return { messages: source.filter(message => !isLineChatMessage(message)), folds, records };
    const items = mergeRecords(source, window);
    if ((mode === 'full' && items.length === source.length) || !items.some(isLineItem))
        return { messages: source as Message[], folds, records };
    const messages: Message[] = [];
    const emit = (item: Item) => {
        if ('message' in item) messages.push(item.message);
        else records.set(messages.length, [...(records.get(messages.length) ?? []), item.record]);
    };
    if (mode === 'full') { items.forEach(emit); return { messages, folds, records }; }
    for (let i = 0; i < items.length;) {
        if (!isLineItem(items[i])) { emit(items[i++]); continue; }
        let end = i;
        while (end < items.length && isLineItem(items[end])) end++;
        const run = items.slice(i, end);
        // 貼著未載入邊界的那段可能還有看不到的 LINE 訊息：先不畫數字，載入後才會算準。
        if ((i === 0 && window?.older) || (end === items.length && window?.newer)) {
            if (run.some(item => 'message' in item && keepOpen(item.message))) run.forEach(emit);
            i = end;
            continue;
        }
        const head = run[0];
        const key = 'message' in head ? String(head.message.id) : head.record.id;
        const expanded = open.has(key) || run.some(item => 'message' in item && keepOpen(item.message));
        folds.set(messages.length, { key, count: run.length, open: expanded });
        if (expanded) run.forEach(emit);
        i = end;
    }
    return { messages, folds, records };
}
