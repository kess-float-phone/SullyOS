import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { APIConfig, BarcodeFoodItem, DietMetricKey, LifeRecordSettings } from '../../types';
import {
    CHINA_FOOD_CATEGORIES,
    searchChinaQuickFoods,
    type ChinaFoodCategory,
    type QuickFoodEntry,
} from '../../utils/chinaFoodQuickDb';
import {
    describeBarcodeRegion,
    detectBarcodeFromFile,
    detectBarcodeFromImageSource,
    hasNativeBarcodeDetector,
    lookupOpenFoodFacts,
    normalizeBarcode,
    scaleFoodMetrics,
} from '../../utils/foodBarcodeApi';
import {
    DIET_METRIC_DEFS,
    parseNutritionLabelWithAi,
} from '../../utils/lifeAiParser';
import { processImage } from '../../utils/file';
import { useHorizontalDragScroll } from '../../hooks/useHorizontalDragScroll';
import { FourPointStar, LifeIcons, OrnateFanCard } from './OrnatePrimitives';

export interface FoodQuickLookupModalProps {
    initialTab: 'barcode' | 'quickdb';
    mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack';
    visibleMetrics: DietMetricKey[];
    settings: LifeRecordSettings | null;
    apiConfig: APIConfig;
    onSaveSettings: (patch: Partial<LifeRecordSettings>) => Promise<void>;
    onClose: () => void;
    onLogFood: (payload: {
        text: string;
        mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack';
        metrics: Partial<Record<DietMetricKey, number>>;
        source: string;
        barcode?: string;
    }) => Promise<void>;
    addToast: (msg: string, type: 'info' | 'success' | 'error') => void;
}

const MAX_BARCODE_CACHE = 150;

