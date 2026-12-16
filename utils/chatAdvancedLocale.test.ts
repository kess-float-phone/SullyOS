// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChatModals from '../components/chat/ChatModals';
import MessageItem from '../components/chat/MessageItem';
import { PRESET_THEMES } from '../components/chat/ChatConstants';
import { DEFAULT_CHAT_INPUT_PREFERENCES } from './chatInputPreferences';
import type { Message } from '../types';

let host: HTMLElement, root: Root;
beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const click = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click());
const role = { id: 'role', name: '測試角色', description: '', avatar: '', memories: [] };
const noop = () => {};
const base = {
    modalType: 'chat-settings', activeCharacter: role, settingsContextLimit: 50,
    messages: [], archivePrompts: [], settingsInputPreferences: DEFAULT_CHAT_INPUT_PREFERENCES,
    setModalType: noop, isMemoryPalaceEnabled: true,
} as React.ComponentProps<typeof ChatModals>;
const itemProps = {
    activeTheme: PRESET_THEMES.default, charName: '測試角色', charAvatar: '', userAvatar: '',
    isFirstInGroup: true, isLastInGroup: true, selectionMode: false, isSelected: false,
    onLongPress: noop, onReply: noop, onToggleSelect: noop,
};

it('updates private chat options using the same keys from the Traditional settings and retains old style hooks', () => {
    const save = vi.fn(), toggle = vi.fn();
    act(() => root.render(React.createElement(ChatModals, { ...base, onSaveSettings: save, onToggleContextSuite: toggle })));
    expect(host.querySelector('h3')?.textContent).toBe('聊天設定');
    const section = host.querySelector('[data-chat-settings-key="memory"]')!;
    expect(section.getAttribute('data-chat-settings-section')).toBe('上下文与记忆');
    expect(section.textContent).toContain('上下文與記憶');
    click('[data-chat-settings-key="memory"] > button');
    expect(section.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
    click('[role="switch"][aria-label="智慧語境"]');
    expect(toggle).toHaveBeenCalledOnce();
    const saveButton = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '儲存設定')!;
    act(() => saveButton.click());
    expect(save).toHaveBeenCalledOnce();
});

it('clears the same reading boundary in the localized history modal', () => {
    const clear = vi.fn();
    act(() => root.render(React.createElement(ChatModals, { ...base, modalType: 'history-manager', onSetHistoryStart: clear })));
    expect(host.textContent).toContain('AI 原文讀取範圍');
    const clearButton = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '清除閱讀起點')!;
    act(() => clearButton.click());
    expect(clear).toHaveBeenCalledWith(undefined);
});

it.each([['.sully-chat-transfer-accept', 'accepted'], ['.sully-chat-transfer-return', 'returned']])(
    'uses the same transfer action for %s and preserves the original note', (selector, action) => {
        const resolve = vi.fn();
        const message: Message = { id: 12, charId: role.id, role: 'assistant', type: 'transfer', content: '原始转账', timestamp: 100,
            metadata: { amount: 10, note: '用户原文，不改写', status: 'pending' } };
        act(() => root.render(React.createElement(MessageItem, { ...itemProps, msg: message, onResolveTransfer: resolve })));
        click('.sully-chat-transfer-card');
        const dialog = host.querySelector('[role="dialog"][aria-label="轉帳明細"]')!;
        expect(dialog.textContent).toContain('用户原文，不改写');
        expect(dialog.textContent).toContain('等待對方處理');
        click(selector);
        expect(resolve).toHaveBeenCalledWith(message, action);
    },
);

it('presents Traditional subtitle settings without translating the stored selection value', () => {
    const setMode = vi.fn();
    act(() => root.render(React.createElement(ChatModals, {
        ...base, translationEnabled: true, translationExpanded: false, onSetTranslationMode: setMode,
    })));
    click('[data-chat-settings-key="voice"] > button');
    const radio = host.querySelector<HTMLInputElement>('input[aria-label="外掛字幕"]')!;
    expect(radio.value).toBe('subtitle');
    act(() => radio.click());
    expect(setMode).toHaveBeenCalledWith('subtitle');
});
