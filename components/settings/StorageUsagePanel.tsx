/**
 * 本机存储用量面板
 *
 * 摆在「备份与恢复」板块顶部，回答两件事：数据多大、系统会不会随手把它清掉。
 *
 * 总量和持久化状态是秒回的，进来就显示；「都是些什么占的」要翻库，所以折叠起来、
 * 点开才算，算的时候显示进度，别让用户对着空白等。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    readStorageOverview,
    requestPersistentStorage,
    computeStorageBreakdown,
    formatBytes,
    type StorageOverview,
    type StorageBreakdown,
    type BreakdownProgress,
} from '../../utils/storageStats';
import { optimizeResourceStorage, orphanGcOutcomeLabel, type OptimizeProgress, type OptimizeResult } from '../../utils/storageOptimize';
import { trackEvent } from '../../utils/analytics';
import { IS_IOS_PACKAGE } from '../../utils/iosPackage';
import { isAutoBackupSupported, subscribeAutoBackup } from '../../utils/autoBackup';
import { formatAutoBackupTime, readAutoBackupState } from '../../utils/autoBackupState';
import { scanDuplicateChatVoices, mergeDuplicateChatVoices, type VoiceScan } from '../../utils/duplicateChatVoices';

/**
 * 算好的结果放模块级缓存：SettingsSection 收起时会把子树整个卸载，
 * 不缓存的话用户每收一次再展开就得重算一遍。要最新数字点「重新计算」。
 */
let cachedBreakdown: StorageBreakdown | null = null;

/**
 * 分类合计和 estimate() 总量差多少才值得单独交代。
 * 绝对值够大、或者占了总量一成以上都算 —— 只看绝对值的话，几百 KB 的小库永远不显示，
 * 用户会盯着「总共 165 KB，细分只有 9 KB」发懵。
 */
const optimizeStepLabels = new Map(Object.entries({
    清理没人用的图片: '清除未使用的圖片',
    查找重复图片: '尋找重複圖片',
    合并重复图片: '合併重複圖片',
    压缩记忆向量: '壓縮記憶向量',
    整理记忆连接精度: '整理記憶連結精度',
    系统外观: '系統外觀',
    角色头像与小屋: '角色頭像與小屋',
    歌曲封面: '歌曲封面',
    捏人器部件: '角色自訂部件',
    相册: '相簿',
    气泡主题: '泡泡主題',
    聊天图片: '聊天圖片',
    表情包: '表情包',
    我的头像: '我的頭像',
    社交帖子: '社群貼文',
    群头像: '群組頭像',
    生活模拟: '生活模擬',
}));

const OTHER_USAGE_MIN_BYTES = 1024 * 1024;
const OTHER_USAGE_MIN_RATIO = 0.1;

/** 合并完成后自动刷新前留的一点时间，让用户看清这轮到底做了什么。 */
const MERGE_RELOAD_DELAY_MS = 2500;

/**
 * 合并过重复图片就排一次整页刷新，排过了就不再排。
 *
 * 计时器和标记都放在组件外面，是因为这次刷新是数据一致性动作，不是界面上的顺手事：
 * 合并只改了库里的引用，内存里的 theme / customIcons 还捏着合并前的令牌，带着它导出
 * 备份，同一张图会被写成两份。所以用户在这 2.5 秒里收起板块、退出设置页、或者再点一次
 * 「一键优化」（这些都会把面板卸掉或重置状态），刷新照样得来。
 */
let mergeReloadScheduled = false;
function scheduleMergeReload(): void {
    if (mergeReloadScheduled) return;
    mergeReloadScheduled = true;
    setTimeout(() => window.location.reload(), MERGE_RELOAD_DELAY_MS);
}

type PersistAttempt = 'none' | 'granted' | 'denied';

/**
 * 把优化结果讲成人话。三笔账分开说：清掉没人用的图片和转格式是当场就省下的，合并重复
 * 多出来的那几份要等下一次点优化才清（合并只改引用、不删图，见 utils/storageOptimize.ts 文件头）。
 */
