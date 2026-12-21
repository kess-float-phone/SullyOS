/** 整合聊天：訊息、聯絡人、動態、主頁四個分頁的外殼。內容都接原生 App，這裡不另存聊天資料。 */
import React, { Suspense, useEffect, useMemo, useState } from 'react';
import {
    Aperture, AddressBook, CaretRight, ChatCircle, Check, Cube, IdentificationCard, MagnifyingGlass, PaintBrush,
    Palette, PaperPlaneTilt, PiggyBank, PlusCircle, SlidersHorizontal, Smiley, UserCircle, UserPlus, UsersThree,
} from '@phosphor-icons/react';
import { OSPreviewProvider, useOS } from '../context/OSContext';
import { AppID, type CharacterProfile, type Emoji, type EmojiCategory } from '../types';
import ChatInbox from '../components/chat/ChatInbox';
import AppLockScreen from '../components/os/AppLockScreen';
import BackButton from '../components/os/BackButton';
import Switch from '../components/os/Switch';
import TokenImg from '../components/os/TokenImg';
import { useLocalBackHandler } from '../hooks/useLocalBackHandler';
import { markAmsgStateDirtyForAll } from '../utils/amsgStateSync';
import { findAppLock, useAppLocks } from '../utils/appLock';
import { trackEvent } from '../utils/analytics';
import { ledgerTotals } from '../utils/bankLedger';
import { getReducedBlurPreference, setReducedBlurPreference } from '../utils/blurPolicy';
import { characterLaunch } from '../utils/characterLaunch';
import { characterRemark } from '../utils/characterRemark';
import { launchFromChatHub, setChatHubFilter, setChatHubTab, useChatHub, type ChatHubTab } from '../utils/chatHub';
import { groupContacts } from '../utils/chatHubContacts';
import { CHAT_HUB_ACCENTS, resolveChatHubAccent, textOnAccent, useSystemDark } from '../utils/chatHubTone';
import { loadChatInputPreferences, saveChatInputPreferences } from '../utils/chatInputPreferences';
import { DB } from '../utils/db';
import { formatMoney } from '../utils/format';
import { requestFriendInbox } from '../utils/friendFeedInbox';
import { launchNavigationShortcut } from '../utils/navigationShortcutLaunch';
import type { NavigationShortcut } from '../utils/navigationShortcuts';
import { requestSettingsFocus } from '../utils/settingsNavigation';
import '../components/chatHub/chatHub.css';
import './friendFeedDark.css';

const FriendFeedApp = React.lazy(() => import('./FriendFeedApp'));
const StickerLibrary = React.lazy(() => import('../components/chat/StickerLibrary'));

const TABS: { id: ChatHubTab; label: string; Icon: typeof ChatCircle }[] = [
    { id: 'chats', label: '訊息', Icon: ChatCircle },
    { id: 'contacts', label: '聯絡人', Icon: AddressBook },
    { id: 'moments', label: '動態', Icon: Aperture },
    { id: 'me', label: '主頁', Icon: UserCircle },
];
const FILTERS = [{ id: 'all', label: '全部' }, { id: 'private', label: '私聊' }, { id: 'group', label: '群組' }] as const;

/** 圖載入失敗時退回首字，不露裂圖。 */
const Avatar: React.FC<{ value?: string; name: string }> = ({ value, name }) => {
    const [failed, setFailed] = useState('');
    return <span className="hub-avatar" aria-hidden="true">
        {value && failed !== value ? <TokenImg value={value} alt="" onError={() => setFailed(value)} /> : Array.from(name.trim())[0] || ''}
    </span>;
};

const SearchBox: React.FC<{ label: string; value: string; onChange: (value: string) => void }> = ({ label, value, onChange }) => (
    <label className="hub-search">
        <MagnifyingGlass size={20} aria-hidden="true" />
        <input type="search" aria-label={label} placeholder={`${label}…`} value={value} onChange={event => onChange(event.target.value)} />
    </label>
);

const Chats: React.FC = () => {
    const { filter } = useChatHub();
    const [query, setQuery] = useState('');
    return <>
        <SearchBox label="搜尋聊天" value={query} onChange={setQuery} />
        <div className="hub-chips" role="group" aria-label="聊天分類">
            {FILTERS.map(item => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setChatHubFilter(item.id)}>{item.label}</button>)}
        </div>
        <ChatInbox hub={{ filter, query }} />
    </>;
};

