/** 私聊與群聊合併列表。外觀沿用群聊列表；只讀每段對話最新一條可顯示的訊息。 */
import React, { useEffect, useRef, useState } from 'react';
import { useOS } from '../../context/OSContext';
import { AppID, type Message } from '../../types';
import { DB } from '../../utils/db';
import { chatPreviewText, isChatPreviewMessage } from '../../utils/chatMessageVisibility';
import { PushPin, Trash } from '@phosphor-icons/react';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { markAmsgStateDirty } from '../../utils/amsgStateSync';
import { trackEvent } from '../../utils/analytics';
import DeletionImpact from '../os/DeletionImpact';
import ChatHistoryCleanupModal from './ChatHistoryCleanupModal';
import { enterChatRoomFromInbox } from '../../utils/chatInbox';
import type { ChatHubFilter } from '../../utils/chatHub';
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

/** 有鍵但值為 undefined：已知沒有可預覽的訊息；沒有鍵：還沒讀成功過。 */
type Latest = Record<string, Message | undefined>;

/** 放進整合聊天時：自己不畫頂欄，分類與搜尋由外面給，進房後也回到外面。 */
export interface ChatInboxHub { filter: ChatHubFilter; query: string }

const ChatInbox: React.FC<{ hub?: ChatInboxHub }> = ({ hub }) => {
    const { characters, groups, userProfile, unreadMessages, clearUnread, lastMsgTimestamp, openApp, closeApp, setActiveCharacterId, realtimeConfig } = useOS();
    const locks = useAppLocks();
    const reducedBlur = useReducedBlur();
    const [latest, setLatest] = useState<Latest | null>(null);
    const [groupUnread, setGroupUnread] = useState<Record<string, number>>({});
    const [pins, setPins] = useState(readChatPins);
    const [cleanupId, setCleanupId] = useState<string | null>(null);
    const [cleanedCount, setCleanedCount] = useState(0);
    // 連續通知會讓多次重讀重疊；只採用最後一次，較慢的舊結果不得蓋掉新的。清理完成時也會推進，作廢刪除前的讀取。
    const latestRun = useRef(0);
    const { requestConfirm, confirmDialog } = useConfirmDialog();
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
        const refresh = async () => {
            const run = ++latestRun.current;
            await ensureGroupReadBaselines(groupIds);
            const [entries, unread] = await Promise.all([
                Promise.all([
                    ...charIds.map(id => read(`c:${id}`, () => DB.getRecentMessagesWithCount(id, 1, isChatPreviewMessage))),
                    ...groupIds.map(id => read(`g:${id}`, () => DB.getRecentGroupMessagesWithCount(id, 1, isGroupPreviewMessage))),
                ]),
                Promise.all(groupIds.map(readUnread)),
            ]);
            if (cancelled || run !== latestRun.current) return;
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
    }, [idsKey, lastMsgTimestamp, cleanedCount]);

    const open = (appId: AppID.Chat | AppID.GroupChat, id: string, entryId?: 'settings') => {
        launchNavigationShortcut(appId === AppID.Chat ? { appId, characterId: id } : { appId, resourceId: id, entryId }, {
            characters, openApp, setActiveCharacterId, onMissingTarget: () => {}, openSettingsPanel: () => {},
        });
        // 進房路由會清掉來源，所以要在它之後記。
        if (!hub) enterChatRoomFromInbox(appId);
    };

    // 列表本身不刪任何東西：私聊交給既有的清理視窗（選範圍＋兩次確認），群聊導到那個群的設定。
    const cleanPrivate = async (id: string, name: string) => {
        if (await requestConfirm({
            title: `清理與「${name}」的聊天記錄？`,
            message: <>
                <DeletionImpact
                    removed="你在下一步選取的聊天、見面、通話與劇情陪伴記錄原文，以及對應的聊天語音快取。"
                    kept="角色和角色設定、已存入的記憶、收藏、劇情正文，以及沒有選取的記錄。角色仍會留在聊天列表。"
                />
                <p className="mt-2">下一步先選範圍，再經過兩次確認才會刪除。</p>
            </>,
            confirmText: '選擇清理範圍',
        })) setCleanupId(id);
    };
    const manageGroup = async (id: string, name: string) => {
        if (await requestConfirm({
            title: `清空或解散「${name}」？`,
            message: <div className="space-y-2">
                <p><b className="text-slate-700">清空聊天：</b>刪除群訊息原文，可選擇保留最後 10 條。群聊、公共話題盒、成員私聊裡的話題盒卡片和已存入的記憶會保留。</p>
                <p><b className="text-slate-700">解散群聊：</b>刪除群聊和群設定、公共話題盒、成員私聊裡的話題盒卡片，以及這台裝置上的群記憶。群訊息原文、成員的個人記憶和遠端向量庫裡的群記憶副本會保留，但無法再從列表打開這個群。</p>
                <p>兩個操作都在群組設定最下方，按下後會再確認一次。</p>
            </div>,
            confirmText: '前往群組設定',
            variant: 'warning',
        })) open(AppID.GroupChat, id, 'settings');
    };

    const query = hub?.query.trim().toLocaleLowerCase() || '';
    const now = Date.now();
    // 清理視窗會顯示訊息原文，上鎖期間不開。
    const cleanupCharacter = characters.find(c => c.id === cleanupId && !findAppLock(locks, 'chat', c.id, now));
    useLocalBackHandler(() => { setCleanupId(null); return true; }, 40, !!cleanupCharacter);
    const rows = latest === null ? [] : [
        ...characters.map(c => {
            const message = latest[`c:${c.id}`];
            const locked = !!findAppLock(locks, 'chat', c.id, now);
            return {
                key: `c:${c.id}`, name: c.name, avatar: c.avatar, members: [] as typeof characters, round: 'rounded-full', message,
                text: locked ? '已上鎖' : message ? previewText(message) : '',
                // 已知沒有訊息的對話不顯示舊未讀；還沒讀成功過的照常顯示。
                unread: !message && `c:${c.id}` in latest ? 0 : unreadMessages[c.id] || 0,
                onClick: () => open(AppID.Chat, c.id),
                locked, deleteLabel: `清理 ${c.name} 的聊天記錄`,
                onDelete: () => cleanPrivate(c.id, c.name),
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
                locked: false, deleteLabel: `清空或解散 ${g.name}`,
                onDelete: () => manageGroup(g.id, g.name),
            };
        }),
    ].filter(row => !hub || ((hub.filter === 'all' || (hub.filter === 'group') === row.key.startsWith('g:'))
        && (!query || row.name.toLocaleLowerCase().includes(query) || (!row.locked && row.text.toLocaleLowerCase().includes(query)))))
        .map(row => ({ ...row, pinned: pins.includes(row.key) }))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.message?.timestamp || 0) - (a.message?.timestamp || 0));

    return (
        <div className={hub ? 'hub-inbox' : 'h-full w-full bg-slate-50 flex flex-col font-light'}>
            {!hub && <div className="shrink-0 z-10">
                <div className={reducedBlur ? 'bg-white/95' : 'bg-transparent backdrop-blur-xl'} style={{ height: 'var(--chrome-top)' }} />
                <div className={`${reducedBlur ? 'bg-white/95' : 'bg-white/70 backdrop-blur-md'} flex items-end pb-3 px-4 border-b border-white/40 h-20`}>
                    <BackButton onClick={closeApp} className="text-slate-600" />
                    <h1 className="font-medium text-slate-700 text-lg tracking-wide pl-2">聊天</h1>
                </div>
            </div>}

            <div className={hub ? '' : 'flex-1 min-h-0 p-4 overflow-y-auto no-scrollbar'} style={hub ? undefined : { paddingBottom: 'calc(1rem + var(--safe-bottom))' }}>
                {/* role 要明寫：Safari 對去掉項目符號的 ul 不再報清單。 */}
                <ul role="list" aria-label="聊天列表" className={hub ? '' : 'space-y-3'}>
                    {rows.map(row => (
                        <li key={row.key} className={hub ? 'hub-row' : 'relative w-full bg-white rounded-2xl shadow-sm border border-slate-100 flex items-center active:scale-[0.98] transition-all hover:bg-primary/5'}>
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
                                            <span aria-hidden="true" className={`shrink-0 min-w-5 h-5 px-1 rounded-full ${hub ? 'bg-primary' : 'bg-red-500 text-white'} text-[10px] font-bold flex items-center justify-center`}>{row.unread > 9 ? '9+' : row.unread}</span>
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
                                className={`shrink-0 w-11 h-11 flex items-center justify-center rounded-full hover:bg-black/5 active:scale-90 transition-transform ${row.pinned ? 'text-primary' : 'text-slate-500'}`}
                            >
                                <PushPin aria-hidden="true" className="w-5 h-5" weight={row.pinned ? 'fill' : 'regular'} />
                            </button>
                            <button
                                type="button"
                                aria-label={row.deleteLabel}
                                disabled={row.locked}
                                onClick={() => void row.onDelete()}
                                className="shrink-0 mr-1 w-11 h-11 flex items-center justify-center rounded-full text-slate-500 hover:bg-red-50 hover:text-red-500 active:scale-90 transition-transform disabled:opacity-30"
                            >
                                <Trash aria-hidden="true" className="w-5 h-5" />
                            </button>
                        </li>
                    ))}
                </ul>
                {latest !== null && rows.length === 0 && <p className="text-center text-slate-500 text-xs py-10">{query ? '沒有符合的聊天' : '還沒有聊天'}</p>}
            </div>
            {cleanupCharacter && <ChatHistoryCleanupModal
                key={cleanupCharacter.id}
                character={cleanupCharacter}
                onClose={() => setCleanupId(null)}
                onDeleted={plan => {
                    // 先同步作廢進行中的讀取並拿掉已刪的預覽，重讀失敗也不會再露出；沒被刪到的最新一條照留。
                    const key = `c:${plan.charId}`;
                    latestRun.current += 1;
                    // 刪除交易已確認對話清空：當下就清舊未讀，不等重讀，離開列表或重讀失敗都不會漏；之後的新訊息從頭計數。
                    if (plan.emptied) clearUnread(plan.charId);
                    setLatest(previous => {
                        const shown = previous?.[key];
                        return shown && !plan.ids.includes(shown.id) ? previous : { ...previous, [key]: undefined };
                    });
                    trackEvent('清空聊天记录');
                    // 同 Chat.tsx：雲端快照裡也有剛刪掉的原文，要一併作廢。
                    markAmsgStateDirty({ char: cleanupCharacter, userProfile, groups, realtimeConfig }, 'invalidate');
                    setCleanedCount(count => count + 1);
                }}
            />}
            {confirmDialog}
        </div>
    );
};

export default ChatInbox;
