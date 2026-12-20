/**
 * 群聊未讀：每個群只記「讀到哪一條」的訊息 id，未讀數由訊息庫現算。
 * 這個鍵不在 userSpaces 的共用名單裡，所以各使用者空間各存一份。
 */
import type { Message } from '../types';
import { isChatPreviewMessage } from './chatMessageVisibility';
import { DB } from './db';

const GROUP_READ_KEY = 'sullyos_group_read_v1';
/** 有群訊息落庫或重讀時發出；離開群聊室後仍在生成的回覆也會經過這裡。 */
export const GROUP_MESSAGES_CHANGED = 'group-messages-changed';
/** 徽章超過 9 就顯示 9+，多讀無益。 */
const COUNT_LIMIT = 10;

/** 群訊息套用私聊同一套來源過濾（系統、見面、通話、內部提示等都不算）。 */
export const isGroupPreviewMessage = (message: Message) => isChatPreviewMessage({ ...message, groupId: undefined });
const isUnreadCandidate = (message: Message) => message.role !== 'user' && isGroupPreviewMessage(message);

const readMarks = (): Map<string, number> => {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(GROUP_READ_KEY) || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
        return new Map(Object.entries(parsed).filter((entry): entry is [string, number] => Number.isFinite(entry[1])));
    } catch {
        return new Map();
    }
};

/** 已讀位置只前進不後退。讀改寫在同一個同步段落內完成，不會蓋掉別的群。 */
export const markGroupRead = (groupId: string, messageId: number) => {
    const marks = readMarks();
    const current = marks.get(groupId);
    if (current !== undefined && current >= messageId) return;
    marks.set(groupId, messageId);
    try {
        localStorage.setItem(GROUP_READ_KEY, JSON.stringify(Object.fromEntries(marks)));
    } catch (error) {
        console.warn('Group read position could not be saved', error);
    }
};

/** 第一次見到的群以當下最新一條為起點，既有對話不算未讀。已有紀錄的群不讀庫。 */
export const ensureGroupReadBaselines = async (groupIds: readonly string[]): Promise<void> => {
    const marks = readMarks();
    await Promise.all(groupIds.filter(id => !marks.has(id)).map(async id => {
        try {
            const { messages } = await DB.getRecentGroupMessagesWithCount(id, 1);
            if (!readMarks().has(id)) markGroupRead(id, messages[0]?.id ?? 0);
        } catch (error) {
            console.warn('Group read baseline could not be set', id, error);
        }
    }));
};

/** 沒有起點時回 0，寧可少報也不把舊對話全算成未讀。 */
export const countGroupUnread = async (groupId: string): Promise<number> => {
    const mark = readMarks().get(groupId);
    if (mark === undefined) return 0;
    return (await DB.getRecentGroupMessagesWithCount(groupId, COUNT_LIMIT, isUnreadCandidate, mark)).messages.length;
};
