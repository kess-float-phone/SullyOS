import React, {useEffect, useId, useRef, useState} from 'react';
import type {CharacterProfile} from '../../types';
import {useOS} from '../../context/OSContext';
import type {LineChatDisplay} from '../../utils/lineChatDisplay';
import {getLocalDayRange} from '../../utils/localDate';
import SettingsDetailPage from './SettingsDetailPage';
import Checkbox from '../os/Checkbox';
import {
    canExcludeLineConversationMemory,
    canIncludeLineConversationMemory,
    deleteAllLineConversationMemories,
    deleteLineConversationMemories,
    deleteLineConversationMemory,
    excludeLineConversationMemories,
    groupLineConversationRuns,
    includeLineConversationMemories,
    listLineConversationMemories,
    type LineConversationMemoryRow,
} from '../../utils/lineConversationMemory';

const statusLabels: Record<string, string> = {
    stored: '已寫入記憶',
    existing: '已處理',
    pending: '等待寫入',
    running: '整理中',
    lock: '等待解除維護鎖定',
    provider: '整理失敗，等待重試',
    empty: '未產生記憶',
    excluded: '不匯入',
    suppressed: '不匯入',
    discarded: '不匯入',
    opted_out: '設定為不匯入',
    review: '待檢查',
    over_limit: '超出文字上限',
    expired: '收據已逾期',
    deleted: '已清除',
    legacy: '遇到舊鏡像，未匯入',
};
const button = 'rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-50';
const destructive = button + ' border-rose-200 text-rose-700';
type Pending = {charId: string; kind: 'one' | 'some' | 'all' | 'exclude' | 'include'; ids: string[]};
const displayLabels: Record<LineChatDisplay, string> = {
    fold: '折疊：連續的 LINE 訊息收成一行，點開再看', hide: '隱藏：私聊裡不顯示 LINE 訊息', full: '完整顯示',
};
const flip = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
};
const when = (at: number) => new Date(at).toLocaleString('zh-TW', {timeZone: 'Asia/Taipei'});
const headings: Record<Pending['kind'], (n: number) => string> = {
    one: () => '確定清除這一筆？',
    some: n => `確定清除所選的 ${n} 筆？`,
    all: n => `確定清除 ${n} 筆？`,
    exclude: n => n === 1 ? '確定把這筆排除在記憶外？' : `確定把所選的 ${n} 筆排除在記憶外？`,
    include: n => n === 1 ? '確定恢復這筆的記憶？' : `確定恢復所選 ${n} 筆的記憶？`,
};
const confirmLabels: Record<Pending['kind'], string> = {
    one: '確認清除這一筆', some: '確認清除所選', all: '確認清除全部', exclude: '確認排除', include: '確認恢復',
};
const notices: Record<Pending['kind'], [(n: number) => string, string]> = {
    one: [() => '已清除這筆 LINE 對話記憶。', '未能完成清除。清單已重新讀取，請確認剩下哪些項目再試。'],
    some: [n => `已清除 ${n} 筆 LINE 對話記憶。`, '未能完成清除。清單已重新讀取，請確認剩下哪些項目再試。'],
    all: [n => `已清除 ${n} 筆 LINE 對話記憶。`, '未能完成清除。清單已重新讀取，請確認剩下哪些項目再試。'],
    exclude: [n => n === 1 ? '已把這筆排除在記憶外，原文保留。' : `已把 ${n} 筆排除在記憶外，原文保留。`,
        '未能排除。清單已重新讀取，請確認後再試。'],
    include: [n => `已恢復 ${n} 筆，之後會照原本規則重新整理成記憶。`, '未能恢復。清單已重新讀取，請確認後再試。'],
};
const explanations: Record<Pending['kind'], string> = {
    one: '會移除列出的 LINE 資料，包含等待重試的收據。非 LINE 記憶、聊天記錄和備份不會被清除。',
    some: '會移除列出的 LINE 資料，包含等待重試的收據。非 LINE 記憶、聊天記錄和備份不會被清除。',
    all: '會移除列出的 LINE 資料，包含等待重試的收據。非 LINE 記憶、聊天記錄和備份不會被清除。',
    exclude: '會移除這些訊息產生的記憶，之後也不會再整理成記憶。原文和聊天記錄會保留。',
    include: '這些訊息會回到待整理的清單，之後照原本規則整理成記憶，已移除的舊記憶不會回來。',
};

