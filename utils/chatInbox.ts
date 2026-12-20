/**
 * 合併聊天列表的開關與來源。只有「一般入口」（桌面圖示、不帶角色的快捷入口）會打開它；
 * 直接進房的深連結照舊呼叫 openApp，不會帶有列表來源。只在記憶體，不持久化。
 */
import { useSyncExternalStore } from 'react';
import type { AppID } from '../types';

let open = false;
/** 目前這間房是從列表進來的：記下它所在的 App，返回時回列表。 */
let room: AppID | null = null;
const listeners = new Set<() => void>();

const set = (nextOpen: boolean, nextRoom: AppID | null) => {
    if (open === nextOpen && room === nextRoom) return;
    open = nextOpen;
    room = nextRoom;
    listeners.forEach(notify => notify());
};

export const openChatInbox = () => set(true, null);
export const closeChatInbox = () => set(false, null);
export const enterChatRoomFromInbox = (appId: AppID) => set(false, appId);
export const isChatInboxOpen = () => open;
const getChatInboxRoom = () => room;

/** 切換 App 後呼叫：列表只存在於聊天 App；離開來源房所在的 App 就忘掉來源。 */
export const syncChatInboxApp = (activeApp: AppID, chatApp: AppID) =>
    set(open && activeApp === chatApp, room === activeApp ? room : null);

export const subscribeChatInbox = (notify: () => void) => {
    listeners.add(notify);
    return () => { listeners.delete(notify); };
};

export const useChatInboxOpen = () => useSyncExternalStore(subscribeChatInbox, isChatInboxOpen);
export const useChatInboxRoom = () => useSyncExternalStore(subscribeChatInbox, getChatInboxRoom);
