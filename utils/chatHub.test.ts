// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { AppID, type ChatTheme } from '../types';
import { chatHubEntry, clearChatHubEntry, getChatHub, launchFromChatHub, returnsToChatHub, setChatHubTab, syncChatHubApp } from './chatHub';
import { DOCK_APPS, INSTALLED_APPS, LAUNCHER_HIDDEN_APP_IDS } from '../constants';
import { launcherDisplayName } from './launcherDisplayNames';
import { contactLetter, groupContacts } from './chatHubContacts';
import { accentText, adaptBubbleToHub, buildChatHubCss, CHAT_HUB_ACCENTS, CHAT_HUB_NEUTRAL, contrastRatio, DARK, LIGHT, resolveChatHubAccent, textOnAccent } from './chatHubTone';

afterEach(() => syncChatHubApp(AppID.Launcher, false));

describe('整合聊天的工作階段', () => {
    it('聊天室與從分頁打開的 App 會回來，回桌面後結束', () => {
        syncChatHubApp(AppID.ChatHub, false);
        setChatHubTab('me');
        launchFromChatHub(AppID.Bank);
        syncChatHubApp(AppID.Bank, false);
        expect(returnsToChatHub(getChatHub(), AppID.Bank)).toBe(true);
        expect(returnsToChatHub(getChatHub(), AppID.Chat)).toBe(true);
        expect(returnsToChatHub(getChatHub(), AppID.Settings)).toBe(false);
        syncChatHubApp(AppID.ChatHub, false);
        expect(getChatHub().tab).toBe('me');
        syncChatHubApp(AppID.Launcher, false);
        expect(getChatHub()).toMatchObject({ active: false, tab: 'chats', launched: null });
    });

    it('直接打開到某一頁：只有那個 App、只在通訊工作階段內認得，回到通訊就清掉', () => {
        launchFromChatHub(AppID.Settings, 'amsg2');
        expect(chatHubEntry(AppID.Settings)).toBeNull(); // 還沒進通訊：不算
        syncChatHubApp(AppID.ChatHub, false);
        launchFromChatHub(AppID.Settings, 'amsg2');
        syncChatHubApp(AppID.Settings, false);
        expect(chatHubEntry(AppID.Settings)).toBe('amsg2');
        expect(chatHubEntry(AppID.User)).toBeNull();
        syncChatHubApp(AppID.ChatHub, false);
        expect(chatHubEntry(AppID.Settings)).toBeNull();
        launchFromChatHub(AppID.Bank);
        expect(chatHubEntry(AppID.Bank)).toBeNull(); // 打開首頁不帶 entry
        launchFromChatHub(AppID.GroupChat, 'create');
        clearChatHubEntry();
        expect(chatHubEntry(AppID.GroupChat)).toBeNull();
        expect(returnsToChatHub(getChatHub(), AppID.GroupChat)).toBe(true); // 仍回通訊，只是照 App 自己的層級
    });

    it('改走原本的合併列表就不再回整合聊天', () => {
        syncChatHubApp(AppID.ChatHub, false);
        syncChatHubApp(AppID.Chat, true);
        expect(returnsToChatHub(getChatHub(), AppID.Chat)).toBe(false);
    });
});

describe('桌面只放「通訊」', () => {
    it('聊天、群聊、嗶嗶不在桌面與底欄，通訊在底欄；App 本身仍在已安裝清單', () => {
        expect(DOCK_APPS).toContain(AppID.ChatHub);
        for (const id of [AppID.Chat, AppID.GroupChat, AppID.FriendFeed]) {
            expect(LAUNCHER_HIDDEN_APP_IDS.has(id)).toBe(true);
            expect(DOCK_APPS).not.toContain(id);
            expect(INSTALLED_APPS.some(app => app.id === id)).toBe(true);
        }
        expect(launcherDisplayName(AppID.ChatHub, '糯米聊天')).toBe('通訊');
    });

    it('每種桌面外觀都略過併進通訊的 App', () => {
        for (const file of ['apps/Launcher.tsx', 'components/os/CompanionHome.tsx', 'components/os/HomelyHome.tsx', 'components/os/MobileGameHome.tsx', 'components/os/TamagotchiHome.tsx', 'context/OSContext.tsx']) {
            expect(readFileSync(file, 'utf8'), file).toContain('LAUNCHER_HIDDEN_APP_IDS.has(');
        }
    });
});

