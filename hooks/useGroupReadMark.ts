import { useEffect, useState } from 'react';
import type { Message } from '../types';
import { markGroupRead } from '../utils/groupUnread';

/**
 * 群未讀：畫面載入到哪一條就讀到哪一條。groupId 只在停留於聊天室時傳入。
 * 從合併列表直達群設定時呼叫回傳的 setter(true)：設定關閉、真正看到聊天室後才推進已讀；
 * 在聊天室裡自己打開設定不受影響。
 */
export function useGroupReadMark(groupId: string | undefined, messages: readonly Message[], settingsOpen: boolean) {
    const [openedForSettings, setOpenedForSettings] = useState(false);
    const held = openedForSettings && settingsOpen;

    // 設定關過一次就結束直達狀態，之後在房內再開設定照常算已讀。
    useEffect(() => {
        if (openedForSettings && !settingsOpen) setOpenedForSettings(false);
    }, [openedForSettings, settingsOpen]);

    useEffect(() => {
        if (!groupId || held) return;
        // 切群瞬間 messages 可能還是上一群的，只認本群的訊息。
        const lastId = messages.reduce((max, m) => m.groupId === groupId && m.id > max ? m.id : max, 0);
        if (lastId > 0) markGroupRead(groupId, lastId);
    }, [messages, groupId, held]);

    return setOpenedForSettings;
}