export default function LineConversationMemoryPage({onClose, characters, initialCharacterId}: {
    onClose: () => void;
    characters: CharacterProfile[];
    initialCharacterId: string;
}) {
    const [charId, setCharId] = useState(
        () => characters.find(character => character.id === initialCharacterId)?.id ?? characters[0]?.id ?? '',
    );
    const [rows, setRows] = useState<LineConversationMemoryRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [readFailed, setReadFailed] = useState(false);
    const [notice, setNotice] = useState('');
    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [confirm, setConfirm] = useState<Pending | null>(null);
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(new Set());
    const [day, setDay] = useState('');
    const {characters: liveCharacters, updateCharacter} = useOS();
    const display = liveCharacters.find(character => character.id === charId)?.lineChatDisplay ?? 'fold';
    const live = useRef(false);
    const writing = useRef(false);
    const confirmTitle = useId();
    const close = () => { if (!writing.current) onClose(); };

    useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
    useEffect(() => {
        if (!charId) { setRows([]); setLoading(false); return; }
        let canceled = false;
        setLoading(true);
        setReadFailed(false);
        setRows([]);
        void listLineConversationMemories(charId).then(list => {
            if (canceled) return;
            setRows(list);
            const present = new Set(list.map(row => row.id));
            setSelected(prev => new Set([...prev].filter(id => present.has(id))));
        }, () => { if (!canceled) setReadFailed(true); })
            .finally(() => { if (!canceled) setLoading(false); });
        return () => { canceled = true; };
    }, [charId, revision]);

    const apply = async () => {
        if (!confirm || confirm.charId !== charId || writing.current) return;
        writing.current = true;
        setBusy(true);
        setNotice('');
        const change = confirm;
        try {
            if (change.kind === 'all') await deleteAllLineConversationMemories(charId, change.ids);
            else if (change.kind === 'exclude') await excludeLineConversationMemories(charId, change.ids);
            else if (change.kind === 'include') await includeLineConversationMemories(charId, change.ids);
            else if (change.kind === 'one') await deleteLineConversationMemory(charId, change.ids[0]);
            else await deleteLineConversationMemories(charId, change.ids);
            if (live.current) setNotice(notices[change.kind][0](change.ids.length));
            if (live.current && change.kind !== 'one') setSelected(new Set());
        } catch {
            if (live.current) setNotice(notices[change.kind][1]);
        } finally {
            writing.current = false;
            if (live.current) {
                setBusy(false);
                setConfirm(null);
                setRevision(n => n + 1);
            }
        }
    };

    const range = day ? getLocalDayRange(day) : null;
    const shown = range ? rows.filter(row => row.eventAt != null && row.eventAt >= range.start && row.eventAt < range.end) : rows;
    const pick = (allowed: (row: LineConversationMemoryRow) => boolean) =>
        shown.filter(row => selected.has(row.id) && allowed(row)).map(row => row.id);
    const toggle = (ids: string[], on: boolean) => setSelected(prev => {
        const next = new Set(prev);
        for (const id of ids) if (on) next.add(id); else next.delete(id);
        return next;
    });
    const renderRow = (row: LineConversationMemoryRow) => <li key={row.id} className="space-y-2 rounded-lg border border-slate-200 p-3">
        <div className="flex items-start justify-between gap-2">
            <Checkbox checked={selected.has(row.id)} disabled={busy || loading} className="mt-0.5"
                aria-label={`選取：${row.summary || 'LINE 對話'}`} onChange={next => toggle([row.id], next)}/>
            <div className="min-w-0 flex-1 space-y-1">
                <p className="break-words font-medium">{row.summary || '沒有記憶摘要'}</p>
                <p className="text-xs text-slate-500">{row.kind === 'legacy' ? '已封存舊對話'
                    : canIncludeLineConversationMemory(row) ? '已排除記憶' : (statusLabels[row.status] ?? '其他收據狀態')}
                    {' · '}{row.eventAt != null && Number.isFinite(row.eventAt)
                        ? (row.kind === 'legacy' ? '對話時間：' : '收件時間：') + when(row.eventAt)
                        : '沒有來源時間'}</p>
            </div>
            <div className="flex shrink-0 flex-col gap-1">
                {canExcludeLineConversationMemory(row) && <button type="button" className={button}
                    aria-label={`排除記憶：${row.summary || 'LINE 對話'}`} disabled={busy || loading}
                    onClick={() => setConfirm({charId, kind:'exclude', ids:[row.id]})}>排除記憶</button>}
                {canIncludeLineConversationMemory(row) && <button type="button" className={button}
                    aria-label={`恢復記憶：${row.summary || 'LINE 對話'}`} disabled={busy || loading}
                    onClick={() => setConfirm({charId, kind:'include', ids:[row.id]})}>恢復記憶</button>}
                <button type="button" className={destructive} aria-label={`刪除：${row.summary || 'LINE 對話'}`}
                    onClick={() => setConfirm({charId, kind:'one', ids:[row.id]})} disabled={busy || loading}>刪除</button>
            </div>
        </div>
        {row.original && row.original.length <= 180
            ? <blockquote className="whitespace-pre-wrap break-words text-xs leading-5 text-slate-500">{row.original}</blockquote>
            : row.original ? <details className="text-xs leading-5 text-slate-500">
                <summary className="break-words">{row.original.slice(0, 100)}…（查看全文）</summary>
                <blockquote className="whitespace-pre-wrap break-words pt-1">{row.original}</blockquote>
            </details> : <p className="text-xs text-slate-500">沒有保留原文。</p>}
    </li>;

    return <SettingsDetailPage isOpen title="LINE 對話記憶" onClose={close}>
        <div className="space-y-4 p-1 text-sm text-slate-600">
            <p className="text-xs leading-5 text-slate-500">只顯示這個角色的 LINE 記憶、收據和封存舊對話。不會改動 LINE 上的原始對話或糯米的聊天記錄。</p>
            <label className="block space-y-1">
                <span className="block text-xs font-semibold">角色</span>
                <select aria-label="要管理 LINE 記憶的角色" value={charId} disabled={busy || !characters.length}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                    onChange={event => {setCharId(event.currentTarget.value); setConfirm(null); setNotice(''); setSelected(new Set()); setOpenRuns(new Set());}}>
                    {!characters.length && <option value="">沒有角色</option>}
                    {characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
                </select>
            </label>
            <label className="block space-y-1">
                <span className="block text-xs font-semibold">私聊裡的 LINE 訊息</span>
                <select aria-label="私聊裡 LINE 訊息的顯示方式" value={display} disabled={!charId}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                    onChange={event => updateCharacter(charId, {lineChatDisplay: event.currentTarget.value as LineChatDisplay})}>
                    {(Object.keys(displayLabels) as LineChatDisplay[]).map(mode => <option key={mode} value={mode}>{displayLabels[mode]}</option>)}
                </select>
                <span className="block text-xs leading-5 text-slate-500">只改私聊的畫面，不影響同步、記憶、搜尋和訊息順序。</span>
            </label>
            <div className="flex items-end gap-2">
                <label className="block flex-1 space-y-1">
                    <span className="block text-xs font-semibold">只看某一天</span>
                    <input type="date" aria-label="依日期篩選 LINE 對話記憶" value={day} disabled={busy}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2"
                        onChange={event => {setDay(event.currentTarget.value); setSelected(new Set()); setConfirm(null);}}/>
                </label>
                {day && <button type="button" className={button} disabled={busy}
                    onClick={() => {setDay(''); setSelected(new Set()); setConfirm(null);}}>看全部</button>}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p>{loading ? '讀取中…' : readFailed ? '無法讀取清單。' : day ? `${day} 有 ${shown.length} 筆，共 ${rows.length} 筆` : `共 ${rows.length} 筆`}</p>
                <div className="flex gap-2">
                    <button type="button" className={button} disabled={busy || loading || !charId}
                        onClick={() => {setConfirm(null); setNotice(''); setRevision(n => n + 1);}}>重新整理</button>
                    <button type="button" className={button} disabled={busy || loading || !shown.length}
                        onClick={() => toggle(shown.map(row => row.id), true)}>{day ? '全選這天' : '全選'}</button>
                    <button type="button" className={destructive} disabled={busy || loading || readFailed || !rows.length}
                        onClick={() => setConfirm({charId, kind:'all', ids:rows.map(row => row.id)})}>清除全部</button>
                </div>
            </div>

            {selected.size > 0 && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
                <span className="text-xs">已選 {selected.size} 筆</span>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={button} disabled={busy} onClick={() => setSelected(new Set())}>取消選取</button>
                    {pick(canExcludeLineConversationMemory).length > 0 && <button type="button" className={button} disabled={busy || loading}
                        onClick={() => setConfirm({charId, kind:'exclude', ids:pick(canExcludeLineConversationMemory)})}>
                        排除所選（{pick(canExcludeLineConversationMemory).length}）</button>}
                    {pick(canIncludeLineConversationMemory).length > 0 && <button type="button" className={button} disabled={busy || loading}
                        onClick={() => setConfirm({charId, kind:'include', ids:pick(canIncludeLineConversationMemory)})}>
                        恢復記憶（{pick(canIncludeLineConversationMemory).length}）</button>}
                    <button type="button" className={destructive} disabled={busy || loading}
                        onClick={() => setConfirm({charId, kind:'some', ids:pick(() => true)})}>刪除所選</button>
                </div>
            </div>}

            {confirm && <section role="group" aria-labelledby={confirmTitle} className="space-y-2 rounded-lg border border-rose-200 p-3">
                <h3 id={confirmTitle} className="font-semibold">{headings[confirm.kind](confirm.ids.length)}</h3>
                <p className="text-xs leading-5">{explanations[confirm.kind]}</p>
                <div className="flex gap-2">
                    <button type="button" className={destructive} disabled={busy} onClick={() => void apply()}>
                        {busy ? '處理中…' : confirmLabels[confirm.kind]}
                    </button>
                    <button type="button" className={button} disabled={busy} onClick={() => setConfirm(null)}>取消</button>
                </div>
            </section>}

            {notice && <p role="status" className="text-xs leading-5">{notice}</p>}
            {!loading && !readFailed && !rows.length && <p className="text-xs text-slate-500">沒有可管理的 LINE 對話記憶。</p>}
            {!loading && !readFailed && rows.length > 0 && !shown.length && <p className="text-xs text-slate-500">{day} 沒有 LINE 對話記憶。</p>}
            <ul aria-label="LINE 對話記憶清單" className="space-y-2">
                {groupLineConversationRuns(shown).map(run => {
                    if (run.length === 1) return renderRow(run[0]);
                    const key = run[0].id, open = openRuns.has(key), ids = run.map(row => row.id);
                    const oldest = run[run.length - 1].eventAt;
                    return <li key={'run:' + key} className="space-y-2">
                        <div className="flex items-center gap-2 text-xs text-slate-500">
                            <Checkbox checked={ids.every(id => selected.has(id))} disabled={busy || loading}
                                aria-label={`選取這 ${run.length} 則 LINE 訊息`} onChange={next => toggle(ids, next)}/>
                            <button type="button" aria-expanded={open} className="min-w-0 text-left"
                                onClick={() => setOpenRuns(prev => flip(prev, key))}>
                                {open ? '▾' : '▸'} 期間有 {run.length} 則 LINE 訊息{oldest != null ? `（${when(oldest)} 起）` : ''}
                            </button>
                        </div>
                        {open && <ul className="space-y-2">{run.map(renderRow)}</ul>}
                    </li>;
                })}
            </ul>
        </div>
    </SettingsDetailPage>;
}