describe('強調色與深淺色', () => {
    it('只收六位色碼，其他一律回中性灰', () => {
        expect(resolveChatHubAccent('#ABCDEF')).toBe('#abcdef');
        for (const bad of [undefined, 3, 'red', '#fff', '#12345g', '#123456}body{display:none']) expect(resolveChatHubAccent(bad)).toBe(CHAT_HUB_NEUTRAL);
        expect(buildChatHubCss('#123456}body{display:none', false)).not.toContain('display:none');
    });

    it('任何強調色的按鈕字與文字都看得清楚', () => {
        for (const accent of [...CHAT_HUB_ACCENTS.map(item => item.value), '#ffffff', '#000000', '#ffff00', '#808080']) {
            expect(contrastRatio(accent, textOnAccent(accent))).toBeGreaterThanOrEqual(4.1);
            expect(contrastRatio(accentText(accent, true), DARK.raised)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(accentText(accent, false), LIGHT.ground)).toBeGreaterThanOrEqual(4.5);
        }
    });

    it('深色底是純中性灰：不全黑、不偏藍', () => {
        for (const color of Object.values(DARK)) {
            const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
            expect([g, b]).toEqual([r, r]);
            expect(r).toBeGreaterThan(0x1f);
        }
    });

    it('淺色不帶深色規則，深色規則只在整合聊天內生效', () => {
        expect(buildChatHubCss(undefined, false)).not.toContain('data-chat-hub=dark');
        const rules = buildChatHubCss(undefined, true).split('\n');
        for (const rule of rules) expect(rule.startsWith('html')).toBe(true);
        const feed = readFileSync('apps/friendFeedDark.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        for (const [, selectors] of feed.replace(/@media[^{]*\{/g, '').matchAll(/([^{}]+)\{[^{}]*\}/g))
            for (const selector of selectors.split(/,\s*(?=html)/)) expect(selector.trim()).toMatch(/^html\[data-chat-hub=dark\] /);
    });

    it('內建氣泡跟著換色，自製氣泡與整合聊天以外不動', () => {
        const side = { textColor: '#ffffff', backgroundColor: '#6366f1', borderRadius: 18, opacity: 1 };
        const preset = { id: 'default', name: 'x', type: 'preset', user: side, ai: side } as ChatTheme;
        const tone = { dark: true, accent: '#be3455' };
        expect(adaptBubbleToHub(preset, null)).toBe(preset);
        expect(adaptBubbleToHub(preset, tone)).toMatchObject({ user: { backgroundColor: '#be3455' }, ai: { backgroundColor: DARK.raised } });
        const custom = { ...preset, type: 'custom' } as ChatTheme;
        expect(adaptBubbleToHub(custom, tone)).toBe(custom);
    });
});

describe('聯絡人分組', () => {
    it('中英文都依首字母，其他放最後', () => {
        expect(['測試', '林小乙', 'amy', '張三', '安', '7號', '😀'].map(contactLetter)).toEqual(['C', 'L', 'A', 'Z', 'A', '#', '#']);
        expect(groupContacts([{ name: '7號' }, { name: '林' }, { name: 'Amy' }, { name: '安' }]).map(group => [group.letter, group.people.length])).toEqual([['A', 2], ['L', 1], ['#', 1]]);
    });
});

describe('點通知進來也算從通訊打開（2026-12-21）', () => {
    it('私聊通知：聊天室返回回通訊的聊天分頁', async () => {
        const hub = await import('./chatHub');
        hub.syncChatHubApp(AppID.Launcher, false);
        hub.openViaChatHub('chats');
        expect(hub.getChatHub()).toMatchObject({ active: true, tab: 'chats', launched: null });
        expect(hub.returnsToChatHub(hub.getChatHub(), AppID.Chat)).toBe(true);
    });
    it('嗶嗶通知：返回回通訊的動態分頁', async () => {
        const hub = await import('./chatHub');
        hub.syncChatHubApp(AppID.Launcher, false);
        hub.openViaChatHub('moments', AppID.FriendFeed);
        expect(hub.getChatHub().tab).toBe('moments');
        expect(hub.returnsToChatHub(hub.getChatHub(), AppID.FriendFeed)).toBe(true);
        hub.syncChatHubApp(AppID.Launcher, false);
        expect(hub.getChatHub().active).toBe(false);
    });
    it('通知的兩個入口都接上了', () => {
        const read = (p: string) => readFileSync(p, 'utf8');
        expect(read('context/OSContext.tsx')).toMatch(/openViaChatHub\('chats'\);\s*setActiveApp\(AppID\.Chat\)/);
        expect(read('components/os/FriendFeedNotification.tsx')).toContain("openViaChatHub('moments',AppID.FriendFeed)");
    });
});
