// @vitest-environment jsdom
/**
 * 合併聊天列表：掛真正的 PhoneShell + 真正的桌面圖示 + 真正的訊息庫（fake-indexeddb）。
 * OS 狀態是最小替身；Chat / GroupChat 只留下「進到哪一間」的標記，
 * 群聊仍經由現有的 useAppShortcut 路由取得目標。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import PhoneShell from '../components/PhoneShell';
import { AppID } from '../types';
import { CHAT_CLEANUP_CONFIRMATION } from './chatHistoryCleanup';
import { isChatPreviewMessage } from './chatMessageVisibility';
import { DB, openDB } from './db';
import { isBrowserBackGuardState } from './browserBackGuard';
import { handleLocalBack } from './localBackHandlers';
import { launchNavigationShortcut } from './navigationShortcutLaunch';
import { createSpaceStorage } from './userSpaces';

const os = vi.hoisted(() => {
    let state: any;
    const listeners = new Set<() => void>();
    const set = (patch: object) => { state = { ...state, ...patch }; listeners.forEach(notify => notify()); };
    return {
        get: () => state,
        set,
        subscribe: (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; },
    };
});
const none = vi.hoisted(() => () => ({ default: () => null }));

vi.mock('../context/OSContext', async () => {
    const { createContext, createElement, useContext, useSyncExternalStore } = await import('react');
    const Preview = createContext<any>(null);
    return {
        IMPORT_IN_PROGRESS_KEY: 'test_import_in_progress',
        isPaperWallpaper: () => false,
        useOS: () => { const state = useSyncExternalStore(os.subscribe, os.get); return useContext(Preview) ?? state; },
        OSPreviewProvider: ({ value, children }: any) => createElement(Preview.Provider, { value }, children),
    };
});

// vi.resetModules 不會重跑 mock factory，桌面替身用的 AppIcon 要能在重新載入時換成新的模組實例。
const desktop = vi.hoisted(() => ({ AppIcon: null as any, original: null as any }));

// 桌面只留 Chat 與群聊圖示，接法同 apps/Launcher.tsx：<AppIcon onClick={() => openApp(app.id)} />
vi.mock('../apps/Launcher', async () => {
    const { createElement, Fragment } = await import('react');
    const { default: AppIcon } = await import('../components/os/AppIcon');
    const { useOS } = await import('../context/OSContext');
    const { AppID } = await import('../types');
    desktop.original = desktop.AppIcon = AppIcon;
    return {
        default: () => {
            const { openApp } = useOS();
            const Icon = desktop.AppIcon as typeof AppIcon;
            return createElement(Fragment, null,
                createElement(Icon, {
                    app: { id: AppID.Chat, name: 'Message', icon: 'Chat', color: 'green' },
                    onClick: () => openApp(AppID.Chat),
                }),
                createElement(Icon, {
                    app: { id: AppID.GroupChat, name: '群聊', icon: 'GroupChat', color: 'violet' },
                    onClick: () => openApp(AppID.GroupChat),
                }));
        },
    };
});
// 兩個房間替身的「房內返回」按鈕只轉呼叫外殼給的 callback；沒給時走原本的行為。
vi.mock('../apps/Chat', async () => {
    const { createElement } = await import('react');
    const { useOS } = await import('../context/OSContext');
    return {
        default: ({ onExit }: { onExit?: () => void }) => {
            const { activeCharacterId, closeApp } = useOS();
            return createElement('div', null, `私聊室:${activeCharacterId}`,
                createElement('button', { 'aria-label': '房內返回', onClick: onExit ?? closeApp }));
        },
    };
});
vi.mock('../apps/GroupChat', async () => {
    const { createElement, useState } = await import('react');
    const { useAppShortcut } = await import('./appShortcutLaunch');
    const { AppID } = await import('../types');
    return {
        default: ({ onExitRoom }: { onExitRoom?: () => void }) => {
            const [groupId, setGroupId] = useState('');
            const [entry, setEntry] = useState('');
            useAppShortcut(AppID.GroupChat, intent => { setGroupId(intent.resourceId || ''); setEntry(intent.entryId || ''); });
            return createElement('div', null, groupId ? `群聊室:${groupId}` : '舊群聊列表', entry && `/${entry}`,
                createElement('button', { 'aria-label': '房內返回', onClick: onExitRoom ?? (() => setGroupId('')) }));
        },
    };
});

// 與本行為無關的外殼浮層
vi.mock('../components/os/RecalledSoundNotice', none);
vi.mock('../components/os/UsageReminder', none);
vi.mock('../components/FirstUseGuide', none);
vi.mock('../components/os/DeploymentNotice', none);
vi.mock('../components/FeedbackInvitation', none);
vi.mock('../components/share/BeautyRepoInvitation', none);
vi.mock('../components/customApps/CustomAppCrashNotice', none);
vi.mock('../components/customApps/CustomAppModelPill', none);
vi.mock('../components/os/StatusBar', none);
vi.mock('../components/os/CompanionLockChrome', none);
vi.mock('../components/AutoBackupSetupDialog', none);
vi.mock('../components/os/AnalyticsNoticePopup', none);
vi.mock('../components/os/AppLockScreen', none);
vi.mock('../components/os/GlobalMiniPlayer', none);
vi.mock('../components/os/YoutubeMiniPlayer', none);
vi.mock('../components/os/NavigationBall', none);
vi.mock('../components/os/PersonaSimIndicator', none);
vi.mock('../components/os/DreamSimIndicator', none);
vi.mock('../components/os/CloudGenIndicator', none);
vi.mock('../components/os/CloudGenSheet', none);
vi.mock('../components/os/ErrorDialog', none);
vi.mock('../components/os/BootSequence', none);
vi.mock('../components/os/FriendFeedNotification', none);
vi.mock('../components/BackupMissingAssetsNotice', () => ({ RestoreDamagedAssetsStartupNotice: () => null }));
vi.mock('../components/sar/SARModuleMonitor', () => ({ SARModuleMonitor: () => null }));
vi.mock('../components/companion/CompanionSessionSlot', () => ({ CompanionSessionSlot: () => null }));
vi.mock('../components/UpdateNotificationEvent', () => ({
    UpdateNotificationController: () => null,
    shouldShowUpdateNotification: () => false,
    markUpdateNotificationsSeen: () => {},
}));
vi.mock('../components/CanaryChangelog', () => ({ default: () => null, CANARY_CHANGELOG_ON_BOOT: [] }));
vi.mock('../components/BackupReminderEvent', () => ({ BackupReminderController: () => null }));
vi.mock('../hooks/useDeploymentNotice', () => ({ useDeploymentNotice: () => ({ blocked: false, source: 'official', accept: () => {} }) }));
vi.mock('../hooks/useAutoBackup', () => ({ useAutoBackup: () => {} }));
vi.mock('./firstUseGuide', () => ({ useFirstUseGuideStep: () => null }));
vi.mock('./autoBackup', () => ({ isAutoBackupSupported: () => false, updateAutoBackupSettings: () => {} }));
vi.mock('./backupReminder', () => ({
    shouldShowBackupReminder: () => false,
    markBackupReminderShown: () => {},
    daysSinceLastBackup: () => null,
    subscribeToBackupDone: () => () => {},
}));
vi.mock('./analytics', async importOriginal => ({
    ...await importOriginal<typeof import('./analytics')>(),
    trackEvent: vi.fn(),
    shouldShowAnalyticsNotice: () => false,
    whenAnalyticsNoticeResolved: () => Promise.resolve(),
}));

const markDirty = vi.hoisted(() => vi.fn());
vi.mock('./amsgStateSync', async importOriginal => ({
    ...await importOriginal<typeof import('./amsgStateSync')>(),
    markAmsgStateDirty: markDirty,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const PRIVATE_A = '甲的私聊最後一句';
const PRIVATE_B = '乙的私聊最後一句';
const GROUP_LATEST = '群組最新一句';

let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
    const base = { role: 'assistant' as const, type: 'text' as const };
    // 寫入順序刻意和時間順序不同；群訊息的發言人是乙，但不能變成乙的私聊預覽。
    await DB.saveMessage({ ...base, charId: 'b', content: PRIVATE_B, timestamp: 2_000 });
    await DB.saveMessage({ ...base, charId: 'b', groupId: 'g', content: GROUP_LATEST, timestamp: 3_000 });
    await DB.saveMessage({ ...base, charId: 'a', content: PRIVATE_A, timestamp: 1_000 });
});

beforeEach(async () => {
    localStorage.clear();
    desktop.AppIcon = desktop.original;
    // 與 context/OSContext.tsx 的 registerBackHandler / handleBack 同一套順序。
    let backHandler: (() => boolean) | null = null;
    localStorage.setItem('sullyos_disclaimer_accepted', '1');
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    os.set({
        theme: { wallpaper: '#000', bootAnimationEnabled: false },
        customIcons: {},
        activeApp: AppID.Launcher,
        activeCharacterId: 'a',
        activeCustomAppId: null,
        isLocked: false,
        isDataLoaded: true,
        virtualTime: { hours: 9, minutes: 0, day: 'Mon' },
        characters: [{ id: 'a', name: '甲', avatar: '' }, { id: 'b', name: '乙', avatar: '' }],
        groups: [{ id: 'g', name: '測試群', members: ['a', 'b'], avatar: '', createdAt: 1 }],
        userProfile: { name: '使用者', avatar: '', bio: '' },
        unreadMessages: {},
        lastMsgTimestamp: 0,
        toasts: [],
        errorDialog: null,
        sysOperation: { status: 'idle' },
        suspendedCall: null,
        suspendedDate: null,
        openApp: (activeApp: AppID) => os.set({ activeApp }),
        closeApp: () => os.set({ activeApp: AppID.Launcher }),
        setActiveCharacterId: (activeCharacterId: string) => os.set({ activeCharacterId }),
        clearUnread: () => {},
        registerBackHandler: (handler: () => boolean) => {
            backHandler = handler;
            return () => { if (backHandler === handler) backHandler = null; };
        },
        handleBack: () => {
            if (handleLocalBack() || backHandler?.()) return;
            if (os.get().activeApp !== AppID.Launcher) os.get().closeApp();
        },
        addToast: () => {},
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(React.createElement(PhoneShell)));
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
});

// React 要等 act 結束才 flush，所以輪詢放外層，每輪各開一個短 act。
const waitForText = (text: string) => vi.waitFor(async () => {
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 10)));
    expect(host.textContent).toContain(text);
}, { timeout: 3_000 });

async function tapChatIcon() {
    const icon = host.querySelector<HTMLButtonElement>('button[aria-label="Message"]')
        ?? Array.from(host.querySelectorAll<HTMLButtonElement>('.sully-shell-content button'))[0];
    expect(icon).toBeTruthy();
    await act(async () => icon.click());
    expect(os.get().activeApp).toBe(AppID.Chat);
}

/** 點含有這段文字的最內層元素，事件自然冒泡到那一列。 */
async function tapRow(text: string) {
    const target = Array.from(host.querySelectorAll<HTMLElement>('*'))
        .filter(element => element.textContent?.includes(text)).at(-1)!;
    await act(async () => target.click());
}

