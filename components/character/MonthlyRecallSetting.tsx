import React, { useState } from 'react';
import Modal from '../os/Modal';
import Switch from '../os/Switch';

const MemoryEyeExplanation = () => (
    <div className="space-y-3 text-sm leading-relaxed text-slate-600">
        <p><strong className="text-slate-800">開啟小眼睛：</strong>每次聊天都會帶上該月已儲存的全部詳細記憶，會增加輸入 Token。</p>
        <p><strong className="text-slate-800">關閉小眼睛：</strong>不再每次帶上整月詳細記憶，仍會按你的設定使用月度總結、記憶宮殿召回等內容。</p>
        <p>如果允許自主查閱，角色仍可以臨時檢視這個月。這裡的詳細記憶指已歸檔的記憶條目，不是整月聊天原文。</p>
    </div>
);

export const MemoryEyeHelpButton = () => {
    const [open, setOpen] = useState(false);
    return <>
        <button type="button" onClick={() => setOpen(true)} className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-500 active:scale-95 transition-transform">小眼睛說明</button>
        <Modal isOpen={open} title="小眼睛是什麼？" onClose={() => setOpen(false)}><MemoryEyeExplanation /></Modal>
    </>;
};

export default function MonthlyRecallSetting({ enabled, onChange }: { enabled?: boolean; onChange: (enabled: boolean) => void }) {
    const [help, setHelp] = useState<'recall' | 'eye' | null>(null);
    return <>
        <div className="flex items-center justify-between gap-4 border-t border-slate-100 px-4 py-3">
            <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-slate-700">允許自主查閱月度記憶</span>
                    <button type="button" aria-label="自主查閱月度記憶說明" onClick={() => setHelp('recall')} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-primary hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-primary/40">?</button>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">預設開啟。角色可按需檢視整月詳細記憶，可能額外呼叫一次 API。</p>
            </div>
            <Switch aria-label="允許自主查閱月度記憶" checked={enabled !== false} onChange={next => onChange(next)} />
        </div>
        <Modal isOpen={help !== null} title={help === 'eye' ? '小眼睛是什麼？' : '自主查閱月度記憶'} onClose={() => setHelp(null)} footer={help === 'eye' ? <button type="button" onClick={() => setHelp('recall')} className="w-full rounded-2xl bg-slate-100 py-3 font-bold text-slate-500">返回查閱說明</button> : undefined}>
            {help === 'eye' ? <MemoryEyeExplanation /> : <div className="space-y-3 text-sm leading-relaxed text-slate-600">
                <p><strong className="text-slate-800">預設開啟。</strong>角色覺得某個月的經歷與目前話題有關時，可以檢視該月已儲存的全部詳細記憶，再繼續回覆。</p>
                <p>即使該月的<button type="button" onClick={() => setHelp('eye')} className="mx-1 font-semibold text-primary">小眼睛</button>關閉，也可以臨時查閱；已開啟小眼睛時，這些記憶本來就會帶上。</p>
                <p><strong className="text-slate-800">查閱後繼續回覆可能額外呼叫一次 API，增加 Token 消耗。</strong></p>
                <p>關閉後，普通訊息、即時對話和主動訊息都不再自主按月查閱。月度總結、小眼睛和記憶宮殿召回仍按原設定工作。</p>
                <p className="text-xs text-slate-400">這個開關只控制按月查閱。搜尋、主動訊息排程等工具仍可能額外呼叫模型。</p>
            </div>}
        </Modal>
    </>;
}
