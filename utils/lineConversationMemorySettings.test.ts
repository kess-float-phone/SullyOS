// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {LineSettingsPages} from '../components/settings/LineSettings';
import {loadLineChannel, saveLineChannel, EMPTY_LINE_CHANNEL} from './lineChannel';
import {
    deleteAllLineConversationMemories, deleteLineConversationMemories, deleteLineConversationMemory,
    discardPendingLineMemoryReceipts, excludeLineConversationMemories, includeLineConversationMemories, listLineConversationMemories,
    type LineConversationMemoryRow,
} from './lineConversationMemory';
import type {APIConfig, CharacterProfile, UserProfile} from '../types';

vi.mock('./lineConversationMemory', async importOriginal => {
    const {groupLineConversationRuns, canExcludeLineConversationMemory, canIncludeLineConversationMemory} = await importOriginal<typeof import('./lineConversationMemory')>();
    return {
        groupLineConversationRuns, canExcludeLineConversationMemory, canIncludeLineConversationMemory,
        deleteAllLineConversationMemories: vi.fn(),
        deleteLineConversationMemories: vi.fn(),
        deleteLineConversationMemory: vi.fn(),
        discardPendingLineMemoryReceipts: vi.fn(),
        excludeLineConversationMemories: vi.fn(),
        includeLineConversationMemories: vi.fn(),
        listLineConversationMemories: vi.fn(),
    };
});
const os = vi.hoisted(() => ({characters: [] as CharacterProfile[], updateCharacter: vi.fn()}));
vi.mock('../context/OSContext', () => ({useOS: () => os}));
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
    os.characters = characters;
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
async function expandRun(count: number) {
    const b = [...activePage().querySelectorAll('button')].find(el => el.textContent?.includes(`期間有 ${count} 則 LINE 訊息`));
    expect(b,'run '+count).toBeTruthy();
    await act(async () => { b!.click(); });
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
    expect(activePage().querySelector('blockquote')?.textContent).toBe('見面前提醒我');
    expect(activePage().textContent).not.toContain('等待解除維護鎖定');
    await expandRun(2);
    expect(activePage().textContent).toContain('等待解除維護鎖定');
    expect(activePage().querySelectorAll('blockquote')[0]?.textContent).toBe('我平常吃微辣');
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
    await expandRun(2);
    await click('刪除：待處理的收據');
    expect(deleteLineConversationMemory).not.toHaveBeenCalled();
    await click('確認清除這一筆');
    expect(deleteLineConversationMemory).toHaveBeenCalledOnce();
    expect(deleteLineConversationMemory).toHaveBeenCalledWith('c1','lock-2');
    expect(deleteAllLineConversationMemories).not.toHaveBeenCalled();
});

it('folds a run without loading anything and deletes only the checked rows', async () => {
    await render();
    await click('LINE 對話記憶 ›');
    expect(listLineConversationMemories).toHaveBeenCalledOnce();
    await click('選取這 2 則 LINE 訊息');
    expect(activePage().textContent).toContain('已選 2 筆');
    await expandRun(2);
    await click('選取：常吃的口味');
    expect(activePage().textContent).toContain('已選 1 筆');
    await click('選取：舊紀錄');
    await click('刪除所選');
    expect(activePage().textContent).toContain('確定清除所選的 2 筆？');
    vi.mocked(listLineConversationMemories).mockResolvedValue([rows[0]]);
    await click('確認清除所選');
    expect(deleteLineConversationMemories).toHaveBeenCalledWith('c1',['lock-2','archive-3']);
    expect(activePage().textContent).toContain('已清除 2 筆');
    expect(activePage().textContent).not.toContain('已選');
    expect(listLineConversationMemories).toHaveBeenCalledTimes(2);
});

it('offers exclusion only on memory receipts and confirms before excluding one', async () => {
    await render();
    await click('LINE 對話記憶 ›');
    await expandRun(2);
    expect(activePage().querySelector('[aria-label="排除記憶：舊紀錄"]')).toBeNull();
    await click('排除記憶：常吃的口味');
    expect(activePage().textContent).toContain('原文和聊天記錄會保留');
    expect(excludeLineConversationMemories).not.toHaveBeenCalled();
    await click('確認排除');
    expect(excludeLineConversationMemories).toHaveBeenCalledWith('c1',['stored-1']);
    expect(deleteLineConversationMemory).not.toHaveBeenCalled();
    expect(activePage().textContent).toContain('已把這筆排除在記憶外');
});