it('一般點 Chat 先看到私聊與群聊合併列表，依最近訊息排序', async () => {
    await tapChatIcon();
    await waitForText(PRIVATE_A);

    const text = host.textContent!;
    expect(text).toContain('測試群');
    expect(text).toContain(`乙：${GROUP_LATEST}`);
    expect(text.indexOf(GROUP_LATEST)).toBeLessThan(text.indexOf(PRIVATE_B));
    expect(text.indexOf(PRIVATE_B)).toBeLessThan(text.indexOf(PRIVATE_A));
    expect(text).not.toContain('私聊室:');
});

it('點私聊列進那位角色的既有聊天室', async () => {
    await tapChatIcon();
    await waitForText(PRIVATE_B);
    await tapRow(PRIVATE_B);
    await waitForText('私聊室:b');
});

it('點群聊列經現有群聊路由進那一個群', async () => {
    await tapChatIcon();
    await waitForText(GROUP_LATEST);
    await tapRow(GROUP_LATEST);
    await waitForText('群聊室:g');
});

// ── 返回：走瀏覽器返回 → PhoneShell 的守衛 → handleBack ──

async function systemBack() {
    await vi.waitFor(() => expect(isBrowserBackGuardState(history.state)).toBe(true));
    // 讓前一個測試留下的守衛退回先落地，避免被當成這次的返回。
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 50)));
    const spy = vi.fn();
    window.addEventListener('popstate', spy);
    await act(async () => {
        history.back();
        // 守衛會 back 一次再 forward 回來，兩次 popstate 後 handleBack 才執行完。
        await vi.waitFor(() => expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2));
    });
    window.removeEventListener('popstate', spy);
}

