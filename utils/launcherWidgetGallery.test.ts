// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { launcherDisplayName } from './launcherDisplayNames';
import { AppID } from '../types';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUILTIN_WIDGET_KINDS, launcherWidgetKinds, type LauncherWidgetKind } from './launcherWidgetKinds';
import {
    fitScale,
    galleryApps,
    galleryPages,
    launcherCellMetrics,
    recommendedGalleryPages,
    searchGalleryApps,
    wallpaperBackgroundImage,
    widgetPreviewBox,
} from './launcherWidgetGallery';

const NAMES = new Map([
    ['character', '神经链接'],
    ['chat', 'Message'],
    ['music', '音乐'],
    ['bank', '存钱罐'],
    ['schedule', '时光契约'],
    ['hot_news', '热点'],
]);

const kind = (def: Partial<LauncherWidgetKind> & Pick<LauncherWidgetKind, 'kind' | 'app'>): LauncherWidgetKind => ({
    name: def.kind, description: '', sizes: [{ w: 2, h: 2 }], ...def,
});

describe('组件库按 App 分组', () => {
    it('系统最前、自制最后，中间按传入的 App 顺序；没有组件的 App 和查不到名字的 App 不出现', () => {
        const kinds = launcherWidgetKinds({
            launcherCustomWidgets: [{ id: 't1', name: '我的模板', sizes: ['2x2'], html: '<div></div>', css: '' }],
        } as never);
        const apps = galleryApps(kinds, 'portrait', NAMES);
        const order = apps.map(app => app.app);
        expect(order[0]).toBe('system');
        expect(order[order.length - 1]).toBe('custom');
        expect(order.slice(1, -1)).toEqual(['character', 'chat', 'music', 'bank', 'schedule', 'hot_news']);
        expect(apps[0].name).toBe('系统');
        expect(apps[apps.length - 1].name).toBe('自制');
    });

    // 种类表会继续加新组件，这里用固定的小表
    const FIXTURE = {
        clock: kind({ kind: 'clock', app: 'system', sizes: [{ w: 4, h: 2 }, { w: 2, h: 2 }] }),
        image: kind({ kind: 'image', app: 'system', inGallery: false }),
        character: kind({ kind: 'character', app: 'chat', sizes: [{ w: 4, h: 1 }] }),
        battery: kind({ kind: 'battery', app: 'system', sizes: [{ w: 2, h: 1 }, { w: 2, h: 2 }] }),
        tall: kind({ kind: 'tall', app: 'schedule', sizes: [{ w: 4, h: 6 }], landscapeSizes: [{ w: 4, h: 4 }] }),
        empty: kind({ kind: 'empty', app: 'bank', sizes: [] }),
    };

    it('不进组件库的、这个方向一个尺寸都没有的种类不出现；同一 App 下按种类表顺序', () => {
        const apps = galleryApps(FIXTURE, 'portrait', NAMES);
        expect(apps.map(app => app.app)).toEqual(['system', 'chat', 'schedule']);
        expect(apps[0].widgets.map(w => w.def.kind)).toEqual(['clock', 'battery']);
        // 横屏只有 4 行：用 landscapeSizes
        const landscape = galleryApps(FIXTURE, 'landscape', NAMES);
        expect(landscape.find(app => app.app === 'schedule')!.widgets[0].sizes).toEqual([{ w: 4, h: 4 }]);
    });

    it('详情页分页：每种组件的每个尺寸各一页，先种类后尺寸', () => {
        const pages = galleryPages(galleryApps(FIXTURE, 'portrait', NAMES)[0]);
        expect(pages.map(p => `${p.def.kind} ${p.size.w}x${p.size.h}`)).toEqual(['clock 4x2', 'clock 2x2', 'battery 2x1', 'battery 2x2']);
    });
});

describe('推荐区', () => {
    it('优先挑偏好表里的 2x2', () => {
        const apps = galleryApps(BUILTIN_WIDGET_KINDS, 'portrait', NAMES);
        expect(recommendedGalleryPages(apps).map(p => p.def.kind)).toEqual(['chatPreview', 'music', 'hotNews', 'bankToday']);
        expect(recommendedGalleryPages(apps).every(p => p.size.w === 2 && p.size.h === 2)).toBe(true);
    });

    it('偏好的不在组件库里或没有 2x2 时跳过，用别的 2x2 补齐，不挑自制模板', () => {
        const kinds = {
            music: kind({ kind: 'music', app: 'music', inGallery: false }),
            hotNews: kind({ kind: 'hotNews', app: 'hot_news', sizes: [{ w: 4, h: 2 }] }),
            chatPreview: kind({ kind: 'chatPreview', app: 'chat' }),
            'custom:x': kind({ kind: 'custom:x', app: 'custom' }),
            other: kind({ kind: 'other', app: 'bank' }),
        };
        const apps = galleryApps(kinds, 'portrait', NAMES);
        expect(recommendedGalleryPages(apps).map(p => p.def.kind)).toEqual(['chatPreview', 'other']);
    });
});

