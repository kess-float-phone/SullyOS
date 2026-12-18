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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TinyAvatar } from '../apps/music/MusicUI';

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

    it('blobref 令牌渲染為 img 且令牌不印在畫面上', async () => {
        await render(avatar({ avatar: 'blobref:b_t33test', name: '小葵' }));
        // TokenImg 解析令牌前 src 為空，但必須是 img 分支、不得把令牌當文字顯示
        expect(host.querySelector('img')).not.toBeNull();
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