it.each([
    ['私聊', PRIVATE_B, '私聊室:b'],
    ['群聊', GROUP_LATEST, '群聊室:g'],
])('從合併列表進%s後按返回回到合併列表，再按一次才回桌面', async (_kind, preview, room) => {
    await tapChatIcon();
    await waitForText(preview);
    await tapRow(preview);
    await waitForText(room);

    await systemBack();
    expect(os.get().activeApp).toBe(AppID.Chat);
    await waitForText(PRIVATE_A);
    expect(host.textContent).not.toContain(room);

    await systemBack();
    expect(os.get().activeApp).toBe(AppID.Launcher);
});

const directEntries = [
    ['私聊', { appId: AppID.Chat as const, characterId: 'b' }, '私聊室:b'],
    ['群聊', { appId: AppID.GroupChat as const, resourceId: 'g' }, '群聊室:g'],
] as const;

it.each(directEntries)('直接開%s房（非列表來源）按返回維持回桌面，不受先前列表來源污染', async (_kind, shortcut, room) => {
    // 先走一次列表來源再離開。
    await tapChatIcon();
    await waitForText(PRIVATE_B);
    await tapRow(PRIVATE_B);
    await waitForText('私聊室:b');
    await act(async () => os.get().closeApp());

    await act(async () => launchNavigationShortcut(shortcut, {
        characters: os.get().characters,
        openApp: os.get().openApp,
        setActiveCharacterId: os.get().setActiveCharacterId,
        onMissingTarget: () => {},
        openSettingsPanel: () => {},
    }));
    await waitForText(room);

    await systemBack();
    expect(os.get().activeApp).toBe(AppID.Launcher);
});

it('桌面群聊圖示照舊開群聊列表，返回直接回桌面，不受先前列表來源影響', async () => {
    await tapChatIcon();
    await waitForText(GROUP_LATEST);
    await tapRow(GROUP_LATEST);
    await waitForText('群聊室:g');
    await act(async () => os.get().closeApp());

    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="群聊"]')!.click());
    await waitForText('舊群聊列表');
    expect(os.get().activeApp).toBe(AppID.GroupChat);
    expect(host.querySelector('[aria-label="聊天列表"]')).toBeNull();

    await systemBack();
    expect(os.get().activeApp).toBe(AppID.Launcher);
});

// ── 預覽與無障礙 ──

const rowOf = (name: string) => Array.from(host.querySelectorAll('li'))
    .find(row => row.querySelector(`[aria-label$="置頂 ${name}"]`))!;

it('預覽只露聊天頁看得到的字：思考、原文、系統與通話紀錄不外顯，上鎖時不露內容', async () => {
    const save = (charId: string, content: string, timestamp: number, extra: object = {}) => DB.saveMessage({
        charId, role: 'assistant', type: 'text', content, timestamp, ...extra,
    });
    await save('p1', '<think>心裡話</think>說出口的話', 10);
    await save('p1', '系統紀錄內容', 11, { role: 'system' });
    await save('p1', '通話逐字稿', 12, { metadata: { source: 'call' } });
    await save('p2', '模組原文', 20, { metadata: { sarModuleSurface: { surface: '表面文字' } } });
    await save('p3', 'data:image/png;base64,AAAA', 30, { type: 'image' });
    await save('p4', '{"secret":"卡片資料"}', 40, { type: 'score_card' });
    await save('p5', '鎖住的內容', 50);
    localStorage.setItem('os_app_locks_v1', JSON.stringify([
        { kind: 'chat', targetId: 'p5', byCharId: 'p5', until: Date.now() + 3_600_000, at: Date.now() },
    ]));
    os.set({ groups: [], characters: ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => ({ id, name: `角色${id}`, avatar: '' })) });

    await tapChatIcon();
    await waitForText('說出口的話');
    expect(rowOf('角色p2').textContent).toContain('表面文字');
    expect(rowOf('角色p3').textContent).toContain('[圖片]');
    expect(rowOf('角色p4').textContent).toContain('[訊息]');
    expect(rowOf('角色p5').textContent).toContain('已上鎖');
    for (const hidden of ['心裡話', '系統紀錄內容', '通話逐字稿', '模組原文', 'base64', '卡片資料', '鎖住的內容']) {
        expect(host.textContent).not.toContain(hidden);
    }
});

