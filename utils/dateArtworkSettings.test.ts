// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import DateArtworkSettings from '../components/date/DateArtworkSettings';

const mocks = vi.hoisted(() => ({ update: vi.fn(), toast: vi.fn(), process: vi.fn(async () => new Blob(['image'])), put: vi.fn(async () => 'blobref:test-image') }));
vi.mock('../context/OSContext', () => ({ useOS: () => ({ updateCharacter: mocks.update, addToast: mocks.toast }) }));
vi.mock('../hooks/useConfirmDialog', () => ({ useConfirmDialog: () => ({ requestConfirm: async () => true, confirmDialog: null }) }));
vi.mock('./file', () => ({ processImageToBlob: mocks.process }));
vi.mock('./blobRef', () => ({ putImageBlob: mocks.put }));
vi.mock('../components/os/TokenImg', () => ({ default: () => null }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('在同一区管理默认/皮肤情绪，圖片連結和本地上传写入正确目标并保留其他素材', async () => {
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    let saved: any;
    function Harness() {
        const [char, setChar] = useState({ id: 'art', name: '角色', sprites: { normal: 'original', chibi: 'room-image' }, customDateSprites: ['excited'],
            dateSkinSets: [{ id: 'winter', name: '冬装', sprites: { happy: 'winter-happy' } }] });
        saved = char;
        mocks.update.mockImplementation((_id, patch) => setChar(previous => ({ ...previous, ...(typeof patch === 'function' ? patch(previous) : patch) })));
        return React.createElement(DateArtworkSettings, { char: char as any });
    }
    const click = async (name: string) => act(async () => {
        const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(el => el.getAttribute('aria-label') === name || el.textContent === name);
        expect(button, name).toBeTruthy(); button!.click();
    });
    const fill = async (label: string, value: string) => act(async () => {
        const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const saveUrl = async (value: string) => { await click('使用圖片連結'); await fill('圖片連結', value); await click('儲存圖片'); };
    try {
        await act(async () => root.render(React.createElement(Harness)));
        const section = [...host.querySelectorAll('details')].find(el => el.querySelector('summary')?.textContent === '立繪套裝')!;
        await act(async () => { section.open = true; section.dispatchEvent(new Event('toggle')); });
        await click('設定平靜立繪');
        await saveUrl('https://example.com/normal.png');
        expect(saved.sprites).toEqual({ normal: 'https://example.com/normal.png', chibi: 'room-image' });
        expect(host.querySelector('select')).toBeNull();
        await click('選擇立繪套裝');
        await click('冬装');
        expect(saved.activeSkinSetId).toBe('winter');
        expect(host.querySelector('[aria-label="選擇立繪套裝"]')?.textContent).toContain('目前使用');
        await click('設定excited立繪');
        await saveUrl('https://example.com/excited.png');
        expect(saved.dateSkinSets[0].sprites).toEqual({ happy: 'winter-happy', excited: 'https://example.com/excited.png' });
        expect(saved.sprites.chibi).toBe('room-image');
        await click('更換見面背景');
        await saveUrl('javascript:alert(1)');
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('以 http:// 或 https://');
        expect(saved.dateBackground).toBeUndefined();
        await fill('圖片連結', 'https://example.com/bg.jpg'); await click('儲存圖片');
        expect(saved.dateBackground).toBe('https://example.com/bg.jpg');
        const uploadFile = async () => act(async () => {
            const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
            Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'image.png', { type: 'image/png' })] });
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await click('更換見面背景'); await uploadFile();
        expect(mocks.process).toHaveBeenLastCalledWith(expect.any(File), { skipCompression: true });
        expect(saved.dateBackground).toBe('blobref:test-image');
        await click('更換入口背景'); await saveUrl('https://example.com/entry.jpg');
        expect(saved.dateEntryBackground).toBe('https://example.com/entry.jpg');
        await click('更換入口背景'); await uploadFile();
        expect(mocks.process).toHaveBeenLastCalledWith(expect.any(File), { skipCompression: true });
        expect(saved.dateEntryBackground).toBe('blobref:test-image');
        await click('更換見面背景'); await click('恢復預設背景');
        expect(saved.dateBackground).toBe('');
        expect(saved.dateEntryBackground).toBe('blobref:test-image');
        expect(saved.sprites.normal).toBe('https://example.com/normal.png');
        await click('更換見面背景'); await uploadFile();
        await click('恢復預設雨夜');
        expect(saved.dateEntryBackground).toBe('');
        expect(saved.dateBackground).toBe('blobref:test-image');
        await click('設定平靜立繪'); await uploadFile();
        expect(mocks.process).toHaveBeenLastCalledWith(expect.any(File), undefined);
        expect(saved.dateSkinSets[0].sprites.normal).toBe('blobref:test-image');
        expect(saved.sprites.normal).toBe('https://example.com/normal.png');
        await click('設定平靜立繪'); await click('移除這張立繪');
        expect(saved.dateSkinSets[0].sprites.normal).toBeUndefined();
        expect(saved.sprites.normal).toBe('https://example.com/normal.png');
        expect(saved.dateSkinSets[0].sprites.happy).toBe('winter-happy');
        await click('刪除情緒excited');
        expect(saved.customDateSprites).toEqual([]);
        expect(saved.dateSkinSets[0].sprites.excited).toBeUndefined();
        expect(saved.sprites.chibi).toBe('room-image');
        await click('選擇立繪套裝');
        await click('新增套裝');
        await fill('新套裝名稱', '夏装');
        await click('建立');
        expect(saved.dateSkinSets).toHaveLength(2);
        expect(saved.activeSkinSetId).toBe(saved.dateSkinSets[1].id);
        await click('選擇立繪套裝');
        expect(host.querySelector('[role="radio"][aria-label="夏装"]')?.getAttribute('aria-checked')).toBe('true');
        await click('預設立繪');
        expect(saved.activeSkinSetId).toBeUndefined();
        expect(saved.sprites.chibi).toBe('room-image');
    } finally { await act(async () => root.unmount()); host.remove(); }
});
