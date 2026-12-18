import React, { useEffect, useState } from 'react';
import type {
    BankGuestbookItem,
    BankPatisserieCreation,
    BankPatisserieOrder,
    BankShopState,
    CharacterProfile,
} from '../../types';
import {
    buildDefaultSelection,
    getCachedPatisserieManifest,
    loadPatisserieManifest,
    paintSlots,
    partTint,
} from '../../utils/bankPatisseriePsd';
import type { PatisserieCategoryKey, PatisserieManifest } from '../../utils/bankPatisseriePsd';
import { cafeCategoryLabel, cafeGuestLabel, cafeOrderHint, cafeRankLabel, cafeRequestLineLabel, cafeShiftTitleLabel, cafeShopLabel, cafeStaffLabel, cafeWeatherLabel } from '../../utils/bank/cafeDisplayCopy';
import { cafeRank } from '../../utils/bank/cafeRecipeEngine';
import { shiftDecisionReward } from '../../utils/bank/cafeShift';
import { guestbookPageSize, guestbookRefreshCost } from '../../utils/bank/cafeGuestbook';
import { relationKey, relationName, weatherNames } from '../../utils/bank/cafeWeatherAndZine';
import { composeShift } from '../../utils/bank/cafeShiftScenes';
import type { CafeShiftStory, ShopStaff } from '../../types';
import { DEFAULT_POSTER_THEME, RefinedRosetteSeal, StaffPortrait, themes } from './CafePosterTheme';
import { savedMix } from '../../utils/bank/cafeDrinkMix';
import { CafeDrinkGlass } from './CafeDrinkGlass';
import { STRAWBERRY_CREAM_PRESET, buildCakePresetLayers } from './CakeGame';
import { PatisseriePartImage } from './PatisseriePartImage';

const SWEET_BEAN_WHISPERS: Record<keyof typeof weatherNames, string[]> = {
    sunny_max: ['盘子晒暖啦。我趴了三秒，还给你。', '草莓尖尖给你，绿叶帽子归我。', '窗上那朵小花？我的爪印。'],
    sunny: ['嘘，奶油尖在睡觉。端盘子要轻轻。', '杯子排好啦。最圆的那个是我，别端走。', '今天的小票我来盖章。啪，一枚肉垫！'],
    cloudy: ['外头那朵云好像奶盖。我看它半天了。', '我替你守着布丁。它晃一下，我就晃一下。', '抓到一粒糖！哦，是我的小纽扣。'],
    drizzle: ['雨点敲窗三下，我用爪爪回了两下。', '给你的杯垫是干的。我拿肚皮捂过啦。', '门口那串梅花脚印……嗯，我刚散步回来。'],
    storm_live: ['刚才打雷，我钻进了围裙。只躲了一小下。', '蛋糕护住啦！现在可以抱我一下吗？', '尾巴炸开算不算今天的第二朵裱花？'],
    fog_unlogged: ['你來了呀。給你留了張椅子，我挪挪尾巴。', '别数饼干啦。最边上那个牙印，是我签的名。', '刚才是谁按了两下餐铃？我的爪爪暂时保密。'],
};

function RibbonBowSvg({ className = 'cafe-ribbon-bow' }: { className?: string }) {
    return (
        <svg className={className} viewBox="0 0 84 44" aria-hidden="true">
            <path
                d="M36 22 C24 8, 6 8, 8 22 C10 33, 26 31, 36 23 Z"
                fill="var(--accent)"
                opacity="0.88"
            />
            <path
                d="M48 22 C60 8, 78 8, 76 22 C74 33, 58 31, 48 23 Z"
                fill="var(--accent)"
                opacity="0.88"
            />
            <path
                d="M37 25 L22 41 L30 39 L39 28 Z M47 25 L62 41 L54 39 L45 28 Z"
                fill="var(--accent)"
                opacity="0.72"
            />
            <circle cx="42" cy="22" r="7.5" fill="var(--paper)" stroke="var(--accent)" strokeWidth="2" />
            <path
                d="M42 25.2 C39.2 23.2, 38.2 21.2, 39.4 19.8 C40.4 18.7, 41.5 19.4, 42 20.3 C42.5 19.4, 43.6 18.7, 44.6 19.8 C45.8 21.2, 44.8 23.2, 42 25.2 Z"
                fill="var(--accent)"
            />
        </svg>
    );
}

