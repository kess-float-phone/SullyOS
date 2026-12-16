// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const osContext: any = {
    closeApp: vi.fn(),
    apiConfig: {},
    addToast: vi.fn(),
    updateCharacter: vi.fn(),
    activeCharacterId: 'char-a',
    characters: [
        { id: 'char-a', name: '小明', voiceProfile: { voiceId: 'voice-a', voiceName: 'A 声' } },
        { id: 'char-b', name: '小红', voiceProfile: { timberWeights: [{ voice_id: 'voice-b1', weight: 60 }, { voice_id: 'voice-b2', weight: 40 }] } },
    ],
};
vi.mock('../../context/OSContext', () => ({ useOS: () => osContext }));

import VoiceDesignerApp from '../../apps/VoiceDesignerApp';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

const summaryText = () => host.textContent?.match(/已填聲線 \d+ \/ 共 \d+/)?.[0] ?? '';

it('声线计数只数填了音色编号的，空槽只算进总数', () => {
    osContext.activeCharacterId = 'char-a';
    act(() => root.render(React.createElement(VoiceDesignerApp)));
    expect(summaryText()).toBe('已填聲線 1 / 共 1');
    const addButton = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('加聲線'))!;
    act(() => addButton.click());
    expect(summaryText()).toBe('已填聲線 1 / 共 2');
});

it('切换角色后声线配方按新角色重新读取', () => {
    osContext.activeCharacterId = 'char-a';
    act(() => root.render(React.createElement(VoiceDesignerApp)));
    expect(summaryText()).toBe('已填聲線 1 / 共 1');
    osContext.activeCharacterId = 'char-b';
    act(() => root.render(React.createElement(VoiceDesignerApp)));
    expect(summaryText()).toBe('已填聲線 2 / 共 2');
    expect(host.textContent).toContain('為「小红」設計聲線');
});