it('列表有標題與清單語意，未讀可報讀，頭像不重複報讀且失敗時顯示首字', async () => {
    const [a, b] = os.get().characters;
    os.set({ characters: [{ ...a, avatar: 'https://example.invalid/a.png' }, b], unreadMessages: { a: 12, b: 2 } });
    await tapChatIcon();
    await waitForText(PRIVATE_A);

    expect(host.querySelector('h1')?.textContent).toBe('聊天');
    expect(host.querySelectorAll('[role="list"][aria-label="聊天列表"] > li')).toHaveLength(3);
    expect(rowOf('甲').querySelector('.sr-only')?.textContent).toBe('超過 9 則未讀');
    expect(rowOf('乙').querySelector('.sr-only')?.textContent).toBe('2 則未讀');
    // 沒有群頭像時拼成員：甲有圖、乙顯示首字。
    expect(rowOf('測試群').querySelectorAll('img')).toHaveLength(1);

    const image = rowOf('甲').querySelector('img')!;
    expect(image.getAttribute('alt')).toBe('');
    await act(async () => { image.dispatchEvent(new Event('error')); });
    expect(rowOf('甲').querySelector('img')).toBeNull();
    expect(rowOf('甲').querySelector('button [aria-hidden="true"]')?.textContent).toBe('甲');
});

it('沒有任何對話時顯示空狀態', async () => {
    os.set({ characters: [], groups: [] });
    await tapChatIcon();
    await waitForText('還沒有聊天');
});

// ── 房內左上返回 ──

const tapRoomBack = () => act(async () => host.querySelector<HTMLButtonElement>('[aria-label="房內返回"]')!.click());

it.each([
    ['私聊', PRIVATE_B, '私聊室:b'],
    ['群聊', GROUP_LATEST, '群聊室:g'],
])('從合併列表進%s後按房內返回回到合併列表', async (_kind, preview, room) => {
    await tapChatIcon();
    await waitForText(preview);
    await tapRow(preview);
    await waitForText(room);

    await tapRoomBack();
    expect(os.get().activeApp).toBe(AppID.Chat);
    await waitForText(PRIVATE_A);
    expect(host.textContent).not.toContain(room);
});

it.each(directEntries)('直接開%s房按房內返回維持原行為', async (kind, shortcut, room) => {
    await act(async () => launchNavigationShortcut(shortcut, {
        characters: os.get().characters,
        openApp: os.get().openApp,
        setActiveCharacterId: os.get().setActiveCharacterId,
        onMissingTarget: () => {},
        openSettingsPanel: () => {},
    }));
    await waitForText(room);

    await tapRoomBack();
    if (kind === '群聊') await waitForText('舊群聊列表');
    else expect(os.get().activeApp).toBe(AppID.Launcher);
});

// 上面用的是房間替身；這裡靜態確認真正的 Chat／GroupChat 把 callback 接到左上返回鍵。
it('Chat 與 GroupChat 的房內返回接到外殼給的 callback', () => {
    const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
    expect(source('apps/Chat.tsx')).toMatch(/<ChatHeader\s[\s\S]*?onClose=\{onExit \?\? closeApp\}/);
    expect(source('apps/GroupChat.tsx')).toMatch(/<ChatHeaderShell\s[\s\S]*?onClose=\{onExitRoom \?\? \(\(\) => setView\('list'\)\)\}/);
});

// ── 置頂：列上的按鈕以「置頂 名稱」／「取消置頂 名稱」辨認 ──

async function togglePin(label: string) {
    const button = host.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    expect(button, `找不到「${label}」`).toBeTruthy();
    await act(async () => button!.click());
}

const expectOrder = (...previews: string[]) => vi.waitFor(async () => {
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 10)));
    const text = host.textContent!;
    const positions = previews.map(preview => text.indexOf(preview));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
});

/** 重新載入：丟掉模組內的記憶體狀態，只留下儲存空間與訊息庫。 */
// ── 整合聊天：同一份列表與房間，返回時回到原本的分頁 ──

async function openHub() {
    await act(async () => os.get().openApp(AppID.ChatHub));
    await waitForText(PRIVATE_A);
}
const pressButton = async (name: string) => {
    const button = Array.from(host.querySelectorAll('button')).find(item => item.getAttribute('aria-label') === name || item.textContent?.trim() === name)!;
    expect(button).toBeTruthy();
    await act(async () => button.click());
};
const inHub = () => !!host.querySelector('.chat-hub');

it.each([
    ['私聊', PRIVATE_B, '私聊室:b'],
    ['群聊', GROUP_LATEST, '群聊室:g'],
])('從整合聊天進%s，房內返回與系統返回都回到整合聊天', async (_kind, preview, room) => {
    await openHub();
    for (const back of [() => pressButton('房內返回'), systemBack]) {
        await tapRow(preview);
        await waitForText(room);
        expect(document.documentElement.dataset.chatHub).toBe('light');
        await back();
        await vi.waitFor(() => expect(inHub()).toBe(true));
        await waitForText(preview);
    }
    await systemBack();
    expect(os.get().activeApp).toBe(AppID.Launcher);
    expect(document.documentElement.dataset.chatHub).toBeUndefined();
});

it('整合聊天的分類與搜尋只縮小列表，不改資料', async () => {
    await openHub();
    await pressButton('群組');
    expect(host.textContent).toContain(GROUP_LATEST);
    expect(host.textContent).not.toContain(PRIVATE_B);
    await pressButton('全部');
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, PRIVATE_A);
        search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.textContent).toContain(PRIVATE_A);
    expect(host.textContent).not.toContain(GROUP_LATEST);
});

it('聯絡人進聊天室後返回聯絡人；其他分頁按系統返回先回訊息', async () => {
    await openHub();
    await pressButton('聯絡人');
    await waitForText('新的朋友');
    await tapRow('甲');
    await waitForText('私聊室:a');
    await pressButton('房內返回');
    await waitForText('新的朋友');
    await systemBack();
    await waitForText(PRIVATE_A);
    expect(os.get().activeApp).toBe(AppID.ChatHub);
});

it('從桌面直接開聊天室不算整合聊天，外觀與返回照舊', async () => {
    await openHub();
    await systemBack();
    await act(async () => { launchNavigationShortcut({ appId: AppID.Chat, characterId: 'b' }, { characters: os.get().characters, openApp: os.get().openApp, setActiveCharacterId: os.get().setActiveCharacterId, onMissingTarget: () => {}, openSettingsPanel: () => {} }); });
    await waitForText('私聊室:b');
    expect(document.documentElement.dataset.chatHub).toBeUndefined();
    await systemBack();
    expect(os.get().activeApp).toBe(AppID.Launcher);
});