function describeOptimizeResult(r: OptimizeResult): string {
    const parts: string[] = [];
    if (r.orphansDeleted > 0) {
        parts.push(`已清除 ${r.orphansDeleted} 張未使用的圖片${r.orphanBytesFreed > 0 ? `，釋出約 ${formatBytes(r.orphanBytesFreed)}` : ''}`);
    }
    if (r.converted > 0) {
        parts.push(`已轉換 ${r.converted} 張舊格式圖片，釋出約 ${formatBytes(Math.max(0, r.bytesBefore - r.bytesAfter))}`);
    }
    if (r.mergedDuplicates > 0) {
        parts.push(`已合併 ${r.mergedDuplicates} 份重複圖片，多出的約 ${formatBytes(r.reclaimableBytes)} 會在下次最佳化時清除`);
    }
    if (r.vectorsCompacted > 0) {
        parts.push(`已壓縮 ${r.vectorsCompacted} 則記憶索引`);
    }
    if (r.linksCompacted > 0) {
        parts.push(`已整理 ${r.linksCompacted} 筆記憶連結的小數精度，連結全數保留`);
    }
    const reloadNote = r.mergedDuplicates > 0 ? '頁面即將重新整理，讓介面和備份都使用合併後的圖片。' : '';
    // 清理没执行、或者一张没删却有一批判断不了的，都得说出来：这两种和「本来就没垃圾」长得一样。
    const orphanNote = r.orphanGcSkipped
        ? `未清除未使用的圖片：${r.orphanGcSkipped}。`
        : r.orphansDeleted === 0 && r.orphansUndecided > 0
            ? `有 ${r.orphansUndecided} 張圖片無法確認是否仍在使用，已保留。`
            : '';
    const vectorNote = orphanNote
        + (r.vectorError ? `記憶資料未壓縮完畢：${r.vectorError}。再點一次可繼續處理。` : '')
        + (r.linkError ? `記憶連結未整理完畢：${r.linkError}。再點一次可繼續處理。` : '');
    if (parts.length === 0) {
        if (r.failed > 0) return `有 ${r.failed} 張圖片轉換失敗，已保留原樣。其餘圖片不需最佳化。${vectorNote}`;
        if (vectorNote) return `沒有需要最佳化的圖片。${vectorNote}`;
        return r.scanUnavailable
            ? '沒有需要最佳化的圖片。未能檢查重複圖片。可稍後再試。'
            : '目前不需要最佳化，不會變更資料。';
    }
    let text = `${parts.join('；')}。`;
    if (r.failed > 0) text += `另有 ${r.failed} 張轉換失敗，已保留原樣。`;
    if (r.scanUnavailable) text += '未能檢查重複圖片。可稍後再試。';
    return text + vectorNote + reloadNote;
}

