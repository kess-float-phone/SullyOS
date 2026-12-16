import React, { useState } from 'react';
import type { APIConfig, CharacterProfile } from '../../types';
import Switch from '../os/Switch';
import type { MemoryPalaceGlobalConfig } from '../../context/OSContext';
import { processNewMessagesWithAutoArchive } from '../../utils/memoryPalace/autoArchive';
import { EventBoxDB } from '../../utils/memoryPalace/db';
import { hasRunnableMemoryPalaceLlm, resolveMemoryPalaceLlm } from '../../utils/memoryPalace/pipeline';
import { EVENT_BOX_COMPRESSION_THRESHOLD } from '../../utils/memoryPalace/types';
import { maybeCompressEventBoxes } from '../../utils/memoryPalace/eventBoxCompression';
import { consolidateAllPlates } from '../../utils/memoryPalace/roomPlates';

const running = new Set<string>();
const labels = ['提取記憶', '壓縮事件盒', '整理門牌', '本輪完成'];
function readStep(id: string): number {
    try { return Math.max(0, Math.min(3, Number(localStorage.getItem('mp_manualStep_' + id)) || 0)); } catch { return 0; }
}
export default function MemoryMaintenancePanel({ config, update, char, userName, apiConfig }: {
    config: MemoryPalaceGlobalConfig; update: (patch: Partial<MemoryPalaceGlobalConfig>) => void;
    char?: CharacterProfile | null; userName: string; apiConfig?: Partial<APIConfig> | null;
}) {
    const [open, setOpen] = useState(false);
    const [step, setStep] = useState(() => readStep(char?.id || ''));
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const advance = (next: number) => { localStorage.setItem('mp_manualStep_' + char!.id, String(next)); setStep(next); };
    const run = async () => {
        if (!char || running.has(char.id) || !config.manualMaintenance) return;
        if (!char.memoryPalaceEnabled) { setMessage('請先為這個角色開啟記憶宮殿。'); return; }
        const resolvedLlm = resolveMemoryPalaceLlm(config.lightLLM, apiConfig);
        const llm = { ...resolvedLlm, deferPlateMaintenance: true };
        const emb = config.embedding;
        if (!hasRunnableMemoryPalaceLlm(resolvedLlm)) { setMessage('請在設定填寫主 API，或在記憶宮殿填寫副 API。'); return; }
        if (!emb?.baseUrl || !emb?.apiKey) { setMessage('請在記憶宮殿的全域設定填寫向量 API。'); return; }
        running.add(char.id); setBusy(true); setMessage('處理中，請保持頁面開啟。兩次請求之間會稍等一下…');
        try {
            if (step === 0) {
                const result = await processNewMessagesWithAutoArchive([], char.id, char.name, emb, llm, userName, false, setMessage, { manualMaintenanceStep: true, requireAllBatches: true });
                if (!result || result.batches.some(batch => !batch.ok)) throw new Error('提取未完成，請稍後再試。原文仍保留。');
                if (result.skipReason === 'lock') throw new Error('已有提取工作在執行，請稍後再試。');
                setMessage(result.skipReason ? '原文還不夠多，可繼續檢查已有的事件盒。' : result.stored ? '已提取並儲存記憶。下一步只壓縮一個符合條件的事件盒。' : '這一批沒有提取到新記憶，原文仍保留，可以繼續檢查事件盒。');
                advance(1);
            } else if (step === 1) {
                const boxes = await EventBoxDB.getByCharId(char.id);
                const eligible = boxes.filter(box => box.liveMemoryIds.length >= EVENT_BOX_COMPRESSION_THRESHOLD);
                if (!eligible.length) { advance(2); setMessage('沒有待壓縮的事件盒。下一步整理門牌。'); }
                else {
                    const result = await maybeCompressEventBoxes([eligible[0].id], llm, emb, char.name, userName);
                    if (!result.compressed) throw new Error('這個事件盒未完成壓縮，請稍後再試，不會自動跳到門牌。');
                    const remaining = (await EventBoxDB.getByCharId(char.id)).filter(box => box.liveMemoryIds.length >= EVENT_BOX_COMPRESSION_THRESHOLD).length;
                    if (!remaining) advance(2);
                    setMessage('已壓縮 1 個事件盒。' + (remaining ? '還有 ' + remaining + ' 個，點下一步繼續壓縮。' : '下一步整理門牌。'));
                }
            } else if (step === 2) {
                const result = await consolidateAllPlates(char.id, char.name, userName, llm);
                advance(3); setMessage('本輪完成，更新了 ' + result.updated.length + ' 塊門牌。');
            }
        } catch (error: any) { setMessage(error?.message || '這一步未完成，請稍後再試。'); }
        finally { running.delete(char.id); setBusy(false); }
    };
    return <details style={{ marginTop: 24, fontSize: 12, color: '#64748b' }}>
        <summary style={{ cursor: 'pointer' }}>低頻維護 · API 有頻率限制時使用</summary>
        <div style={{ padding: 12, background: '#f8fafc', borderRadius: 12, marginTop: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Switch size="sm" checked={config.manualMaintenance === true} disabled={busy}
                onChange={next => update({ manualMaintenance: next })} />手動分步維護（所有角色）</label>
            <p>預設關閉。開啟後暫停聊天後的自動提取和認知消化，到角色記憶設定中手動推進。已開始的工作會繼續執行到結束。聊天召回照常使用已有記憶；待提取原文會繼續保留。</p>
            <label>宮殿請求最小間隔（秒） <input type="number" min={1} max={3600} value={config.maintenanceIntervalSeconds || 60} disabled={busy}
                onChange={event => update({ maintenanceIntervalSeconds: Math.max(1, Math.min(3600, Number(event.target.value) || 60)) })}
                style={{ width: 70, color: '#1e293b', background: 'white', border: '1px solid #cbd5e1' }} /></label>
            <p>預設 60 秒。包括本頁宮殿副 API 與向量請求；一步可能包含多個請求，逐個等待。其他裝置、主聊天與已送出的雲端工作不受這個間隔控制。</p>
            {char && config.manualMaintenance && <button onClick={() => { setStep(readStep(char.id)); setOpen(true); }} style={{ padding: '8px 14px', color: '#fff', background: '#64748b', borderRadius: 8 }}>開始 / 繼續維護</button>}
        </div>
        {open && char && <div role="dialog" aria-modal="true" aria-label="低頻維護" style={{ position: 'fixed', inset: 0, zIndex: 200, background: '#0008', display: 'grid', placeItems: 'center', padding: 24 }}>
            <div style={{ background: 'white', color: '#334155', padding: 24, borderRadius: 20, maxWidth: 360, width: '100%' }}>
                <h3>{char.name} · {labels[step]}</h3>
                <p>提取記憶 → 逐盒壓縮 → 整理門牌。每次點選僅推進目前步驟，完成後停下等待。認知消化仍可在原入口單獨手動執行。</p>
                <p role="status" style={{ whiteSpace: 'pre-wrap' }}>{message || '準備好後點選下一步。關閉彈窗會保留步驟。'}</p>
                <div style={{ display: 'flex', gap: 12 }}>
                    <button disabled={busy} onClick={() => setOpen(false)}>稍後繼續</button>
                    {step === 3 ? <button disabled={busy} onClick={() => { advance(0); setMessage('可以開始下一輪了。'); }}>新一輪</button> : <button disabled={busy} onClick={run}>{busy ? '處理 / 等待中…' : '下一步'}</button>}
                </div>
            </div>
        </div>}
    </details>;
}