async function reload() {
    const before = await import('./chatInbox');
    expect(before.isChatInboxOpen()).toBe(true);
    const pins = localStorage.getItem('sullyos_chat_pins_v1');

    await act(async () => root.unmount());
    vi.resetModules();

    // 模組暫態歸零，儲存空間原封不動。
    const after = await import('./chatInbox');
    expect(after).not.toBe(before);
    expect(after.isChatInboxOpen()).toBe(false);
    expect(localStorage.getItem('sullyos_chat_pins_v1')).toBe(pins);

    desktop.AppIcon = (await import('../components/os/AppIcon')).default;
    const { default: ReloadedShell } = await import('../components/PhoneShell');
    os.set({ activeApp: AppID.Launcher });
    root = createRoot(host);
    await act(async () => root.render(React.createElement(ReloadedShell)));
    await tapChatIcon();
    await waitForText(PRIVATE_A);
}

it('私聊與群組可置頂，置頂區排在前面且依最近訊息排序，取消後回原位', async () => {
    await tapChatIcon();
    await waitForText(PRIVATE_A);

    await togglePin('置頂 甲');
    await expectOrder(PRIVATE_A, GROUP_LATEST, PRIVATE_B);
    await togglePin('置頂 測試群');
    await expectOrder(GROUP_LATEST, PRIVATE_A, PRIVATE_B);

    // 重新置頂甲：排序看訊息時間，不看按置頂的先後。
    await togglePin('取消置頂 甲');
    await togglePin('置頂 甲');
    await expectOrder(GROUP_LATEST, PRIVATE_A, PRIVATE_B);

    await togglePin('取消置頂 測試群');
    await expectOrder(PRIVATE_A, GROUP_LATEST, PRIVATE_B);
    await togglePin('取消置頂 甲');
    await expectOrder(GROUP_LATEST, PRIVATE_B, PRIVATE_A);
});

it('置頂與取消置頂都跨重新載入保留', async () => {
    await tapChatIcon();
    await waitForText(PRIVATE_A);
    await togglePin('置頂 甲');
    await togglePin('置頂 測試群');

    await reload();
    await expectOrder(GROUP_LATEST, PRIVATE_A, PRIVATE_B);

    await togglePin('取消置頂 測試群');
    await reload();
    await expectOrder(PRIVATE_A, GROUP_LATEST, PRIVATE_B);
});

it('置頂依使用者空間分開', async () => {
    const original = window.localStorage;
    const useStorage = (value: Storage) => Object.defineProperty(window, 'localStorage', { configurable: true, value });
    try {
        useStorage(createSpaceStorage(original, 'default'));
        await tapChatIcon();
        await waitForText(PRIVATE_A);
        await togglePin('置頂 甲');

        useStorage(createSpaceStorage(original, 'u_b'));
        await reload();
        await expectOrder(GROUP_LATEST, PRIVATE_B, PRIVATE_A);
        await togglePin('置頂 乙');
        await expectOrder(PRIVATE_B, GROUP_LATEST, PRIVATE_A);

        useStorage(createSpaceStorage(original, 'default'));
        await reload();
        await expectOrder(PRIVATE_A, GROUP_LATEST, PRIVATE_B);
    } finally {
        useStorage(original);
    }
});

// ── 未讀：唯一已確認的來源是 OSContext.unreadMessages（以角色 id 計） ──

it('私聊未讀數取自 unreadMessages 並隨它更新', async () => {
    const hasBadge = (preview: string, count: string) => {
        const row = Array.from(host.querySelectorAll('button'))
            .find(button => button.textContent?.includes(preview))!;
        return Array.from(row.querySelectorAll('span')).some(span => span.textContent === count);
    };
    await tapChatIcon();
    await waitForText(PRIVATE_B);

    await act(async () => os.set({ unreadMessages: { b: 7 } }));
    expect(hasBadge(PRIVATE_B, '7')).toBe(true);
    expect(hasBadge(PRIVATE_A, '7')).toBe(false);

    await act(async () => os.set({ unreadMessages: { a: 12 } }));
    expect(hasBadge(PRIVATE_B, '7')).toBe(false);
    expect(hasBadge(PRIVATE_A, '9+')).toBe(true);
});

// ── 群聊未讀 ──

it('群聊未讀：既有訊息不算，之後的可見他人訊息按群累計，重新載入後保留', async () => {
    const save = (groupId: string, content: string, extra: object = {}) => DB.saveMessage({
        charId: 'a', groupId, role: 'assistant', type: 'text', content, ...extra,
    });
    const badge = (name: string) => Array.from(host.querySelectorAll('button'))
        .find(button => button.textContent?.includes(name))!
        .querySelector('.bg-red-500')?.textContent ?? '';
    const expectBadges = () => vi.waitFor(async () => {
        await act(() => new Promise<void>(resolve => setTimeout(resolve, 10)));
        expect([badge('未讀群甲'), badge('未讀群乙'), badge('測試群')]).toEqual(['2', '1', '']);
    });

    os.set({ groups: [...os.get().groups,
        { id: 'u1', name: '未讀群甲', members: ['a'], avatar: '', createdAt: 1 },
        { id: 'u2', name: '未讀群乙', members: ['a'], avatar: '', createdAt: 1 },
    ] });
    // 模擬升級：庫裡已有訊息、本機還沒有任何已讀狀態時才第一次開機。
    await act(async () => root.unmount());
    localStorage.clear();
    localStorage.setItem('sullyos_disclaimer_accepted', '1');
    await save('u1', '甲群舊訊息');
    await save('u2', '乙群舊訊息');
    root = createRoot(host);
    await act(async () => root.render(React.createElement(PhoneShell)));

    await tapChatIcon();
    await waitForText('甲群舊訊息');
    await waitForText('乙群舊訊息');
    expect([badge('未讀群甲'), badge('未讀群乙')]).toEqual(['', '']);

    await save('u1', '甲群新一');
    await save('u1', '自己說的', { charId: 'user', role: 'user' });
    await save('u1', '系統紀錄', { role: 'system' });
    await save('u1', '內部通話', { metadata: { source: 'call' } });
    await save('u1', '甲群新二');
    await save('u2', '乙群新一');
    // 群訊息不改 lastMsgTimestamp；列表現有的重讀時機是回到前台。
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitForText('甲群新二');
    await expectBadges();

    await reload();
    await expectBadges();
});

