// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Settings from '../apps/Settings';
import { requestSettingsFocus } from './settingsNavigation';
import type { APIConfig } from '../types';

vi.mock('../context/OSContext', () => ({ useOS: () => context }));
vi.mock('../components/os/Modal', () => ({ default: () => null }));
vi.mock('../components/settings/VersionInfo', () => ({ default: () => null }));
vi.mock('../components/settings/StorageUsagePanel', () => ({ default: () => null }));
vi.mock('../components/settings/ActiveMsgGlobalSettingsModal', () => ({ default: () => null }));
vi.mock('../components/settings/PushVapidSettingsModal', () => ({ PushVapidSettingsModal: () => null }));
vi.mock('../components/settings/ApiCallLogModal', () => ({ default: () => null }));
vi.mock('./avatarModelBackup', () => ({ getAvatarModelBackupInventory: async () => ({ models: [], totalBytes: 0 }) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let context: any;
let saved: APIConfig;
const container = document.createElement('div');
document.body.append(container); // 挂进文档才能聚焦输入框
const root = createRoot(container);
function Harness() {
    const [apiConfig, setApiConfig] = useState(saved);
    context = {
        isDataLoaded: true,
        apiConfig, updateApiConfig: (patch: Partial<APIConfig>) => {
            saved = { ...saved, ...patch };
            localStorage.setItem('os_api_config', JSON.stringify(saved));
            setApiConfig(saved);
        },
        theme: {}, realtimeConfig: {}, cloudBackupConfig: {}, characters: [], groups: [],
        userProfile: {}, apiPresets: [], availableModels: [], sysOperation: { status: 'idle' },
        addToast: vi.fn(),
    };
    return createElement(Settings);
}
function visionSection() {
    return Array.from(container.querySelectorAll('section')).find(section => section.matches('[data-guide="api"]'))!;
}
async function openVision() {
    // 识图是「API 配置」卡片里的一个页签；卡片可能已被首次引导展开
    if (!visionSection().querySelector('[role="tab"]')) await act(async () => { visionSection().querySelector('button')!.click(); });
    const tab = Array.from(visionSection().querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(node => node.textContent?.startsWith('圖片辨識'))!;
    await act(async () => { tab.click(); });
}
afterEach(async () => { await act(async () => { root.render(null); }); vi.restoreAllMocks(); });

describe('识图设置开关', () => {
    it('首次配置未填完整时不接入，关闭也保留尚未保存的输入', async () => {
        saved = { baseUrl: 'https://main.test/v1', apiKey: 'main-key', model: 'main' };
        await act(async () => { root.render(createElement(Harness)); });
        await openVision();
        await act(async () => { visionSection().querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
        expect(saved.visionApi?.enabled).not.toBe(true);
        expect(visionSection().textContent).toContain('未啟用');
        const urlInput = visionSection().querySelector<HTMLInputElement>('input[type="text"]')!;
        await act(async () => {
            // ApiInput 只接受聚焦状态下的输入（挡浏览器自动填充），先像用户一样点进输入框
            urlInput.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(urlInput, 'https://draft.test/v1');
            urlInput.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { visionSection().querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
        expect(saved.visionApi?.enabled).toBe(false);
        expect(urlInput.value).toBe('https://draft.test/v1');
    });

    it('关掉立即改变徽标并落盘，重新打开设置保持关闭，凭据保留', async () => {
        saved = { baseUrl: 'https://main.test/v1', apiKey: 'main-key', model: 'main',
            visionApi: { enabled: true, baseUrl: 'https://vision.test/v1', apiKey: 'vision-key', model: 'vision' } };
        await act(async () => { root.render(createElement(Harness)); });
        await openVision();
        expect(visionSection().textContent).toContain('已啟用');
        await act(async () => { visionSection().querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
        expect(visionSection().querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false');
        expect(visionSection().textContent).toContain('未啟用');
        expect(JSON.parse(localStorage.getItem('os_api_config')!).visionApi).toEqual({
            enabled: false, baseUrl: 'https://vision.test/v1', apiKey: 'vision-key', model: 'vision',
        });
        await act(async () => { root.render(null); });
        await act(async () => { root.render(createElement(Harness)); });
        await openVision();
        expect(visionSection().querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false');
        await act(async () => { visionSection().querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
        expect(saved.visionApi?.enabled).toBe(true);
        expect(visionSection().textContent).toContain('已啟用');
        expect(saved.model).toBe('main');
    });
});

it('沿用 API 程式入口，不依賴畫面標題，也能直接開啟圖片辨識', async () => {
    saved = { baseUrl: 'https://main.test/v1', apiKey: 'test-only', model: 'main' };
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true });
    try {
        requestSettingsFocus('vision');
        await act(async () => { root.render(createElement(Harness)); });
        expect(visionSection().querySelector('h2')?.textContent).toBe('API 設定');
        expect(visionSection().querySelector('[data-vision-settings]')).toBeTruthy();
        expect(visionSection().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('圖片辨識');
        await act(async () => { requestSettingsFocus('api'); });
        expect(visionSection().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('對話');
    } finally {
        if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
        else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
});

it('決策模型顯示台灣用詞，儲存時仍採用原有用途識別值', async () => {
    saved = {
        baseUrl: 'https://main.test/v1', apiKey: 'main-test-only', model: 'main',
        decisionApi: { baseUrl: '', apiKey: 'decision-test-only', model: '', format: 'gemini' },
    };
    await act(async () => { root.render(createElement(Harness)); });
    if (!visionSection().querySelector('[role="tab"]')) {
        await act(async () => { visionSection().querySelector('button')!.click(); });
    }
    const decisionTab = Array.from(visionSection().querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        .find(tab => tab.textContent === '決策模型')!;
    await act(async () => { decisionTab.click(); });
    const memoryUse = visionSection().querySelector<HTMLButtonElement>('[role="switch"][aria-label="記憶關聯"]')!;
    expect(memoryUse.getAttribute('aria-checked')).toBe('true');
    await act(async () => { memoryUse.click(); });
    expect(saved.decisionApi?.uses).toEqual({ memoryLinks: false });
    expect(saved.decisionApi?.format).toBe('gemini');
    expect(saved.model).toBe('main');
});
