// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 聚焦测试：设置页「背景运行」开关的接线，不测 audioKeepAlive 本身
// （那是 utils/audioKeepAlive.test.ts 的范围）。
// audioKeepAlive 在模块加载时把开关读进内存缓存，所以每个用例都用
// resetModules + 动态 import 重新加载，模拟重开应用。

let host: HTMLDivElement;
let root: Root;

async function renderSetting() {
    const { default: AudioKeepAliveSetting } = await import('../components/settings/AudioKeepAliveSetting');
    await act(async () => {
        root.render(React.createElement(AudioKeepAliveSetting));
    });
}

function switchButton(): HTMLButtonElement {
    const button = host.querySelector<HTMLButtonElement>('button[role="switch"]');
    expect(button, 'Missing audio keep-alive switch').toBeTruthy();
    return button!;
}

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.resetModules();
    localStorage.clear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
});

describe('背景运行开关（设置页）', () => {
    it('没存过值时默认开启', async () => {
        await renderSetting();
        expect(switchButton().getAttribute('aria-checked')).toBe('true');
    });

    it('切到关会调 setAudioKeepAliveEnabled(false) 且值会持久化', async () => {
        await renderSetting();
        await act(async () => { switchButton().click(); });
        expect(switchButton().getAttribute('aria-checked')).toBe('false');
        expect(localStorage.getItem('audioKeepAliveEnabled')).toBe('false');
        const { isAudioKeepAliveEnabled } = await import('../utils/audioKeepAlive');
        expect(isAudioKeepAliveEnabled()).toBe(false);
    });

    it('重开后读回关闭状态', async () => {
        localStorage.setItem('audioKeepAliveEnabled', 'false');
        await renderSetting();
        expect(switchButton().getAttribute('aria-checked')).toBe('false');
    });
});