it('重讀重疊時，較慢的舊結果不會蓋掉新的群未讀與預覽', async () => {
    const save = (content: string) => DB.saveMessage({ charId: 'a', groupId: 'race', role: 'assistant', type: 'text', content });
    await save('重疊前舊訊息');
    await act(async () => os.set({ groups: [{ id: 'race', name: '重疊群', members: ['a'], avatar: '', createdAt: 1 }] }));
    await tapChatIcon();
    await waitForText('重疊前舊訊息');
    const badge = () => rowOf('重疊群').querySelector('.bg-red-500')?.textContent ?? '';
    expect(badge()).toBe('');

    // 第一次重讀已讀到舊結果，但卡住不回；limit 1 是預覽，其餘是未讀計數。
    const load = DB.getRecentGroupMessagesWithCount;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    vi.spyOn(DB, 'getRecentGroupMessagesWithCount').mockImplementation(async (...args) => {
        const result = await load(...args);
        if (args[1] !== 1 && !held) {
            held = true;
            await gate;
        }
        return result;
    });
    try {
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await vi.waitFor(() => expect(held).toBe(true));

        await save('重疊後新訊息');
        await act(async () => { window.dispatchEvent(new Event('group-messages-changed')); });
        await waitForText('重疊後新訊息');
        expect(badge()).toBe('1');
    } finally {
        release();
    }
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 50)));
    expect(badge()).toBe('1');
    expect(host.textContent).toContain('重疊後新訊息');
});

it('群聊已讀：只清那一群、只前進不後退，各使用者空間分開', async () => {
    const { countGroupUnread, ensureGroupReadBaselines, markGroupRead } = await import('./groupUnread');
    const save = (groupId: string) => DB.saveMessage({ charId: 'a', groupId, role: 'assistant', type: 'text', content: '新訊息' });
    const counts = async () => [await countGroupUnread('r1'), await countGroupUnread('r2')];
    const original = window.localStorage;
    const useStorage = (value: Storage) => Object.defineProperty(window, 'localStorage', { configurable: true, value });
    try {
        useStorage(createSpaceStorage(original, 'default'));
        // 還沒有起點時不報未讀；空群的起點是 0，之後第一條就算。
        expect(await counts()).toEqual([0, 0]);
        await ensureGroupReadBaselines(['r1', 'r2']);
        const first = await save('r1');
        const second = await save('r1');
        await save('r2');
        expect(await counts()).toEqual([2, 1]);

        // 已有起點就不再重設。
        await ensureGroupReadBaselines(['r1', 'r2']);
        expect(await counts()).toEqual([2, 1]);

        markGroupRead('r1', second);
        markGroupRead('r1', first);
        expect(await counts()).toEqual([0, 1]);

        useStorage(createSpaceStorage(original, 'u_b'));
        expect(await counts()).toEqual([0, 0]);
        markGroupRead('r2', first);
        useStorage(createSpaceStorage(original, 'default'));
        markGroupRead('r2', second + 1);
        useStorage(createSpaceStorage(original, 'u_b'));
        expect(await counts()).toEqual([0, 1]);
    } finally {
        useStorage(original);
    }
});

// ── 刪除入口：私聊走既有清理視窗，群聊只導到那個群的設定 ──

/** 隔離資料：兩位角色、一個群，各有訊息與記憶；回傳整庫內容供前後比對。 */
async function seedDeletion(prefix: string) {
    const [a, b, g] = [`${prefix}-a`, `${prefix}-b`, `${prefix}-g`];
    const characters = [{ id: a, name: '刪甲', avatar: '' }, { id: b, name: '刪乙', avatar: '' }];
    const group = { id: g, name: '刪群', members: [a, b], avatar: '', createdAt: 1 };
    for (const character of characters) await DB.saveCharacter({ ...character, description: '', systemPrompt: '', memories: [] } as any);
    await DB.saveGroup(group as any);
    const base = { role: 'assistant' as const, type: 'text' as const };
    await DB.saveMessage({ ...base, charId: a, content: '刪甲第一句', timestamp: 100 });
    await DB.saveMessage({ ...base, charId: b, content: '刪乙的話', timestamp: 200 });
    await DB.saveMessage({ ...base, charId: a, groupId: g, content: '刪群的話', timestamp: 300 });
    await DB.saveMessage({ ...base, charId: a, content: '刪甲最後一句', timestamp: 400 });
    const db = await openDB();
    await new Promise<void>((done, reject) => {
        const tx = db.transaction('memory_nodes', 'readwrite');
        tx.objectStore('memory_nodes').put({ id: `${prefix}-own`, charId: a, content: '個人記憶' });
        tx.objectStore('memory_nodes').put({ id: `${prefix}-group`, charId: a, groupId: g, content: '群記憶' });
        tx.oncomplete = () => done();
        tx.onerror = () => reject(tx.error);
    });
    markDirty.mockClear();
    os.set({ characters, groups: [group] });
    return { a, b, g };
}
const snapshot = async () => Object.fromEntries(await Promise.all(
    ['characters', 'groups', 'messages', 'memory_nodes'].map(async name => [name, await DB.getRawStoreData(name)]),
));
const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
    .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label);