const Contacts: React.FC<{ go: (shortcut: NavigationShortcut) => void }> = ({ go }) => {
    const { characters, groups } = useOS();
    const [query, setQuery] = useState('');
    const needle = query.trim().toLocaleLowerCase();
    const sections = useMemo(() => groupContacts(characters.filter(c =>
        !needle || `${c.name}\n${characterRemark(c.description)}`.toLocaleLowerCase().includes(needle))), [characters, needle]);
    const openSettings = (person: CharacterProfile) => go({ appId: AppID.Character, characterId: person.id, entryId: 'identity' });
    return <div className="pb-4">
        <SearchBox label="搜尋聯絡人" value={query} onChange={setQuery} />
        {!needle && <div className="pt-3">
            <div className="hub-person"><button type="button" onClick={() => go({ appId: AppID.Character })}>
                <span className="hub-avatar is-accent"><UserPlus size={25} aria-hidden="true" /></span>
                <span className="hub-lines"><span>新的朋友</span><span>建立角色或匯入角色卡</span></span>
            </button></div>
            <div className="hub-person"><button type="button" onClick={() => { setChatHubFilter('group'); setChatHubTab('chats'); }}>
                <span className="hub-avatar"><UsersThree size={25} aria-hidden="true" /></span>
                <span className="hub-lines"><span>我的群聊</span><span>{groups.length} 個群聊</span></span>
            </button></div>
        </div>}
        {sections.map(section => <section key={section.letter} aria-label={section.letter}>
            <h2 className="hub-letter">{section.letter}</h2>
            {section.people.map(person => <div className="hub-person" key={person.id}>
                <button type="button" onClick={() => go({ appId: AppID.Chat, characterId: person.id })}>
                    <Avatar value={person.avatar} name={person.name} />
                    <span className="hub-lines"><span>{person.name}</span>{characterRemark(person.description) && <span>{characterRemark(person.description)}</span>}</span>
                </button>
                <button type="button" aria-label={`${person.name} 的角色設定`} onClick={() => openSettings(person)}><SlidersHorizontal size={20} aria-hidden="true" /></button>
            </div>)}
        </section>)}
        {!sections.length && <p className="hub-empty">{needle ? '沒有符合的聯絡人' : '還沒有聯絡人'}</p>}
    </div>;
};

const Item: React.FC<{ Icon: typeof ChatCircle; title: string; detail: string; onClick: () => void }> = ({ Icon, title, detail, onClick }) => (
    <button type="button" className="hub-item" onClick={onClick}>
        <Icon size={23} aria-hidden="true" />
        <span className="hub-lines"><span>{title}</span><span>{detail}</span></span>
        <CaretRight size={16} aria-hidden="true" />
    </button>
);

const AccentPicker: React.FC = () => {
    const { theme, updateTheme } = useOS();
    const current = resolveChatHubAccent(theme.chatHubAccent);
    const preset = CHAT_HUB_ACCENTS.some(item => item.value === current);
    // 原生選色器拖動時會連續觸發，先留在畫面上，停手再存。
    const [draft, setDraft] = useState<string | null>(null);
    useEffect(() => {
        if (!draft) return;
        const timer = setTimeout(() => { void updateTheme({ chatHubAccent: draft }); setDraft(null); }, 250);
        return () => clearTimeout(timer);
    }, [draft]);
    const custom = draft ?? (preset ? null : current);
    const pick = (value: string) => { setDraft(null); void updateTheme({ chatHubAccent: value }); };
    return <div className="hub-card">
        <div className="hub-item"><Palette size={23} aria-hidden="true" /><span className="hub-lines"><span id="hub-accent">強調色</span></span></div>
        <div className="hub-accents" role="group" aria-labelledby="hub-accent">
            {CHAT_HUB_ACCENTS.map(item => <button key={item.value} type="button" aria-label={item.label} aria-pressed={!custom && current === item.value} onClick={() => pick(item.value)}>
                <span style={{ background: item.value, color: textOnAccent(item.value) }}>{!custom && current === item.value && <Check size={16} weight="bold" aria-hidden="true" />}</span>
            </button>)}
            <label data-on={!!custom}>
                <span style={{ background: custom || 'conic-gradient(#d66,#cc5,#5b6,#5bc,#66d,#c5b,#d66)' }}>{custom && <Check size={16} weight="bold" aria-hidden="true" style={{ color: textOnAccent(custom) }} />}</span>
                <input type="color" aria-label="自訂顏色" value={custom || current} onChange={event => setDraft(event.target.value)} />
            </label>
        </div>
    </div>;
};

