import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Message } from '../../types';
import { trackEvent } from '../../utils/analytics';
import { getReliableMemoryPalaceHighWaterMark } from '../../utils/memoryPalace/highWaterMark';
import { formatRangeTimestamp } from '../../utils/memoryPalace/rangeMessagePage';
import { calibrateWaterline, loadCalibrationMemories, WaterlineBusyError, WaterlineChangedError, type CalibrationMemory } from '../../utils/memoryPalace/waterlineCalibration';
import Modal from '../os/Modal';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';

interface Props {
    charId: string;
    name: string;
    messages: Message[];
    onClose: () => void;
    onSaved: () => void;
}

function mediaPreview(message: Message): readonly [current: string, legacy: string] | undefined {
    if (message.type === 'image') return ['[圖片]', '[图片]'];
    if (message.type === 'emoji') return ['[貼圖]', '[表情]'];
    if (message.content?.startsWith('data:')) return ['[媒體]', '[媒体]'];
}
function preview(message: Message) {
    return mediaPreview(message)?.[0] || message.content || '[' + message.type + ']';
}

export default function WaterlineCalibrationModal({ charId, name, messages, onClose, onSaved }: Props) {
    const [references, setReferences] = useState<CalibrationMemory[]>([]);
    const [hwm, setHwm] = useState<number | null>(null);
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(0);
    const [selected, setSelected] = useState<Message | null>(null);
    const [error, setError] = useState('');
    const [stale, setStale] = useState(false);
    const [saving, setSaving] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const busy = useRef(false);
    const mounted = useRef(false);
    useEffect(() => {
        let active = true;
        mounted.current = true;
        Promise.all([loadCalibrationMemories(charId), getReliableMemoryPalaceHighWaterMark(charId)])
            .then(([nodes, boundary]) => {
                if (active) { setReferences(nodes); setHwm(boundary); }
            }).catch(() => {
                if (!active) return;
                setError('無法讀取記憶宮殿，請關閉後重試。');
                trackEvent('手动线校准', { 结果: '失败', 原因: '读取失败' });
            });
        return () => { active = false; mounted.current = false; };
    }, [charId]);
    const pending = useMemo(() => hwm === null ? [] : messages.filter(m =>
        m.charId === charId && !m.groupId && m.id > hwm
    ).sort((a, b) => a.id - b.id), [charId, hwm, messages]);
    const matches = useMemo(() => {
        const needle = query.trim().toLocaleLowerCase();
        return (needle ? pending.filter(m => formatRangeTimestamp(m.timestamp).includes(needle) ||
            preview(m).toLocaleLowerCase().includes(needle) || mediaPreview(m)?.[1].includes(needle)) : pending.slice()).reverse();
    }, [pending, query]);
    const through = selected ? pending.findIndex(m => m.id === selected.id) + 1 : 0;
    const describe = (m: Message) => formatRangeTimestamp(m.timestamp) + ' · ' +
        (m.role === 'user' ? '我' : m.role === 'system' ? '系統' : name);
    const save = async () => {
        if (!selected || !through || hwm === null || busy.current || stale) return;
        busy.current = true;
        const reviewedMessages = pending.slice(0, through);
        setConfirming(true);
        const confirmed = await requestConfirm({
            title: '要推進記憶水位線嗎？',
            variant: 'danger',
            message: <div className="space-y-2">
                <p><b>{name}</b> 的這 <b>{through} 則</b>訊息會全部標為已整理。最後一則是：</p>
                <blockquote className="border-l-2 pl-3 break-words">{describe(selected)}<br />{preview(selected).slice(0, 160)}</blockquote>
                <p>聊天原文會保留。自動整理會從下一則接續。中間漏掉的訊息也會被跳過，須手動補記。水位線只能往前推。</p>
            </div>,
            cancelText: '返回核對',
            confirmText: '整段已整理，推進水位線',
            confirmDelaySeconds: 3,
        });
        if (!mounted.current) return;
        setConfirming(false);
        if (!confirmed) { busy.current = false; return; }
        setSaving(true);
        setError('');
        try {
            await calibrateWaterline(charId, hwm, reviewedMessages);
        } catch (e) {
            const changed = e instanceof WaterlineChangedError;
            const locked = e instanceof WaterlineBusyError;
            trackEvent('手动线校准', { 结果: '失败', 原因: changed ? '范围变化' : locked ? '整理中' : '保存失败' });
            if (mounted.current) {
                setStale(changed);
                setError(changed || locked ? e.message : '儲存失敗，請稍後重試。');
                setSaving(false);
            }
            busy.current = false;
            return;
        }
        trackEvent('手动线校准', { 结果: '已校准' });
        onSaved();
    };
    const close = () => {
        if (busy.current) return;
        trackEvent('手动线校准', { 结果: '退出' });
        onClose();
    };
    return <><Modal isOpen={!confirming} title="手動校準水位線" onClose={close} footer={<>
        <button type="button" disabled={saving} onClick={close} className="flex-1 py-3 rounded-2xl bg-slate-100 text-slate-600">關閉</button>
        {selected && <button type="button" disabled={saving || stale || !through} onClick={save}
            className="flex-1 py-3 rounded-2xl bg-violet-700 text-white font-bold disabled:opacity-40">{saving ? '儲存中…' : '已核對範圍，繼續'}</button>}
    </>}>
        <div className="space-y-3 text-sm text-slate-700">
            <h4 className="font-bold">{name} · 最近的記憶宮殿記憶</h4>
            {error && <p role="alert" className="text-red-700">{error}</p>}
            {hwm === null ? !error && <p>正在讀取記憶…</p> : references.length === 0 ? <p>記憶宮殿還沒有可供核對的記憶。</p> :
                <ol className="space-y-2">{references.map(m => <li key={m.id} className="rounded-xl bg-violet-50 p-3">
                    <div className="text-xs text-violet-700">{new Date(m.createdAt).toLocaleDateString('zh-CN')}</div>
                    <p className="mt-1 whitespace-pre-wrap break-words">{m.content}</p>
                </li>)}</ol>}
            {references.length > 0 && (selected ? <section className="space-y-2">
                <h4 className="font-bold">最後一則已整理的原文</h4>
                <p className="text-xs">{describe(selected)}</p>
                <p className="whitespace-pre-wrap break-words">{preview(selected)}</p>
                <p>從原本水位到這一則（含）共 {through} 則，都會標為已整理。請確認中間沒有遺漏。</p>
                <p className="text-xs">{pending[through] ? '下一則待整理 · ' + describe(pending[through]) + ' · ' + preview(pending[through]).slice(0, 100) : '已選到最後一則，下次從新訊息開始。'}</p>
                <button type="button" disabled={saving || stale} onClick={() => { setSelected(null); setError(''); }} className="text-violet-700 underline">重新選取</button>
            </section> : <section className="space-y-2">
                <h4 className="font-bold">選出最後一則已整理的聊天訊息</h4>
                <p className="text-xs">對照日期和內容。確認後，自動整理會從下一則接續，原設定不變。</p>
                <input value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} aria-label="搜尋聊天日期或原文"
                    placeholder="搜尋日期或原文" className="w-full rounded-xl bg-slate-50 text-slate-800 border px-3 py-2"/>
                {matches.slice(page * 25, (page + 1) * 25).map(m => <button type="button" key={m.id} onClick={() => setSelected(m)}
                    className="w-full rounded-xl border bg-white text-left px-3 py-2">
                    <span className="block text-xs text-slate-500">{describe(m)}</span>
                    <span className="line-clamp-2 break-words">{preview(m).slice(0, 200)}</span>
                </button>)}
                {!matches.length && <p>{pending.length ? '找不到符合的訊息。' : '目前水位線之後沒有聊天訊息。'}</p>}
                {matches.length > 25 && <div className="flex justify-between items-center text-xs">
                    <button disabled={page === 0} className="p-2 disabled:opacity-40" onClick={() => setPage(page - 1)}>下一頁（較新）</button>
                    <span>{page + 1} / {Math.ceil(matches.length / 25)}</span>
                    <button disabled={(page + 1) * 25 >= matches.length} className="p-2 disabled:opacity-40" onClick={() => setPage(page + 1)}>上一頁（較早）</button>
                </div>}
            </section>)}
        </div>
    </Modal>{confirmDialog}</>;
}
