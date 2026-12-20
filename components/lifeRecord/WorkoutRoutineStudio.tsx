import React, { useRef, useState } from 'react';
import type { APIConfig, WorkoutMove, WorkoutRoutine } from '../../types';
import {
    MAX_MOVE_THUMBS,
    extractWorkoutRoutineFromText,
    extractWorkoutRoutineFromVideo,
    formatSecondsClock,
    getMoveThumbs,
} from '../../utils/videoRoutineExtractor';
import { processImage } from '../../utils/file';
import { deleteBlobRefIfUnreferenced, migrateDataUrlToRef } from '../../utils/blobRef';
import TokenImg from '../os/TokenImg';
import {
    FourPointStar,
    LifeIcons,
    OrnateFanCard,
    OrnateSectionTitle,
    OrnateTicketPlaque,
} from './OrnatePrimitives';

export interface WorkoutRoutineStudioProps {
    routines: WorkoutRoutine[];
    apiConfig: APIConfig;
    onSaveRoutine: (routine: WorkoutRoutine) => Promise<void>;
    onDeleteRoutine: (routine: WorkoutRoutine) => Promise<void>;
    onStartRoutine: (routine: WorkoutRoutine) => void;
    addToast: (msg: string, type: 'info' | 'success' | 'error') => void;
}

interface DraftMove {
    id: string;
    name: string;
    sec: string;
    cue: string;
    isRest: boolean;
    thumbRefs: string[];
}

const createDefaultDraftMoves = (): DraftMove[] => [
    { id: `dm-${Date.now()}-1`, name: '開肩沉肘熱身', sec: '45', cue: '沉肩夾背，配合均勻呼吸', isRest: false, thumbRefs: [] },
    { id: `dm-${Date.now()}-2`, name: '組間調整呼吸', sec: '15', cue: '放鬆斜方肌', isRest: true, thumbRefs: [] },
];

