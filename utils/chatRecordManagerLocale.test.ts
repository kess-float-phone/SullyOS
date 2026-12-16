// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import ChatRecordManager from '../components/chat/ChatRecordManager';
import { countChatRecords, readChatRecordPage } from './chatRecordManagement';
import { shareOrDownloadFile } from './shareExport';
import type { Message } from '../types';
vi.mock('./chatRecordManagement', () => ({ countChatRecords: vi.fn(), readChatRecordPage: vi.fn(), importChatRecordText: vi.fn(), parseChatRecordText: vi.fn() }));
vi.mock('./shareExport', () => ({ shareOrDownloadFile: vi.fn() }));
it('opens the localized chat record manager without rewriting displayed or exported content', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const owner = { id: 'test', group: false };
    const note = '用户记录保持原样';
    const message: Message = { id: 1, charId: owner.id, type: 'text', role: 'assistant', timestamp: 1, content: note };
    vi.mocked(countChatRecords).mockResolvedValue(1);
    vi.mocked(readChatRecordPage).mockResolvedValue({ messages: [message], hasMore: false });
    vi.mocked(shareOrDownloadFile).mockResolvedValue('downloaded');
    const click = async (label: string) => {
        const button = [...host.querySelectorAll('button')].find(el => el.textContent === label)!;
        await act(async () => button.click());
    };
    try {
        await act(async () => root.render(React.createElement(ChatRecordManager, {
            owner, name: '測試', onClose: vi.fn(), onImported: vi.fn(),
        })));
        expect(host.textContent).toContain('共 1 則');
        await click('匯出聊天記錄');
        expect(shareOrDownloadFile).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining(note), shareTitle: '聊天記錄' }));
        expect(host.textContent).toContain('聊天記錄已匯出');
        await click('查看聊天記錄');
        expect(readChatRecordPage).toHaveBeenCalledWith(owner, undefined);
        expect(host.textContent).toContain('每頁 50 則');
        expect(host.querySelector('article')?.textContent).toContain(note);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
