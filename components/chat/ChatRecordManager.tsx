import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import React, { useEffect, useRef, useState } from 'react';
import Modal from '../os/Modal';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { countChatRecords, importChatRecordText, parseChatRecordText, readChatRecordPage, type RecordOwner } from '../../utils/chatRecordManagement';
import { formatChatTextExport } from '../../utils/chatTextExport';
import { shareOrDownloadFile } from '../../utils/shareExport';
import { trackEvent } from '../../utils/analytics';
import type { Message } from '../../types';

export default function ChatRecordManager({ owner, name, onClose, onImported }: { owner: RecordOwner; name: string; onClose: () => void; onImported: () => void }) {
    const [view, setView] = useState(false), [rows, setRows] = useState<Message[]>([]);
    const [bounds, setBounds] = useState<Array<number | undefined>>([undefined]);
    const [page, setPage] = useState(0), [more, setMore] = useState(false), [total, setTotal] = useState<number | null>(null);
    const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [status, setStatus] = useState(''), [revision, setRevision] = useState(0);
    useLocalBackHandler(() => { if (!busy) { if (view) setView(false); else onClose(); } return true; }, 70, true);
    const fileInput = useRef<HTMLInputElement>(null);
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    useEffect(() => { let cancelled = false; setTotal(null); countChatRecords(owner).then(n => { if (!cancelled) setTotal(n); }).catch(() => { if (!cancelled) setStatus('無法讀取記錄總數'); }); return () => { cancelled = true; }; }, [owner.id, owner.group, revision]);
    useEffect(() => {
        if (!view) return;
        let cancelled = false; setLoading(true); setRows([]);
        readChatRecordPage(owner, bounds[page]).then(result => { if (!cancelled) { setRows(result.messages); setMore(result.hasMore); } }).catch(() => { if (!cancelled) setStatus('讀取失敗，請重新開啟'); }).finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [view, page, owner.id, owner.group, revision]);
    return <>{confirmDialog}<Modal isOpen title={view ? '查看聊天記錄' : '聊天記錄管理'} onClose={() => { if (!busy) onClose(); }}>
        <div className="space-y-4 text-slate-800 [color-scheme:light]">
            <p className="text-sm">{name} · 共 {total === null ? '…' : total} 則</p>
            {status && <p role="status" className="text-sm text-primary">{status}</p>}
            {!view ? <div className="flex flex-col gap-3">
                <button disabled={busy} onClick={() => fileInput.current?.click()} className="p-3 rounded-xl bg-slate-100">匯入聊天記錄</button>
                <p className="text-xs text-slate-500">可匯入糯米匯出的 TXT，不會覆蓋既有訊息，也不會觸發回覆。重複匯入會新增重複記錄。圖片、貼圖和語音只會還原成文字標記；時間依裝置時區判讀。</p>
                <button disabled={busy} className="p-3 rounded-xl bg-slate-100" onClick={async () => {
                    setBusy(true); setStatus('正在匯出…');
                    try {
                        const chunks: string[] = []; let before: number | undefined;
                        for (;;) { const result = await readChatRecordPage(owner, before); if (!result.messages.length) break; chunks.unshift(formatChatTextExport(result.messages).replace(/^\uFEFF/, '')); if (!result.hasMore) break; before = result.messages[0].id; }
                        if (!chunks.length) { setStatus('沒有可匯出的記錄'); return; }
                        const result: string = await shareOrDownloadFile({ content: '\uFEFF' + chunks.join('\n\n'), fileName: `${name.replace(/[\\/:*?"<>|]/g, '_')}_聊天原文.txt`, mimeType: 'text/plain;charset=utf-8', shareTitle: '聊天記錄' });
                        setStatus(String(result) === 'cancelled' ? '已取消匯出' : '聊天記錄已匯出');
                    } catch { setStatus('匯出失敗，請重試'); } finally { setBusy(false); }
                }}>匯出聊天記錄</button>
                <button disabled={busy} className="p-3 rounded-xl bg-primary text-white" onClick={() => { setView(true); trackEvent('查看聊天记录'); }}>查看聊天記錄</button>
                <input ref={fileInput} type="file" accept=".txt,text/plain" className="hidden" onChange={async e => {
                    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
                    setBusy(true); setStatus('');
                    try {
                        if (file.size > 50 * 1024 * 1024) throw new Error('檔案超過 50 MB，請分批匯入');
                        const text = await file.text(), count = parseChatRecordText(text).length;
                        if (!await requestConfirm({ title: '匯入聊天記錄', message: `在「${name}」加入 ${count} 則記錄，不會覆蓋既有記錄。重複匯入會新增重複記錄。`, confirmText: '確認匯入', variant: 'warning' })) return;
                        await importChatRecordText(owner, text); setStatus(`已匯入 ${count} 則`); setBounds([undefined]); setPage(0); setRevision(n => n + 1); onImported(); trackEvent('导入聊天记录完成');
                    } catch (e) { setStatus(e instanceof Error ? e.message : '匯入失敗'); trackEvent('导入聊天记录失败'); } finally { setBusy(false); }
                }} />
            </div> : <>
                <div className="flex items-center gap-3 text-sm"><button disabled={loading || page === 0} onClick={() => setPage(p => p - 1)}>上一頁</button><span>第 {page + 1} 頁 · 每頁 50 則</span><button disabled={loading || !more} onClick={() => { setBounds(b => [...b.slice(0, page + 1), rows[0].id]); setPage(p => p + 1); }}>下一頁</button><button onClick={() => setView(false)}>返回管理</button></div>
                <div className="max-h-[55vh] overflow-y-auto space-y-3" key={page}>
                    {loading ? <p>正在讀取…</p> : !rows.length ? <p>暫無記錄</p> : rows.map(m => <article key={m.id} className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{m.role === 'user' ? '我' : m.role === 'assistant' ? name : '系統'} · {new Date(m.timestamp).toLocaleString()}</p><p className="whitespace-pre-wrap break-words text-sm mt-2">{m.content.slice(0, 2000)}</p>{m.content.length > 2000 && <details><summary>展開其餘內容</summary><p className="whitespace-pre-wrap break-words text-sm">{m.content.slice(2000)}</p></details>}</article>)}
                </div>
            </>}
        </div>
    </Modal></>;
}
