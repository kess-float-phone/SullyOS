// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import NovelApp from '../apps/NovelApp';
import SongwritingApp from '../apps/SongwritingApp';
import { songwritingDisplayTw } from './songwritingDisplayTw';
import { getLyricCoWritingStyle, SECTION_LABELS } from './songPrompts';

const fixture = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('../context/OSContext', () => ({
    useOS: () => ({
        novels: [], songs: [], characters: [], characterGroups: [], worldbooks: [],
        userProfile: { name: '合成測試' }, apiConfig: { baseUrl: '', apiKey: '', model: '' },
        addToast: fixture.toast, closeApp: vi.fn(), openApp: vi.fn(),
    }),
}));
vi.mock('../context/MusicContext', () => ({
    useMusic: () => ({ localAlbumSongs: [], current: null }),
}));

let host: HTMLElement, root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    fixture.toast.mockClear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

it('shows the Taiwanese labels and placeholders on the actual Novel settings screen', async () => {
    await act(async () => root.render(React.createElement(NovelApp)));
    const create = Array.from(host.querySelectorAll('button')).find(b => b.querySelector('path[d^="M12 4.5v15"]'));
    expect(create).toBeDefined();
    await act(async () => create!.click());
    expect(host.querySelector('textarea[placeholder="世界觀設定⋯⋯"]')).not.toBeNull();
    expect(host.querySelector('textarea[placeholder="一句話簡介⋯⋯"]')).not.toBeNull();
    expect(host.textContent).toContain('世界觀設定');
});

it('shows Taiwanese controls and genre/mood descriptors on the actual Songwriting create screen', async () => {
    await act(async () => root.render(React.createElement(SongwritingApp)));
    const create = host.querySelector<HTMLButtonElement>('button[title="新建歌詞本"]');
    expect(create).not.toBeNull();
    await act(async () => create!.click());
    expect(host.textContent).toContain('風格');
    expect(host.textContent).toContain('情緒');
    expect(host.textContent).toContain('搖滾');
    expect(host.textContent).toContain('快樂');
    expect(host.textContent).toContain('智慧選配');
});

it('does not rewrite canonical song labels, prompt text, stable keys, or unknown content', () => {
    const preset = getLyricCoWritingStyle('adaptive');
    expect(preset.id).toBe('adaptive');
    expect(preset.label).toBe('智能适配');
    expect(preset.prompt).toContain('先从现有歌词');
    expect(songwritingDisplayTw(preset.label)).toBe('智慧選配');
    expect(SECTION_LABELS['pre-chorus'].label).toBe('导歌');
    expect(songwritingDisplayTw(SECTION_LABELS['pre-chorus'].label)).toBe('導歌');
    expect(songwritingDisplayTw('普通过往【合成内容】')).toBe('普通过往【合成内容】');
    expect(songwritingDisplayTw('__proto__')).toBe('__proto__');
});