export const FoodQuickLookupModal: React.FC<FoodQuickLookupModalProps> = ({
    initialTab,
    mealSlot,
    visibleMetrics,
    settings,
    apiConfig,
    onSaveSettings,
    onClose,
    onLogFood,
    addToast,
}) => {
    const [tab, setTab] = useState<'barcode' | 'quickdb'>(initialTab);

    // ─── 条码同步状态 ───
    const [barcodeInput, setBarcodeInput] = useState('');
    const [busyMsg, setBusyMsg] = useState<string | null>(null);
    const [matchedItem, setMatchedItem] = useState<BarcodeFoodItem | null>(null);
    const [notFoundCode, setNotFoundCode] = useState<string | null>(null);
    const [amount, setAmount] = useState<string>('100');
    const [cameraActive, setCameraActive] = useState(false);

    const videoRef = useRef<HTMLVideoElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const scanTimerRef = useRef<number | null>(null);
    const labelFileRef = useRef<HTMLInputElement | null>(null);

    // ─── 常见中式食物库状态 ───
    const [searchQuery, setSearchQuery] = useState('');
    const [category, setCategory] = useState<'all' | ChinaFoodCategory>('all');
    const [portionScale, setPortionScale] = useState<number>(1);
    const { dragScrollProps: catDragProps } = useHorizontalDragScroll<HTMLDivElement>();

    const canLiveScan = useMemo(
        () => hasNativeBarcodeDetector() && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia,
        [],
    );

    const stopCamera = () => {
        if (scanTimerRef.current !== null) {
            window.clearInterval(scanTimerRef.current);
            scanTimerRef.current = null;
        }
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop());
            streamRef.current = null;
        }
        setCameraActive(false);
    };

    useEffect(() => () => stopCamera(), []);

    const cacheBarcodeItem = async (item: BarcodeFoodItem) => {
        if (!item.barcode) return;
        const prev = settings?.barcodeFoodCache || {};
        const merged: Record<string, BarcodeFoodItem> = {
            ...prev,
            [item.barcode]: item,
        };
        const entries = Object.values(merged).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const trimmed: Record<string, BarcodeFoodItem> = {};
        for (const it of entries.slice(0, MAX_BARCODE_CACHE)) {
            trimmed[it.barcode] = it;
        }
        await onSaveSettings({ barcodeFoodCache: trimmed });
    };

    const applyFoundItem = (item: BarcodeFoodItem) => {
        setMatchedItem(item);
        setNotFoundCode(null);
        setAmount(String(item.defaultAmount || (item.basis === '100g' ? 100 : 1)));
    };

    const queryBarcode = async (rawCode: string) => {
        const code = normalizeBarcode(rawCode);
        if (!code) {
            addToast('請輸入 8～14 位有效商品條碼數字', 'error');
            return;
        }
        setBarcodeInput(code);
        setNotFoundCode(null);

        // 1. 本机已扫缓存秒出
        const cached = settings?.barcodeFoodCache?.[code];
        if (cached) {
            applyFoundItem(cached);
            addToast('已命中本機條碼記憶，0 秒同步', 'success');
            return;
        }

        // 2. 查询 Open Food Facts 全球与中国开源商品库
        setBusyMsg(`正在公開資料庫查詢條碼 ${code}…`);
        try {
            const remote = await lookupOpenFoodFacts(code);
            if (remote) {
                applyFoundItem(remote);
                await cacheBarcodeItem(remote);
                addToast(`已同步：${remote.name}`, 'success');
            } else {
                setMatchedItem(null);
                setNotFoundCode(code);
            }
        } catch (err: any) {
            setNotFoundCode(code);
            addToast(err?.message || '公開條碼庫暫時無法連線，可直接拍下包裝背面的營養標示來辨識', 'info');
        } finally {
            setBusyMsg(null);
        }
    };

    const startLiveCameraScan = async () => {
        if (!canLiveScan) {
            labelFileRef.current?.click();
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' } },
                audio: false,
            });
            streamRef.current = stream;
            setCameraActive(true);
            window.setTimeout(() => {
                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    videoRef.current.play().catch(() => {});
                }
            }, 40);

            scanTimerRef.current = window.setInterval(async () => {
                const video = videoRef.current;
                if (!video || video.readyState < 2) return;
                const detected = await detectBarcodeFromImageSource(video);
                if (detected) {
                    stopCamera();
                    void queryBarcode(detected);
                }
            }, 380);
        } catch {
            stopCamera();
            addToast('無法取得鏡頭使用權限，可改點「拍包裝或營養標示」。', 'info');
        }
    };

    const handlePackagePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;

        setBusyMsg('正在辨識照片中的條碼或營養標示…');
        try {
            // 第一步：先尝试本机原生条码解码（不耗 Token）
            const localCode = await detectBarcodeFromFile(file);
            if (localCode) {
                setBarcodeInput(localCode);
                const cached = settings?.barcodeFoodCache?.[localCode];
                if (cached) {
                    applyFoundItem(cached);
                    setBusyMsg(null);
                    addToast(`掃碼命中快取：${cached.name}`, 'success');
                    return;
                }
                const offHit = await lookupOpenFoodFacts(localCode).catch(() => null);
                if (offHit) {
                    applyFoundItem(offHit);
                    await cacheBarcodeItem(offHit);
                    setBusyMsg(null);
                    addToast(`掃碼同步成功：${offHit.name}`, 'success');
                    return;
                }
            }

            // 第二步：未收录国货或拍的是背面《营养成分表（千焦 kJ / NRV%）》，直接走视觉解析并缓存
            const base64 = await processImage(file);
            const parsed = await parseNutritionLabelWithAi({
                imageUrl: base64,
                barcodeHint: localCode || normalizeBarcode(barcodeInput) || undefined,
                apiConfig,
            });
            const finalCode = parsed.barcode || localCode || normalizeBarcode(barcodeInput) || '';
            const item: BarcodeFoodItem = {
                barcode: finalCode,
                name: parsed.name,
                brand: parsed.brand,
                basis: parsed.basis,
                servingHint: parsed.servingHint,
                defaultAmount: parsed.basis === '100g' ? 100 : 1,
                metrics: parsed.metrics,
                source: 'ai_label',
                updatedAt: Date.now(),
            };
            applyFoundItem(item);
            if (finalCode) {
                setBarcodeInput(finalCode);
                await cacheBarcodeItem(item);
            }
            addToast(`已辨識營養標示：${item.name}${finalCode ? '（已記住這個條碼）' : ''}`, 'success');
        } catch (err: any) {
            addToast(err?.message || '包裝照片辨識失敗，請靠近營養標示後重試', 'error');
        } finally {
            setBusyMsg(null);
        }
    };

    const scaledMatchedMetrics = useMemo(() => {
        if (!matchedItem) return {};
        const numAmt = parseFloat(amount);
        const factor = matchedItem.basis === '100g'
            ? ((Number.isFinite(numAmt) && numAmt > 0 ? numAmt : 100) / 100)
            : (Number.isFinite(numAmt) && numAmt > 0 ? numAmt : 1);
        return scaleFoodMetrics(matchedItem.metrics, factor);
    }, [matchedItem, amount]);

    const handleConfirmMatched = async () => {
        if (!matchedItem) return;
        const numAmt = parseFloat(amount);
        const suffix = matchedItem.basis === '100g'
            ? `${Number.isFinite(numAmt) && numAmt > 0 ? numAmt : 100}g`
            : `${Number.isFinite(numAmt) && numAmt > 0 ? numAmt : 1}份`;
        const fullTitle = `${matchedItem.brand ? `${matchedItem.brand} ` : ''}${matchedItem.name}（${suffix}）`;
        await onLogFood({
            text: fullTitle,
            mealSlot,
            metrics: scaledMatchedMetrics,
            source: matchedItem.source === 'ai_label' ? 'ai_label' : 'barcode',
            ...(matchedItem.barcode ? { barcode: matchedItem.barcode } : {}),
        });
        onClose();
    };

    const quickFoods = useMemo(
        () => searchChinaQuickFoods(searchQuery, category),
        [searchQuery, category],
    );

    const handleQuickPick = async (entry: QuickFoodEntry) => {
        const scaled = scaleFoodMetrics(entry.metrics, portionScale);
        const label = portionScale === 1
            ? `${entry.name}（${entry.portionLabel}）`
            : `${entry.name} ×${portionScale}份`;
        await onLogFood({
            text: label,
            mealSlot,
            metrics: scaled,
            source: 'quick_db',
        });
        addToast(`已記下：${label}`, 'success');
        onClose();
    };

    const metricKeysToPreview: DietMetricKey[] = visibleMetrics.length > 0
        ? visibleMetrics
        : ['kcal', 'carb', 'protein'];

    const cachedList = useMemo(() => {
        const map = settings?.barcodeFoodCache || {};
        return Object.values(map).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 6);
    }, [settings?.barcodeFoodCache]);

    return (
        <div
            role="dialog"
            aria-label="條碼同步與常見食物速查"
            className="absolute inset-0 z-[115] flex items-center justify-center p-3.5 animate-fade-in"
            style={{ background: 'var(--lf-overlay)', backdropFilter: 'blur(3px)' }}
            onClick={() => {
                stopCamera();
                onClose();
            }}
        >
            <div
                onClick={e => e.stopPropagation()}
                className="lf-ticket-plaque w-full max-w-[390px] max-h-[88%] flex flex-col overflow-hidden rounded-2xl"
            >
                {/* 顶栏 */}
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b" style={{ borderColor: 'var(--lf-rule)' }}>
                    <div className="flex items-center gap-1.5">
                        <FourPointStar size={8} color="var(--lf-crimson)" />
                        <h3 className="text-[14px] font-bold tracking-[0.04em]" style={{ color: 'var(--lf-crimson)' }}>
                            免手填飲食同步冊
                        </h3>
                    </div>
                    <button
                        type="button"
                        onClick={() => { stopCamera(); onClose(); }}
                        className="px-2 py-0.5 text-xs font-semibold"
                        style={{ color: 'var(--lf-muted)' }}
                    >
                        關閉 ✕
                    </button>
                </div>

                {/* 双模式切换 */}
                <div className="grid grid-cols-2 gap-1.5 my-2.5">
                    <button
                        type="button"
                        onClick={() => setTab('barcode')}
                        className={`py-1.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 ${tab === 'barcode' ? 'lf-btn-primary' : 'lf-btn-brass'}`}
                    >
                        {LifeIcons.barcode('currentColor')}
                        <span>條碼／包裝營養標示</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => { stopCamera(); setTab('quickdb'); }}
                        className={`py-1.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 ${tab === 'quickdb' ? 'lf-btn-primary' : 'lf-btn-brass'}`}
                    >
                        {LifeIcons.diet('currentColor')}
                        <span>中式常見食物庫</span>
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto space-y-3 pr-0.5">
                    {tab === 'barcode' ? (
                        <>
                            <p className="text-[10.5px] leading-relaxed" style={{ color: 'var(--lf-muted)' }}>
                                支援中國 690–699 及全球商品條碼檢索（開源 Open Food Facts 公開庫）。若遇未收錄的新款國貨零食，直接拍背面<strong>「營養成分表」</strong>即可自動把千焦 (kJ) 換算為 kcal 並永久記住該條碼。
                            </p>

                            {/* 扫码与拍包装双入口 */}
                            <div className="grid grid-cols-2 gap-2">
                                <button
                                    type="button"
                                    disabled={!!busyMsg}
                                    onClick={() => cameraActive ? stopCamera() : void startLiveCameraScan()}
                                    className="py-2 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 lf-btn-primary disabled:opacity-50"
                                >
                                    {LifeIcons.barcode('currentColor')}
                                    <span>{cameraActive ? '停止鏡頭' : (canLiveScan ? '鏡頭掃條碼' : '拍條碼辨識')}</span>
                                </button>
                                <button
                                    type="button"
                                    disabled={!!busyMsg}
                                    onClick={() => labelFileRef.current?.click()}
                                    className="py-2 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 lf-btn-brass disabled:opacity-50"
                                >
                                    {LifeIcons.camera('currentColor')}
                                    <span>拍包裝或營養標示</span>
                                </button>
                                <input
                                    ref={labelFileRef}
                                    type="file"
                                    accept="image/*"
                                    className="hidden"
                                    onChange={handlePackagePhoto}
                                />
                            </div>

                            {cameraActive && (
                                <div className="relative rounded-2xl overflow-hidden border" style={{ borderColor: 'var(--lf-brass)', background: '#0e0b0b' }}>
                                    <video ref={videoRef} playsInline muted className="w-full h-36 object-cover" />
                                    <div className="pointer-events-none absolute inset-x-6 top-1/2 -translate-y-1/2 h-0.5 bg-rose-400/80 shadow-[0_0_8px_#fb7185]" />
                                    <div className="text-center text-[10px] py-1 text-amber-100/90 bg-black/65">
                                        將商品條形碼對準橫線即可自動識別
                                    </div>
                                </div>
                            )}

                            {/* 手输条码框 */}
                            <div className="flex items-end gap-2">
                                <input
                                    inputMode="numeric"
                                    value={barcodeInput}
                                    onChange={e => setBarcodeInput(e.target.value)}
                                    onKeyDown={e => { if (e.key === 'Enter') void queryBarcode(barcodeInput); }}
                                    placeholder="或輸入條碼數字（如 6901285991240）"
                                    className="lf-ruled-input flex-1 min-w-0 tabular-nums"
                                />
                                <button
                                    type="button"
                                    disabled={!!busyMsg || !barcodeInput.trim()}
                                    onClick={() => void queryBarcode(barcodeInput)}
                                    className="px-3.5 py-1.5 rounded-xl text-xs font-bold lf-btn-brass shrink-0 disabled:opacity-45"
                                >
                                    查詢
                                </button>
                            </div>

                            {busyMsg && (
                                <div className="py-3 text-center text-xs italic" style={{ color: 'var(--lf-crimson)' }}>
                                    ✦ {busyMsg}
                                </div>
                            )}

                            {/* 未收录国货一键拍营养表引导 */}
                            {notFoundCode && !busyMsg && (
                                <OrnateFanCard alt className="space-y-2">
                                    <div className="text-xs font-bold" style={{ color: 'var(--lf-crimson)' }}>
                                        公開庫暫未收錄條碼 {notFoundCode}
                                    </div>
                                    <div className="text-[10.5px] leading-relaxed" style={{ color: 'var(--lf-muted)' }}>
                                        {describeBarcodeRegion(notFoundCode)}部分新款零食尚未被社群錄入。點下方拍一下包裝背面的<strong>營養成分表</strong>，AI 會自動把千焦折算好並綁定到這個條碼，以後再掃直接秒出！
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => labelFileRef.current?.click()}
                                        className="w-full py-2 rounded-xl text-xs font-bold lf-btn-primary"
                                    >
                                        拍背面「營養成分表」自動提取並綁定條碼
                                    </button>
                                </OrnateFanCard>
                            )}

                            {/* 命中的商品卡片 */}
                            {matchedItem && (
                                <OrnateFanCard className="space-y-2.5">
                                    <div>
                                        <div className="flex items-center justify-between gap-2 text-[10px]" style={{ color: 'var(--lf-muted)' }}>
                                            <span>{matchedItem.barcode ? describeBarcodeRegion(matchedItem.barcode) : '包裝營養標示辨識'}</span>
                                            <span>基準：{matchedItem.servingHint || (matchedItem.basis === '100g' ? '每100g' : '每1份')}</span>
                                        </div>
                                        <div className="text-[13.5px] font-bold mt-0.5" style={{ color: 'var(--lf-ink)' }}>
                                            {matchedItem.brand ? `${matchedItem.brand} · ` : ''}{matchedItem.name}
                                        </div>
                                    </div>

                                    {/* 食用分量快速点选 */}
                                    <div className="space-y-1.5">
                                        <div className="flex items-center justify-between text-[11px]">
                                            <span style={{ color: 'var(--lf-muted)' }}>
                                                本次食用{matchedItem.basis === '100g' ? '克/毫升數' : '份數'}：
                                            </span>
                                            <label className="flex items-baseline gap-1">
                                                <input
                                                    inputMode="decimal"
                                                    value={amount}
                                                    onChange={e => setAmount(e.target.value)}
                                                    className="lf-ruled-input w-16 text-right font-bold tabular-nums"
                                                />
                                                <span className="text-[10px]" style={{ color: 'var(--lf-muted)' }}>
                                                    {matchedItem.basis === '100g' ? 'g/ml' : '份'}
                                                </span>
                                            </label>
                                        </div>
                                        <div className="flex flex-wrap gap-1.5">
                                            {(matchedItem.basis === '100g' ? ['50', '100', '150', '250'] : ['0.5', '1', '1.5', '2']).map(preset => (
                                                <button
                                                    key={preset}
                                                    type="button"
                                                    onClick={() => setAmount(preset)}
                                                    className="px-2.5 py-0.5 rounded-xl text-[10.5px] font-semibold tabular-nums"
                                                    style={amount === preset ? {
                                                        background: 'var(--lf-crimson)',
                                                        color: '#fdf9f1',
                                                    } : {
                                                        background: 'var(--lf-chip-bg)',
                                                        color: 'var(--lf-muted)',
                                                        border: '1px solid var(--lf-rule)',
                                                    }}
                                                >
                                                    {preset}{matchedItem.basis === '100g' ? 'g' : '份'}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    {/* 按关注指标实时预览 */}
                                    <div className="flex flex-wrap gap-1.5 pt-1">
                                        {metricKeysToPreview.map(k => {
                                            const def = DIET_METRIC_DEFS.find(d => d.key === k);
                                            const val = scaledMatchedMetrics[k];
                                            if (!def || val === undefined) return null;
                                            return (
                                                <span
                                                    key={k}
                                                    className="px-2 py-0.5 rounded-xl text-[10.5px] font-semibold tabular-nums"
                                                    style={{
                                                        background: 'var(--lf-chip-bg)',
                                                        color: 'var(--lf-crimson)',
                                                        border: '1px solid var(--lf-rule)',
                                                    }}
                                                >
                                                    {def.shortLabel} {val}{def.unit}
                                                </span>
                                            );
                                        })}
                                    </div>

                                    <button
                                        type="button"
                                        onClick={() => void handleConfirmMatched()}
                                        className="w-full py-2 rounded-xl text-xs font-bold lf-btn-primary"
                                    >
                                        ✦ 記入本餐手札
                                    </button>
                                </OrnateFanCard>
                            )}

                            {/* 最近扫过的条码历史 */}
                            {!matchedItem && cachedList.length > 0 && (
                                <div className="pt-1 space-y-1.5">
                                    <div className="text-[10px] font-bold tracking-[0.12em]" style={{ color: 'var(--lf-faint)' }}>
                                        最近掃過的常購商品（點按即取）
                                    </div>
                                    <div className="space-y-1">
                                        {cachedList.map(it => (
                                            <button
                                                key={it.barcode}
                                                type="button"
                                                onClick={() => applyFoundItem(it)}
                                                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left text-xs"
                                                style={{ background: 'var(--lf-card-alt)', border: '1px solid var(--lf-rule)' }}
                                            >
                                                <span className="truncate font-medium" style={{ color: 'var(--lf-ink)' }}>
                                                    {it.brand ? `${it.brand} · ` : ''}{it.name}
                                                </span>
                                                <span className="text-[10px] tabular-nums shrink-0" style={{ color: 'var(--lf-muted)' }}>
                                                    {it.barcode}
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </>
                    ) : (
                        /* ═══ Tab 2: 内置中式常见食物速查库 ═══ */
                        <>
                            <div className="flex items-center gap-2">
                                <input
                                    value={searchQuery}
                                    onChange={e => setSearchQuery(e.target.value)}
                                    placeholder="搜常見食物（如：茶葉蛋、豆漿、螺螄粉、雙吉、生椰拿鐵…）"
                                    className="lf-ruled-input flex-1 min-w-0"
                                />
                            </div>

                            {/* 分类横滑条（支持鼠标左键按住拖拽滑动） */}
                            <div {...catDragProps} className="lf-drag-strip flex items-center gap-1.5 py-1">
                                {CHINA_FOOD_CATEGORIES.map(cat => {
                                    const active = category === cat.key;
                                    return (
                                        <button
                                            key={cat.key}
                                            type="button"
                                            onClick={() => setCategory(cat.key)}
                                            className="shrink-0 px-2.5 py-1 rounded-xl text-[10.5px] font-semibold"
                                            style={active ? {
                                                background: 'var(--lf-crimson)',
                                                color: '#fdf9f1',
                                            } : {
                                                background: 'var(--lf-chip-bg)',
                                                color: 'var(--lf-muted)',
                                                border: '1px solid var(--lf-rule)',
                                            }}
                                        >
                                            {cat.label}
                                        </button>
                                    );
                                })}
                            </div>

                            {/* 份量倍率 */}
                            <div className="flex items-center justify-between text-[10.5px] px-0.5">
                                <span style={{ color: 'var(--lf-muted)' }}>點選分量倍率：</span>
                                <div className="flex gap-1">
                                    {[0.5, 1, 1.5, 2].map(sc => (
                                        <button
                                            key={sc}
                                            type="button"
                                            onClick={() => setPortionScale(sc)}
                                            className="px-2 py-0.5 rounded-xl font-bold tabular-nums"
                                            style={portionScale === sc ? {
                                                background: 'var(--lf-brass)',
                                                color: '#fffdf7',
                                            } : {
                                                background: 'var(--lf-chip-bg)',
                                                color: 'var(--lf-muted)',
                                            }}
                                        >
                                            {sc}×
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* 食物列表 */}
                            <div className="space-y-1.5 max-h-[290px] overflow-y-auto pr-0.5">
                                {quickFoods.map(item => {
                                    const scaled = scaleFoodMetrics(item.metrics, portionScale);
                                    const badges = metricKeysToPreview
                                        .map(k => {
                                            const def = DIET_METRIC_DEFS.find(d => d.key === k);
                                            const v = scaled[k];
                                            return def && v !== undefined && v > 0 ? `${def.shortLabel}${v}${def.unit}` : null;
                                        })
                                        .filter(Boolean)
                                        .slice(0, 3);
                                    return (
                                        <div
                                            key={item.id}
                                            className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl"
                                            style={{ background: 'var(--lf-card-alt)', border: '1px solid var(--lf-rule)' }}
                                        >
                                            <div className="min-w-0 flex-1">
                                                <div className="text-xs font-bold truncate" style={{ color: 'var(--lf-ink)' }}>
                                                    {item.name}
                                                    <span className="text-[10px] font-normal ml-1.5" style={{ color: 'var(--lf-muted)' }}>
                                                        {item.portionLabel}{portionScale !== 1 ? ` ×${portionScale}` : ''}
                                                    </span>
                                                </div>
                                                {badges.length > 0 && (
                                                    <div className="text-[10px] mt-0.5 tabular-nums truncate" style={{ color: 'var(--lf-rose)' }}>
                                                        {badges.join(' · ')}
                                                    </div>
                                                )}
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => void handleQuickPick(item)}
                                                className="shrink-0 px-2.5 py-1 rounded-xl text-[10.5px] font-bold lf-btn-primary"
                                            >
                                                + 記入
                                            </button>
                                        </div>
                                    );
                                })}
                                {quickFoods.length === 0 && (
                                    <div className="py-6 text-center text-xs italic" style={{ color: 'var(--lf-faint)' }}>
                                        沒有搜到同名常見食物，可回上一層直接寫名字點「AI 估算」
                                    </div>
                                )}
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

export default FoodQuickLookupModal;
