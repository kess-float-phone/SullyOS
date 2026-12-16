import React, { useEffect, useRef, useState } from 'react';
import { COMMON_TIMEZONES } from '../../../utils/timezone';
import { receiptCents, receiptMemoPrefix, type ReceiptQuery } from '../../../utils/supportReceiptQuery';

const otherZones = typeof Intl.supportedValuesOf === 'function'
    ? Intl.supportedValuesOf('timeZone').filter(zone => !COMMON_TIMEZONES.some(item => item.id === zone) && zone !== 'UTC') : [];

export function ReceiptLookupForm({ byMemo, onChangeMethod, busy, error, clearError, onLookup, children }: {
    byMemo: boolean; onChangeMethod: () => void;
    busy: boolean; error: string; clearError: () => void;
    onLookup: (query: ReceiptQuery) => void; children: React.ReactNode;
}) {
    const memoLabel = useRef<HTMLLabelElement>(null);
    const [amount, setAmount] = useState('');
    const [stamp, setStamp] = useState('');
    const [memoClue, setMemoClue] = useState<'amount' | 'signature'>('amount');
    const [prefix, setPrefix] = useState('');
    const [signature, setSignature] = useState('');
    const [zone, setZone] = useState('Asia/Shanghai');
    const [formError, setFormError] = useState('');
    useEffect(() => {
        setFormError('');
        if (byMemo) memoLabel.current?.focus();
    }, [byMemo]);
    const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const showAmount = !byMemo || memoClue === 'amount';
    function clear() { setFormError(''); clearError(); }

    function submit(event: React.FormEvent) {
        event.preventDefault();
        if (busy) return;
        clear();
        const query: ReceiptQuery = {};
        if (showAmount) {
            query.cents = receiptCents(amount);
            if (!query.cents) { setFormError('请填写账单上的实付金额，最多两位小数。'); return; }
        }
        if (!byMemo && stamp) { query.minute = stamp; query.zone = zone; }
        if (byMemo) {
            query.prefix = receiptMemoPrefix(prefix);
            if (!query.prefix) { setFormError('请填写原始留言开头；只有一个字就填一个。'); return; }
            if (memoClue === 'signature') {
                query.signature = signature.trim();
                if (!query.signature) { setFormError('请填写打赏时留下的完整署名。'); return; }
            }
        } else if (!query.minute) { setFormError('请填写付款时间。'); return; }
        onLookup(query);
    }

    return <form className="feeding-form" onSubmit={submit} onChange={clear}>
        <fieldset disabled={busy} className="feeding-fields">
            {byMemo && <>
                <label ref={memoLabel} tabIndex={-1}>原始留言前兩個字<input value={prefix} onChange={e => setPrefix(e.target.value)} required autoComplete="off" placeholder="只有一個字就填一個" /></label>
                <fieldset className="receipt-clues"><legend>再選一項核對（二選一）</legend>
                    <label><input type="radio" name="memo-clue" checked={memoClue === 'amount'} onChange={() => setMemoClue('amount')} />實付金額</label>
                    <label><input type="radio" name="memo-clue" checked={memoClue === 'signature'} onChange={() => setMemoClue('signature')} />完整留言署名</label>
                </fieldset>
            </>}
            {showAmount && <label>實付金額（元）<input inputMode="decimal" autoComplete="off" required value={amount}
                onChange={e => setAmount(e.target.value)} placeholder="按賬單填寫，如 6.66" /></label>}
            {byMemo && memoClue === 'signature' && <label>打賞時留下的完整署名<input value={signature} required onChange={e => setSignature(e.target.value)} autoComplete="off" placeholder="感謝名單上顯示的那個名字" /></label>}
            {!byMemo && <>
                <label>付款時間<input type="datetime-local" required step="60" value={stamp} onChange={e => setStamp(e.target.value)} /></label>
                <label>賬單顯示的時區<select value={zone} onChange={e => setZone(e.target.value)}>
                    {COMMON_TIMEZONES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                    {deviceZone && !COMMON_TIMEZONES.some(item => item.id === deviceZone) && deviceZone !== 'UTC' &&
                        <option value={deviceZone}>本機時區（{deviceZone}）</option>}
                    <option value="UTC">UTC（世界協調時）</option>
                    {otherZones.length > 0 && <optgroup label="其他地區">{otherZones.filter(id => id !== deviceZone)
                        .map(id => <option key={id} value={id}>{id}</option>)}</optgroup>}
                </select></label>
                <p>照著賬單填寫日期和時間，到分鐘即可。海外賬單可選擇當地時區，系統會自動換算。</p>
            </>}
        </fieldset>
        <p>提交後由 Sully 的 Cloudflare 服務核對，只有唯一匹配才會開啟小票。</p>
        {children}
        {(formError || error) && <p role="alert">{formError || error}</p>}
        <button type="button" className="feeding-method" disabled={busy} onClick={() => {
            clear(); onChangeMethod();
        }}>{byMemo ? '返回金額＋時間查詢' : '時間對不上？用留言查詢'}</button>
    </form>;
}
