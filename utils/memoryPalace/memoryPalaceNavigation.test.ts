// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MemoryPalaceApp from '../../apps/MemoryPalaceApp';
import { MemoryNodeDB } from './db';
import type { MemoryNode } from './types';

const addToast = vi.fn();
const remoteConfig = { enabled: false, initialized: false, supabaseUrl: 'https://private-project.invalid', supabaseAnonKey: 'private-key' };
const { trackEvent } = vi.hoisted(() => ({ trackEvent: vi.fn() }));
vi.mock('../analytics', async importOriginal => ({ ...await importOriginal<typeof import('../analytics')>(), trackEvent }));
const mockChar = {
    id: 'char_nav_test',
    name: '阿泽',
    avatar: '',
    memoryPalaceEnabled: true,
    personalityStyle: 'narrative',
};

vi.mock('../../context/OSContext', () => ({
    useOS: () => ({
        activeCharacterId: mockChar.id,
        characters: [mockChar],
        updateCharacter: vi.fn(),
        setActiveCharacterId: vi.fn(),
        closeApp: vi.fn(),
        apiPresets: [],
        userProfile: { name: '小夏' },
        memoryPalaceConfig: {
            embedding: { baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'm', dimensions: 4 },
            lightLLM: { baseUrl: '', apiKey: '', model: '' },
            rerank: { enabled: false, baseUrl: '', apiKey: '', model: '', topN: 5 },
            relativeTimeAnnotations: false,
        },
        updateMemoryPalaceConfig: vi.fn(),
        remoteVectorConfig: remoteConfig,
        updateRemoteVectorConfig: vi.fn(),
        addToast,
        apiConfig: { baseUrl: '', apiKey: '', model: '' },
        characterGroups: [],
        groups: [],
        realtimeConfig: {},
    }),
}));

