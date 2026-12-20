import SettingsSelect from '../components/settings/SettingsSelect';
import { CafePetDesigner } from '../components/bank/CafePetDesigner';
import React, { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useOS } from '../context/OSContext';
import { DB } from '../utils/db';
import {
    AppID,
    type BankFullState,
    type BankTransaction,
    type ShopStaff,
    type DollhouseState,
} from '../types';
import { isExpense, parseLedgerAmount } from '../utils/bankLedger';
import { getLocalDateKey } from '../utils/localDate';
import { sumMoney, roundMoney } from '../utils/format';
import { useLocalDateKey } from '../hooks/useLocalDateKey';
import { useAppShortcut } from '../utils/appShortcutLaunch';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { trackEvent } from '../utils/analytics';
import { ContextBuilder } from '../utils/context';
import { loadCharacterContextMessages } from '../utils/chatContextRange';
import { dialogueMaxTokens, resolveDialogueApi } from '../utils/characterApi';
import { injectMemoryPalace } from '../utils/memoryPalace/pipeline';
import { safeFetchJson, extractContent } from '../utils/safeApi';
import { processImage } from '../utils/file';
import { isBlobRef } from '../utils/blobRef';
import Modal from '../components/os/Modal';
import TokenImg from '../components/os/TokenImg';
import { Cake, ChartBar, ClipboardText, Storefront, CaretLeft, Plus } from '@phosphor-icons/react';
import BankAnalytics from '../components/bank/BankAnalytics';
import BankGameMenu, { hirePrice } from '../components/bank/BankGameMenu';
import BankPatisserieStudio from '../components/bank/BankPatisserieStudio';
import CafeLoungeView from '../components/bank/CafeLoungeView';
import {
    DEFAULT_POSTER_THEME,
    posterStyle,
    StaffPortrait,
    ThermalReceiptToast,
} from '../components/bank/CafePosterTheme';
import { initialBankState, migrateBankStateToV3, defaultMochi } from '../utils/bank/bankMigration';
import {
    buildReceiptReaction,
    depositGoal,
    openCafeDay,
    relationKey,
    weatherNames,
} from '../utils/bank/cafeWeatherAndZine';
import { cafeShopLabel } from '../utils/bank/cafeDisplayCopy';
import { cafeRank, serveCreation } from '../utils/bank/cafeRecipeEngine';
import { dailyReceiptReward, resolveShiftChoice, shiftDecisionReward } from '../utils/bank/cafeShift';
import { deliverShiftCard, pendingShiftOwners } from '../utils/bank/cafeShiftCards';
import {
    buildGuestbookPrompt,
    guestbookRefreshCost,
    maxGuestbookEntries,
    parseGuestbookResponse,
    pickGuestbookVisitor,
    summarizeRecentChatForGuestbook,
} from '../utils/bank/cafeGuestbook';

const tabs = [
    ['game', '茶席', Storefront],
    ['studio', '料理臺', Cake],
    ['manage', '店務', ClipboardText],
    ['report', '帳本', ChartBar],
] as const;
type Tab = (typeof tabs)[number][0];