const press = (label: string) => vi.waitFor(async () => {
    await act(() => new Promise<void>(done => setTimeout(done, 10)));
    const target = button(label);
    expect(target, `找不到「${label}」`).toBeTruthy();
    expect(target!.disabled, `「${label}」不能按`).toBe(false);
    await act(async () => target!.click());
}, { timeout: 3_000 });

it('刪除入口：說明會刪與會保留的項目，取消時資料庫完全不變', async () => {
    await seedDeletion('cancel');
    const before = await snapshot();
    await tapChatIcon();
    await waitForText('刪甲最後一句');

    await press('清理 刪甲 的聊天記錄');
    await waitForText('清理與「刪甲」的聊天記錄？');
    for (const text of ['會刪除：', '語音快取', '會保留：', '已存入的記憶']) expect(host.textContent).toContain(text);
    await press('取消');
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    await press('清空或解散 刪群');
    await waitForText('清空或解散「刪群」？');
    for (const text of ['公共話題盒', '這台裝置上的群記憶', '群訊息原文、成員的個人記憶']) expect(host.textContent).toContain(text);
    await press('取消');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(os.get().activeApp).toBe(AppID.Chat);

    // 進到清理視窗、看過預覽後才取消，也不寫入。
    await press('清理 刪甲 的聊天記錄');
    await press('選擇清理範圍');
    await press('從最早一則開始');
    await press('選到最新一則');
    await press('預覽清理範圍');
    await waitForText('永久刪除 2 則');
    await press('取消，返回選擇');
    await press('取消');
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    expect(await snapshot()).toEqual(before);
    expect(markDirty).not.toHaveBeenCalled();
});

it('刪除入口：私聊完成兩次確認後只刪那位角色的私聊，列表立即更新', async () => {
    const { a } = await seedDeletion('confirm');
    const before = await snapshot();
    await tapChatIcon();
    await waitForText('刪甲最後一句');

    await press('清理 刪甲 的聊天記錄');
    await press('選擇清理範圍');
    await press('從最早一則開始');
    await press('選到最新一則');
    await press('預覽清理範圍');
    await waitForText('角色：刪甲');
    await press('繼續第二次確認');
    const input = host.querySelector<HTMLInputElement>('[aria-label="永久刪除確認文字"]')!;
    expect(button('永久刪除 2 則')!.disabled).toBe(true);
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, CHAT_CLEANUP_CONFIRMATION);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('永久刪除 2 則');
    await waitForText('清理完成');
    await press('關閉');

    await vi.waitFor(async () => {
        await act(() => new Promise<void>(done => setTimeout(done, 10)));
        expect(rowOf('刪甲').textContent).not.toContain('刪甲最後一句');
    });
    expect(rowOf('刪乙').textContent).toContain('刪乙的話');
    expect(rowOf('刪群').textContent).toContain('刪群的話');
    // 除了刪甲的私聊原文，其他訊息、角色、群和記憶都原封不動。
    expect(await snapshot()).toEqual({
        ...before, messages: before.messages.filter((m: any) => m.charId !== a || m.groupId),
    });
    expect(markDirty).toHaveBeenCalledTimes(1);
    expect(markDirty).toHaveBeenCalledWith(expect.objectContaining({ char: expect.objectContaining({ id: a }) }), 'invalidate');
});

it('刪除入口：群聊確認後只打開同一群的設定，不直接刪任何資料', async () => {
    const { g } = await seedDeletion('group');
    const before = await snapshot();
    await tapChatIcon();
    await waitForText('刪群的話');

    await press('清空或解散 刪群');
    await press('前往群組設定');
    await waitForText(`群聊室:${g}/settings`);
    expect(os.get().activeApp).toBe(AppID.GroupChat);
    expect(await snapshot()).toEqual(before);

    // 群在設定裡解散後，回到列表就不再有這一列。
    await act(async () => os.set({ groups: [] }));
    await tapRoomBack();
    await waitForText('刪甲最後一句');
    expect(button('清空或解散 刪群')).toBeUndefined();
});

it('刪除入口：聊天上鎖時不能從列表打開清理視窗', async () => {
    const { a } = await seedDeletion('locked');
    localStorage.setItem('os_app_locks_v1', JSON.stringify([
        { kind: 'chat', targetId: a, byCharId: a, until: Date.now() + 3_600_000, at: Date.now() },
    ]));
    await tapChatIcon();
    await waitForText('已上鎖');
    expect(button('清理 刪甲 的聊天記錄')!.disabled).toBe(true);
    expect(button('清理 刪乙 的聊天記錄')!.disabled).toBe(false);
});

// 上面的群聊室是替身；這裡靜態確認真正的 GroupChat 以目標群打開設定，且列表沒有自己的刪除呼叫。
it('真正的 GroupChat 接住設定入口，列表不直接呼叫刪除', () => {
    const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
    expect(source('apps/GroupChat.tsx')).toContain("if (target && intent.entryId === 'settings') showGroupSettings(target);");
    expect(source('components/chat/ChatInbox.tsx')).not.toMatch(/DB\.(delete|clear)|deleteGroup|deleteCharacter/);
});

it('從列表解散群聊後回合併列表，刪除入口會捲到清空與解散', () => {
    const source = readFileSync(resolve(process.cwd(), 'apps/GroupChat.tsx'), 'utf8').replace(/\r\n/g, '\n');
    const dissolve = source.slice(source.indexOf('const handleDeleteGroup = async'), source.indexOf('const handleClearHistory = async'));
    expect(dissolve).toContain("if (activeGroup?.id === id) (onExitRoom ?? (() => setView('list')))();");
    expect(source).toContain("scrollToDangerZone.current = !!target && intent.entryId === 'settings';");
    expect(source).toMatch(/<div ref=\{dangerZoneRef\}[^>]*>\n\s*<label[^>]*>危險區域/);
});