/** 自动备份这一行：关着、还没成功过，或上次成功的时间。 */
const AutoBackupStatusRow: React.FC = () => {
    const [state, setState] = useState(readAutoBackupState);
    useEffect(() => subscribeAutoBackup(() => setState(readAutoBackupState())), []);
    const ok = state.enabled && state.lastSuccessAt > 0;
    return (
        <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 mb-3 flex items-center gap-1.5 min-w-0">
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${ok ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            <span className="text-[11px] font-bold text-slate-600 shrink-0">自動備份</span>
            <span className={`text-[11px] font-bold tabular-nums truncate ${ok ? 'text-emerald-600' : 'text-amber-600'}`}>
                {!state.enabled ? '已關閉' : ok ? formatAutoBackupTime(state.lastSuccessAt) : '未備份'}
            </span>
        </div>
    );
};

/** onManageFonts：「导入的字体」那一行的「管理」入口，由设置页传入（打开外观并滚到全局字体）；不传就不显示。 */
const StorageUsagePanel: React.FC<{ onManageFonts?: () => void }> = ({ onManageFonts }) => {
    const [overview, setOverview] = useState<StorageOverview | null>(null);
    const [persisting, setPersisting] = useState(false);
    const [attempt, setAttempt] = useState<PersistAttempt>('none');

    const [expanded, setExpanded] = useState(false);
    const [breakdown, setBreakdown] = useState<StorageBreakdown | null>(cachedBreakdown);
    const [computing, setComputing] = useState(false);
    const [progress, setProgress] = useState<BreakdownProgress | null>(null);
    const [breakdownError, setBreakdownError] = useState(false);

    const [optimizing, setOptimizing] = useState(false);
    const [optimizeProgress, setOptimizeProgress] = useState<OptimizeProgress | null>(null);
    const [optimizeResult, setOptimizeResult] = useState<OptimizeResult | null>(null);
    const [optimizeError, setOptimizeError] = useState<string | null>(null);
    const [voiceScan, setVoiceScan] = useState<VoiceScan | null>(null);
    const [voiceBusy, setVoiceBusy] = useState(false);
    const [voiceStatus, setVoiceStatus] = useState('');

    const aliveRef = useRef(true);
    useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
    }, []);

    const refreshOverview = useCallback(async () => {
        const next = await readStorageOverview();
        if (aliveRef.current) setOverview(next);
    }, []);

    useEffect(() => { void refreshOverview(); }, [refreshOverview]);

    const runBreakdown = useCallback(async () => {
        setComputing(true);
        setBreakdownError(false);
        setProgress(null);
        try {
            const result = await computeStorageBreakdown(p => {
                if (aliveRef.current) setProgress(p);
            });
            cachedBreakdown = result;
            if (aliveRef.current) setBreakdown(result);
        } catch {
            if (aliveRef.current) setBreakdownError(true);
        } finally {
            if (aliveRef.current) { setComputing(false); setProgress(null); }
        }
    }, []);

    const handleToggle = useCallback(() => {
        const next = !expanded;
        setExpanded(next);
        if (next) trackEvent('查看存储占用明细');
        if (next && !cachedBreakdown && !computing) void runBreakdown();
    }, [expanded, computing, runBreakdown]);

    const handleOptimize = useCallback(async () => {
        if (optimizing) return;
        setOptimizing(true);
        setOptimizeResult(null);
        setOptimizeError(null);
        setOptimizeProgress(null);
        try {
            const result = await optimizeResourceStorage(p => {
                if (aliveRef.current) setOptimizeProgress(p);
            });
            // 排在面板存活判断之前：引用已经在库里合并了，内存里的旧令牌就得靠刷新换掉，
            // 这件事跟面板还在不在没关系。
            if (result.mergedDuplicates > 0) scheduleMergeReload();
            trackEvent('一键优化资源存储', { 孤儿清理: orphanGcOutcomeLabel(result) });
            if (!aliveRef.current) return;
            setOptimizeResult(result);
            // 用量和细分都变了：总量刷新，细分缓存作废（下次展开重算）
            cachedBreakdown = null;
            setBreakdown(null);
            await refreshOverview();
        } catch (error) {
            if (aliveRef.current) setOptimizeError(error instanceof Error ? error.message : String(error));
        } finally {
            if (aliveRef.current) { setOptimizing(false); setOptimizeProgress(null); }
        }
    }, [optimizing, refreshOverview]);

    const handleVoices = async (plan?: VoiceScan) => {
        if (voiceBusy || optimizing) return;
        const action = plan ? '合并' : '扫描';
        setVoiceBusy(true);
        setVoiceScan(null);
        setVoiceStatus(`正在${action === '合并' ? '合併' : '掃描'}…`);
        const progress = (done: number, total: number) => {
            if (aliveRef.current && done % 10 === 0) setVoiceStatus(`正在${action === '合并' ? '合併' : '掃描'}（${done + 1}/${total}）…`);
        };
        try {
            if (plan) {
                const { count, bytes } = await mergeDuplicateChatVoices(plan, progress);
                trackEvent('整理重复语音', { 操作: '合并', 结果: '完成' });
                cachedBreakdown = null;
                if (!aliveRef.current) return;
                setBreakdown(null);
                setVoiceStatus(count ? `已合併 ${count} 份重複錄音，省下約 ${formatBytes(bytes)}。` : '錄音已變更，不必合併。');
                await refreshOverview();
            } else {
                const result = await scanDuplicateChatVoices(progress);
                trackEvent('整理重复语音', { 操作: '扫描', 结果: '完成' });
                if (!aliveRef.current) return;
                setVoiceScan(result.duplicates.length ? result : null);
                setVoiceStatus(result.duplicates.length ? `找到 ${result.duplicates.length} 份重複錄音，預估可省下 ${formatBytes(result.bytes)}。` : '目前使用者沒有可合併的重複私聊錄音。');
            }
        } catch {
            trackEvent('整理重复语音', { 操作: action, 结果: '失败' });
            if (aliveRef.current) setVoiceStatus(`${action === '合并' ? '合併' : '掃描'}未完成，可以重新掃描。`);
        } finally {
            if (aliveRef.current) setVoiceBusy(false);
        }
    };

    const handlePersist = useCallback(async () => {
        setPersisting(true);
        try {
            const granted = await requestPersistentStorage();
            // 成败都记一笔：要是这个按钮的通过率常年是 0，那它就是个摆设，得换做法。
            trackEvent('申请持久化存储许可', { 结果: granted ? '通过' : '没通过' });
            if (!aliveRef.current) return;
            setAttempt(granted ? 'granted' : 'denied');
            await refreshOverview();
        } finally {
            if (aliveRef.current) setPersisting(false);
        }
    }, [refreshOverview]);

    const usage = overview?.usageBytes ?? null;
    const quota = overview?.quotaBytes ?? null;
    const percent = usage != null && quota != null && quota > 0
        ? Math.min(100, (usage / quota) * 100)
        : null;
    const barColor = percent == null ? 'bg-slate-300'
        : percent >= 90 ? 'bg-gradient-to-r from-rose-400 to-red-500'
        : percent >= 70 ? 'bg-gradient-to-r from-amber-400 to-orange-500'
        : 'bg-primary';

    // estimate() 的总量还包含 Cache Storage（离线缓存的 JS / 图片）这类我们碰不到的东西，
    // 所以分类合计天然会少一截。差得多的时候单独列一行，省得用户以为数字对不上。
    const otherUsage = usage != null && breakdown != null ? usage - breakdown.totalBytes : null;
    const showOtherUsage = otherUsage != null && otherUsage > 0 && (
        otherUsage >= OTHER_USAGE_MIN_BYTES || (usage != null && usage > 0 && otherUsage / usage >= OTHER_USAGE_MIN_RATIO)
    );

    const persisted = overview?.persisted ?? null;

    return (
        <div data-testid="storage-usage-panel" className="mb-5 pb-4 border-b border-slate-100">
            {/* ── 总量 ── */}
            <div className="flex items-baseline justify-between gap-2 mb-1.5">
                <span className="text-xs font-bold text-slate-600">本機資料</span>
                <span className="text-sm font-bold text-slate-700 tabular-nums">
                    {overview == null ? '讀取中…' : formatBytes(usage)}
                </span>
            </div>

            {percent != null && (
                <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden mb-1.5">
                    <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${Math.max(1, percent)}%` }} />
                </div>
            )}

            <p className="text-[10px] text-slate-400 mb-3">
                {overview == null
                    ? '正在讀取瀏覽器的用量資料…'
                    : !overview.supported
                        ? '這個瀏覽器不提供儲存空間用量'
                        : quota != null
                            ? `上限 ${formatBytes(quota)}${percent != null ? ` · 已占 ${percent.toFixed(1)}%` : ''} · 由瀏覽器估算`
                            : '瀏覽器未提供上限 · 由瀏覽器估算'}
            </p>

            {/* ── 持久化许可；iOS 包里网页内核永远拿不到这个许可，换成自动备份的状态（docs/auto-backup.md） ── */}
            {isAutoBackupSupported() ? <AutoBackupStatusRow /> : (
                <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 mb-3">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                persisted === true ? 'bg-emerald-500' : persisted === false ? 'bg-amber-500' : 'bg-slate-300'
                            }`} />
                            <span className="text-[11px] font-bold text-slate-600">資料保留許可權</span>
                            <span className={`text-[11px] font-bold ${
                                persisted === true ? 'text-emerald-600' : persisted === false ? 'text-amber-600' : 'text-slate-400'
                            }`}>
                                {persisted === true ? '已取得' : persisted === false ? '未取得' : '無法查詢'}
                            </span>
                        </div>
                        {persisted !== true && overview != null && (
                            <button
                                type="button"
                                onClick={handlePersist}
                                disabled={persisting}
                                className="shrink-0 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 active:scale-95 transition-all disabled:opacity-50"
                            >
                                {persisting ? '申請中…' : '再試一次'}
                            </button>
                        )}
                    </div>
                    <p className="mt-1.5 text-[10px] text-slate-400 leading-relaxed">
                        {persisted === true
                            ? '系統自動清理儲存空間時會保留這些資料。'
                            : attempt === 'denied'
                                ? (IS_IOS_PACKAGE ? '系統未核准，可以稍後再試。' : '瀏覽器未核准。可先將糯米機加入主畫面，或允許通知，再試一次。')
                                : (IS_IOS_PACKAGE ? '儲存空間不足時，系統可能清除這些資料。' : '儲存空間不足時，系統可能清除這些資料。可先將糯米機加入主畫面，或允許通知，再申請。')}
                    </p>
                </div>
            )}

            {/* ── 优化资源存储（一次性迁移，幂等可重跑） ── */}
            <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 mb-3">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-600">最佳化儲存空間</span>
                    <button
                        type="button"
                        onClick={handleOptimize}
                        disabled={optimizing || voiceBusy}
                        className="shrink-0 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 active:scale-95 transition-all disabled:opacity-50"
                    >
                        {optimizing ? '最佳化中…' : '開始最佳化'}
                    </button>
                </div>
                <p className={`mt-1.5 text-[10px] leading-relaxed ${optimizeError ? 'text-rose-500' : 'text-slate-400'}`}>
                    {optimizing
                        ? (optimizeProgress
                            ? `正在處理：${optimizeStepLabels.get(optimizeProgress.label) ?? optimizeProgress.label}${optimizeProgress.total > 0 ? `（${optimizeProgress.done}/${optimizeProgress.total}）` : ''}…`
                            : '正在掃描…')
                        : optimizeError
                            ? optimizeError
                            : optimizeResult
                                ? describeOptimizeResult(optimizeResult)
                                : '轉換舊圖片與記憶資料的格式、合併重複圖片、清除未使用的圖片，不影響畫質或聊天記錄。只會在關閉其他分頁與視窗後清除圖片；存入未滿三天的圖片會保留。若剛完成合併，須再點一次才會清除多出的圖片。匯入舊備份後也可以再執行。'}
                </p>
                <div className="mt-3 border-t border-slate-200/70 pt-2">
                    <button type="button" disabled={optimizing || voiceBusy || mergeReloadScheduled} onClick={() => void handleVoices()}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 disabled:opacity-50">掃描重複語音</button>
                    <p role="status" className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                        {voiceStatus || '先檢查目前使用者的舊私聊錄音，預估能省下多少空間。合併後仍可從原本的訊息重聽。'}
                    </p>
                    {voiceScan && <button type="button" disabled={optimizing || voiceBusy || mergeReloadScheduled}
                        onClick={() => void handleVoices(voiceScan)}
                        className="mt-2 rounded-lg bg-primary px-3 py-1.5 text-[11px] font-semibold text-white">確認合併重複語音</button>}
                </div>
                {/* 这个按钮不加二次确认：被清理的图片按定义没有任何地方引用，用户在界面上看不到，
                    弹窗里给不出能让人判断的信息；防误删靠的是清理那一轮的安全阀
                    （见 utils/blobGc.ts），说明文字写明会清理、结果如实报告清了多少。 */}
                {/* 合并动的是库里的引用，内存里的 theme / customIcons 还捏着合并前的令牌。
                    不刷新的话：界面照常显示，但导出的备份里 metadata 写的仍是旧令牌，
                    同一张图又变成两份进包——看起来就像「优化根本没生效」。所以优化一跑完就
                    排好了自动刷新（见 scheduleMergeReload），不指望用户记得点；
                    这个按钮只是让人不想等的时候立刻走。 */}
                {!optimizing && optimizeResult && optimizeResult.mergedDuplicates > 0 && (
                    <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="mt-2 w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 active:scale-95 transition-all"
                    >
                        立即重新整理
                    </button>
                )}
            </div>

            {/* ── 细分（折叠） ── */}
            <button
                type="button"
                onClick={handleToggle}
                className="w-full flex items-center gap-1.5 text-[11px] font-bold text-slate-500 py-1 active:scale-[0.99] transition-all"
            >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className={`w-3 h-3 text-slate-300 transition-transform ${expanded ? 'rotate-180' : ''}`}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                </svg>
                <span>檢視儲存明細</span>
            </button>

            {expanded && (
                <div className="mt-2">
                    {computing ? (
                        <div className="flex items-center gap-2 px-1 py-3">
                            <span className="w-3 h-3 rounded-full border-2 border-slate-200 border-t-primary animate-spin shrink-0" />
                            <span className="text-[10px] text-slate-400">
                                {progress && progress.total > 0
                                    ? `計算中…（${progress.done}/${progress.total}）`
                                    : '計算中…'}
                            </span>
                        </div>
                    ) : breakdownError ? (
                        <div className="px-1 py-3">
                            <p className="text-[10px] text-rose-500 mb-2">無法讀取明細。資料庫可能正在其他分頁使用。</p>
                            <button type="button" onClick={() => void runBreakdown()} className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 active:scale-95 transition-all">
                                再試一次
                            </button>
                        </div>
                    ) : breakdown ? (
                        <>
                            <div className="space-y-1.5 mb-2">
                                {breakdown.categories.map(c => (
                                    <div key={c.key} className="flex items-baseline justify-between gap-2">
                                        <span className="text-[11px] text-slate-500 truncate">{c.label}</span>
                                        {/* 字体只能在外观里删（要处理引用它的设置），这里给个直达入口。 */}
                                        {c.key === 'fonts' && onManageFonts && (
                                            <button type="button" onClick={onManageFonts} className="mr-auto text-[10px] font-bold text-primary">管理</button>
                                        )}
                                        <span className="text-[11px] text-slate-600 font-medium tabular-nums shrink-0">
                                            {c.estimated ? '約 ' : ''}{formatBytes(c.bytes)}
                                        </span>
                                    </div>
                                ))}
                                {showOtherUsage && (
                                    <div className="flex items-baseline justify-between gap-2">
                                        <span className="text-[11px] text-slate-400 truncate">網頁快取等</span>
                                        <span className="text-[11px] text-slate-400 font-medium tabular-nums shrink-0">約 {formatBytes(otherUsage)}</span>
                                    </div>
                                )}
                                {breakdown.categories.length === 0 && !showOtherUsage && (
                                    <p className="text-[10px] text-slate-400">目前沒有已儲存的資料。</p>
                                )}
                            </div>

                            <div className="flex items-center justify-between gap-2">
                                <p className="text-[10px] text-slate-300 leading-relaxed">
                                    {[
                                        breakdown.categories.some(c => c.estimated) ? '標有「約」的項目為抽樣估算' : '',
                                        // 数据的原始大小比它实际占的地方大——浏览器落盘时会压一道。
                                        // 不折算的话细分加起来会超过上面的总量，看着像算错了。
                                        breakdown.calibrated ? '明細按實際用量換算，可能小於檔案原始大小' : '',
                                        showOtherUsage ? '「網頁快取等」是瀏覽器的離線快取，這裡不提供刪除' : '',
                                        breakdown.failedStores.length > 0 ? `有 ${breakdown.failedStores.length} 項資料尚未讀取` : '',
                                    ].filter(Boolean).join('；')}
                                </p>
                                <button type="button" onClick={() => void runBreakdown()} className="shrink-0 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 active:scale-95 transition-all">
                                    重新計算
                                </button>
                            </div>
                        </>
                    ) : null}
                </div>
            )}
        </div>
    );
};

export default StorageUsagePanel;
