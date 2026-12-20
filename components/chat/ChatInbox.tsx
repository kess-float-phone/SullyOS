/** 私聊與群聊合併列表。外觀沿用群聊列表；只讀每段對話最新一條可顯示的訊息。 */
import React, { useEffect, useState } from 'react';
import { useOS } from '../../context/OSContext';
import { AppID, type Message } from '../../types';
import { DB } from '../../utils/db';
import { chatPreviewText, isChatPreviewMessage } from '../../utils/chatMessageVisibility';
import { PushPin } from '@phosphor-icons/react';
import { enterChatRoomFromInbox } from '../../utils/chatInbox';
import { readChatPins, toggleChatPin } from '../../utils/chatPins';
import { countGroupUnread, ensureGroupReadBaselines, GROUP_MESSAGES_CHANGED, isGroupPreviewMessage } from '../../utils/groupUnread';
import { launchNavigationShortcut } from '../../utils/navigationShortcutLaunch';
import { findAppLock, useAppLocks } from '../../utils/appLock';
import { formatWidgetMessageTime } from '../../utils/launcherWidgetData';
import { useReducedBlur } from '../../utils/blurPolicy';
import BackButton from '../os/BackButton';
import TokenImg from '../os/TokenImg';

/** 只摘要聊天頁實際看得到的字：有表面文字時不露原文，思考段落與卡片資料不外顯。 */
const previewText = (message: Message): string => {
    if (!['text', 'image', 'emoji', 'friend_feed_share_card'].includes(message.type)) return '[訊息]';
    const surface = message.metadata?.sarModuleSurface?.surface;
    const content = (typeof surface === 'string' && surface.trim() ? surface : message.content)
        .replace(/<(think|thinking|thought)>[\s\S]*?(<\/\1>|$)/gi, '')
        .replace(/<\/?[^<>]*>/g, '');
    return chatPreviewText({ type: message.type, content });
};

/** 名字就在旁邊，圖不重複報讀；沒有圖或載入失敗時顯示首字，不露裂圖。 */
const RowAvatar: React.FC<{ value?: string; name: string }> = ({ value, name }) => {
    const [failed, setFailed] = useState<string | null>(null);
    if (value && failed !== value) return <TokenImg value={value} alt="" onError={() => setFailed(value)} className="w-full h-full object-cover" />;
    return <span aria-hidden="true" className="w-full h-full flex items-center justify-center font-bold text-slate-500">{Array.from(name.trim())[0] || ''}</span>;
};

type Latest =Record<string, Message | undefined>;