it('excludes a checked batch, counting only rows that can be excluded', async () => {
    await render();
    await click('LINE 對話記憶 ›');
    await click('全選');
    expect(activePage().textContent).toContain('已選 3 筆');
    await click('排除所選（2）');
    expect(activePage().textContent).toContain('確定把所選的 2 筆排除在記憶外？');
    await click('確認排除');
    expect(excludeLineConversationMemories).toHaveBeenCalledWith('c1',['stored-1','lock-2']);
    expect(activePage().textContent).toContain('已把 2 筆排除在記憶外');
    expect(activePage().textContent).not.toContain('已選');
});

it('restores an excluded row and leaves rows the import setting skipped alone', async () => {
    vi.mocked(listLineConversationMemories).mockResolvedValue([
        {id:'excluded-1',kind:'memory',status:'opted_out',summary:'',original:'【LINE 私訊・使用者引文】\n改天再說',eventAt:1000000},
        {id:'skipped-2',kind:'memory',status:'opted_out',summary:'',original:null,eventAt:9000000},
    ]);
    await render();
    await click('LINE 對話記憶 ›');
    expect(activePage().textContent).toContain('已排除記憶');
    expect(activePage().textContent).toContain('設定為不匯入');
    expect(activePage().querySelectorAll('[aria-label^="恢復記憶："]')).toHaveLength(1);
    await click('恢復記憶：LINE 對話');
    expect(activePage().textContent).toContain('已移除的舊記憶不會回來');
    await click('確認恢復');
    expect(includeLineConversationMemories).toHaveBeenCalledWith('c1',['excluded-1']);
    expect(activePage().textContent).toContain('已恢復 1 筆');
});

it('filters by day and selects only that day', async () => {
    const at = (key: string, hour: number) => new Date(`${key}T${String(hour).padStart(2,'0')}:00:00`).getTime();
    vi.mocked(listLineConversationMemories).mockResolvedValue([
        {id:'a',kind:'memory',status:'stored',summary:'週五晚上',original:null,eventAt:at('2026-12-12',22)},
        {id:'b',kind:'memory',status:'stored',summary:'週五早上',original:null,eventAt:at('2026-12-12',8)},
        {id:'c',kind:'memory',status:'stored',summary:'週四',original:null,eventAt:at('2026-12-11',23)},
    ]);
    await render();
    await click('LINE 對話記憶 ›');
    const date = activePage().querySelector<HTMLInputElement>('input[type=date]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(date,'2026-12-12');
        date.dispatchEvent(new Event('input',{bubbles:true}));
    });
    expect(activePage().textContent).toContain('2026-12-12 有 2 筆，共 3 筆');
    expect(activePage().textContent).toContain('週五晚上');
    expect(activePage().textContent).not.toContain('週四');
    await click('全選這天');
    await click('刪除所選');
    await click('確認清除所選');
    expect(deleteLineConversationMemories).toHaveBeenCalledWith('c1',['a','b']);
    await click('看全部');
    expect(activePage().textContent).toContain('週四');
});

it('saves how LINE messages show in this character\'s private chat', async () => {
    os.characters = [{id:'c1',name:'角色一',lineChatDisplay:'hide'}] as CharacterProfile[];
    await render();
    await click('LINE 對話記憶 ›');
    const select = activePage().querySelector<HTMLSelectElement>('select[aria-label="私聊裡 LINE 訊息的顯示方式"]')!;
    expect(select.value).toBe('hide');
    await act(async () => { select.value = 'full'; select.dispatchEvent(new Event('change',{bubbles:true})); });
    expect(os.updateCharacter).toHaveBeenCalledWith('c1',{lineChatDisplay:'full'});
    expect(listLineConversationMemories).toHaveBeenCalledTimes(1);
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