const Me: React.FC<{ go: (shortcut: NavigationShortcut) => void; onStickers: () => void }> = ({ go, onStickers }) => {
    const { characters, groups, userProfile, openApp } = useOS();
    const locks = useAppLocks();
    const bankLocked = !!findAppLock(locks, 'app', AppID.Bank, Date.now());
    const [balance, setBalance] = useState<string | null>(null);
    const [input, setInput] = useState(loadChatInputPreferences);
    const [reduced, setReduced] = useState(getReducedBlurPreference);
    useEffect(() => {
        let alive = true;
        const now = new Date();
        const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        void Promise.all([DB.getAllTransactions(), DB.getBankState()]).then(([transactions, state]) => {
            if (alive) setBalance(`${state?.config?.currencySymbol || '¥'}${formatMoney(ledgerTotals(transactions.filter(tx => tx.dateStr?.startsWith(month))).balance)}`);
        }).catch(error => console.warn('Chat hub could not read ledger', error));
        return () => { alive = false; };
    }, []);
    return <div className="hub-me">
        <button type="button" className="hub-me-head" onClick={() => openApp(AppID.User)}>
            <Avatar value={userProfile.avatar} name={userProfile.name} />
            <span className="hub-lines"><strong>{userProfile.name || '未設定名字'}</strong><span>{characters.length} 個角色・{groups.length} 個群聊</span></span>
            <CaretRight size={18} aria-hidden="true" />
        </button>
        <button type="button" className="hub-card hub-bank" onClick={() => openApp(AppID.Bank)}>
            <span><b>存錢罐</b><b>本月結餘</b></span>
            <strong>{bankLocked ? '已上鎖' : balance ?? '—'}</strong>
            <span>收支記帳與預算<PiggyBank size={20} aria-hidden="true" /></span>
        </button>
        <div className="hub-card hub-quick">
            <button type="button" onClick={() => { requestFriendInbox(); setChatHubTab('moments'); }}><span><Aperture size={25} aria-hidden="true" /></span><span>嗶嗶互動</span></button>
            <button type="button" onClick={onStickers}><span><Smiley size={25} aria-hidden="true" /></span><span>貼圖庫</span></button>
            <button type="button" onClick={() => go({ appId: AppID.Appearance, entryId: 'sharing' })}><span><PaintBrush size={25} aria-hidden="true" /></span><span>聊天裝扮</span></button>
        </div>
        <AccentPicker />
        <div className="hub-card">
            <Item Icon={PaperPlaneTilt} title="主動訊息 2.0" detail="即時對話、定時主動訊息與推送" onClick={() => { requestSettingsFocus('amsg2'); openApp(AppID.Settings); launchFromChatHub(AppID.Settings, 'amsg2'); }} />
            <Item Icon={IdentificationCard} title="個人檔案" detail="名字、頭像與關於我" onClick={() => openApp(AppID.User)} />
            <Item Icon={Cube} title="我的手辦櫃" detail="Chibi 與 3D 家園形象" onClick={() => go({ appId: AppID.User, entryId: 'figures' })} />
            <Item Icon={SlidersHorizontal} title="全域聊天外觀" detail="頭像、氣泡、背景與白框" onClick={() => go({ appId: AppID.Appearance, entryId: 'theme' })} />
        </div>
        <div className="hub-card">
            <div className="hub-item"><span className="hub-lines"><span id="hub-enter">按 Enter 傳送</span><span>關閉後 Enter 用來換行</span></span>
                <Switch aria-label="按 Enter 傳送" checked={input.enterToSend} onChange={enterToSend => { const next = { ...loadChatInputPreferences(), enterToSend }; saveChatInputPreferences(next); setInput(next); }} /></div>
            <div className="hub-item"><span className="hub-lines"><span>減弱模糊</span><span>關掉毛玻璃效果</span></span>
                <Switch aria-label="減弱模糊" checked={reduced} onChange={next => { setReducedBlurPreference(next); setReduced(getReducedBlurPreference()); }} /></div>
        </div>
    </div>;
};