describe('搜索', () => {
    const apps = galleryApps(BUILTIN_WIDGET_KINDS, 'portrait', NAMES);
    it('按组件名、App 名、说明匹配，返回整行 App', () => {
        expect(searchGalleryApps(apps, '最近消息').map(a => a.app)).toEqual(['chat']);
        expect(searchGalleryApps(apps, '最近訊息').map(a => a.app)).toEqual(['chat']);
        expect(searchGalleryApps(apps, 'message').map(a => a.app)).toEqual(['chat']);
        expect(searchGalleryApps(apps, '日预算').map(a => a.app)).toEqual(['bank']);
        expect(searchGalleryApps(apps, 'ＭＥＳＳＡＧＥ').map(a => a.app)).toEqual(['chat']);
    });
    it('空关键词返回全部，没命中返回空', () => {
        expect(searchGalleryApps(apps, '  ')).toHaveLength(apps.length);
        expect(searchGalleryApps(apps, '不存在的东西')).toEqual([]);
    });
});

describe('预览尺寸', () => {
    it('由网格量出一格大小；量不出时返回 null', () => {
        expect(launcherCellMetrics({ width: 340, height: 606 }, { cols: 4, rows: 6 }, 12, 6)).toEqual({ cellW: 76, cellH: 96, colGap: 12, rowGap: 6 });
        expect(launcherCellMetrics({ width: 0, height: 0 }, { cols: 4, rows: 6 }, 12, 6)).toBeNull();
    });
    it('预览框是占格里按 w:h 定比的卡面；放不下等比缩小，放得下不放大', () => {
        const metrics = { cellW: 76, cellH: 96, colGap: 12, rowGap: 6 };
        const box = widgetPreviewBox({ w: 2, h: 2 }, metrics);
        expect(box).toEqual({ width: 164, height: 164 });
        expect(widgetPreviewBox({ w: 4, h: 2 }, metrics)).toEqual({ width: 340, height: 170 });
        expect(fitScale(box, 82, 400)).toBeCloseTo(0.5);
        expect(fitScale(box, 1000, 1000)).toBe(1);
        expect(fitScale(box, 0, 100)).toBe(1);
    });
});

describe('预览底下的壁纸', () => {
    it('图片地址包 url()，渐变原样用，空值不铺', () => {
        expect(wallpaperBackgroundImage('data:image/png;base64,AA')).toBe('url(data:image/png;base64,AA)');
        expect(wallpaperBackgroundImage('/wallpapers/a.jpg')).toBe('url(/wallpapers/a.jpg)');
        expect(wallpaperBackgroundImage('linear-gradient(#fff, #000)')).toBe('linear-gradient(#fff, #000)');
        expect(wallpaperBackgroundImage('')).toBeUndefined();
    });
});


// —— 面板本身：导航、搜索、添加。组件、两个管理面板换成桩，只看组件库自己的流程 ——
vi.mock('../context/OSContext', () => ({
    isPaperWallpaper: () => false,
    useOS: () => ({ theme: { wallpaper: 'linear-gradient(#fff,#000)', darkMode: true }, customIcons: {} }),
}));
vi.mock('../components/launcher/widgetRegistry', () => ({
    launcherWidgetComponent: () => () => React.createElement('div', null, '预览'),
}));
vi.mock('../components/launcher/CustomWidgetManager', () => ({ CustomWidgetManager: () => React.createElement('div', null, '模板管理桩') }));
vi.mock('../components/launcher/WidgetCustomCss', () => ({ LauncherWidgetCssEditor: () => React.createElement('div', null, '样式编辑桩') }));

