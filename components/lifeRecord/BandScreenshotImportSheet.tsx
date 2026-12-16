import React, { useRef, useState } from 'react';
import type { APIConfig } from '../../types';
import { parseBandScreenshotWithAi, type ParsedBandSummary } from '../../utils/lifeAiParser';
import { isRecordableLifeDate } from '../../utils/localDate';
import { useLocalDateKey } from '../../hooks/useLocalDateKey';
import { processImage } from '../../utils/file';
import { FourPointStar, LifeIcons, OrnateFanCard } from './OrnatePrimitives';

export interface BandScreenshotImportSheetProps {
    defaultDate: string;
    apiConfig: APIConfig;
    onClose: () => void;
    onConfirmImport: (summary: ParsedBandSummary) => Promise<void>;
    addToast: (msg: string, type: 'info' | 'success' | 'error') => void;
}

export const BandScreenshotImportSheet: React.FC<BandScreenshotImportSheetProps> = ({
    defaultDate,
    apiConfig,
    onClose,
    onConfirmImport,
    addToast,
}) => {
    const today = useLocalDateKey();
    const saving = useRef(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);
    const [draft, setDraft] = useState<ParsedBandSummary | null>(null);

    const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setBusy(true);
        try {
            const base64 = await processImage(file);
            const parsed = await parseBandScreenshotWithAi({
                imageUrl: base64,
                today: defaultDate,
                apiConfig,
            });
            setDraft(parsed);
        } catch (err: any) {
            addToast(err?.message || '手環截圖辨識失敗，請檢查圖片辨識/多模態 API 設定', 'error');
        } finally {
            setBusy(false);
        }
    };

    const handleSave = async () => {
        if (!draft || saving.current || !isRecordableLifeDate(draft.date)) return;
        if (!draft.steps && !draft.activeKcal && !draft.exerciseMinutes && !draft.sleepDurationMin && !(draft.sleepAt && draft.wakeAt)) {
            addToast('請至少填寫或識別出步數、消耗、運動時長或睡眠中的一項', 'error');
            return;
        }
        saving.current = true;
        setBusy(true);
        try {
            await onConfirmImport(draft);
            onClose();
        } catch (error) {
            addToast(error instanceof Error ? error.message : '儲存失敗，請再試一次', 'error');
        } finally {
            saving.current = false;
            setBusy(false);
        }
    };

    return (
        <div
            role="dialog"
            aria-label="手環與健康截圖匯入"
            className="absolute inset-0 z-[110] flex items-center justify-center p-4 animate-fade-in"
            style={{ background: 'var(--lf-overlay)', backdropFilter: 'blur(3px)' }}
            onClick={onClose}
        >
            <div
                onClick={e => e.stopPropagation()}
                className="lf-ticket-plaque w-full max-w-[360px] rounded-2xl space-y-3"
            >
                <div className="flex items-center justify-between pb-2 border-b" style={{ borderColor: 'var(--lf-rule)' }}>
                    <h3 className="text-[14px] font-bold flex items-center gap-1.5" style={{ color: 'var(--lf-crimson)' }}>
                        {LifeIcons.watch('currentColor')}
                        <span>手環 / 健康圓環識圖</span>
                    </h3>
                    <button type="button" onClick={onClose} className="text-xs px-2 py-0.5" style={{ color: 'var(--lf-muted)' }}>
                        關閉 ✕
                    </button>
                </div>

                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--lf-muted)' }}>
                    上傳小米運動健康、華為運動健康、Apple 健身圓環、Keep 或睡眠頁截圖，自動提取當日步數、消耗與睡眠時長，原截圖不佔資料庫空間。
                </p>

                <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleFile} />
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => fileRef.current?.click()}
                    className="w-full py-2.5 rounded-xl text-xs font-bold lf-btn-primary disabled:opacity-60"
                >
                    {busy ? '正在識別手環截圖…' : (draft ? '重新選擇截圖' : '✦ 選擇手環 / 健康 App 截圖')}
                </button>

                {!draft && !busy && (
                    <button
                        type="button"
                        onClick={() => setDraft({ date: defaultDate, sourceApp: '手动录入' })}
                        className="w-full py-1 text-[11px] underline underline-offset-2"
                        style={{ color: 'var(--lf-muted)' }}
                    >
                        沒有截圖？直接手動填步數與消耗
                    </button>
                )}

                {draft && (
                    <OrnateFanCard alt className="space-y-2.5">
                        <div className="text-[11px] font-bold flex items-center gap-1" style={{ color: 'var(--lf-crimson)' }}>
                            <FourPointStar size={7} color="currentColor" />
                            <span>核對或微調後記入手札</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-xs">
                            <label className="col-span-2 flex items-center justify-between px-2.5 py-1.5 rounded-xl" style={{ background: 'var(--lf-card)', border: '1px solid var(--lf-rule)' }}>
                                <span style={{ color: 'var(--lf-muted)' }}>歸屬日期</span>
                                <input
                                    type="date" max={today}
                                    value={draft.date}
                                    onChange={e => setDraft({ ...draft, date: e.target.value })}
                                    className="bg-transparent font-bold outline-none tabular-nums"
                                    style={{ color: 'var(--lf-ink)' }}
                                />
                            </label>
                            <label className="flex flex-col px-2.5 py-1.5 rounded-xl" style={{ background: 'var(--lf-card)', border: '1px solid var(--lf-rule)' }}>
                                <span className="text-[10px]" style={{ color: 'var(--lf-muted)' }}>步數</span>
                                <input
                                    inputMode="numeric"
                                    value={draft.steps ?? ''}
                                    onChange={e => setDraft({ ...draft, steps: parseInt(e.target.value, 10) || undefined })}
                                    placeholder="如 6840"
                                    className="bg-transparent font-bold text-sm outline-none tabular-nums mt-0.5"
                                    style={{ color: 'var(--lf-ink)' }}
                                />
                            </label>
                            <label className="flex flex-col px-2.5 py-1.5 rounded-xl" style={{ background: 'var(--lf-card)', border: '1px solid var(--lf-rule)' }}>
                                <span className="text-[10px]" style={{ color: 'var(--lf-muted)' }}>活動消耗 (kcal)</span>
                                <input
                                    inputMode="numeric"
                                    value={draft.activeKcal ?? ''}
                                    onChange={e => setDraft({ ...draft, activeKcal: parseInt(e.target.value, 10) || undefined })}
                                    placeholder="如 320"
                                    className="bg-transparent font-bold text-sm outline-none tabular-nums mt-0.5"
                                    style={{ color: 'var(--lf-ink)' }}
                                />
                            </label>
                            <label className="flex flex-col px-2.5 py-1.5 rounded-xl" style={{ background: 'var(--lf-card)', border: '1px solid var(--lf-rule)' }}>
                                <span className="text-[10px]" style={{ color: 'var(--lf-muted)' }}>鍛鍊時長 (分鐘)</span>
                                <input
                                    inputMode="numeric"
                                    value={draft.exerciseMinutes ?? ''}
                                    onChange={e => setDraft({ ...draft, exerciseMinutes: parseInt(e.target.value, 10) || undefined })}
                                    placeholder="可選"
                                    className="bg-transparent font-bold text-sm outline-none tabular-nums mt-0.5"
                                    style={{ color: 'var(--lf-ink)' }}
                                />
                            </label>
                            <label className="flex flex-col px-2.5 py-1.5 rounded-xl" style={{ background: 'var(--lf-card)', border: '1px solid var(--lf-rule)' }}>
                                <span className="text-[10px]" style={{ color: 'var(--lf-muted)' }}>睡眠總分鐘</span>
                                <input
                                    inputMode="numeric"
                                    value={draft.sleepDurationMin ?? ''}
                                    onChange={e => setDraft({ ...draft, sleepDurationMin: parseInt(e.target.value, 10) || undefined })}
                                    placeholder="如 460"
                                    className="bg-transparent font-bold text-sm outline-none tabular-nums mt-0.5"
                                    style={{ color: 'var(--lf-ink)' }}
                                />
                            </label>
                        </div>
                        <button
                            type="button"
                            disabled={busy || !isRecordableLifeDate(draft.date, today)}
                            onClick={() => void handleSave()}
                            className="w-full py-2 rounded-xl text-xs font-bold lf-btn-primary"
                        >
                            {!isRecordableLifeDate(draft.date, today) ? '請選擇今天或更早的日期' : '確認記入生活手札'}
                        </button>
                    </OrnateFanCard>
                )}
            </div>
        </div>
    );
};

export default BandScreenshotImportSheet;