export default function BankApp() {
    const { closeApp, characters, addToast, apiConfig, userProfile } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    const today = useLocalDateKey();
    const [state, setState] = useState(() => initialBankState(today));
    const [transactions, setTransactions] = useState<BankTransaction[]>([]);
    const txRef = useRef<BankTransaction[]>([]);
    const charsRef = useRef(characters);
    charsRef.current = characters;
    const [dollhouse, setDollhouse] = useState<DollhouseState>({ rooms: [], activeRoomId: null });
    const [activeTab, setActiveTab] = useState<Tab>('game');
    const [staffRoom, setStaffRoom] = useState(false);
    const [orderId, setOrderId] = useState('');
    const [serving, setServing] = useState<{ orderId: string; dishId: string }>();
    const [category, setCategory] = useState<'cake' | 'drink' | 'coffee'>('cake');
    useAppShortcut(AppID.Bank, (intent) => {
        setOrderId(''); setServing(undefined); setStaffRoom(false);
        setActiveTab(tabs.find((t) => t[0] === intent.entryId)?.[0] || 'game');
    });
    const [ready, setReady] = useState(false);
    const [error, setError] = useState(false);
    const [retry, setRetry] = useState(0);
    const [cardFailed, setCardFailed] = useState(false);
    const [cardRetry, setCardRetry] = useState(0);
    const txBusy = useRef(false);
    const [receipt, setReceipt] = useState<{ note: string; message: string; bonus: number } | null>(null);
    const alive = useRef(false);
    const queue = useRef<Promise<unknown>>(Promise.resolve());
    function serial<T>(work: () => Promise<T>): Promise<T> {
        const run = async (): Promise<T> =>
            navigator.locks ? await navigator.locks.request('sully-bank-cafe', work) : await work();
        const job = queue.current.then(run, run);
        queue.current = job.catch(() => {});
        return job;
    }
    useEffect(() => {
        alive.current = true;
        let live = true;
        setReady(false);
        setError(false);
        void serial(async () => {
            const [saved, txs, oldRoom] = await Promise.all([
                DB.getBankState(),
                DB.getAllTransactions(),
                DB.getBankDollhouse(),
            ]);
            if (!live) return;
            const room = oldRoom || saved?.shop?.dollhouse;
            if (!oldRoom && room) await DB.saveBankDollhouse(room);
            const migrated = migrateBankStateToV3(saved, charsRef.current, today);
            const next = openCafeDay(migrated, txs, charsRef.current, today, Date.now());
            next.todaySpent = sumMoney(
                txs.filter((t) => t.dateStr === today && isExpense(t)).map((t) => t.amount),
            );
            await DB.saveBankState(next);
            if (!live) return;
            if (room) setDollhouse(room);
            txRef.current = txs.sort((a, b) => b.timestamp - a.timestamp);
            setTransactions(txRef.current);
            setState(next);
            setReady(true);
            trackEvent('存钱罐开店结果', { 结果: '就绪' });
        }).catch(() => {
            if (live) {
                setError(true);
                trackEvent('存钱罐开店结果', { 结果: '读写失败' });
            }
        });
        return () => {
            live = false;
            alive.current = false;
        };
    }, [today, retry]);
    async function update(fn: (p: BankFullState) => BankFullState) {
        return serial(async () => {
            if (!alive.current) throw new Error('店家已關閉');
            const saved = await DB.getBankState();
            if (!saved?.shop.patisserieStudio) throw new Error('請重新開啟店家');
            const next = fn(saved);
            if (next !== saved) await DB.saveBankState(next);
            if (alive.current) setState(next);
            return next;
        }).catch((e) => {
            if (alive.current) addToast('店鋪儲存失敗，請再試一次', 'error');
            throw e;
        });
    }
    const [showAddTxModal, setShowAddTxModal] = useState(false);
    const [showGoalModal, setShowGoalModal] = useState(false);
    const [showTutorial, setShowTutorial] = useState(false);
    const [showStaffEdit, setShowStaffEdit] = useState(false);

    // Forms
    const [txAmount, setTxAmount] = useState('');
    const [txNote, setTxNote] = useState('');
    const [txType, setTxType] = useState<'expense' | 'income'>('expense');
    const [goalName, setGoalName] = useState('');
    const [goalTarget, setGoalTarget] = useState('');

    // Staff Edit Form
    const [editingStaff, setEditingStaff] = useState<ShopStaff | null>(null);
    const staffImageInputRef = useRef<HTMLInputElement>(null);

    const owners = new Set(characters.map((char) => char.id));
    const pendingCards = (state.shop.patisserieStudio?.dailyZines || [])
        .filter(
            (issue) =>
                issue.dateStr < today ||
                !issue.shift?.choices?.length ||
                issue.shift.chosenIndex !== undefined,
        )
        .flatMap((issue) => pendingShiftOwners(issue, owners).map((owner) => ({ issue, owner })));
    const pendingKey = JSON.stringify(pendingCards.map(({ issue, owner }) => [issue.id, owner]));
    useEffect(() => {
        if (!ready) return;
        let live = true;
        setCardFailed(false);
        void (async () => {
            for (const { issue, owner } of pendingCards) {
                if (!live) return;
                await deliverShiftCard(issue, owner);
                if (!live) return;
                await update((p) => {
                    const studio = p.shop.patisserieStudio!;
                    const dailyZines = studio.dailyZines?.map((z) => z.id === issue.id && z.shift
                        ? { ...z, shift: { ...z.shift, deliveredCharIds: [...new Set([...(z.shift.deliveredCharIds || []), owner])] } }
                        : z);
                    return { ...p, shop: { ...p.shop, patisserieStudio: { ...studio, dailyZines } } };
                });
            }
        })().catch(() => { if (live) setCardFailed(true); });
        return () => { live = false; };
    }, [ready, pendingKey, cardRetry]);

    const handleAddTransaction = async () => {
        if (txBusy.current) return;
        txBusy.current = true;
        let recorded = false;
        try {
            const amount = parseLedgerAmount(txAmount);
            if (amount === null || !txNote.trim()) {
                addToast('請填寫大於零的金額（最多兩位小數）和內容哦', 'error');
                return;
            }

            const today = getLocalDateKey();

            const newTx: BankTransaction = {
                id: `tx-${Date.now()}`,
                type: txType,
                amount,
                category: 'general',
                note: txNote,
                timestamp: Date.now(),
                dateStr: today,
            };

            await DB.saveTransaction(newTx);
            recorded = true;
            trackEvent('记一笔账');

            txRef.current = [newTx, ...txRef.current];
            setTransactions(txRef.current);
            setShowAddTxModal(false);
            setTxAmount('');
            setTxNote('');
            let bonus = 0;
            await update((prev) => {
                const next = openCafeDay(prev, txRef.current, charsRef.current, today, Date.now());
                bonus = prev.shop.patisserieStudio?.rewardDate !== today && next.shop.patisserieStudio?.rewardDate === today ? dailyReceiptReward : 0;
                return {
                    ...next,
                    todaySpent: roundMoney(prev.todaySpent + (txType === 'expense' ? amount : 0)),
                };
            });
            setReceipt({ note: newTx.note, message: buildReceiptReaction(newTx), bonus });
            trackEvent('存钱罐小票结果', { 结果: '已出小票' });
        } catch {
            trackEvent('存钱罐小票结果', { 结果: recorded ? '店务保存失败' : '流水保存失败' });
            addToast(recorded ? '流水已儲存，小店回執未完成。' : '流水儲存失敗，請再試一次。', 'error');
        } finally {
            txBusy.current = false;
        }
    };
    const handleDeleteTransaction = async (id: string) => {
        const tx = transactions.find((t) => t.id === id);
        if (!tx) return;
        const confirmed = await requestConfirm({
            title: '刪除這條帳目？',
            message: `確定刪除「${tx.note || '未備註'}」（${state.config.currencySymbol}${tx.amount}）嗎？刪除後無法復原。`,
            confirmText: '刪除',
            variant: 'danger',
        });
        if (!confirmed) return;
        await DB.deleteTransaction(id);
        trackEvent('删除一笔账');

        txRef.current = txRef.current.filter((t) => t.id !== id);
        setTransactions(txRef.current);
        await update((p) => ({
            ...openCafeDay(p, txRef.current, charsRef.current, today, Date.now()),
            todaySpent:
                tx.dateStr === today && isExpense(tx)
                    ? Math.max(0, roundMoney(p.todaySpent - tx.amount))
                    : p.todaySpent,
        }));
        addToast('記錄已刪除', 'success');
    };
    const handleAddGoal = async () => {
        const target = parseLedgerAmount(goalTarget);
        if (!goalName.trim() || target === null) return addToast('請填寫心願和有效金額', 'error');
        await update((p) => ({
            ...p,
            goals: [
                ...p.goals,
                {
                    id: crypto.randomUUID(),
                    name: goalName.trim(),
                    targetAmount: target,
                    currentAmount: 0,
                    isCompleted: false,
                    icon: '🎁',
                },
            ],
        }));
        trackEvent('新增一个存钱心愿');
        setShowGoalModal(false);
        setGoalName('');
        setGoalTarget('');
    };
    const handleSaveStaff = async () => {
        if (!editingStaff?.name.trim()) return;
        await update((p) => ({
            ...p,
            shop: {
                ...p.shop,
                staff: p.shop.staff.map((s) =>
                    s.id === editingStaff.id
                        ? {
                              ...s,
                              name: editingStaff.name.trim(),
                              personality: editingStaff.personality,
                              ownerCharId: editingStaff.inHouseCat ? s.ownerCharId : editingStaff.ownerCharId,
                              belongsToPlayer: editingStaff.belongsToPlayer,
                              isPet: !!(s.inHouseCat || editingStaff.ownerCharId || editingStaff.belongsToPlayer || s.isPet),
                              ...(!s.inHouseCat && !s.recruitRarity ? {
                                  avatar: editingStaff.avatar, showMochi: editingStaff.showMochi, mochiConfig: editingStaff.mochiConfig,
                              } : {}),
                          }
                        : s,
                ),
            },
        }));
        setShowStaffEdit(false);
    };
    const handleStaffImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file && editingStaff && !editingStaff.inHouseCat && !editingStaff.recruitRarity)
            try {
                const avatar = await processImage(file);
                setEditingStaff({ ...editingStaff, avatar, showMochi: false });
            } catch {
                addToast('圖片讀取失敗', 'error');
            }
    };
    const studio = state.shop.patisserieStudio;
    const layout = studio?.layoutMode || 'editorial';
    const toggleLayout = async () => {
        const next = layout === 'editorial' ? 'collage' : 'editorial';
        await update((p) => ({
            ...p,
            shop: { ...p.shop, patisserieStudio: { ...p.shop.patisserieStudio!, layoutMode: next } },
        }));
        trackEvent('切换甜品台排版模式', { mode: next });
    };
    async function handleResolveShift(dateStr: string, choiceIndex: number) {
        let resolved = false;
        await update((p) => {
            const next = resolveShiftChoice(p, dateStr, choiceIndex);
            resolved = next !== p;
            return next;
        });
        if (resolved) {
            trackEvent('拍板团子值班手记');
            addToast(`店長已拍板！今日值班手記定稿，領到 ${shiftDecisionReward} 甜點幣`, 'success');
        }
    }
    async function handleRefreshGuestbook(preferredCharId?: string) {
        if (state.shop.actionPoints < guestbookRefreshCost) {
            addToast(`甜點幣不足（需 ${guestbookRefreshCost} 幣），先去茶席出餐或記一筆帳吧`, 'error');
            return;
        }
        const visitor = pickGuestbookVisitor(
            characters,
            state.shop.activeVisitor?.charId,
            preferredCharId,
        );
        if (!visitor) {
            addToast('請先建立至少一位角色再來邀請串門', 'error');
            return;
        }
        try {
            const char = structuredClone(visitor);
            const api = resolveDialogueApi(apiConfig, char);
            if (!api.baseUrl || !api.model) throw new Error('請先設定角色的聊天 API');
            await injectMemoryPalace(char);
            const recentMessages = await loadCharacterContextMessages(char);
            const chatSnippet = summarizeRecentChatForGuestbook(recentMessages);
            const curStudio = state.shop.patisserieStudio;
            const todayIssue = curStudio?.dailyZines?.[0];
            const weatherLabel =
                weatherNames[todayIssue?.weather as keyof typeof weatherNames] || '晴朗';
            const rank = cafeRank(state.shop);
            const allStaff = state.shop.staff.map(s => s.name);
            const ownedStaff = state.shop.staff
                .filter((s) => s.ownerCharId === char.id)
                .map((s) => s.name);
            const menuNames = (curStudio?.savedCreations || []).map((d) => d.name);

            const prompt = buildGuestbookPrompt({
                userName: userProfile.name || '店长',
                shopName: state.shop.shopName,
                weatherLabel,
                rankTitle: `Lv.${rank.level} ${rank.title}`,
                visitor: char,
                ownedStaffNames: ownedStaff,
                allStaffNames: [...new Set(allStaff)],
                menuNames,
                todayShift: todayIssue?.shift,
                chatSnippet,
                previousGuestbook: state.shop.guestbook || [],
            });

            const messages = await ContextBuilder.buildCharacterRequest(
                { char, user: userProfile, scene: 'apps.bank', includeDetailedMemories: true },
                [{ role: 'user', content: prompt }],
            );
            const result = await safeFetchJson(
                api.baseUrl.replace(/\/+$/, '') + '/chat/completions',
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + api.apiKey,
                    },
                    body: JSON.stringify({
                        model: api.model,
                        messages,
                        max_tokens: Math.max(800, dialogueMaxTokens(api)),
                        stream: api.stream ?? false,
                    }),
                },
                0,
                0,
                {
                    appId: 'bank',
                    appName: '存钱罐',
                    charId: char.id,
                    charName: char.name,
                    purpose: '咖啡馆访客留言',
                },
            );
            const rawReply = extractContent(result);
            if (typeof rawReply !== 'string' || !rawReply.trim()) {
                throw new Error('沒有收到留言，未扣除甜點幣');
            }
            const newEntries = parseGuestbookResponse(rawReply, char);
            if (!alive.current) return;

            for (const entry of newEntries) {
                if (entry.isChar && entry.charId) {
                    try {
                        const msgId = await DB.saveMessage({
                            charId: entry.charId,
                            role: 'system',
                            type: 'text',
                            content: `[系统: ${entry.authorName} 拜访了${userProfile.name || '店长'}的记账App咖啡馆，并表示："${entry.content}"]`,
                        });
                        entry.systemMessageId = msgId;
                    } catch {
                        // Non-fatal if private system note fails to append.
                    }
                }
            }

            let committed = false;
            await update((p) => {
                if (p.shop.actionPoints < guestbookRefreshCost) return p;
                committed = true;
                const charEntry = newEntries.find((e) => e.isChar);
                return {
                    ...p,
                    shop: {
                        ...p.shop,
                        actionPoints: Math.max(0, p.shop.actionPoints - guestbookRefreshCost),
                        guestbook: [...newEntries, ...(p.shop.guestbook || [])].slice(
                            0,
                            maxGuestbookEntries,
                        ),
                        activeVisitor: {
                            charId: char.id,
                            message: charEntry?.content || newEntries[0].content,
                            timestamp: Date.now(),
                        },
                    },
                };
            });
            if (committed) {
                trackEvent('手动刷新店铺情报志');
                addToast(`${char.name}與客人們在留言簿留下了新反應！`, 'success');
            }
        } catch (e) {
            addToast(e instanceof Error ? e.message : '重新整理留言簿失敗', 'error');
        }
    }
    async function handleDeleteGuestbookEntry(entryId: string) {
        const entry = (state.shop.guestbook || []).find((g) => g.id === entryId);
        if (!entry) return;
        const confirmed = await requestConfirm({
            title: '撕下這條留言？',
            message: `確定從門廊留言簿移除「${entry.authorName}」的這條留言嗎？`,
            confirmText: '刪除',
            variant: 'danger',
        });
        if (!confirmed) return;
        if (entry.systemMessageId) {
            await DB.deleteMessage(entry.systemMessageId).catch(() => {});
        }
        await update((p) => ({
            ...p,
            shop: {
                ...p.shop,
                guestbook: (p.shop.guestbook || []).filter((g) => g.id !== entryId),
            },
        }));
        addToast('留言已移除', 'info');
    }
    const confirmRemoval = (title: string, message: string) =>
        requestConfirm({ title, message, confirmText: '確認', variant: 'danger' });
    return (
        <div
            className="bank-cafe"
            data-theme={studio?.posterTheme || DEFAULT_POSTER_THEME}
            data-tab={activeTab}
            data-layout={layout}
            data-android={(Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') || undefined}
            style={posterStyle(studio?.posterTheme)}
        >
            <header className="cafe-head" data-statusbar-tone={studio?.posterTheme === 'band' || studio?.posterTheme === 'felt' ? 'dark' : 'light'}>
                <button className="cafe-back" onClick={() => activeTab === 'manage' && staffRoom ? setStaffRoom(false) : closeApp()} aria-label={activeTab === 'manage' && staffRoom ? '返回店務' : '返回桌面'}>
                    <CaretLeft size={18} weight="bold" />返回
                </button>
                <strong>{cafeShopLabel(state.shop.shopName)}</strong>
                <small>{state.shop.actionPoints} 甜點幣</small>
                <button
                    className="cafe-btn"
                    aria-label="玩法說明"
                    onClick={() => {
                        setShowTutorial(true);
                        trackEvent('打开玩法说明');
                    }}
                >
                    ?
                </button>
                <button
                    className="cafe-btn"
                    disabled={!ready}
                    onClick={() => {
                        setShowAddTxModal(true);
                        trackEvent('打开记一笔弹窗');
                    }}
                >
                    <Plus className="inline" /> 記帳
                </button>
            </header>
            {!ready ? (
                <div className="cafe-sheet">
                    {error ? (
                        <button onClick={() => setRetry((v) => v + 1)}>讀取失敗，重新開啟店鋪</button>
                    ) : (
                        '正在擺好茶席…'
                    )}
                </div>
            ) : (
                <>
                    {activeTab === 'game' && (
                        <CafeLoungeView
                            shop={state.shop}
                            characters={characters}
                            currencySymbol={state.config.currencySymbol}
                            serving={serving}
                            onCook={(cat, order) => {
                                setCategory(cat);
                                setOrderId(order?.id || ''); setServing(undefined);
                                setActiveTab('studio');
                            }}
                            onServe={async (id, dish, m) => {
                                let served = false;
                                await update((p) => {
                                    const item = p.shop.patisserieStudio?.savedCreations.find(
                                        (d) => d.id === dish.id,
                                    );
                                    if (!item) return p;
                                    const shop = serveCreation(
                                        p.shop,
                                        id,
                                        item,
                                        m.categories[item.category],
                                        Date.now(),
                                    );
                                    served = shop !== p.shop;
                                    return served ? { ...p, shop } : p;
                                });
                                if (served)
                                    trackEvent('完成甜品台客人点单', {
                                        category: dish.category,
                                        matched:
                                            studio?.orders?.find((o) => o.id === id)?.category ===
                                            dish.category
                                                ? 'yes'
                                                : 'partial',
                                    });
                            }}
                            onResolveShift={handleResolveShift}
                            onRefreshGuestbook={handleRefreshGuestbook}
                            onDeleteGuestbook={handleDeleteGuestbookEntry}
                            onDeleteIssue={async (id) => {
                                if (
                                    !(await confirmRemoval(
                                        '刪除這篇舊手記？',
                                        '刪除後會從過往的值班手帳移除。',
                                    ))
                                )
                                    return;
                                await update((p) => {
                                    const s = p.shop.patisserieStudio!;
                                    return {
                                        ...p,
                                        shop: {
                                            ...p.shop,
                                            patisserieStudio: {
                                                ...s,
                                                dailyZines: s.dailyZines?.filter(
                                                    (z) => z.id !== id || z.dateStr === today,
                                                ),
                                            },
                                        },
                                    };
                                });
                            }}
                            onStar={async (id) => {
                                await update((p) => {
                                    const s = p.shop.patisserieStudio!;
                                    const items = s.dailyZines || [];
                                    if (
                                        items.filter((z) => z.starred).length >= 50 &&
                                        !items.find((z) => z.id === id)?.starred
                                    ) {
                                        addToast('星標已滿 50 期', 'info');
                                        return p;
                                    }
                                    return {
                                        ...p,
                                        shop: {
                                            ...p.shop,
                                            patisserieStudio: {
                                                ...s,
                                                dailyZines: items.map((z) =>
                                                    z.id === id ? { ...z, starred: !z.starred } : z,
                                                ),
                                            },
                                        },
                                    };
                                });
                            }}
                        />
                    )}
                    {activeTab === 'studio' && (
                        <BankPatisserieStudio characters={characters}
                            shopState={state.shop}
                            initialCategory={category}
                            orderLabel={studio?.orders?.find(o => o.id === orderId && !o.fulfilled)?.hintLabel}
                            onOpenLounge={(dish) => {
                                const pending = studio?.orders?.filter(o => !o.fulfilled) || [];
                                const target = pending.find(o => o.id === orderId) || pending.find(o => o.category === dish?.category) || pending[0];
                                setServing(dish && target ? { orderId: target.id, dishId: dish.id } : undefined);
                                setOrderId(''); setActiveTab('game');
                            }}
                            currencySymbol={state.config.currencySymbol}
                            onUpdateShop={async (fn) => {
                                await update((p) => ({ ...p, shop: fn(p.shop) }));
                            }}
                            onRequestConfirm={requestConfirm}
                            onToast={addToast}
                            onTrackEvent={trackEvent}
                        />
                    )}
                    {activeTab === 'report' && (
                        <main className="flex-1 overflow-y-auto" style={{ background: 'var(--paper)' }}>
                            <BankAnalytics
                                transactions={transactions}
                                goals={state.goals}
                                currency={state.config.currencySymbol}
                                onDeleteTx={handleDeleteTransaction}
                                apiConfig={apiConfig}
                                dailyBudget={state.config.dailyBudget}
                            />
                        </main>
                    )}
                    {activeTab === 'manage' && (
                        <BankGameMenu room={staffRoom} onRoom={setStaffRoom}
                            state={state}
                            characters={characters}
                            dollhouse={dollhouse}
                            onUpdate={(fn) =>
                                update((p) => {
                                    const next = fn(p);
                                    return next.config.dailyBudget !== p.config.dailyBudget
                                        ? openCafeDay(
                                              next,
                                              txRef.current,
                                              charsRef.current,
                                              today,
                                              Date.now(),
                                          )
                                        : next;
                                })
                            }
                            onToast={(m) => addToast(m, 'info')}
                            onEvent={trackEvent}
                            onLayout={toggleLayout}
                            onAddGoal={() => {
                                setShowGoalModal(true);
                                trackEvent('打开新增心愿弹窗');
                            }}
                            onDeleteGoal={async (id) => {
                                if (await confirmRemoval('刪除存錢心願？', '這個心願罐刪除後無法復原。'))
                                    await update((p) => ({
                                        ...p,
                                        goals: p.goals.filter((g) => g.id !== id),
                                    }));
                            }}
                            onDeposit={async (id, n) => {
                                let saved = false;
                                await update((p) => {
                                    const next = depositGoal(p, id, n, 'manualSaved', Date.now());
                                    saved = next !== p;
                                    return next;
                                });
                                if (saved) trackEvent('手动存入心愿进度');
                            }}
                            onEdit={(s) => {
                                setEditingStaff({ ...s });
                                setShowStaffEdit(true);
                            }}
                            onFeed={async (id) => {
                                let fed = false;
                                await update((p) => {
                                    if (p.shop.actionPoints < 20 || !p.shop.staff.some((s) => s.id === id))
                                        return p;
                                    const s = p.shop.patisserieStudio!;
                                    const relations = { ...s.petRelations };
                                    for (const other of p.shop.staff.filter((w) => w.id !== id)) {
                                        const k = relationKey(id, other.id);
                                        relations[k] = Math.min(100, (relations[k] || 0) + 8);
                                    }
                                    fed = true;
                                    return {
                                        ...p,
                                        shop: {
                                            ...p.shop,
                                            staff: p.shop.staff.map((w) =>
                                                w.id === id ? { ...w, fatigue: 0 } : w,
                                            ),
                                            actionPoints: p.shop.actionPoints - 20,
                                            patisserieStudio: { ...s, petRelations: relations },
                                        },
                                    };
                                });
                                if (fed) {
                                    trackEvent('投喂团子店员');
                                    addToast('茶點吃完，精力已滿', 'success');
                                }
                            }}
                            onHire={async (staff) => {
                                let hired = false;
                                await update((p) => {
                                    const price = hirePrice(p);
                                    const studio = p.shop.patisserieStudio!;
                                    const application = studio.recruitment;
                                    if (!Number.isFinite(price) || p.shop.actionPoints < price || p.shop.staff.some((s) => s.id === staff.id)) return p;
                                    if (
                                        staff.recruitRarity &&
                                        (!application ||
                                            application.signed ||
                                            application.date !== (studio.openingDate || getLocalDateKey()) ||
                                            staff.id !== 'application-' + application.date)
                                    )
                                        return p;
                                    hired = true;
                                    return {
                                        ...p,
                                        shop: {
                                            ...p.shop,
                                            actionPoints: p.shop.actionPoints - price,
                                            patisserieStudio: {
                                                ...p.shop.patisserieStudio!,
                                                ...(staff.recruitRarity && application ? { recruitment: { ...application, signed: true } } : {}),
                                                staffSlots: Math.max(
                                                    p.shop.patisserieStudio?.staffSlots || 1,
                                                    p.shop.staff.length + 1,
                                                ),
                                            },
                                            staff: [...p.shop.staff, staff],
                                        },
                                    };
                                });
                                if (hired) {
                                    trackEvent('雇一个新店员');
                                    addToast(staff.name + ' 已簽入排班表', 'success');
                                } else addToast('崗位、餘額或應聘信已變化，請檢視最新排班表', 'info');
                            }}
                            onFire={async (id) => {
                                if (
                                    !(await confirmRemoval(
                                        '解僱店員？',
                                        '檔案會保留在離職店員名單，可隨時重新聘用。',
                                    ))
                                )
                                    return;
                                await update((p) => {
                                    const member = p.shop.staff.find((s) => s.id === id);
                                    return member
                                        ? {
                                              ...p,
                                              shop: {
                                                  ...p.shop,
                                                  staff: p.shop.staff.filter((s) => s.id !== id),
                                              },
                                              firedStaff: [...(p.firedStaff || []), member],
                                          }
                                        : p;
                                });
                                trackEvent('解雇店员');
                            }}
                            onRehire={async (id) => {
                                await update((p) => {
                                    const member = p.firedStaff?.find((s) => s.id === id);
                                    const cost = hirePrice(p);
                                    return member && p.shop.actionPoints >= cost
                                        ? {
                                              ...p,
                                              shop: {
                                                  ...p.shop,
                                                  actionPoints: p.shop.actionPoints - cost,
                                                  patisserieStudio: {
                                                      ...p.shop.patisserieStudio!,
                                                      staffSlots: Math.max(
                                                          p.shop.patisserieStudio?.staffSlots || 1,
                                                          p.shop.staff.length + 1,
                                                      ),
                                                  },
                                                  staff: [...p.shop.staff, { ...member, fatigue: 0 }],
                                              },
                                              firedStaff: p.firedStaff?.filter((s) => s.id !== id),
                                          }
                                        : p;
                                });
                            }}
                            onDeleteStaff={async (id) => {
                                if (await confirmRemoval('永久刪除離職店員？', '刪除後無法重新聘用。'))
                                    await update((p) => ({
                                        ...p,
                                        firedStaff: p.firedStaff?.filter((s) => s.id !== id),
                                    }));
                            }}
                        />
                    )}
                </>
            )}
            {cardFailed && <button className="cafe-btn" onClick={() => setCardRetry((n) => n + 1)}>值班手記投遞未完成 · 重試</button>}
            <nav className="cafe-nav">
                {tabs.map(([id, label, Icon]) => (
                    <button
                        key={id}
                        aria-current={id === activeTab ? 'page' : undefined}
                        onClick={() => {
                            if (id !== activeTab) { setStaffRoom(false); setOrderId(''); setServing(undefined); }
                            setActiveTab(id);
                            trackEvent('切换记账 App 底部标签', { tab: id });
                        }}
                    >
                        <Icon size={20} weight={id === activeTab ? 'fill' : 'regular'} />
                        {label}
                    </button>
                ))}
            </nav>
            {receipt && <ThermalReceiptToast {...receipt} onClose={() => setReceipt(null)} />}
            {/* Premium Modals */}
            <Modal
                isOpen={showAddTxModal}
                title="記一筆"
                onClose={() => setShowAddTxModal(false)}
                footer={
                    <button
                        onClick={handleAddTransaction}
                        className="w-full py-4 bg-gradient-to-r from-[#FF8A65] to-[#FF7043] text-white font-bold rounded-2xl shadow-lg hover:shadow-xl active:scale-[0.98] transition-all text-base"
                    >
                        確認入帳
                    </button>
                }
            >
                <div className="space-y-5">
                    <div className="cafe-picker-field">
                        類型{' '}
                        <SettingsSelect label="收支類型" value={txType}
                                options={[{value:'expense', label:'支出'}, {value:'income', label:'收入'}]} onChange={v => setTxType(v as 'expense' | 'income')} />
                    </div>
                    <div>
                        <label className="text-xs font-bold text-[#A1887F] uppercase tracking-wider mb-2 block">
                            金額
                        </label>
                        <div className="relative">
                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[#A1887F] text-lg font-bold">
                                {state.config.currencySymbol}
                            </span>
                            <input
                                type="number"
                                value={txAmount}
                                onChange={(e) => setTxAmount(e.target.value)}
                                className="w-full bg-[#FDF6E3] border-2 border-[#E8DCC8] rounded-2xl pl-10 pr-4 py-4 text-2xl font-black text-[#5D4037] focus:border-[#FF7043] outline-none transition-colors"
                                placeholder="0.00"
                            />
                        </div>
                    </div>
                    <div>
                        <label className="text-xs font-bold text-[#A1887F] uppercase tracking-wider mb-2 block">
                            備註
                        </label>
                        <input
                            value={txNote}
                            onChange={(e) => setTxNote(e.target.value)}
                            className="w-full bg-[#FDF6E3] border-2 border-[#E8DCC8] rounded-2xl px-4 py-4 text-base font-medium text-[#5D4037] focus:border-[#FF7043] outline-none transition-colors"
                            placeholder={txType === 'income' ? '收入來源（工資 / 獎金…）' : '買什麼了？'}
                        />
                    </div>
                </div>
            </Modal>

            <Modal
                isOpen={showGoalModal}
                title="新目標"
                onClose={() => setShowGoalModal(false)}
                footer={
                    <button
                        onClick={handleAddGoal}
                        className="w-full py-4 bg-gradient-to-r from-[#66BB6A] to-[#43A047] text-white font-bold rounded-2xl shadow-lg hover:shadow-xl active:scale-[0.98] transition-all text-base"
                    >
                        新增目標
                    </button>
                }
            >
                <div className="space-y-5">
                    <div>
                        <label className="text-xs font-bold text-[#A1887F] uppercase tracking-wider mb-2 block">
                            目標名稱
                        </label>
                        <input
                            value={goalName}
                            onChange={(e) => setGoalName(e.target.value)}
                            placeholder="例如: Nintendo Switch"
                            className="w-full bg-[#FDF6E3] border-2 border-[#E8DCC8] rounded-2xl px-4 py-4 text-base font-medium text-[#5D4037] focus:border-[#66BB6A] outline-none transition-colors"
                        />
                    </div>
                    <div>
                        <label className="text-xs font-bold text-[#A1887F] uppercase tracking-wider mb-2 block">
                            目標金額
                        </label>
                        <div className="relative">
                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[#A1887F] text-lg font-bold">
                                {state.config.currencySymbol}
                            </span>
                            <input
                                type="number"
                                value={goalTarget}
                                onChange={(e) => setGoalTarget(e.target.value)}
                                placeholder="2000"
                                className="w-full bg-[#FDF6E3] border-2 border-[#E8DCC8] rounded-2xl pl-10 pr-4 py-4 text-2xl font-black text-[#5D4037] focus:border-[#66BB6A] outline-none transition-colors"
                            />
                        </div>
                    </div>
                </div>
            </Modal>

            {/* Staff Edit Modal */}
            <Modal
                isOpen={showStaffEdit}
                title="員工檔案"
                onClose={() => {
                    setShowStaffEdit(false);
                    setEditingStaff(null);
                }}
                footer={
                    <button
                        onClick={handleSaveStaff}
                        className="w-full py-4 bg-gradient-to-r from-[#42A5F5] to-[#1E88E5] text-white font-bold rounded-2xl shadow-lg hover:shadow-xl active:scale-[0.98] transition-all text-base"
                    >
                        儲存變更
                    </button>
                }
            >
                {editingStaff && (
                    <div className="space-y-5">
                        {editingStaff.inHouseCat && <p className="cafe-owner-label">所屬角色 · 莎莉</p>}
                        {!editingStaff.inHouseCat && <div className="cafe-picker-field">店員歸屬
                            <SettingsSelect label="店員歸屬" value={editingStaff.ownerCharId || (editingStaff.belongsToPlayer ? '@player' : '')}
                                options={[{value: '', label: '咖啡店'}, {value: '@player', label: '我自己'}, ...characters.map(c => ({value: c.id, label: c.name}))]} onChange={id => setEditingStaff({...editingStaff, belongsToPlayer: id === '@player', ownerCharId: id && id !== '@player' ? id : undefined})} />
                            <small>歸屬從下一篇值班手記生效，參演角色會在私聊收到遊戲卡。</small>
                        </div>}
                        {!editingStaff.inHouseCat && !editingStaff.recruitRarity && (
                            <div className="space-y-2 rounded-2xl bg-[#FFF6FA] p-3 border border-[#F5DCE6]">
                                <CafePetDesigner
                                    value={editingStaff.mochiConfig || defaultMochi}
                                    onChange={(config) =>
                                        setEditingStaff({
                                            ...editingStaff,
                                            mochiConfig: config,
                                            showMochi: true,
                                        })
                                    }
                                />
                                <div className="flex flex-wrap gap-2 pt-1">
                                    {editingStaff.avatar && (
                                        <button
                                            type="button"
                                            className="px-3 py-1.5 rounded-full text-xs font-bold bg-white text-[#6D4C41] border border-[#EAD4DE]"
                                            onClick={() =>
                                                setEditingStaff({ ...editingStaff, showMochi: false })
                                            }
                                        >
                                            切回上傳頭像
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}
                        <div className="flex items-center gap-4">
                            <div
                                className={`w-24 h-24 rounded-2xl bg-gradient-to-br from-[#FFF6FA] to-[#FDE8F0] border-2 border-[#F2D6E2] flex items-center justify-center text-5xl relative overflow-hidden shadow-inner ${
                                    !editingStaff.inHouseCat && !editingStaff.recruitRarity
                                        ? 'group cursor-pointer'
                                        : ''
                                }`}
                                onClick={() =>
                                    !editingStaff.inHouseCat &&
                                    !editingStaff.recruitRarity &&
                                    staffImageInputRef.current?.click()
                                }
                            >
                                {/* 店员头像可能是图床直链 / base64 / blobref 令牌，三种都算图；其余当团子立绘显示。 */}
                                {!editingStaff.inHouseCat &&
                                !editingStaff.recruitRarity &&
                                !editingStaff.showMochi &&
                                (editingStaff.avatar.startsWith('http') ||
                                    editingStaff.avatar.startsWith('data') ||
                                    isBlobRef(editingStaff.avatar)) ? (
                                    <TokenImg
                                        value={editingStaff.avatar}
                                        className="w-full h-full object-cover"
                                    />
                                ) : (
                                    <StaffPortrait staff={editingStaff} />
                                )}
                                {!editingStaff.inHouseCat && !editingStaff.recruitRarity && (
                                    <>
                                        <div className="absolute inset-0 bg-black/30 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                            <span className="text-white text-xs font-bold bg-black/40 px-2 py-1 rounded-lg">
                                                上傳圖
                                            </span>
                                        </div>
                                        <input
                                            type="file"
                                            ref={staffImageInputRef}
                                            className="hidden"
                                            accept="image/*"
                                            onChange={handleStaffImageUpload}
                                        />
                                    </>
                                )}
                            </div>
                            <div className="flex-1 space-y-3">
                                <input
                                    value={editingStaff.name}
                                    onChange={(e) =>
                                        setEditingStaff({ ...editingStaff, name: e.target.value })
                                    }
                                    className="w-full font-bold text-xl bg-transparent border-b-2 border-[#E8DCC8] focus:border-[#EE6387] outline-none text-[#5D4037] pb-1"
                                    placeholder="姓名"
                                />
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="inline-flex items-center gap-1 text-xs text-white bg-gradient-to-r from-[#8D6E63] to-[#6D4C41] px-3 py-1 rounded-full font-bold">
                                        {editingStaff.role === 'manager'
                                            ? '經理'
                                            : editingStaff.role === 'chef'
                                              ? '主廚'
                                              : '服務員'}
                                    </span>
                                    {(editingStaff.inHouseCat || editingStaff.recruitRarity) && (
                                        <span className="inline-flex items-center gap-1 text-xs text-[#9E4462] bg-[#FCE7EF] border border-[#F3BBD0] px-2.5 py-1 rounded-full font-bold">
                                            {editingStaff.inHouseCat
                                                ? '鎮店專屬外觀'
                                                : `${editingStaff.recruitRarity} 限定外觀`}
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>
                        <div>
                            <label className="text-xs font-bold text-[#A1887F] uppercase tracking-wider mb-2 block">
                                性格 / 備註
                            </label>
                            <input
                                value={editingStaff.personality || ''}
                                onChange={(e) =>
                                    setEditingStaff({ ...editingStaff, personality: e.target.value })
                                }
                                className="w-full bg-[#FDF6E3] border-2 border-[#E8DCC8] rounded-2xl px-4 py-3 text-sm text-[#5D4037] focus:border-[#42A5F5] outline-none transition-colors"
                                placeholder="懶洋洋的，喜歡曬太陽"
                            />
                        </div>
                    </div>
                )}
            </Modal>

            <Modal isOpen={showTutorial} title="小店營業手冊" onClose={() => setShowTutorial(false)}>
                <div className="text-sm space-y-3 text-stone-800">
                    <p>
                        每天開張領 15 枚甜點幣。在料理臺逐層選料、給作品命名並上架，再回茶席選招牌給客人蓋章。
                    </p>
                    <p>
                        當天有收入或支出就領 24 幣。昨天的支出與小店參考預算決定今天的值班故事，你在茶席為糰子的突發狀況拍板收場可另領 {shiftDecisionReward} 幣。參考預算內省下的錢自動存進第一隻未完成的心願罐。
                    </p>
                    <p>
                        茶席的「門廊留言簿」可花 {guestbookRefreshCost} 幣請熟人角色來串門，和客人聊聊今天店裡發生的事。在店務可換海報、排班和投餵。
                    </p>
                </div>
            </Modal>
            {confirmDialog}
        </div>
    );
}
