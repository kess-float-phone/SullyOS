/**
 * 合併聊天列表的置頂。存的是列的鍵（`c:角色id`／`g:群id`）。
 * 這個鍵不在 userSpaces 的共用名單裡，所以各使用者空間各存一份。
 */
const CHAT_PINS_KEY = 'sullyos_chat_pins_v1';

export const readChatPins = (): string[] => {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(CHAT_PINS_KEY) || '[]');
        return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : [];
    } catch {
        return [];
    }
};

/** 回傳切換後的清單；寫不進儲存空間時，本次畫面仍照新清單顯示。 */
export const toggleChatPin = (pins: readonly string[], key: string): string[] => {
    const next = pins.includes(key) ? pins.filter(pin => pin !== key) : [...pins, key];
    try {
        localStorage.setItem(CHAT_PINS_KEY, JSON.stringify(next));
    } catch (error) {
        console.warn('Chat pins could not be saved', error);
    }
    return next;
};
