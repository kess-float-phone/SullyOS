// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ScheduleApp from '../apps/ScheduleApp';
import XhsFreeRoamApp from '../apps/XhsFreeRoamApp';
import { DB } from './db';

const mocks = vi.hoisted(() => ({ os: {
    theme: {}, characters: [{id:'locale-role',name:'自訂旧名',avatar:''}], characterGroups: [],
    userProfile: {name:'安冉'}, activeCharacterId: 'locale-role', apiConfig: {}, realtimeConfig: {},
    addToast:vi.fn(),closeApp:vi.fn(),openApp:vi.fn(),updateTheme:vi.fn(),
} }));
vi.mock('../context/OSContext', () => ({useOS:()=>mocks.os}));
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async () => { await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals(); });

it('opens the 時光契約角色分冊 and keeps the original filter interactions', async () => {
    await act(async()=>root.render(createElement(ScheduleApp)));
    await act(async()=>host.querySelector<HTMLButtonElement>('button.tc-chooser-row')!.click());
    const filters = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="篩選紀念日"] button')];
    expect(filters.map(button=>button.textContent)).toEqual(['全部','即將到來','累積中','已過去']);
    for (const button of filters) {
        await act(async()=>button.click());
        expect(button.getAttribute('aria-pressed')).toBe('true');
    }
});

it('switches to the 小紅書活動 tab and shows all six choices without initiating an action', async () => {
    const history = vi.spyOn(DB,'getXhsActivities').mockResolvedValue([]);
    vi.spyOn(DB,'getXhsOwnedPosts').mockResolvedValue([]);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await act(async()=>root.render(createElement(XhsFreeRoamApp)));
    const activity=[...host.querySelectorAll('button')].find(button=>button.textContent?.trim()==='活動')!;
    expect(activity).not.toBeNull();
    await act(async()=>activity.click());
    for (const label of ['發一條筆記','搜感興趣的話題','刷首頁看看熱門','查看自己的主頁','回覆自己帖子的評論','或者什麼都不做']) expect(host.textContent).toContain(label);
    expect(host.textContent).toContain('自訂旧名');
    expect(history).toHaveBeenCalledWith('locale-role');
    expect(fetcher).not.toHaveBeenCalled();
});

it('preserves the appearance keys and tracking fields independently of the visible Taiwan copy', () => {
    const source=readFileSync(path.resolve(__dirname,'../apps/Appearance.tsx'),'utf8');
    for (const label of ['跟隨系統','賽博深色','柔和粉色','簡約淺色','開機動畫','聊天切換角色動畫','進入 App 載入動畫','App 第一次載入較慢時']) {
        expect(source).toContain(label);
    }
    for (const key of ['bootAnimationEnabled','chatCharacterSwitchAnimationEnabled','appLoadingAnimationEnabled']) {
        expect(source).toContain(`key: '${key}' as const`);
    }
    expect(source).toContain("trackEvent('设置外观动画', { animation: option.key, enabled: next })");
    expect(source).toContain('updateTheme({ [option.key]: next })');
});

it('changes only the specified event card subtitles and the MusicApp YouTube settings header', () => {
    const events = readFileSync(path.resolve(__dirname,'../components/ValentineEvent.tsx'),'utf8');
    expect(events).toContain('subtitleActive="2026 七夕 — 掉進上下文夾層，尋找也正在尋找你的 TA"');
    expect(events).toContain('subtitlePast="2026.5.20 — 重溫那個小小的下午"');
    expect(events).toContain('recordKey={QIXI_DEMO_RECORD_KEY}');
    expect(events).toContain('recordKey={LIKE520_RECORD_KEY}');
    const music=readFileSync(path.resolve(__dirname,'../apps/MusicApp.tsx'),'utf8');
    expect(music).toContain('<MizuHeader title="設定" onBack={() => setView(\'search\')} />');
    const connect=readFileSync(path.resolve(__dirname,'../apps/music/YouTubeConnectPanel.tsx'),'utf8');
    expect(connect).toContain('<MizuHeader title="設定 YouTube 搜歌" onBack={onBack} />');
});
