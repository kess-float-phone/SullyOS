import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import React, { useEffect, useRef, useState } from 'react';
import Modal from '../os/Modal';
import { checkNativeAlarm, createNativeAlarm } from '../../utils/nativeAlarm';
import { trackDiaryEvent } from '../../utils/analytics';

export interface AlarmTarget { title: string; date?: string; kind: 'task' | 'anniversary' }
export default function SystemAlarmDialog({ target, onClose, onOpened }: { target: AlarmTarget | null; onClose: () => void; onOpened: () => void }) {
    const [time, setTime] = useState('09:00');
    const [error, setError] = useState('');
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    useLocalBackHandler(() => { if (!inFlight.current) onClose(); return true; }, 70, !!target);
    useEffect(() => {
        if (!target) return;
        let cancelled = false;
        setReady(false); setError(''); setTime('09:00');
        trackDiaryEvent('打开时光契约系统闹钟', { kind: target.kind });
        void checkNativeAlarm().then(() => { if (!cancelled) setReady(true); }).catch(error => {
            if (!cancelled) { setError(error instanceof Error ? error.message : '无法读取系统时钟'); trackDiaryEvent('时光契约系统闹钟结果', { outcome: 'unavailable' }); }
        });
        return () => { cancelled = true; };
    }, [target]);
    const submit = async () => {
        if (!target || !ready || inFlight.current) return;
        inFlight.current = true; setBusy(true); setError('');
        try {
            await createNativeAlarm(time, target.title);
            trackDiaryEvent('时光契约系统闹钟结果', { outcome: 'opened' });
            onOpened(); onClose();
        } catch (error) {
            setError(error instanceof Error ? error.message : '打开系统闹钟失败，请重试');
            trackDiaryEvent('时光契约系统闹钟结果', { outcome: 'failed' });
        } finally { inFlight.current = false; setBusy(false); }
    };
    return <Modal isOpen={!!target} title="新增到系統鬧鐘" onClose={busy ? () => {} : onClose}
        footer={<div className="w-full space-y-2"><button disabled={!ready || busy || !time} onClick={submit} className="w-full rounded-xl bg-slate-800 text-white py-3 text-sm disabled:opacity-40">{busy ? '正在開啟…' : '建立鬧鐘並開啟時鐘'}</button><button disabled={busy} onClick={onClose} className="w-full py-2 text-xs text-slate-500">取消</button></div>}>
        <div className="space-y-4 text-slate-700">
            <p className="text-sm font-semibold break-words">{target?.title}</p>
            <label className="block text-xs">響鈴時間（手機本地時間）<input aria-label="響鈴時間" type="time" value={time} onChange={e => setTime(e.target.value)} className="mt-2 block w-full min-w-0 rounded-xl border border-slate-200 bg-white p-3 text-base text-slate-800 [color-scheme:light]" /></label>
            <div className="rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
                {target?.date && <p className="font-semibold mb-1">條目日期：{target.date.slice(0, 10)}</p>}
                <p>系統介面只接收時刻，不接收年月日。這裡建立的是下一次該時刻的鬧鐘，不會自動繫結條目日期，也不會設定每年重複。</p>
                <p className="mt-2">系統時鐘可能直接建立鬧鐘，請核對響鈴時間與重複規則。之後完成、刪除條目或恢復備份，都不會修改系統時鐘裡的鬧鐘。</p>
            </div>
            {!ready && !error && <p role="status" className="text-xs">正在檢查系統時鐘…</p>}
            {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
        </div>
    </Modal>;
}
