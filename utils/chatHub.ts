/**
 * 整合聊天 App 的工作階段：目前在哪個分頁、從它打開了哪個原生 App。只在記憶體，不持久化。
 * 回到桌面就結束；期間打開的聊天室與群聊都算在裡面，返回時回到原本的分頁。
 */
import { useSyncExternalStore } from 'react';
import { AppID } from '../types';

export type ChatHubTab = 'chats' | 'contacts' | 'moments' | 'me';
export type ChatHubFilter = 'all' | 'private' | 'group';
export interface ChatHubState {
    active: boolean;
    tab: ChatHubTab;
    filter: ChatHubFilter;
    /** 從分頁直接打開的原生 App；聊天室與群聊不必記，工作階段內一律算。 */
    launched: AppID | null;
    /** 直接打開到 App 裡的哪一頁（設定區、子頁、角色）；離開那一頁就回通訊，不先回 App 首頁。 */
    entry: string | null;
}

const idle: ChatHubState = { active: false, tab: 'chats', filter: 'all', launched: null, entry: null };
let state = idle;
const listeners = new Set<() => void>();
const set = (patch: Partial<ChatHubState>) => {
    const next = { ...state, ...patch };
    if ((Object.keys(next) as (keyof ChatHubState)[]).every(key => next[key] === state[key])) return;
    state = next;
    listeners.forEach(notify => notify());
};

export const getChatHub = () => state;
export const setChatHubTab = (tab: ChatHubTab) => set({ tab });
export const setChatHubFilter = (filter: ChatHubFilter) => set({ filter });
/** 在 openApp 之前呼叫：這個 App 關閉時回到目前的分頁。entry 是直接打開的那一頁。 */
export const launchFromChatHub = (appId: AppID, entry: string | null = null) => set({ launched: appId, entry });
/**
 * 點通知進來（私聊、嗶嗶）：當成從通訊的那個分頁打開，返回就回通訊，不回桌面。
 * launched 給非聊天室的 App（嗶嗶）；聊天室與群聊不必記，工作階段內一律算。
 */
export const openViaChatHub = (tab: ChatHubTab, launched: AppID | null = null) =>
    set({ active: true, tab, filter: 'all', launched, entry: null });
/** 這個 App 是從通訊直接打開到哪一頁；不是從通訊打開的回 null。 */
export const chatHubEntry = (appId: AppID) => (state.active && state.launched === appId ? state.entry : null);
/** 直接打開的那一頁已經往下走（例如建好群聊），之後的返回照 App 自己的層級。 */
export const clearChatHubEntry = () => set({ entry: null });

const ROOMS: readonly AppID[] = [AppID.Chat, AppID.GroupChat];
export const isChatHubRoom = (hub: ChatHubState, appId: AppID) => hub.active && ROOMS.includes(appId);
/** 這個 App 關閉時要不要回整合聊天。 */
export const returnsToChatHub = (hub: ChatHubState, appId: AppID) =>
    isChatHubRoom(hub, appId) || (hub.active && hub.launched === appId);

/** 切換 App 後呼叫。打開合併列表代表改走原本的 Message 入口，工作階段到此為止。 */
export const syncChatHubApp = (activeApp: AppID, inboxOpen: boolean) => {
    if (activeApp === AppID.ChatHub) set({ active: true, launched: null, entry: null });
    else if (activeApp === AppID.Launcher || (activeApp === AppID.Chat && inboxOpen)) set(idle);
};

export const useChatHub = () => useSyncExternalStore(
    notify => { listeners.add(notify); return () => { listeners.delete(notify); }; },
    getChatHub,
);
