// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {LineSettingsPages} from '../components/settings/LineSettings';
import {loadLineChannel, saveLineChannel, EMPTY_LINE_CHANNEL} from './lineChannel';
import {
    deleteAllLineConversationMemories, deleteLineConversationMemory, discardPendingLineMemoryReceipts,
    listLineConversationMemories, type LineConversationMemoryRow,
} from './lineConversationMemory';
import type {APIConfig, CharacterProfile, UserProfile} from '../types';

vi.mock('./lineConversationMemory', () => ({
    deleteAllLineConversationMemories: vi.fn(),
    deleteLineConversationMemory: vi.fn(),
    discardPendingLineMemoryReceipts: vi.fn(),
    listLineConversationMemories: vi.fn(),
}));
vi.mock('./lineSnapshot', () => ({
    migrateLegacyLineMirrors: vi.fn(), syncLineMessages: vi.fn(), uploadCurrentLineSnapshot: vi.fn(),
}));
vi.mock('./lineSnapshotSync', () => ({markLineSnapshotDirty: vi.fn()}));
vi.mock('./lineProvider', () => ({
    resolveLineProvider: vi.fn(), syncLineProvider: vi.fn(), LineProviderSyncError: Error,
}));
vi.mock('./lineProactive', () => ({
    loadLastKnownLineProactiveStatus: vi.fn(), fetchLineProactiveStatus: vi.fn(),
    describeProactiveRunResult: vi.fn(), runLineProactiveNow: vi.fn(), updateLineProactiveConfig: vi.fn(),
}));

const rows = [
    {id:'stored-1',kind:'memory',status:'stored',summary:'常吃的口味',original:'我平常吃微辣',eventAt:1000000},
    {id:'lock-2',kind:'memory',status:'lock',summary:'待處理的收據',original:'重新安排週五',eventAt:2000000},
    {id:'archive-3',kind:'legacy',status:'legacy',summary:'舊紀錄',original:'見面前提醒我',eventAt:null},
] satisfies LineConversationMemoryRow[];
const characters = [{id:'c1',name:'角色一'},{id:'c2',name:'角色二'}] as CharacterProfile[];
let root: Root;
let host: HTMLElement;
const addToast = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.stubGlobal('fetch',vi.fn(async () => { throw new Error('Unexpected network traffic'); }));
    localStorage.clear();
    saveLineChannel({...EMPTY_LINE_CHANNEL, characterId:'c1'});
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(listLineConversationMemories).mockImplementation(async id => id === 'c1' ? rows : []);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});
const activePage = () => host.querySelector<HTMLElement>('.amsg-detail-page:not([hidden])')!;
async function render() {
    await act(async () => {
        root.render(React.createElement(LineSettingsPages, {
            characters, apiConfig:{} as APIConfig, userProfile:{} as UserProfile, addToast, onClose,
        }));
    });
}
async function click(label: string) {
    const b = [...activePage().querySelectorAll('button')].find(el => el.textContent?.trim() === label || el.getAttribute('aria-label') === label);
    expect(b,label).toBeTruthy();
    await act(async () => { b!.click(); });
}

it('opens the real nested LINE settings entry and shows source, archive status and raw quotation', async () => {
    await render();
    expect(listLineConversationMemories).not.toHaveBeenCalled();
    await click('LINE 對話記憶 ›');
    expect(activePage().querySelector('h2')?.textContent).toBe('LINE 對話記憶');
    expect(activePage().textContent).toContain('已封存舊對話');
    expect(activePage().textContent).toContain('等待解除維護鎖定');
    expect(activePage().querySelector('blockquote')?.textContent).toBe('我平常吃微辣');
    const select = activePage().querySelector<HTMLSelectElement>('select')!;
    await act(async () => { select.value = 'c2'; select.dispatchEvent(new Event('change',{bubbles:true})); });
    expect(activePage().textContent).toContain('共 0 筆');
    expect(listLineConversationMemories).toHaveBeenLastCalledWith('c2');
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
});

it('previews the row count, never clears on cancel, and submits exactly the confirmed rows', async () => {
    await render();
    await click('LINE 對話記憶 ›');
    await click('清除全部');
    expect(activePage().textContent).toContain('確定清除 3 筆？');
    expect(deleteAllLineConversationMemories).not.toHaveBeenCalled();
    await click('取消');
    expect(deleteAllLineConversationMemories).not.toHaveBeenCalled();
    await click('清除全部');
    vi.mocked(listLineConversationMemories).mockResolvedValue([]);
    await click('確認清除全部');
    expect(deleteAllLineConversationMemories).toHaveBeenCalledOnce();
    expect(deleteAllLineConversationMemories).toHaveBeenCalledWith('c1',['stored-1','lock-2','archive-3']);
    expect(activePage().textContent).toContain('已清除 3 筆');
});

it('selectively clears just the receipt or archive confirmed by the user', async () => {
    await render();
    await click('LINE 對話記憶 ›');
    await click('刪除：待處理的收據');
    expect(deleteLineConversationMemory).not.toHaveBeenCalled();
    await click('確認清除這一筆');
    expect(deleteLineConversationMemory).toHaveBeenCalledOnce();
    expect(deleteLineConversationMemory).toHaveBeenCalledWith('c1','lock-2');
    expect(deleteAllLineConversationMemories).not.toHaveBeenCalled();
});

it('persists future import opt-out separately from LINE and discards pending work when activated', async () => {
    await render();
    const toggle = activePage().querySelector('[role=switch][aria-label="LINE 對話不寫入記憶"]')!;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await click('LINE 對話不寫入記憶');
    expect(loadLineChannel()).toMatchObject({enabled:true,memoryImportEnabled:false});
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(discardPendingLineMemoryReceipts).toHaveBeenCalledOnce();
    await click('LINE 對話不寫入記憶');
    expect(loadLineChannel()).toMatchObject({enabled:true,memoryImportEnabled:true});
    expect(discardPendingLineMemoryReceipts).toHaveBeenCalledOnce();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
});