export const WorkoutRoutineStudio: React.FC<WorkoutRoutineStudioProps> = ({
    routines,
    apiConfig,
    onSaveRoutine,
    onDeleteRoutine,
    onStartRoutine,
    addToast,
}) => {
    const [showComposer, setShowComposer] = useState(false);
    const [editingRoutine, setEditingRoutine] = useState<WorkoutRoutine | null>(null);
    const [draftTitle, setDraftTitle] = useState('');
    const [draftMoves, setDraftMoves] = useState<DraftMove[]>(createDefaultDraftMoves);

    const [showAiHelper, setShowAiHelper] = useState(false);
    const [aiHelperMode, setAiHelperMode] = useState<'text' | 'video'>('text');
    const [rawText, setRawText] = useState('');
    const [saveVideoThumbs, setSaveVideoThumbs] = useState(true);
    const [busyStage, setBusyStage] = useState<string | null>(null);

    const [expandedId, setExpandedId] = useState<string | null>(null);

    // 编排草稿内为指定动作添加 1~4 张配图（支持一次多选）
    const movePhotoInputRef = useRef<HTMLInputElement>(null);
    const pendingDraftMoveIdxRef = useRef<number | null>(null);

    // 已保存动作单内直接为某个动作追加配图
    const quickAttachInputRef = useRef<HTMLInputElement>(null);
    const pendingQuickAttachRef = useRef<{ routineId: string; moveId: string } | null>(null);

    const videoInputRef = useRef<HTMLInputElement>(null);

    const openNewComposer = () => {
        setEditingRoutine(null);
        setDraftTitle('');
        setDraftMoves(createDefaultDraftMoves());
        setShowAiHelper(false);
        setShowComposer(true);
    };

    const openEditComposer = (routine: WorkoutRoutine) => {
        setEditingRoutine(routine);
        setDraftTitle(routine.title);
        setDraftMoves(
            routine.moves.map(m => ({
                id: m.id,
                name: m.name,
                sec: String(m.durationSec || 40),
                cue: m.cue || '',
                isRest: Boolean(m.isRest),
                thumbRefs: getMoveThumbs(m),
            })),
        );
        setShowAiHelper(false);
        setShowComposer(true);
    };

    const handlePickDraftMovePhotos = (idx: number) => {
        pendingDraftMoveIdxRef.current = idx;
        movePhotoInputRef.current?.click();
    };

    const onDraftMovePhotoFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        const idx = pendingDraftMoveIdxRef.current;
        pendingDraftMoveIdxRef.current = null;
        if (files.length === 0 || idx === null) return;

        const curCount = draftMoves[idx]?.thumbRefs.length || 0;
        const remain = MAX_MOVE_THUMBS - curCount;
        if (remain <= 0) {
            addToast(`每組動作最多配 ${MAX_MOVE_THUMBS} 張圖喔`, 'info');
            return;
        }

        try {
            const addedRefs: string[] = [];
            for (const file of files.slice(0, remain)) {
                const base64 = await processImage(file);
                const ref = await migrateDataUrlToRef(base64);
                addedRefs.push(ref);
            }
            setDraftMoves(list =>
                list.map((m, i) =>
                    i === idx ? { ...m, thumbRefs: [...m.thumbRefs, ...addedRefs].slice(0, MAX_MOVE_THUMBS) } : m,
                ),
            );
            addToast(`已新增 ${addedRefs.length} 張動作參考圖`, 'success');
        } catch (err: any) {
            addToast(err?.message || '動作配圖處理失敗', 'error');
        }
    };

    const removeDraftMoveThumb = (moveIdx: number, thumbIdx: number) => {
        setDraftMoves(list =>
            list.map((m, i) =>
                i === moveIdx ? { ...m, thumbRefs: m.thumbRefs.filter((_, ti) => ti !== thumbIdx) } : m,
            ),
        );
    };

    const handleQuickAttachMovePhotos = (routineId: string, moveId: string) => {
        pendingQuickAttachRef.current = { routineId, moveId };
        quickAttachInputRef.current?.click();
    };

    const onQuickAttachFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        const target = pendingQuickAttachRef.current;
        pendingQuickAttachRef.current = null;
        if (files.length === 0 || !target) return;
        const routine = routines.find(r => r.id === target.routineId);
        const move = routine?.moves.find(m => m.id === target.moveId);
        if (!routine || !move) return;

        const existing = getMoveThumbs(move);
        const remain = MAX_MOVE_THUMBS - existing.length;
        if (remain <= 0) {
            addToast(`每組動作最多配 ${MAX_MOVE_THUMBS} 張圖喔`, 'info');
            return;
        }

        try {
            const added: string[] = [];
            for (const file of files.slice(0, remain)) {
                const base64 = await processImage(file);
                const ref = await migrateDataUrlToRef(base64);
                added.push(ref);
            }
            const nextThumbs = [...existing, ...added].slice(0, MAX_MOVE_THUMBS);
            const updated: WorkoutRoutine = {
                ...routine,
                updatedAt: Date.now(),
                moves: routine.moves.map(m =>
                    m.id === target.moveId
                        ? { ...m, thumbRef: nextThumbs[0], thumbRefs: nextThumbs }
                        : m,
                ),
            };
            await onSaveRoutine(updated);
            addToast(`已為「${move.name}」新增配圖（${nextThumbs.length}/${MAX_MOVE_THUMBS}）`, 'success');
        } catch (err: any) {
            addToast(err?.message || '配圖儲存失敗', 'error');
        }
    };

    const handleQuickRemoveSavedThumb = async (routine: WorkoutRoutine, moveId: string, thumbIdx: number) => {
        const move = routine.moves.find(m => m.id === moveId);
        if (!move) return;
        const prevThumbs = getMoveThumbs(move);
        const removedRef = prevThumbs[thumbIdx];
        const nextThumbs = prevThumbs.filter((_, i) => i !== thumbIdx);
        const updated: WorkoutRoutine = {
            ...routine,
            updatedAt: Date.now(),
            moves: routine.moves.map(m =>
                m.id === moveId
                    ? {
                        ...m,
                        thumbRef: nextThumbs[0],
                        thumbRefs: nextThumbs.length > 0 ? nextThumbs : undefined,
                    }
                    : m,
            ),
        };
        await onSaveRoutine(updated);
        if (removedRef) {
            await deleteBlobRefIfUnreferenced(removedRef).catch(() => {});
        }
    };

    const moveRowStep = (idx: number, dir: -1 | 1) => {
        setDraftMoves(list => {
            const nextIdx = idx + dir;
            if (nextIdx < 0 || nextIdx >= list.length) return list;
            const copy = [...list];
            const [picked] = copy.splice(idx, 1);
            copy.splice(nextIdx, 0, picked);
            return copy;
        });
    };

    const handleSaveDraft = async () => {
        const valid: WorkoutMove[] = draftMoves
            .map((m, i) => {
                const refs = m.thumbRefs.filter(Boolean).slice(0, MAX_MOVE_THUMBS);
                return {
                    id: m.id || `m-${Date.now()}-${i}`,
                    name: m.name.trim(),
                    durationSec: Math.min(1800, Math.max(5, parseInt(m.sec, 10) || 40)),
                    isRest: m.isRest || /^(休息|组间休息)/i.test(m.name.trim()),
                    cue: m.cue.trim() || undefined,
                    ...(refs[0] ? { thumbRef: refs[0] } : {}),
                    ...(refs.length > 0 ? { thumbRefs: refs } : {}),
                };
            })
            .filter(m => m.name);

        if (!draftTitle.trim() || valid.length === 0) {
            addToast('請填寫動作單標題，並至少保留一組動作', 'error');
            return;
        }

        const now = Date.now();
        const prevRefs = new Set((editingRoutine?.moves || []).flatMap(m => getMoveThumbs(m)));
        const nextRefs = new Set(valid.flatMap(m => getMoveThumbs(m)));

        const saved: WorkoutRoutine = {
            id: editingRoutine?.id || `routine-${now}`,
            title: draftTitle.trim(),
            totalDurationSec: valid.reduce((s, x) => s + x.durationSec, 0),
            sourceNote: editingRoutine?.sourceNote || '图文动作编排',
            moves: valid,
            createdAt: editingRoutine?.createdAt || now,
            updatedAt: now,
            lastCompletedAt: editingRoutine?.lastCompletedAt,
        };

        await onSaveRoutine(saved);
        for (const oldRef of prevRefs) {
            if (!nextRefs.has(oldRef)) {
                await deleteBlobRefIfUnreferenced(oldRef).catch(() => {});
            }
        }
        setShowComposer(false);
        setEditingRoutine(null);
        setExpandedId(saved.id);
        addToast(editingRoutine ? `已更新「${saved.title}」` : `已儲存動作單「${saved.title}」`, 'success');
    };

    const handleAiTextToDraft = async () => {
        if (!rawText.trim()) {
            addToast('請先貼上動作清單或訓練筆記', 'error');
            return;
        }
        setBusyStage('正在將文字整理進編排草稿…');
        try {
            const parsed = await extractWorkoutRoutineFromText({
                rawText,
                titleHint: draftTitle.trim() || undefined,
                apiConfig,
            });
            if (!draftTitle.trim()) setDraftTitle(parsed.title);
            setDraftMoves(
                parsed.moves.map(m => ({
                    id: m.id,
                    name: m.name,
                    sec: String(m.durationSec),
                    cue: m.cue || '',
                    isRest: Boolean(m.isRest),
                    thumbRefs: [],
                })),
            );
            setRawText('');
            setShowAiHelper(false);
            addToast(`已生成 ${parsed.moves.length} 組動作草稿，可為任意動作配 0～4 張圖後儲存`, 'success');
        } catch (err: any) {
            addToast(err?.message || 'AI 整理未成功，可直接手動填寫', 'error');
        } finally {
            setBusyStage(null);
        }
    };

    const handleAiVideoToDraft = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setBusyStage('正在抽幀整理跟練草稿…');
        try {
            const parsed = await extractWorkoutRoutineFromVideo({
                file,
                titleHint: draftTitle.trim() || undefined,
                saveThumbnails: saveVideoThumbs,
                apiConfig,
                onStage: s => setBusyStage(s),
            });
            if (!draftTitle.trim()) setDraftTitle(parsed.title);
            setDraftMoves(
                parsed.moves.map(m => ({
                    id: m.id,
                    name: m.name,
                    sec: String(m.durationSec),
                    cue: m.cue || '',
                    isRest: Boolean(m.isRest),
                    thumbRefs: getMoveThumbs(m),
                })),
            );
            setShowAiHelper(false);
            addToast(`已填入 ${parsed.moves.length} 組動作草稿，可繼續補充配圖後儲存`, 'success');
        } catch (err: any) {
            addToast(err?.message || '影片拆解未成功，建議直接圖文編排或貼上簡介文字', 'error');
        } finally {
            setBusyStage(null);
        }
    };

    return (
        <OrnateTicketPlaque withTape className="space-y-3">
            <OrnateSectionTitle
                title="圖文跟練動作本"
                subtitle="每組動作可附 0～4 張步驟圖（如起始位、發力位、還原位），開練時同步展示方便記憶。"
                rightSlot={
                    <button
                        type="button"
                        onClick={() => (showComposer ? setShowComposer(false) : openNewComposer())}
                        className="px-3.5 py-1.5 text-xs font-bold lf-btn-primary"
                    >
                        {showComposer ? '收起編排' : '+ 新建動作單'}
                    </button>
                }
            />

            {/* 支持一次多选图片（最多补满 4 张） */}
            <input ref={movePhotoInputRef} type="file" accept="image/*" multiple className="hidden" onChange={onDraftMovePhotoFiles} />
            <input ref={quickAttachInputRef} type="file" accept="image/*" multiple className="hidden" onChange={onQuickAttachFiles} />
            <input ref={videoInputRef} type="file" accept="video/*" className="hidden" onChange={handleAiVideoToDraft} />

            {/* ─── 图文动作编排工作台 ─── */}
            {showComposer && (
                <OrnateFanCard alt className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold" style={{ color: 'var(--lf-crimson)' }}>
                            ✦ {editingRoutine ? `編輯動作單：${editingRoutine.title}` : '新建圖文跟練動作單'}
                        </span>
                        <button
                            type="button"
                            onClick={() => setShowAiHelper(v => !v)}
                            className="px-2.5 py-1 text-[10.5px] font-bold lf-btn-brass bg-white"
                        >
                            {showAiHelper ? '收起 AI 輔助 ▴' : '✦ AI 從文字/影片填草稿 ▾'}
                        </button>
                    </div>

                    {showAiHelper && (
                        <div className="rounded-2xl p-3 space-y-2 bg-white" style={{ border: '1px dashed var(--lf-rule-strong)' }}>
                            <div className="flex gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => setAiHelperMode('text')}
                                    className={`flex-1 py-1 text-[11px] font-bold ${aiHelperMode === 'text' ? 'lf-btn-primary' : 'lf-btn-brass'}`}
                                >
                                    貼上動作文字生成草稿
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setAiHelperMode('video')}
                                    className={`flex-1 py-1 text-[11px] font-bold ${aiHelperMode === 'video' ? 'lf-btn-primary' : 'lf-btn-brass'}`}
                                >
                                    本地影片抽幀草稿
                                </button>
                            </div>
                            {aiHelperMode === 'text' ? (
                                <div className="space-y-1.5">
                                    <textarea
                                        value={rawText}
                                        onChange={e => setRawText(e.target.value)}
                                        placeholder="貼上訓練清單（如：天鵝臂45秒、擴胸40秒、休息15秒…），自動拆入下方清單後再自由配圖"
                                        className="w-full h-16 p-2.5 rounded-xl text-xs outline-none resize-none"
                                        style={{ background: 'var(--lf-card-alt)', color: 'var(--lf-ink)', border: '1px solid var(--lf-rule)' }}
                                    />
                                    <button
                                        type="button"
                                        disabled={!!busyStage}
                                        onClick={handleAiTextToDraft}
                                        className="w-full py-1.5 text-xs font-bold lf-btn-primary disabled:opacity-50"
                                    >
                                        {busyStage || '整理進下方動作列表'}
                                    </button>
                                </div>
                            ) : (
                                <div className="space-y-1.5">
                                    <label className="flex items-center gap-2 text-[11px] cursor-pointer" style={{ color: 'var(--lf-muted)' }}>
                                        <input
                                            type="checkbox"
                                            checked={saveVideoThumbs}
                                            onChange={e => setSaveVideoThumbs(e.target.checked)}
                                        />
                                        <span>自動擷取初始姿勢圖（原影片不落庫，生成後可繼續補滿 4 張步驟圖）</span>
                                    </label>
                                    <button
                                        type="button"
                                        disabled={!!busyStage}
                                        onClick={() => videoInputRef.current?.click()}
                                        className="w-full py-1.5 text-xs font-bold lf-btn-primary disabled:opacity-50"
                                    >
                                        {busyStage || '選擇本地短跟練影片提取草稿'}
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    <input
                        value={draftTitle}
                        onChange={e => setDraftTitle(e.target.value)}
                        placeholder="動作單名稱（如：睡前 8 分鐘體態拉伸 / 臀腿彈力帶）"
                        className="lf-ruled-input w-full font-bold"
                    />

                    {/* 逐动作卡片（每组动作支持 0~4 张步骤参考图） */}
                    <div className="space-y-2.5 max-h-80 overflow-y-auto pr-0.5">
                        {draftMoves.map((mv, idx) => (
                            <div
                                key={mv.id}
                                className="rounded-2xl p-3 space-y-2 bg-white"
                                style={{ border: '1px solid var(--lf-rule)' }}
                            >
                                <div className="flex items-center gap-1.5">
                                    <span className="text-[11px] font-bold tabular-nums shrink-0" style={{ color: 'var(--lf-crimson)' }}>
                                        {String(idx + 1).padStart(2, '0')}.
                                    </span>
                                    <input
                                        value={mv.name}
                                        onChange={e => setDraftMoves(list => list.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                                        placeholder={`動作 ${idx + 1} 名稱`}
                                        className="lf-ruled-input flex-1 min-w-0 font-bold !py-0.5"
                                    />
                                    <label className="flex items-baseline gap-0.5 text-[11px] shrink-0" style={{ color: 'var(--lf-muted)' }}>
                                        <input
                                            type="number"
                                            min={5}
                                            max={1800}
                                            value={mv.sec}
                                            onChange={e => setDraftMoves(list => list.map((x, i) => (i === idx ? { ...x, sec: e.target.value } : x)))}
                                            className="lf-ruled-input w-11 text-center font-bold tabular-nums !py-0.5"
                                        />
                                        <span>秒</span>
                                    </label>
                                </div>

                                <input
                                    value={mv.cue}
                                    onChange={e => setDraftMoves(list => list.map((x, i) => (i === idx ? { ...x, cue: e.target.value } : x)))}
                                    placeholder="發力要領或呼吸提示（可選）"
                                    className="w-full bg-transparent text-[11px] outline-none"
                                    style={{ color: 'var(--lf-muted)' }}
                                />

                                {/* 0~4 张分步动作参考图横排槽位 */}
                                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                    {mv.thumbRefs.map((ref, ti) => (
                                        <div key={`${ref}-${ti}`} className="relative group">
                                            <TokenImg
                                                value={ref}
                                                alt={`${mv.name || '動作'} 圖${ti + 1}`}
                                                className="w-16 h-14 rounded-xl object-cover"
                                                style={{ border: '1px solid var(--lf-rule-strong)' }}
                                            />
                                            <span
                                                className="absolute bottom-0.5 left-1 px-1 rounded text-[9px] font-bold bg-black/45 text-white tabular-nums"
                                            >
                                                {ti + 1}
                                            </span>
                                            <button
                                                type="button"
                                                aria-label={`移除圖 ${ti + 1}`}
                                                onClick={() => removeDraftMoveThumb(idx, ti)}
                                                className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-black/65 text-white text-[9px] flex items-center justify-center"
                                            >
                                                ✕
                                            </button>
                                        </div>
                                    ))}

                                    {mv.thumbRefs.length < MAX_MOVE_THUMBS && (
                                        <button
                                            type="button"
                                            onClick={() => handlePickDraftMovePhotos(idx)}
                                            className="h-14 px-2.5 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold"
                                            style={{
                                                background: 'var(--lf-card-alt)',
                                                border: '1px dashed var(--lf-rule-strong)',
                                                color: 'var(--lf-crimson)',
                                            }}
                                        >
                                            {LifeIcons.camera('currentColor')}
                                            <span>+ 配圖 ({mv.thumbRefs.length}/{MAX_MOVE_THUMBS})</span>
                                        </button>
                                    )}
                                </div>

                                <div className="flex items-center justify-between pt-1 text-[10.5px] border-t border-dashed" style={{ borderColor: 'var(--lf-rule-soft)' }}>
                                    <button
                                        type="button"
                                        onClick={() => setDraftMoves(list => list.map((x, i) => (i === idx ? { ...x, isRest: !x.isRest } : x)))}
                                        className={`px-2.5 py-0.5 text-[10px] ${mv.isRest ? 'lf-btn-primary' : 'lf-btn-brass'}`}
                                    >
                                        {mv.isRest ? '✓ 休息間隙' : '設為休息組'}
                                    </button>
                                    <div className="flex items-center gap-1.5" style={{ color: 'var(--lf-muted)' }}>
                                        <button type="button" disabled={idx === 0} onClick={() => moveRowStep(idx, -1)} className="px-1 disabled:opacity-30">↑</button>
                                        <button type="button" disabled={idx + 1 >= draftMoves.length} onClick={() => moveRowStep(idx, 1)} className="px-1 disabled:opacity-30">↓</button>
                                        <button
                                            type="button"
                                            onClick={() => setDraftMoves(list => (list.length > 1 ? list.filter((_, i) => i !== idx) : list))}
                                            className="px-1 hover:text-rose-500"
                                        >
                                            ✕
                                        </button>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 pt-1">
                        <button
                            type="button"
                            onClick={() => setDraftMoves(list => [...list, { id: `dm-${Date.now()}`, name: '', sec: '45', cue: '', isRest: false, thumbRefs: [] }])}
                            className="py-2 text-xs font-bold lf-btn-brass bg-white"
                        >
                            + 加動作
                        </button>
                        <button
                            type="button"
                            onClick={() => setDraftMoves(list => [...list, { id: `dm-${Date.now()}-r`, name: '组间休息', sec: '15', cue: '深呼吸放松', isRest: true, thumbRefs: [] }])}
                            className="py-2 text-xs font-bold lf-btn-brass bg-white"
                        >
                            + 插休息15s
                        </button>
                        <button
                            type="button"
                            onClick={handleSaveDraft}
                            className="py-2 text-xs font-bold lf-btn-primary"
                        >
                            ✦ 儲存動作單
                        </button>
                    </div>
                </OrnateFanCard>
            )}

            {/* ─── 已保存动作单列表 ─── */}
            {routines.length === 0 ? (
                <div className="py-5 px-3 text-center rounded-2xl" style={{ background: 'var(--lf-card-alt)', border: '1px dashed var(--lf-rule-strong)' }}>
                    <p className="text-xs" style={{ color: 'var(--lf-muted)' }}>
                        還沒有跟練動作單，點右上角「+ 新建動作單」，每組動作可配 0～4 張步驟圖。
                    </p>
                </div>
            ) : (
                <div className="space-y-2">
                    {routines.map(r => {
                        const isOpen = expandedId === r.id;
                        const totalThumbs = r.moves.reduce((sum, m) => sum + getMoveThumbs(m).length, 0);
                        return (
                            <OrnateFanCard key={r.id} alt={!isOpen} className="!p-3">
                                <div className="flex items-center justify-between gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setExpandedId(isOpen ? null : r.id)}
                                        className="min-w-0 flex-1 text-left"
                                    >
                                        <div className="text-[13.5px] font-bold truncate flex items-center gap-1.5" style={{ color: 'var(--lf-ink)' }}>
                                            <FourPointStar size={7} color="var(--lf-crimson)" />
                                            <span className="truncate">{r.title}</span>
                                        </div>
                                        <div className="text-[11px] mt-0.5 tabular-nums" style={{ color: 'var(--lf-muted)' }}>
                                            共 {r.moves.length} 組 · {formatSecondsClock(r.totalDurationSec)}
                                            {totalThumbs > 0 ? ` · ${totalThumbs} 張參考圖` : ''}
                                        </div>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => onStartRoutine(r)}
                                        className="shrink-0 px-3.5 py-1.5 text-xs font-bold lf-btn-primary"
                                    >
                                        原地開練 ›
                                    </button>
                                </div>

                                {isOpen && (
                                    <div className="mt-2.5 pt-2.5 space-y-2 border-t border-dashed" style={{ borderColor: 'var(--lf-rule)' }}>
                                        {r.moves.map((mv, idx) => {
                                            const thumbs = getMoveThumbs(mv);
                                            return (
                                                <div
                                                    key={mv.id}
                                                    className="rounded-xl p-2.5 space-y-1.5 bg-white"
                                                    style={{ border: '1px solid var(--lf-rule)' }}
                                                >
                                                    <div className="flex items-center justify-between gap-2 text-xs">
                                                        <span className="font-bold truncate" style={{ color: 'var(--lf-ink)' }}>
                                                            <span className="tabular-nums mr-1" style={{ color: 'var(--lf-crimson)' }}>
                                                                {String(idx + 1).padStart(2, '0')}.
                                                            </span>
                                                            {mv.name}
                                                        </span>
                                                        <span className="tabular-nums shrink-0 font-bold" style={{ color: 'var(--lf-crimson)' }}>
                                                            {mv.durationSec}s
                                                        </span>
                                                    </div>

                                                    {mv.cue && (
                                                        <p className="text-[11px] leading-snug" style={{ color: 'var(--lf-muted)' }}>
                                                            {mv.cue}
                                                        </p>
                                                    )}

                                                    {/* 已存动作的 0~4 张配图展示与快捷增删 */}
                                                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                                        {thumbs.map((ref, ti) => (
                                                            <div key={`${ref}-${ti}`} className="relative">
                                                                <TokenImg
                                                                    value={ref}
                                                                    alt={`${mv.name} 圖${ti + 1}`}
                                                                    className="w-16 h-12 rounded-lg object-cover"
                                                                    style={{ border: '1px solid var(--lf-rule-strong)' }}
                                                                />
                                                                <span className="absolute bottom-0.5 left-1 px-1 rounded text-[8.5px] font-bold bg-black/45 text-white tabular-nums">
                                                                    {ti + 1}
                                                                </span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => void handleQuickRemoveSavedThumb(r, mv.id, ti)}
                                                                    className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-black/60 text-white text-[9px] flex items-center justify-center"
                                                                >
                                                                    ✕
                                                                </button>
                                                            </div>
                                                        ))}
                                                        {thumbs.length < MAX_MOVE_THUMBS && (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleQuickAttachMovePhotos(r.id, mv.id)}
                                                                className="h-12 px-2.5 rounded-lg flex items-center gap-1 text-[10px] font-semibold"
                                                                style={{
                                                                    background: 'var(--lf-card-alt)',
                                                                    border: '1px dashed var(--lf-rule-strong)',
                                                                    color: 'var(--lf-crimson)',
                                                                }}
                                                            >
                                                                <span>+配圖 ({thumbs.length}/{MAX_MOVE_THUMBS})</span>
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}

                                        <div className="flex items-center justify-between pt-1">
                                            <button
                                                type="button"
                                                onClick={() => openEditComposer(r)}
                                                className="px-3 py-1 text-[11px] font-bold lf-btn-brass bg-white"
                                            >
                                                編輯編排與配圖
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => onDeleteRoutine(r)}
                                                className="text-[11px] px-2 py-1"
                                                style={{ color: 'var(--lf-faint)' }}
                                            >
                                                刪除動作單
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </OrnateFanCard>
                        );
                    })}
                </div>
            )}
        </OrnateTicketPlaque>
    );
};

export default WorkoutRoutineStudio;
