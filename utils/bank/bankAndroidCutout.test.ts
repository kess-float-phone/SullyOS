import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Capacitor } from '@capacitor/core';
import { afterEach, expect, it, vi } from 'vitest';
import BankApp from '../../apps/BankApp';

vi.mock('../../context/OSContext', () => ({
    useOS: () => ({
        theme: {}, apiConfig: {}, userProfile: { name: '店長' }, characters: [],
        registerBackHandler: () => () => {}, closeApp() {}, addToast() {},
    }),
}));

afterEach(() => vi.restoreAllMocks());

it.each([
    ['android', true, true],
    ['android', false, false],
    ['ios', true, false],
    ['web', false, false],
])('BankApp 在 %s（原生：%s）的 data-android 標記為 %s', (platform, native, marked) => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(native);
    const root = renderToStaticMarkup(React.createElement(BankApp)).match(/<div class="bank-cafe"[^>]*>/)?.[0];
    expect(root).toBeDefined();
    expect(root!.includes('data-android')).toBe(marked);
});

it('樣式仍以 BankApp 的標記套用鏡頭避讓', () => {
    const css = readFileSync(new URL('../../components/bank/cafePoster.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.bank-cafe\[data-android\][^{]*\{\s*--cafe-cutout-top: 32px;/);
    expect(css).toMatch(/\.bank-cafe \.cafe-head \{\s*padding-top:[^;]*var\(--cafe-cutout-top, 0px\)/);
});