function Plate({
    manifest,
    category,
    dish,
}: {
    manifest: PatisserieManifest;
    category: PatisserieCategoryKey;
    dish?: BankPatisserieCreation;
}) {
    const spec = manifest.categories[category];
    const previewCake = !dish && category === 'cake' ? STRAWBERRY_CREAM_PRESET : undefined;
    const layers = dish?.layers ?? (previewCake ? buildCakePresetLayers(spec, previewCake, []) : {
        ...buildDefaultSelection(spec),
        ...(category === 'coffee' ? { coffee_s06: 'coffee_s06_p01', coffee_s04: 'coffee_s04_p01' } : {}),
    });
    return (
        <div className="cafe-plate" role="img" aria-label={dish?.name || previewCake?.name || cafeCategoryLabel[category]}>
            {category !== 'cake' ? (
                <CafeDrinkGlass
                    spec={spec}
                    layers={layers}
                    amount={savedMix(dish)}
                    craft={dish?.drinkCraft}
                />
            ) : (
                paintSlots(spec).map((slot) => {
                    const part = slot.items.find((p) => p.id === layers[slot.key]);
                    return (
                        part && (
                            <PatisseriePartImage
                                key={part.src}
                                alt=""
                                src={part.src}
                                tint={partTint(part.id, dish?.cakeColors ?? previewCake?.colors)}
                            />
                        )
                    );
                })
            )}
        </div>
    );
}

function formatGuestbookTime(ts: number) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function GuestbookEntryCard({
    entry,
    onDelete,
}: {
    entry: BankGuestbookItem;
    onDelete: (id: string) => void;
}) {
    const timeText = formatGuestbookTime(entry.timestamp);
    return (
        <article className="cafe-guestbook-item" data-char={entry.isChar ? 'true' : 'false'}>
            <div className="cafe-guestbook-meta">
                <div>
                    <strong>{entry.authorName}</strong>
                    {entry.isChar && <span className="cafe-genre-pill" style={{ marginLeft: 6 }}>✦ 熟客串門</span>}
                    {timeText && <small style={{ marginLeft: 8, opacity: 0.7 }}>{timeText}</small>}
                </div>
                <button
                    type="button"
                    className="cafe-guestbook-delete"
                    aria-label={'刪除' + entry.authorName + '的留言'}
                    onClick={() => onDelete(entry.id)}
                >
                    撕下
                </button>
            </div>
            <p>{entry.content}</p>
        </article>
    );
}

const MOOD_LABELS: Record<CafeShiftStory['mood'], string> = {
    quiet: '日常篇',
    scrappy: '拮据篇',
    steady: '平常篇',
    festive: '庆功篇',
};

const PAPER_BAG_FALLBACK: ShopStaff = {
    id: 'paper-bag',
    name: '隔壁纸袋团',
    role: 'waiter',
    avatar: '',
    fatigue: 0,
    maxFatigue: 100,
    hireDate: 0,
    showMochi: true,
    mochiConfig: {
        bodyColor: 'apricot',
        pattern: 'shiba',
        ears: 'lop_ears',
        face: 'bean',
        fantasyBack: 'none',
        staffProp: 'chef_hat',
    },
};

function splitLegacySentences(text: string): string[] {
    // 不用后行断言切分：旧版 iOS Safari 不认 (?<=)，整个模块会解析失败
    return (text.match(/[^。！？!”」]+[。！？!”」]*|[。！？!”」]+/gu) ?? [])
        .map((s) => s.trim())
        .filter(Boolean);
}