describe('组件库面板', () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;
    let Gallery: typeof import('../components/launcher/WidgetGallery').WidgetGallery;
    let AppIcon: typeof import('../components/os/AppIcon').default;
    // Cold Vite transforms belong to module setup, not to the button interaction tests.
    beforeAll(async () => {
        const [galleryModule, iconModule] = await Promise.all([
            import('../components/launcher/WidgetGallery'), import('../components/os/AppIcon'),
        ]);
        Gallery = galleryModule.WidgetGallery;
        AppIcon = iconModule.default;
    }, 15_000);
    afterEach(async () => {
        const mounted = root;
        root = null;
        if (mounted) await act(async () => mounted.unmount());
        container?.remove();
        container = null;
    });

    const mount = async (onAdd: (kind: string, size: { w: number; h: number }) => void, onClose: () => void) => {
        container = document.createElement('div');
        document.body.appendChild(container);
        const mounted = createRoot(container);
        root = mounted;
        await act(async () => {
            mounted.render(React.createElement(Gallery, { open: true, kinds: BUILTIN_WIDGET_KINDS, orientation: 'portrait', onAdd, onClose }));
        });
        return container;
    };
    const button = (el: HTMLElement, text: string) => {
        const matches = [...el.querySelectorAll('button')].filter(node =>
            !node.closest('[inert], [aria-hidden="true"]') &&
            (node.getAttribute('aria-label') ?? node.textContent?.trim()) === text);
        expect(matches, `Visible button: ${text}`).toHaveLength(1);
        return matches[0];
    };
    const changeSearch = async (el: HTMLElement, value: string) => {
        const input = el.querySelector<HTMLInputElement>('input[type="search"][aria-label="搜尋小工具"]');
        expect(input, '搜尋小工具').toBeInstanceOf(HTMLInputElement);
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
            input!.dispatchEvent(new Event('input', { bubbles: true }));
        });
    };

    it('点 App 行进详情页，「添加组件」按第一页的种类和尺寸加，再关面板', async () => {
        const onAdd = vi.fn();
        const onClose = vi.fn();
        const el = await mount(onAdd, onClose);
        expect(el.textContent).toContain('系統');
        await act(async () => { button(el, '存錢罐').click(); });
        expect(el.querySelector('h3')?.textContent).toBe('本月收支');
        await act(async () => { button(el, '加入小工具').click(); });
        expect(onAdd).toHaveBeenCalledWith('bankMonth', { w: 2, h: 2 });
        expect(onClose).toHaveBeenCalled();
    });

    it('点推荐的预览，详情页停在那个组件；返回回到主页', async () => {
        const el = await mount(vi.fn(), vi.fn());
        await act(async () => { button(el, '存錢罐：今日預算').click(); });
        expect(el.querySelector('h3')?.textContent).toBe('今日預算');
        await act(async () => { button(el, '返回').click(); });
        expect(el.querySelector('h3')).toBeNull();
    });

    it.each(['存錢罐', '存钱罐'])('finds the same widget group from current and older labels: %s', async query => {
        const el = await mount(vi.fn(), vi.fn());
        await changeSearch(el, query);
        const result = button(el, '存錢罐');
        await act(async () => { result.click(); });
        expect(el.querySelector('h3')?.textContent).toBe('本月收支');
    });

    it('uses the localized name for actual desktop icon activation, but leaves custom names as entered', async () => {
        const open = vi.fn();
        const el = document.createElement('div');
        document.body.appendChild(el);
        const root = createRoot(el);
        const app = { id: AppID.Settings, name: '设置', icon: 'Settings', color: 'slate' };
        try {
            await act(async () => { root.render(React.createElement(AppIcon, { app, onClick: open })); });
            const node = button(el, '設定');
            expect(node.getAttribute('aria-label')).toBe('設定');
            expect(node.textContent).toBe('設定');
            await act(async () => node.click());
            expect(open).toHaveBeenCalledOnce();
            await act(async () => { root.render(React.createElement(AppIcon, { app, onClick: open, customAppIcon: '' })); });
            expect(el.querySelector('button')?.getAttribute('aria-label')).toBe('设置');
            expect(launcherDisplayName('unregistered', '原本的名字')).toBe('原本的名字');
        } finally {
            await act(async () => root.unmount());
            el.remove();
        }
    });

    it('搜索只留命中的 App 行，管理入口进对应子页', async () => {
        const el = await mount(vi.fn(), vi.fn());
        await changeSearch(el, '日预算');
        expect(el.textContent).toContain('存錢罐');
        expect(el.textContent).not.toContain('Message');
        expect(el.textContent).not.toContain('管理自製範本');
        await changeSearch(el, '');
        await act(async () => { button(el, '小工具樣式').click(); });
        expect(el.textContent).toContain('样式编辑桩');
    });
});