const Stickers: React.FC<{ onClose: () => void }> = ({ onClose }) => {
    const { characters, characterGroups, activeCharacterId, apiConfig, updateCharacter, userProfile, groups, realtimeConfig } = useOS();
    const [data, setData] = useState<{ emojis: Emoji[]; categories: EmojiCategory[] } | null>(null);
    const load = async () => {
        await DB.initializeEmojiData();
        const [emojis, categories] = await Promise.all([DB.getEmojis(), DB.getEmojiCategories()]);
        setData({ emojis, categories });
    };
    useEffect(() => { void load().catch(error => { console.warn('Chat hub could not read stickers', error); onClose(); }); }, []);
    if (!data) return null;
    return <Suspense fallback={null}><StickerLibrary emojis={data.emojis} groups={data.categories} characters={characters} characterGroups={characterGroups}
        characterId={activeCharacterId} api={apiConfig} onClose={onClose}
        onVision={async (id, enabled) => { await updateCharacter(id, { stickerVision: enabled }); }}
        onChange={async () => { await load(); markAmsgStateDirtyForAll({ characters, userProfile, groups, realtimeConfig }); }} /></Suspense>;
};

const ChatHubApp: React.FC = () => {
    const os = useOS();
    const { tab } = useChatHub();
    const dark = useSystemDark();
    const locks = useAppLocks();
    const [stickers, setStickers] = useState(false);
    const feedLock = findAppLock(locks, 'app', AppID.FriendFeed, Date.now());
    const unread = os.characters.reduce((sum, c) => sum + (os.unreadMessages[c.id] || 0), 0);
    // 從這裡打開的每個 App 都記下來源，關閉時回到原本的分頁。
    const value = useMemo(() => ({ ...os, openApp: (id: AppID) => { launchFromChatHub(id); os.openApp(id); } }), [os]);
    const go = (shortcut: NavigationShortcut) => {
        if (shortcut.appId === AppID.Character && !shortcut.characterId) { characterLaunch.consume(); value.openApp(AppID.Character); return; }
        // 直接打開到某一頁（角色、子頁）時記下來，離開那一頁就回通訊。
        const entry = shortcut.characterId ?? shortcut.entryId ?? null;
        launchNavigationShortcut(shortcut, {
            characters: os.characters, openApp: id => { launchFromChatHub(id, entry); os.openApp(id); }, setActiveCharacterId: os.setActiveCharacterId, onMissingTarget: () => {}, openSettingsPanel: () => {},
        });
    };
    useLocalBackHandler(() => { setChatHubTab('chats'); return true; }, 0, tab !== 'chats');
    const title = tab === 'contacts' ? '聯絡人' : tab === 'me' ? '主頁' : '聊天';
    return <OSPreviewProvider value={value}>
        <div className="chat-hub" data-statusbar-tone={dark ? 'light' : undefined}>
            {tab !== 'moments' && <header className="chat-hub-top"><div>
                <BackButton onClick={os.closeApp} aria-label="返回桌面" />
                <h1>{title}</h1>
                {tab !== 'me' && <button type="button" className="chat-hub-icon" aria-label={tab === 'chats' ? '建立群聊' : '新增角色'}
                    onClick={() => go(tab === 'chats' ? { appId: AppID.GroupChat, entryId: 'create' } : { appId: AppID.Character })}><PlusCircle size={27} aria-hidden="true" /></button>}
            </div></header>}
            <main key={tab} className={`chat-hub-body${tab === 'moments' ? ' is-feed' : ''}`}>
                {tab === 'chats' && <Chats />}
                {tab === 'contacts' && <Contacts go={go} />}
                {tab === 'moments' && (feedLock ? <AppLockScreen lock={feedLock} onBack={() => setChatHubTab('chats')} />
                    : <Suspense fallback={<p className="hub-empty" role="status">正在開啟嗶嗶…</p>}><FriendFeedApp onBack={() => setChatHubTab('chats')} /></Suspense>)}
                {tab === 'me' && <Me go={go} onStickers={() => setStickers(true)} />}
            </main>
            <nav className="chat-hub-nav" aria-label="分頁"><div>
                {TABS.map(({ id, label, Icon }) => <button key={id} type="button" aria-current={tab === id ? 'page' : undefined}
                    onClick={() => { if (tab !== id) trackEvent('切换整合聊天分页', { 分页: label }); setChatHubTab(id); }}>
                    <Icon size={24} weight={tab === id ? 'fill' : 'regular'} aria-hidden="true" />{label}
                    {id === 'chats' && unread > 0 && <><i aria-hidden="true">{unread > 99 ? '99+' : unread}</i><span className="sr-only">有未讀訊息</span></>}
                </button>)}
            </div></nav>
        </div>
        {stickers && <Stickers onClose={() => setStickers(false)} />}
    </OSPreviewProvider>;
};

export default ChatHubApp;