function resolveShiftPresentation(shift: CafeShiftStory, dateStr: string, shop: BankShopState) {
    const roster = shop.staff;
    const actorA =
        (shift.actorIds?.[0] && roster.find((s) => s.id === shift.actorIds![0])) ||
        (shift.cast[0] && roster.find((s) => s.name === shift.cast[0].name)) ||
        roster[0] ||
        PAPER_BAG_FALLBACK;
    const actorB =
        (shift.actorIds?.[1] && roster.find((s) => s.id === shift.actorIds![1])) ||
        (shift.cast[1] && roster.find((s) => s.name === shift.cast[1].name)) ||
        roster.find((s) => s.id !== actorA.id) || {
            ...PAPER_BAG_FALLBACK,
            name: shift.cast[1]?.name || '幫工紙袋團',
        };

    const needsRichUpgrade =
        !shift.prologue || !shift.banter || shift.banter.length < 4;
    const synthesized = needsRichUpgrade
        ? composeShift(dateStr, shift.mood, actorA, actorB, [])
        : undefined;

    const prologue =
        shift.prologue && shift.prologue.length >= 55
            ? shift.prologue
            : synthesized?.prologue || shift.prologue || '';
    const banter =
        shift.banter && shift.banter.length >= 4
            ? shift.banter
            : synthesized?.banter || shift.banter || [];
    const chosen =
        shift.choices && shift.chosenIndex !== undefined ? shift.choices[shift.chosenIndex] : undefined;

    let setupText = shift.setup || '';
    let moveText = chosen?.actMove || '';
    let endText = chosen?.actEnd || '';
    const afterword =
        (chosen?.afterword && chosen.afterword.includes('｜')
            ? chosen.afterword
            : synthesized?.choices?.[0]?.afterword) ||
        chosen?.afterword ||
        '';

    if (!moveText || !endText) {
        const rest = setupText && shift.body.startsWith(setupText)
            ? shift.body.slice(setupText.length).trim()
            : shift.body;
        const sentences = splitLegacySentences(rest);
        if (!setupText && sentences.length >= 3) {
            setupText = sentences[0];
            moveText = sentences[1];
            endText = sentences.slice(2).join('');
        } else if (sentences.length >= 2) {
            moveText = sentences[0];
            endText = sentences.slice(1).join('');
        } else {
            endText = rest;
        }
    }

    return {
        actorA,
        actorB,
        prologue,
        setupText: setupText || shift.body,
        banter,
        chosen,
        moveText,
        endText,
        afterword,
    };
}