// 已讀推進本身的行為測試在 groupReadMark.test.ts。
it('真正的 GroupChat 以畫面上本群的訊息推進已讀，並在重讀後通知列表', () => {
    const source = readFileSync(resolve(process.cwd(), 'apps/GroupChat.tsx'), 'utf8');
    expect(source).toContain("useGroupReadMark(view === 'chat' ? activeGroup?.id : undefined, messages, modalType === 'settings')");
    expect(source).toContain("setOpenedForSettings(!!target && intent.entryId === 'settings')");
    expect(source).toContain('window.dispatchEvent(new Event(GROUP_MESSAGES_CHANGED))');
});

// ── 清理後的預覽與未讀 ──

const settle = () => act(() => new Promise<void>(done => setTimeout(done, 50)));
const badgeOf = (name: string) => rowOf(name).querySelector('.bg-red-500')?.textContent ?? '';
const setUnread = (unreadMessages: Record<string, number>) => os.set({
    unreadMessages,
    clearUnread: (id: string) => {
        const { [id]: _removed, ...rest } = os.get().unreadMessages;
        os.set({ unreadMessages: rest });
    },
});
/** 已選好起點與終點後，走完兩次確認。 */
async function confirmCleanup(count: number) {
    await press('預覽清理範圍');
    await press('繼續第二次確認');
    const input = host.querySelector<HTMLInputElement>('[aria-label="永久刪除確認文字"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, CHAT_CLEANUP_CONFIRMATION);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(`永久刪除 ${count} 則`);
    await waitForText('清理完成');
    await press('關閉');
}

it('全部清空：刪除前的讀取不回寫、重讀失敗也不露出已刪內容，並立即清掉舊未讀', async () => {
    const { a, b } = await seedDeletion('stale');
    setUnread({ [a]: 3, [b]: 2 });
    await tapChatIcon();
    await waitForText('刪甲最後一句');
    expect([badgeOf('刪甲'), badgeOf('刪乙')]).toEqual(['3', '2']);

    // 第一次重讀拿到刪除前的結果後卡住；之後刪甲的重讀一律失敗。
    const load = DB.getRecentMessagesWithCount;
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    let held = false;
    let failures = 0;
    let failing = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(DB, 'getRecentMessagesWithCount').mockImplementation(async (...args) => {
        if (args[0] !== a || args[2] !== isChatPreviewMessage || !failing) return load(...args);
        if (held) { failures += 1; throw new Error('讀取失敗'); }
        held = true;
        const result = await load(...args);
        await gate;
        return result;
    });
    try {
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await vi.waitFor(() => expect(held).toBe(true));
        // 在 onDeleted 執行途中放行，舊結果會搶在重新渲染前回來。
        markDirty.mockImplementationOnce(() => release());

        await press('清理 刪甲 的聊天記錄');
        await press('選擇清理範圍');
        await press('從最早一則開始');
        await press('選到最新一則');
        await confirmCleanup(2);
    } finally {
        release();
    }
    await settle();
    expect(failures).toBeGreaterThan(0);
    expect(rowOf('刪甲').textContent).not.toContain('刪甲最後一句');
    expect([badgeOf('刪甲'), badgeOf('刪乙')]).toEqual(['', '2']);
    // 刪除交易已確認對話清空，不必等重讀成功。
    expect(os.get().unreadMessages).toEqual({ [b]: 2 });

    failing = false;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await settle();
    expect(rowOf('刪甲').textContent).not.toContain('刪甲最後一句');
    expect(os.get().unreadMessages).toEqual({ [b]: 2 });
});

it('全部清空後重讀失敗就離開：重新進入時，新訊息只算新的未讀', async () => {
    const { a, b } = await seedDeletion('remount');
    setUnread({ [a]: 3, [b]: 2 });
    await tapChatIcon();
    await waitForText('刪甲最後一句');

    await press('清理 刪甲 的聊天記錄');
    await press('選擇清理範圍');
    await press('從最早一則開始');
    await press('選到最新一則');
    // 從這裡起刪甲的預覽重讀一律失敗。
    const load = DB.getRecentMessagesWithCount;
    let failures = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spy = vi.spyOn(DB, 'getRecentMessagesWithCount').mockImplementation(async (...args) => {
        if (args[0] !== a || args[2] !== isChatPreviewMessage) return load(...args);
        failures += 1;
        throw new Error('讀取失敗');
    });
    await confirmCleanup(2);
    await settle();
    expect(failures).toBeGreaterThan(0);

    // 列表卸載期間收到新訊息，未讀照 OSContext 的做法累加。
    await act(async () => os.get().closeApp());
    expect(host.querySelector('[aria-label="聊天列表"]')).toBeNull();
    await DB.saveMessage({ charId: a, role: 'assistant', type: 'text', content: '清空後的新訊息' });
    const unread = os.get().unreadMessages;
    await act(async () => os.set({ unreadMessages: { ...unread, [a]: (unread[a] || 0) + 1 }, lastMsgTimestamp: 1 }));
    spy.mockImplementation(load);

    await tapChatIcon();
    await waitForText('清空後的新訊息');
    expect([badgeOf('刪甲'), badgeOf('刪乙')]).toEqual(['1', '2']);
    expect(os.get().unreadMessages).toEqual({ [a]: 1, [b]: 2 });
});

it('部分清理：沒刪到的最新預覽與所有未讀都保留', async () => {
    const { a, b } = await seedDeletion('partial');
    setUnread({ [a]: 3, [b]: 2 });
    await tapChatIcon();
    await waitForText('刪甲最後一句');

    await press('清理 刪甲 的聊天記錄');
    await press('選擇清理範圍');
    await press('從最早一則開始');
    await press('設為終點'); // 第一列就是最早一則
    await confirmCleanup(1);
    await settle();

    expect(rowOf('刪甲').textContent).toContain('刪甲最後一句');
    expect([badgeOf('刪甲'), badgeOf('刪乙')]).toEqual(['3', '2']);
    expect(os.get().unreadMessages).toEqual({ [a]: 3, [b]: 2 });
});
