// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import HtmlCard from '../components/chat/HtmlCard';

// jsdom 不排版：用假的 contentDocument 給定內容高度，只驗證量測順序與樣式還原。
describe('HtmlCard 高度量測', () => {
    let host: HTMLDivElement;
    let reactRoot: Root;
    let frame: HTMLIFrameElement;
    let wrap: HTMLElement;
    let doc: Document;
    let readHeight: () => number;

    beforeEach(() => {
        (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.appendChild(host);
        reactRoot = createRoot(host);
        act(() => reactRoot.render(React.createElement(HtmlCard, { html: '<div>hello</div>' })));

        frame = host.querySelector('iframe')!;
        wrap = frame.parentElement!;
        doc = document.implementation.createHTMLDocument('card');
        readHeight = () => 0;
        Object.defineProperty(doc.body, 'scrollHeight', { get: () => readHeight() });
        Object.defineProperty(frame, 'contentDocument', { get: () => doc });
        Object.defineProperty(wrap, 'offsetHeight', { get: () => 220 });
    });

    afterEach(() => {
        act(() => reactRoot.unmount());
        host.remove();
    });

    const load = () => act(() => { frame.dispatchEvent(new Event('load')); });

    it('先收起捲軸再量，量的期間撐住外層高度，量完放開', () => {
        const heldHeights: string[] = [];
        readHeight = () => {
            heldHeights.push(wrap.style.minHeight);
            return doc.documentElement.style.overflowY === 'hidden' ? 500 : 450;
        };
        load();

        expect(frame.style.height).toBe('504px');
        expect(doc.documentElement.style.overflowY).toBe('hidden');
        expect(heldHeights.length).toBeGreaterThan(0);
        expect(heldHeights.every(value => value === '220px')).toBe(true);
        expect(wrap.style.minHeight).toBe('');
    });

    it.each([
        [2396, 'hidden'],
        [2397, ''],
    ])('內容高 %i 時，overflowY 為「%s」', (height, overflowY) => {
        readHeight = () => height;
        load();

        expect(frame.style.height).toBe('2400px');
        expect(doc.documentElement.style.overflowY).toBe(overflowY);
    });

    it('量測失敗時也會放開外層高度', () => {
        let reads = 0;
        readHeight = () => {
            reads += 1;
            throw new Error('unreadable');
        };
        load();

        expect(reads).toBeGreaterThan(0);
        expect(wrap.style.minHeight).toBe('');
        expect(frame.style.height).toBe('200px');
        expect(doc.documentElement.style.overflowY).toBe('');
    });

    it.each([
        ['量測丟出例外', () => { throw new Error('unreadable'); }],
        ['文件沒有排版（高寬都是 0）', () => 0],
    ] as [string, () => number][])('%s時，保留上次量到的高度並恢復捲動', (_name, read) => {
        readHeight = () => 500;
        load();
        expect(frame.style.height).toBe('504px');

        readHeight = read;
        load();

        expect(frame.style.height).toBe('504px');
        expect(doc.documentElement.style.overflowY).toBe('');
        expect(wrap.style.minHeight).toBe('');

        // 之後量得到時要能重新調整
        readHeight = () => 300;
        load();
        expect(frame.style.height).toBe('304px');
        expect(doc.documentElement.style.overflowY).toBe('hidden');
    });

    it('內容高度跟著 iframe 走時（100vh），重複量測不會越量越高', () => {
        // 模擬 min-h 60px 的 iframe 裡放一張 100vh 的卡片
        readHeight = () => Math.max(60, parseFloat(frame.style.height));
        load();
        expect(frame.style.height).toBe('64px');

        load();
        load();
        expect(frame.style.height).toBe('64px');
    });

    it('已排版但內容是空的，仍縮到最小高度', () => {
        Object.defineProperty(doc.documentElement, 'clientWidth', { get: () => 280 });
        load();

        expect(frame.style.height).toBe('60px');
        expect(doc.documentElement.style.overflowY).toBe('hidden');
    });
});
