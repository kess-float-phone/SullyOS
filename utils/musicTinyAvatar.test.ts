// @vitest-environment jsdom
/**
 * T-33 一起聽頭像改用原生 TinyAvatar。
 *
 * 頭像欄位（CharacterProfile.avatar，TogetherListenSection 的
 * characters / companions 皆由此而來）是多形態字串，五種形態都要正常顯示：
 *   1. http(s) 外鏈        → <img>
 *   2. data: 內嵌圖        → <img>
 *   3. blobref: 令牌       → <img>（TokenImg 解析，令牌本身不得印在畫面上）
 *   4. 站內絕對路徑 /…     → <img>（isImageValue 認的第四種圖）
 *   5. emoji / 空值        → emoji 本身或名字首字兜底
 * 另外圖載入失敗（onError）要落回首字兜底，不得留破圖。
 *
 * vitest include 只收 utils/**\/*.test.ts，故放這裡並用 createElement（無 JSX），
 * 沿用 utils/__tests__/uiBuildingBlocks.test.ts 的 jsdom 慣例。
 */
import React, { act } from 'react';
import { readFileSync } from 'fs';
import path from 'path';
import { createRoot, type Root } from 'react-dom/client';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TinyAvatar } from '../apps/music/MusicUI';
import { dataUrlToBlob, putImageBlob } from './blobRef';

// jsdom Blob 經 fake-indexeddb structuredClone 會變空物件，換 Node Blob（同 blobRefHook 契約測試）。
Object.assign(globalThis, { Blob: NodeBlob });
// jsdom 無 URL.createObjectURL，stub 成可辨識的假 URL 供斷言實際 src。
let objectUrlSeq = 0;
(URL as any).createObjectURL = vi.fn(() => `blob:mock-avatar-${++objectUrlSeq}`);
(URL as any).revokeObjectURL = vi.fn();

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** 反覆放行宏任務，直到 predicate 成立（等 fake-indexeddb 非同步解析令牌）。 */
async function flushUntil(predicate: () => boolean): Promise<void> {
    for (let i = 0; i < 50 && !predicate(); i++) {
        await act(async () => {
            await new Promise<void>(resolve => setTimeout(resolve, 2));
        });
    }
    expect(predicate()).toBe(true);
}

let host: HTMLDivElement;
let root: Root;
const h = React.createElement;
const render = (node: React.ReactNode) => act(async () => root.render(node));
const avatar = (props: { avatar?: string; name: string }) =>
    h(TinyAvatar, { size: 24, ...props });

beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
});

describe('TinyAvatar 五種頭像形態', () => {
    it('http(s) 外鏈渲染為 img', async () => {
        await render(avatar({ avatar: 'https://example.com/a.png', name: '小葵' }));
        const img = host.querySelector('img');
        expect(img).not.toBeNull();
        expect(img!.getAttribute('src')).toBe('https://example.com/a.png');
    });

    it('data: 內嵌圖渲染為 img', async () => {
        const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
        await render(avatar({ avatar: dataUrl, name: '小葵' }));
        const img = host.querySelector('img');
        expect(img).not.toBeNull();
        expect(img!.getAttribute('src')).toBe(dataUrl);
    });

    it('有效 blobref 令牌解析後 img 有實際 src、令牌不印在畫面上', async () => {
        const ref = await putImageBlob(dataUrlToBlob(TINY_PNG));
        await render(avatar({ avatar: ref, name: '小葵' }));
        await flushUntil(() => !!host.querySelector('img')?.getAttribute('src'));
        const img = host.querySelector('img');
        expect(img).not.toBeNull();
        expect(img!.getAttribute('src')).toMatch(/^blob:mock-avatar-/);
        expect(host.textContent).not.toContain('blobref:');
    });

    it('失效 blobref 令牌（無對應 Blob）落名字首字兜底、不留空白頭像', async () => {
        await render(avatar({ avatar: 'blobref:b_no_such_avatar', name: '小葵' }));
        // 給足解析時間：失效令牌永遠解析不出 src，必須顯示首字而非空 img
        await act(async () => {
            await new Promise<void>(resolve => setTimeout(resolve, 30));
        });
        expect(host.querySelector('img')).toBeNull();
        expect(host.textContent).toContain('小');
        expect(host.textContent).not.toContain('blobref:');
    });

    it('站內絕對路徑渲染為 img', async () => {
        await render(avatar({ avatar: '/sar-portraits/Aiven/normal.webp', name: '艾文' }));
        const img = host.querySelector('img');
        expect(img).not.toBeNull();
        expect(img!.getAttribute('src')).toBe('/sar-portraits/Aiven/normal.webp');
    });

    it('emoji 頭像直接顯示 emoji、不渲染 img', async () => {
        await render(avatar({ avatar: '🐱', name: '小葵' }));
        expect(host.querySelector('img')).toBeNull();
        expect(host.textContent).toContain('🐱');
    });

    it('空值 / 未設定顯示名字首字兜底', async () => {
        await render(avatar({ avatar: undefined, name: '小葵' }));
        expect(host.querySelector('img')).toBeNull();
        expect(host.textContent).toContain('小');

        await render(avatar({ avatar: '', name: '艾文' }));
        expect(host.querySelector('img')).toBeNull();
        expect(host.textContent).toContain('艾');
    });

    it('圖載入失敗（onError）落回名字首字、不留破圖', async () => {
        await render(avatar({ avatar: 'https://example.invalid/gone.png', name: '小葵' }));
        const img = host.querySelector('img');
        expect(img).not.toBeNull();
        await act(async () => {
            img!.dispatchEvent(new Event('error'));
        });
        expect(host.querySelector('img')).toBeNull();
        expect(host.textContent).toContain('小');
    });

    it('換頭像後失敗狀態重置、新圖照常渲染', async () => {
        await render(avatar({ avatar: 'https://example.invalid/gone.png', name: '小葵' }));
        await act(async () => {
            host.querySelector('img')!.dispatchEvent(new Event('error'));
        });
        expect(host.querySelector('img')).toBeNull();

        await render(avatar({ avatar: 'https://example.com/new.png', name: '小葵' }));
        const img = host.querySelector('img');
        expect(img).not.toBeNull();
        expect(img!.getAttribute('src')).toBe('https://example.com/new.png');
    });
});

describe('TogetherListenSection 使用 TinyAvatar（T-33）', () => {
    it('MusicApp 一起聽兩處頭像皆走 TinyAvatar、無 raw img 頭像', () => {
        const musicApp = readFileSync(
            path.resolve(__dirname, '../apps/MusicApp.tsx'), 'utf8');
        // 匯入 + 伴聽名單 + 邀請選角清單，共三處出現
        expect(musicApp.match(/TinyAvatar/g)?.length).toBeGreaterThanOrEqual(3);
        expect(musicApp).not.toContain('<img src={c.avatar}');
    });
});