const ChatInbox: React.FC = () => {
    const { characters, groups, userProfile, unreadMessages, lastMsgTimestamp, openApp, closeApp, setActiveCharacterId } = useOS();
    const locks = useAppLocks();
    const reducedBlur = useReducedBlur();
    const [latest, setLatest] = useState<Latest | null>(null);
    const [groupUnread, setGroupUnread] = useState<Record<string, number>>({});
    const [pins, setPins] = useState(readChatPins);
    const idsKey = JSON.stringify([characters.map(c => c.id), groups.map(g => g.id)]);

    useEffect(() => {
        let cancelled = false;
        const [charIds, groupIds] = JSON.parse(idsKey) as [string[], string[]];
        // 單一對話讀取失敗只略過它自己，保留上次的預覽，其他列照常更新。
        const read = async (key: string, load: () => Promise<{ messages: Message[] }>) => {
            try {
                return [key, (await load()).messages[0]] as const;
            } catch (error) {
                console.warn('Chat inbox could not load', key, error);
                return null;
            }
        };
        const readUnread = async (id: string) => {
            try {
                return [id, await countGroupUnread(id)] as const;
            } catch (error) {
                console.warn('Chat inbox could not count unread', id, error);
                return null;
            }
        };
        // 連續通知會讓多次重讀重疊；只採用最後一次，較慢的舊結果不得蓋掉新的。
        let latestRun = 0;
        const refresh = async () => {
            const run = ++latestRun;
            await ensureGroupReadBaselines(groupIds);
            const [entries, unread] = await Promise.all([
                Promise.all([
                    ...charIds.map(id => read(`c:${id}`, () => DB.getRecentMessagesWithCount(id, 1, isChatPreviewMessage))),
                    ...groupIds.map(id => read(`g:${id}`, () => DB.getRecentGroupMessagesWithCount(id, 1, isGroupPreviewMessage))),
                ]),
                Promise.all(groupIds.map(readUnread)),
            ]);
            if (cancelled || run !== latestRun) return;
            setLatest(previous => ({ ...previous, ...Object.fromEntries(entries.filter(entry => entry !== null)) }));
            setGroupUnread(previous => ({ ...previous, ...Object.fromEntries(unread.filter(entry => entry !== null)) }));
        };
        void refresh();
        // 群訊息不改 lastMsgTimestamp：靠群聊的落庫通知，回到前台時也再讀一次。
        window.addEventListener('focus', refresh);
        window.addEventListener(GROUP_MESSAGES_CHANGED, refresh);
        return () => {
            cancelled = true;
            window.removeEventListener('focus', refresh);
            window.removeEventListener(GROUP_MESSAGES_CHANGED, refresh);
        };
    }, [idsKey, lastMsgTimestamp]);

    const open = (appId: AppID.Chat | AppID.GroupChat, id: string) => {
        launchNavigationShortcut(appId === AppID.Chat ? { appId, characterId: id } : { appId, resourceId: id }, {
            characters, openApp, setActiveCharacterId, onMissingTarget: () => {}, openSettingsPanel: () => {},
        });
        // 進房路由會清掉來源，所以要在它之後記。
        enterChatRoomFromInbox(appId);
    };

    const now = Date.now();
    const rows = latest === null ? [] : [
        ...characters.map(c => {
            const message = latest[`c:${c.id}`];
            const locked = !!findAppLock(locks, 'chat', c.id, now);
            return {
                key: `c:${c.id}`, name: c.name, avatar: c.avatar, members: [] as typeof characters, round: 'rounded-full', message,
                text: locked ? '已上鎖' : message ? previewText(message) : '',
                unread: unreadMessages[c.id] || 0,
                onClick: () => open(AppID.Chat, c.id),
            };
        }),
        ...groups.map(g => {
            const message = latest[`g:${g.id}`];
            const sender = !message ? '' : message.role === 'user' ? userProfile?.name || '我'
                : characters.find(c => c.id === message.charId)?.name || '';
            return {
                key: `g:${g.id}`, name: g.name, avatar: g.avatar, round: 'rounded-2xl', message,
                // 沒設群頭像時拼前四位成員，同群聊列表。
                members: g.members.slice(0, 4).flatMap(id => characters.find(c => c.id === id) ?? []),
                text: message ? `${sender ? `${sender}：` : ''}${previewText(message)}` : '',
                unread: groupUnread[g.id] || 0,
                onClick: () => open(AppID.GroupChat, g.id),
            };
        }),
    ].map(row => ({ ...row, pinned: pins.includes(row.key) }))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.message?.timestamp || 0) - (a.message?.timestamp || 0));

    return (
        <div className="h-full w-full bg-slate-50 flex flex-col font-light">
            <div className="shrink-0 z-10">
                <div className={reducedBlur ? 'bg-white/95' : 'bg-transparent backdrop-blur-xl'} style={{ height: 'var(--chrome-top)' }} />
                <div className={`${reducedBlur ? 'bg-white/95' : 'bg-white/70 backdrop-blur-md'} flex items-end pb-3 px-4 border-b border-white/40 h-20`}>
                    <BackButton onClick={closeApp} className="text-slate-600" />
                    <h1 className="font-medium text-slate-700 text-lg tracking-wide pl-2">聊天</h1>
                </div>
            </div>

            <div className="flex-1 min-h-0 p-4 overflow-y-auto no-scrollbar" style={{ paddingBottom: 'calc(1rem + var(--safe-bottom))' }}>
                {/* role 要明寫：Safari 對去掉項目符號的 ul 不再報清單。 */}
                <ul role="list" aria-label="聊天列表" className="space-y-3">
                    {rows.map(row => (
                        <li key={row.key} className="relative w-full bg-white rounded-2xl shadow-sm border border-slate-100 flex items-center active:scale-[0.98] transition-all hover:bg-primary/5">
                            <button type="button" onClick={row.onClick} className="flex-1 min-w-0 text-left p-4 pr-1 flex items-center gap-4 rounded-2xl">
                                <div className={`w-14 h-14 shrink-0 ${row.round} bg-slate-100 overflow-hidden border border-slate-200 shadow-sm`}>
                                    {row.avatar || !row.members.length ? <RowAvatar value={row.avatar} name={row.name} /> : (
                                        <div className="grid grid-cols-2 gap-0.5 p-0.5 w-full h-full bg-slate-200 text-[10px]">
                                            {row.members.map(member => (
                                                <div key={member.id} className="min-w-0 min-h-0 overflow-hidden rounded-sm bg-white">
                                                    <RowAvatar value={member.avatar} name={member.name} />
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-baseline gap-2">
                                        <span className="flex-1 min-w-0 font-bold text-slate-700 truncate text-base">{row.name}</span>
                                        {row.message && <span className="shrink-0 text-[10px] text-slate-500 tabular-nums">{formatWidgetMessageTime(row.message.timestamp)}</span>}
                                    </div>
                                    <div className="flex items-center gap-2 mt-1">
                                        <span className="flex-1 min-w-0 truncate text-xs text-slate-500">{row.text}</span>
                                        {row.unread > 0 && <>
                                            <span aria-hidden="true" className="shrink-0 min-w-5 h-5 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">{row.unread > 9 ? '9+' : row.unread}</span>
                                            <span className="sr-only">{`${row.unread > 9 ? '超過 9' : row.unread} 則未讀`}</span>
                                        </>}
                                    </div>
                                </div>
                            </button>
                            {/* 名稱本身會在「置頂／取消置頂」間切換，所以不再加 aria-pressed，免得狀態報兩次。 */}
                            <button
                                type="button"
                                aria-label={`${row.pinned ? '取消置頂' : '置頂'} ${row.name}`}
                                onClick={() => setPins(current => toggleChatPin(current, row.key))}
                                className={`shrink-0 mr-1 w-11 h-11 flex items-center justify-center rounded-full hover:bg-black/5 active:scale-90 transition-transform ${row.pinned ? 'text-primary' : 'text-slate-500'}`}
                            >
                                <PushPin aria-hidden="true" className="w-5 h-5" weight={row.pinned ? 'fill' : 'regular'} />
                            </button>
                        </li>
                    ))}
                </ul>
                {latest !== null && rows.length === 0 && <p className="text-center text-slate-500 text-xs py-10">還沒有聊天</p>}
            </div>
        </div>
    );
};

export default ChatInbox;