interface Props {
    shop: BankShopState;
    characters: CharacterProfile[];
    currencySymbol?: string;
    onCook: (category: PatisserieCategoryKey, order?: BankPatisserieOrder) => void;
    onServe: (id: string, dish: BankPatisserieCreation, manifest: PatisserieManifest) => void;
    onTaste?: (order: BankPatisserieOrder) => Promise<void>;
    onResolveShift?: (dateStr: string, choiceIndex: number) => Promise<void>;
    onRefreshGuestbook?: () => Promise<void>;
    onDeleteGuestbook?: (id: string) => Promise<void>;
    onReadZine?: (id: string, charId: string) => Promise<string>;
    onDeleteIssue?: (id: string) => void;
    onStar?: (id: string) => void;
    serving?: { orderId: string; dishId: string };
}
export default function CafeLoungeView({
    shop,
    characters,
    currencySymbol = '¥',
    onCook,
    onServe,
    onResolveShift,
    onRefreshGuestbook,
    onDeleteGuestbook,
    onStar,
    onDeleteIssue,
    serving,
}: Props) {
    const studio = shop.patisserieStudio!;
    const [manifest, setManifest] = useState(getCachedPatisserieManifest);
    const [error, setError] = useState(false);
    const [attempt, retry] = useState(0);
    const [choices, setChoices] = useState<Record<string, string>>(
        serving ? { [serving.orderId]: serving.dishId } : {},
    );
    const [seatId, setSeatId] = useState(serving?.orderId || '');
    const [whisperIdx, setWhisperIdx] = useState(0);
    const [prepOpen, setPrepOpen] = useState(false);
    const [gbPage, setGbPage] = useState(0);
    const orders = (studio.orders || []).slice().sort((a, b) => Number(!!a.fulfilled) - Number(!!b.fulfilled));
    const seat = orders.find((o) => o.id === seatId) || orders[0];
    const [guestbookBusy, setGuestbookBusy] = useState(false);
    const [shiftBusy, setShiftBusy] = useState(false);
    useEffect(() => {
        if (serving) {
            setSeatId(serving.orderId);
            setChoices((prev) => ({ ...prev, [serving.orderId]: serving.dishId }));
        }
    }, [serving]);
    useEffect(() => {
        let live = true;
        loadPatisserieManifest()
            .then((m) => {
                if (live) setManifest(m);
            })
            .catch(() => {
                if (live) setError(true);
            });
        return () => {
            live = false;
        };
    }, [attempt]);
    const menu = studio.savedCreations;
    const cake = menu.find((d) => d.category === 'cake');
    const cup = menu.find((d) => d.category !== 'cake');
    const duty = shop.staff.find((s) => s.id === studio.dutyStaffId) || shop.staff[0];
    const theme = themes.find((t) => t.id === (studio.posterTheme || DEFAULT_POSTER_THEME)) || themes[0];
    const rank = cafeRank(shop);
    const [issue, ...past] = studio.dailyZines || [];
    const weatherKey = (issue?.weather as string) || 'fog_unlogged';
    const todayWeather = weatherNames[weatherKey as keyof typeof weatherNames] || '迷雾';
    const whisperPool = SWEET_BEAN_WHISPERS[weatherKey as keyof typeof weatherNames] || SWEET_BEAN_WHISPERS.fog_unlogged;
    const currentWhisper = whisperPool[whisperIdx % whisperPool.length];
    const guestbook = shop.guestbook || [];
    const firstGbId = guestbook[0]?.id;
    useEffect(() => {
        setGbPage(0);
    }, [firstGbId]);
    const totalGbPages = Math.max(1, Math.ceil(guestbook.length / guestbookPageSize));
    const safeGbPage = Math.min(gbPage, totalGbPages - 1);
    const pagedGuestbook = guestbook.slice(
        safeGbPage * guestbookPageSize,
        (safeGbPage + 1) * guestbookPageSize,
    );

    const shift = issue?.shift;
    const shiftNeedsDecision = Boolean(shift?.choices?.length && shift.chosenIndex === undefined);
    const shiftView = shift && issue ? resolveShiftPresentation(shift, issue.dateStr, shop) : null;
    const pastShifts = past.filter((z) => Boolean(z.shift));
    const pairRelLabel =
        shiftView && shift?.actorIds?.length === 2
            ? relationName(
                  studio.petRelations?.[relationKey(shift.actorIds[0], shift.actorIds[1])] || 0,
              )
            : '今日搭檔';
    const prepSurplusPct =
        shift && shift.closing.reference > 0
            ? Math.max(0, Math.min(100, Math.round((shift.closing.surplus / shift.closing.reference) * 100)))
            : 0;

    async function pickShiftOption(idx: number) {
        if (!issue || shiftBusy || !onResolveShift) return;
        setShiftBusy(true);
        try {
            await onResolveShift(issue.dateStr, idx);
        } finally {
            setShiftBusy(false);
        }
    }

    async function refreshGuestbook() {
        if (guestbookBusy || !onRefreshGuestbook) return;
        setGuestbookBusy(true);
        try {
            await onRefreshGuestbook();
        } finally {
            setGuestbookBusy(false);
        }
    }

    return (
        <main className="cafe-scroll">
            <div className="cafe-content">
                {/* Sweet Patisserie Showcase Card: Arched Lace Canopy + Gingham Table + Cake > Drink > Tiny Bean */}
                <section className="cafe-tray" aria-label="主廚甜品與特調茶席">
                    <div className="cafe-lace-awning" aria-hidden="true" />
                    <RibbonBowSvg />
                    <header className="cafe-showcase-head">
                        <h1>{theme.title}</h1>
                        <p className="cafe-showcase-ribbon">
                            <span>✿ {cafeShopLabel(shop.shopName)}</span>
                            <span>·</span>
                            <span>Lv.{rank.level} {cafeRankLabel(rank)}</span>
                            <span>·</span>
                            <span>{cafeWeatherLabel(todayWeather)} ✿</span>
                        </p>
                    </header>

                    <div className="cafe-diorama">
                        <svg className="cafe-diorama-deco" viewBox="0 0 360 210" aria-hidden="true">
                            <g fill="var(--accent)" opacity="0.28">
                                <path d="M34 36 c-7 -8 -18 -5 -15 4 c2 6 10 5 15 0 c5 5 13 6 15 0 c3 -9 -8 -12 -15 -4 z M32 39 l-6 10 M36 39 l6 10" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
                                <path d="M324 44 c-6 -7 -16 -4 -13 3 c2 5 8 4 13 0 c5 4 11 5 13 0 c3 -7 -7 -10 -13 -3 z M322 47 l-5 9 M326 47 l5 9" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
                                <path d="M56 142 l2.5 6.5 6.5 2.5 -6.5 2.5 -2.5 6.5 -2.5 -6.5 -6.5 -2.5 6.5 -2.5 z" />
                                <path d="M292 26 l2 5.5 5.5 2 -5.5 2 -2 5.5 -2 -5.5 -5.5 -2 5.5 -2 z" />
                                <circle cx="84" cy="34" r="2.6" />
                                <circle cx="334" cy="128" r="2.6" />
                            </g>
                        </svg>

                        <div className="cafe-dessert-pair">
                            <figure className="cafe-spot-cake">
                                <button
                                    type="button"
                                    className="cafe-spot-btn"
                                    onClick={() => onCook('cake')}
                                >
                                    {manifest && <Plate manifest={manifest} category="cake" dish={cake} />}
                                </button>
                                <figcaption className="cafe-candy-tag cafe-candy-tag--hero">
                                    <span>🎂 {cake?.name || STRAWBERRY_CREAM_PRESET.name}</span>
                                </figcaption>
                            </figure>
                            <figure className="cafe-spot-cup">
                                <button
                                    type="button"
                                    className="cafe-spot-btn"
                                    onClick={() => onCook(cup?.category || 'coffee')}
                                >
                                    {manifest && (
                                        <Plate manifest={manifest} category={cup?.category || 'coffee'} dish={cup} />
                                    )}
                                </button>
                                <figcaption className="cafe-candy-tag">
                                    <span>☕ {cup?.name || '今日特調'}</span>
                                </figcaption>
                            </figure>
                        </div>

                        {/* 3. Petite Corner Mascot: ON-DUTY LITTLE BEAN (Smallest!) */}
                        <figure className="cafe-spot-bean">
                            <button
                                type="button"
                                className="cafe-bean-btn"
                                aria-label="聽聽當班糰子碎碎念"
                                onClick={() => setWhisperIdx((n) => n + 1)}
                            >
                                <span className="cafe-bean-heart" aria-hidden="true">♡</span>
                                {duty ? (
                                    <StaffPortrait staff={duty} />
                                ) : (
                                    <StaffPortrait fallback={studio.companionPet} />
                                )}
                            </button>
                            <figcaption className="cafe-bean-badge">
                                {duty?.name || studio.companionName || '三花團'} · 值班中
                            </figcaption>
                        </figure>
                    </div>

                    <button type="button" className="cafe-whisper-note" aria-label="聽下一句糰子留言" onClick={() => setWhisperIdx((n) => n + 1)}>
                        <span className="cafe-whisper-tag">今日甜言</span>
                        <span className="cafe-whisper-line">{currentWhisper}</span>
                    </button>
                </section>

                {error && (
                    <button
                        className="cafe-btn"
                        onClick={() => {
                            setError(false);
                            retry((a) => a + 1);
                        }}
                    >
                        重新讀取料理素材
                    </button>
                )}

                <div className="cafe-order-board">
                    <div className="cafe-seat-tabs" role="group" aria-label="今日客席">
                        {orders.map((o) => (
                            <button
                                className="cafe-tag"
                                key={o.id}
                                aria-pressed={o.id === seat?.id}
                                onClick={() => setSeatId(o.id)}
                            >
                                <span>{o.seatLabel}</span>
                                <strong>{cafeGuestLabel(o)}</strong>
                                <small>{o.fulfilled ? '已出餐 ♡' : cafeCategoryLabel[o.category]}</small>
                            </button>
                        ))}
                    </div>
                    {orders
                        .filter((o) => o.id === seat?.id)
                        .map((order) => {
                            const dish =
                                menu.find((d) => d.id === choices[order.id]) ||
                                menu.find((d) => d.category === order.category) ||
                                menu[0];
                            return (
                                <article key={order.id} className="cafe-order-detail">
                                    <small className="cafe-kicker">
                                        {order.seatLabel}　·　{cafeOrderHint(order)}
                                    </small>
                                    <div className="cafe-row">
                                        <h2>{cafeGuestLabel(order)}</h2>
                                        {order.fulfilled && (
                                            <RefinedRosetteSeal
                                                label={
                                                    order.grade === 'perfect'
                                                        ? '特批'
                                                        : order.grade === 'good'
                                                          ? '挑刺'
                                                          : '破防'
                                                }
                                            />
                                        )}
                                    </div>
                                    <p
                                        className={
                                            order.fulfilled
                                                ? 'cafe-order-reaction'
                                                : undefined
                                        }
                                        data-grade={order.fulfilled ? order.grade : undefined}
                                    >
                                        {order.fulfilled ? order.quote || '謝謝款待。' : cafeRequestLineLabel(order.requestLine)}
                                    </p>
                                    {order.fulfilled ? (
                                        <small>
                                            {order.servedName} · +{order.rewardAp} 甜點幣
                                        </small>
                                    ) : (
                                        <>
                                            {menu.length > 0 && (
                                                <div
                                                    className="cafe-dish-strip"
                                                    aria-label={order.seatLabel + '選擇招牌'}
                                                >
                                                    {menu.map((d) => (
                                                        <button
                                                            key={d.id}
                                                            aria-pressed={d.id === dish?.id}
                                                            onClick={() =>
                                                                setChoices((prev) => ({
                                                                    ...prev,
                                                                    [order.id]: d.id,
                                                                }))
                                                            }
                                                        >
                                                            {manifest && (
                                                                <Plate
                                                                    manifest={manifest}
                                                                    category={d.category}
                                                                    dish={d}
                                                                />
                                                            )}
                                                            <span>{d.name}</span>
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                            <div className="cafe-row">
                                                <button
                                                    className="cafe-btn"
                                                    onClick={() => onCook(order.category, order)}
                                                >
                                                    去料理臺現做
                                                </button>
                                                {dish && (
                                                    <button
                                                        className="cafe-btn cafe-btn--stitch"
                                                        disabled={!manifest}
                                                        onClick={() =>
                                                            manifest && onServe(order.id, dish, manifest)
                                                        }
                                                    >
                                                        ✦ 端上餐
                                                    </button>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </article>
                            );
                        })}
                </div>

                {shift && issue && shiftView && (
                    <>
                        <section className="cafe-news cafe-journal" aria-label="糰子值班手記">
                            <header className="cafe-journal-masthead">
                                <div className="cafe-journal-datebox" aria-hidden="true">
                                    <span>{issue.dateStr.slice(5, 7)}月</span>
                                    <strong>{issue.dateStr.slice(8, 10)}</strong>
                                </div>
                                <div className="cafe-journal-meta">
                                    <span className="cafe-journal-kicker">
                                        MOCHI SHIFT DIARY · {MOOD_LABELS[shift.mood]}
                                    </span>
                                    <strong>糰子值班手記</strong>
                                </div>
                                {onStar && (
                                    <button
                                        type="button"
                                        className="cafe-journal-star"
                                        aria-pressed={!!issue.starred}
                                        onClick={() => onStar(issue.id)}
                                    >
                                        {issue.starred ? '★ 已珍藏' : '☆ 珍藏'}
                                    </button>
                                )}
                            </header>

                            <div className="cafe-journal-byline">
                                <div className="cafe-byline-avatars" aria-hidden="true">
                                    <span className="cafe-cast-avatar">
                                        <StaffPortrait staff={shiftView.actorA} />
                                    </span>
                                    <span className="cafe-cast-avatar">
                                        <StaffPortrait staff={shiftView.actorB} />
                                    </span>
                                </div>
                                <p>
                                    今日值班：<strong>{cafeStaffLabel(shiftView.actorA.name)}</strong> ＆{' '}
                                    <strong>{cafeStaffLabel(shiftView.actorB.name)}</strong>
                                    <span className="cafe-byline-dot">·</span>
                                    <span>{pairRelLabel}</span>
                                </p>
                            </div>

                            {/* Pocket Novel / Editorial Book Sheet */}
                            <article className="cafe-book-sheet">
                                <header className="cafe-book-title">
                                    <h2>《{cafeShiftTitleLabel(shift.title)}》</h2>
                                    <i aria-hidden="true" />
                                </header>

                                <div className="cafe-story-prose">
                                    {shiftView.prologue && <p>{shiftView.prologue}</p>}
                                    <p>{shiftView.setupText}</p>
                                </div>

                                {shiftView.banter.length > 0 && (
                                    <div className="cafe-script-stage" aria-label="當班糰子現場臺本">
                                        {shiftView.banter.map((b, idx) => (
                                            <div key={idx} className="cafe-script-row">
                                                <span className="cafe-script-speaker">{b.speaker}</span>
                                                <p>「{b.line}」</p>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {shiftNeedsDecision ? (
                                    <div
                                        className="cafe-shift-choices"
                                        role="group"
                                        aria-label="店長拍板處理方案"
                                    >
                                        <div className="cafe-shift-choices-head">
                                            <strong>✦ 店長批示欄</strong>
                                            <small>選定收場領 +{shiftDecisionReward} 甜點幣</small>
                                        </div>
                                        {shift.choices!.map((option, idx) => (
                                            <button
                                                key={option.label}
                                                type="button"
                                                className="cafe-shift-choice"
                                                disabled={shiftBusy}
                                                onClick={() => void pickShiftOption(idx)}
                                            >
                                                <span className="cafe-choice-index">批示 {idx + 1}</span>
                                                <span>{option.label}</span>
                                            </button>
                                        ))}
                                    </div>
                                ) : (
                                    <>
                                        {shiftView.chosen && (
                                            <div className="cafe-verdict-banner">
                                                <span>店長批示</span>
                                                <strong>{shiftView.chosen.outcomeTag}</strong>
                                                <small>{shiftView.chosen.label}</small>
                                            </div>
                                        )}
                                        <div className="cafe-story-prose">
                                            {(shiftView.moveText || shiftView.endText) && (
                                                <p>
                                                    {shiftView.moveText}
                                                    {shiftView.endText}
                                                </p>
                                            )}
                                        </div>
                                        {shiftView.afterword && (
                                            <footer className="cafe-book-postscript">
                                                {shiftView.afterword}
                                            </footer>
                                        )}
                                    </>
                                )}
                            </article>

                            {pastShifts.length > 0 && (
                                <details className="cafe-past-shifts">
                                    <summary>翻閱往期值班手記 · {pastShifts.length} 篇</summary>
                                    <div className="cafe-past-list">
                                        {pastShifts.map((z) => (
                                            <article key={z.id} className="cafe-past-item">
                                                <div className="cafe-row">
                                                    <small className="cafe-kicker">
                                                        {z.dateStr} · {MOOD_LABELS[z.shift!.mood]}
                                                    </small>
                                                    <div className="cafe-row">
                                                        {onStar && (
                                                            <button
                                                                type="button"
                                                                onClick={() => onStar(z.id)}
                                                            >
                                                                {z.starred ? '★ 取消珍藏' : '☆ 珍藏'}
                                                            </button>
                                                        )}
                                                        {onDeleteIssue && (
                                                            <button
                                                                type="button"
                                                                onClick={() => onDeleteIssue(z.id)}
                                                            >
                                                                移除
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                                <h3>《{cafeShiftTitleLabel(z.shift!.title)}》</h3>
                                                <p>{z.shift!.body}</p>
                                            </article>
                                        ))}
                                    </div>
                                </details>
                            )}
                        </section>

                        {/* Clean Dotted-Leader Café Prep & Ledger Slip */}
                        <section className="cafe-ledger-slip" aria-label="昨日收支與備料核算">
                            <button
                                type="button"
                                className="cafe-slip-bar"
                                aria-expanded={prepOpen}
                                onClick={() => setPrepOpen((v) => !v)}
                            >
                                <span className="cafe-slip-title">昨日收支與備料單</span>
                                <span
                                    className={
                                        'cafe-slip-reward' +
                                        (studio.rewardDate === issue.dateStr ? ' is-claimed' : '')
                                    }
                                >
                                    {studio.rewardDate === issue.dateStr
                                        ? '今日記帳 +24 幣已領'
                                        : '記一筆領 +24 幣'}
                                </span>
                                <span className="cafe-slip-arrow" aria-hidden="true">
                                    {prepOpen ? '收起 ▴' : '展開 ▾'}
                                </span>
                            </button>

                            {prepOpen && (
                                <div className="cafe-slip-sheet">
                                    {shift.closing.recorded ? (
                                        <dl className="cafe-slip-dl">
                                            <div>
                                                <dt>昨日帳面收入</dt>
                                                <dd>
                                                    {currencySymbol}
                                                    {shift.closing.income}
                                                </dd>
                                            </div>
                                            <div>
                                                <dt>昨日帳面支出</dt>
                                                <dd>
                                                    {currencySymbol}
                                                    {shift.closing.expense}
                                                </dd>
                                            </div>
                                            <div>
                                                <dt>小店參考備料額</dt>
                                                <dd>
                                                    {currencySymbol}
                                                    {shift.closing.reference}
                                                </dd>
                                            </div>
                                            <div className="is-accent">
                                                <dt>結餘自動入心願罐</dt>
                                                <dd>
                                                    +{currencySymbol}
                                                    {shift.closing.surplus}
                                                </dd>
                                            </div>
                                            <div>
                                                <dt>今日排演劇目檔位</dt>
                                                <dd>
                                                    {MOOD_LABELS[shift.mood]} · 結餘 {prepSurplusPct}%
                                                </dd>
                                            </div>
                                        </dl>
                                    ) : (
                                        <p className="cafe-slip-empty">
                                            昨日暫無收支流水，今日小店照常暖爐演日常篇 ♡
                                        </p>
                                    )}
                                    <p className="cafe-slip-note">
                                        當日記收入或支出即領 24 幣 · 備料參考額取近兩週支出中位數 ×1.25 封頂，省下正差自動存入首個未完成心願罐。
                                    </p>
                                </div>
                            )}
                        </section>
                    </>
                )}

                <section className="cafe-news" aria-label="門廊留言簿">
                    <div className="cafe-guestbook-banner">
                        <div>
                            <small className="cafe-kicker">
                                💬 門廊留言簿 · 客人情報志
                                {guestbook.length > 0 ? ` · 共 ${guestbook.length} 條` : ''}
                            </small>
                            <h2>門廊留言簿</h2>
                            <p>
                                隨機熟人串門與路人食客的塗鴉牆——每次重新整理翻開新一頁，接著聊店裡甜品、糰子整活與上一頁沒吵完的嘴仗。
                            </p>
                        </div>
                        <button
                            type="button"
                            className="cafe-btn cafe-btn--stitch cafe-guestbook-refresh"
                            disabled={guestbookBusy || characters.length === 0}
                            onClick={() => void refreshGuestbook()}
                        >
                            {guestbookBusy
                                ? '✦ AI 生成客評中…'
                                : `✦ 重新整理情報 · ${guestbookRefreshCost} 幣`}
                        </button>
                    </div>
                    {characters.length === 0 ? (
                        <small>建立至少一位角色後，即可重新整理情報聽取熟客隨機串門與路人反應。</small>
                    ) : pagedGuestbook.length === 0 ? (
                        <p style={{ opacity: 0.75 }}>
                            風吹過門鈴，留言簿還是空白頁。點上方「✦ 重新整理情報」看看今天哪位熟人隨機來店裡串門了。
                        </p>
                    ) : (
                        <>
                            <div className="cafe-guestbook-list">
                                {pagedGuestbook.map((entry) => (
                                    <GuestbookEntryCard
                                        key={entry.id}
                                        entry={entry}
                                        onDelete={(id) => void onDeleteGuestbook?.(id)}
                                    />
                                ))}
                            </div>
                            {totalGbPages > 1 && (
                                <nav className="cafe-guestbook-pager" aria-label="留言簿翻頁">
                                    <button
                                        type="button"
                                        disabled={safeGbPage <= 0}
                                        onClick={() => setGbPage((p) => Math.max(0, p - 1))}
                                    >
                                        ‹ 上一頁
                                    </button>
                                    <span>
                                        第 {safeGbPage + 1} / {totalGbPages} 頁 · 共 {guestbook.length} 條
                                    </span>
                                    <button
                                        type="button"
                                        disabled={safeGbPage >= totalGbPages - 1}
                                        onClick={() =>
                                            setGbPage((p) => Math.min(totalGbPages - 1, p + 1))
                                        }
                                    >
                                        下一頁 ›
                                    </button>
                                </nav>
                            )}
                        </>
                    )}
                </section>
            </div>
        </main>
    );
}