vi.mock('../../components/os/TokenImg', () => ({
    default: () => null,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeNode(id: string, content: string, createdAt: number, extra: Partial<MemoryNode> = {}): MemoryNode {
    return {
        id,
        charId: mockChar.id,
        content,
        room: 'bedroom',
        tags: ['旧标签'],
        importance: 7,
        mood: 'tender',
        embedded: true,
        createdAt,
        lastAccessedAt: createdAt,
        accessCount: 0,
        pinnedUntil: null,
        eventBoxId: null,
        ...extra,
    };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function findClickableByText(text: string): HTMLElement {
    const all = Array.from(host.querySelectorAll<HTMLElement>('*'));
    const match = all.reverse().find(el => el.textContent?.trim() === text || el.textContent?.includes(text));
    if (!match) throw new Error(`Element not found for text: ${text}`);
    return match;
}

beforeEach(() => {
    vi.clearAllMocks();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    remoteConfig.enabled = remoteConfig.initialized = false;
    vi.unstubAllGlobals();
});

describe('MemoryPalaceApp list scroll preservation and return sync', () => {
    it('restores scrollTop and reflects edited metadata when returning from memory detail to all memories', async () => {
        const n1 = makeNode('nav_n1', '第一条夏夜散步记忆', new Date(2026, 6, 15, 12, 0).getTime());
        const n2 = makeNode('nav_n2', '第二条海边烟花记忆', new Date(2026, 6, 1, 12, 0).getTime());
        await MemoryNodeDB.saveMany([n1, n2]);

        await act(async () => {
            root.render(React.createElement(MemoryPalaceApp));
        });

        // 从角色选择进入阿泽的宫殿概览，再打开「查看全部记忆」
        await act(async () => {
            findClickableByText('阿泽').click();
        });
        await act(async () => {
            findClickableByText('檢視全部記憶').click();
        });

        const allScroll = host.querySelector<HTMLDivElement>('[data-mp-scroll-view="all"]');
        expect(allScroll).not.toBeNull();
        allScroll!.scrollTop = 420;
        act(() => {
            allScroll!.dispatchEvent(new Event('scroll'));
        });

        // 点进第二条记忆详情，确认详情使用独立滚动容器且起始为 0
        await act(async () => {
            findClickableByText('第二条海边烟花记忆').click();
        });
        const detailScroll = host.querySelector<HTMLDivElement>('[data-mp-scroll-view="memory"]');
        expect(detailScroll).not.toBeNull();
        expect(detailScroll!.scrollTop).toBe(0);

        // 编辑标签并保存（不改正文，不触发 Embedding API）
        await act(async () => {
            findClickableByText('編輯').click();
        });
        const tagInput = host.querySelector<HTMLInputElement>('input[placeholder*="標籤1"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(tagInput, '烟花, 纪念日');
            tagInput.dispatchEvent(new Event('input', { bubbles: true }));
            tagInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await act(async () => {
            findClickableByText('儲存變更').click();
            // IndexedDB persists the edit asynchronously; wait for the actual success signal.
            await vi.waitFor(() => expect(addToast).toHaveBeenCalledWith('記憶設定已儲存', 'success'), {
                timeout: 2_000,
            });
        });

        expect((await MemoryNodeDB.getById(n2.id))?.tags).toEqual(['烟花', '纪念日']);

        // 左上角返回「全部记忆」：滚动位置仍为 420，且新标签立即展示在列表中
        await act(async () => {
            host.querySelector<HTMLElement>('button[aria-label="返回全部記憶"]')!.click();
        });

        const restoredScroll = host.querySelector<HTMLDivElement>('[data-mp-scroll-view="all"]');
        expect(restoredScroll).not.toBeNull();
        expect(restoredScroll!.scrollTop).toBe(420);
        expect(host.textContent).toContain('纪念日');
    });

    it('顯示台灣繁中的房間與便利貼標籤，不改已儲存的房間 ID 或回憶正文', async () => {
        const content = '這段回憶是原本的繁體正文，不能改。';
        const pinned = makeNode('nav_tw_pinned', content, Date.now(), {
            room: 'living_room',
            pinnedUntil: Date.now() + 86_400_000,
        });
        await MemoryNodeDB.saveMany([pinned]);
        await act(async () => { root.render(React.createElement(MemoryPalaceApp)); });
        await act(async () => { findClickableByText(mockChar.name).click(); });

        const overview = host.querySelector('[data-mp-scroll-view="palace"]');
        for (const expected of [
            '客廳', '臥室', '書房', '小夏的房間', '自我房間', '閣樓', '窗台',
            '日常閒聊、近期互動', '親密情感、深層羈絆', '工作學習、技能成長',
            '使用者個人資料、習慣', '角色自我認同、演變', '未消化的困惑、潛意識', '期盼、目標、憧憬',
        ]) expect(overview?.textContent).toContain(expected);
        expect(overview?.textContent).not.toContain('客厅');
        expect(findClickableByText(content).parentElement?.textContent).toContain('客廳');
        expect((await MemoryNodeDB.getById(pinned.id))).toMatchObject({ room: 'living_room', content });
    });

    it('returns to palace overview with preserved scroll when opening a sticky note from overview', async () => {
        const pinned = makeNode(
            'nav_pinned',
             '便利贴里的约定事项',
            new Date(2026, 10, 10, 12, 0).getTime(),
            { pinnedUntil: Date.now() + 7 * 24 * 3600 * 1000 },
        );
        await MemoryNodeDB.saveMany([pinned]);

        await act(async () => {
            root.render(React.createElement(MemoryPalaceApp));
        });
        await act(async () => {
            findClickableByText('阿泽').click();
        });

        const palaceScroll = host.querySelector<HTMLDivElement>('[data-mp-scroll-view="palace"]');
        expect(palaceScroll).not.toBeNull();
        palaceScroll!.scrollTop = 260;
        act(() => {
            palaceScroll!.dispatchEvent(new Event('scroll'));
        });

        await act(async () => {
            findClickableByText('便利贴里的约定事项').click();
        });

        expect(host.querySelector('button[aria-label="返回記憶宮殿"]')).not.toBeNull();
        await act(async () => {
            host.querySelector<HTMLElement>('button[aria-label="返回記憶宮殿"]')!.click();
        });

        const restoredPalace = host.querySelector<HTMLDivElement>('[data-mp-scroll-view="palace"]');
        expect(restoredPalace).not.toBeNull();
        expect(restoredPalace!.scrollTop).toBe(260);
        expect(host.textContent).toContain('阿泽 的記憶宮殿');
    });
});

it('远程设置保留上传进度、错误原因和未尝试数量，统计只发送固定结果', async () => {
    remoteConfig.enabled = remoteConfig.initialized = true;
    await MemoryNodeDB.saveVectorizedMany(Array.from({ length: 101 }, (_, index) => {
        const node = makeNode('upload-' + index, '隐私正文', 1000);
        return { node, vector: { memoryId: node.id, charId: node.charId, vector: [1, 0], dimensions: 2 } };
    }));
    let rejectPage!: (res: Response) => void;
    const pendingPage = new Promise<Response>(resolve => { rejectPage = resolve; });
    const http = vi.fn().mockResolvedValueOnce(new Response(null, { status: 201 })).mockReturnValueOnce(pendingPage);
    vi.stubGlobal('fetch', http);
    await act(async () => { root.render(React.createElement(MemoryPalaceApp)); });
    act(() => host.querySelector<HTMLElement>('[title="記憶宮殿全域設定（API 等）"]')!.click());
    act(() => findClickableByText('同步本機向量到遠端').click());
    await act(async () => { await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(2)); });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('成功 50 · 失敗 0 · 上傳中 50 · 尚未嘗試 1');
    await act(async () => {
        rejectPage(Response.json({ code: '42501', message: '隐私正文' }, { status: 403 }));
        await vi.waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.stringContaining('同步結束'), 'error'));
    });
    const summary = host.querySelector('[role="status"]')?.textContent;
    expect(summary).toContain('成功 50 · 失敗 50 · 尚未嘗試 1');
    expect(summary).toContain('42501');
    expect(summary).toContain('读写权限');
    expect(trackEvent.mock.calls.filter(([name]) => name.includes('记忆向量'))).toEqual([
        ['同步记忆向量到云端'], ['记忆向量同步结果', { 结果: '部分完成' }],
    ]);
});
