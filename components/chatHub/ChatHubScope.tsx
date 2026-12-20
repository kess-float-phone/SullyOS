/** 整合聊天的外框：套用深淺色與強調色，並把裡面原生 App 的「關閉」改成回到整合聊天。 */
import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { OSPreviewProvider, useOS } from '../../context/OSContext';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { buildChatHubCss, resolveChatHubAccent, setChatHubTone, useSystemDark } from '../../utils/chatHubTone';

/** 樣式標籤排在聊天室之前：使用者的裝扮 CSS 在聊天室裡面，比重相同時後面的贏。 */
export const ChatHubTone: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { theme } = useOS();
    const dark = useSystemDark();
    const accent = resolveChatHubAccent(theme.chatHubAccent);
    const css = useMemo(() => buildChatHubCss(accent, dark), [accent, dark]);
    useLayoutEffect(() => {
        document.documentElement.dataset.chatHub = dark ? 'dark' : 'light';
        setChatHubTone({ dark, accent });
    }, [dark, accent]);
    useLayoutEffect(() => () => {
        delete document.documentElement.dataset.chatHub;
        setChatHubTone(null);
    }, []);
    return <><style>{css}</style>{children}</>;
};

export const ChatHubReturn: React.FC<{ onReturn: () => void; children: React.ReactNode }> = ({ onReturn, children }) => {
    const os = useOS();
    // 系統返回：先讓裡面的 App 自己收面板，它不處理才回整合聊天。
    const inner = useRef<(() => boolean) | null>(null);
    const value = useMemo(() => ({
        ...os,
        closeApp: onReturn,
        registerBackHandler: (handler: () => boolean) => {
            inner.current = handler;
            return () => { if (inner.current === handler) inner.current = null; };
        },
    }), [os, onReturn]);
    useLocalBackHandler(() => { if (!inner.current?.()) onReturn(); return true; }, -1);
    return <OSPreviewProvider value={value}>{children}</OSPreviewProvider>;
};
