import React from 'react';
import { X } from '@phosphor-icons/react';

/**
 * 求助卡片：挂在 .sully-chat-root 之外，自带浅底深字，任何聊天美化下都清晰可读。
 * 不进聊天记录、不发给模型、不埋点；号码的核实来源见 docs/in-use-notices.md。
 */
export default function SelfHarmNoticeCard({ onClose }: { onClose: () => void }) {
    return (
        <section
            role="status"
            aria-live="polite"
            aria-label="求助資訊"
            className="sully-system-ui absolute inset-x-3 z-[190] mx-auto max-w-sm rounded-2xl border border-slate-200 bg-white p-4 text-slate-800 shadow-xl animate-fade-in"
            style={{ top: 'calc(var(--safe-top, 0px) + 64px)' }}
        >
            <div className="flex items-start gap-3">
                <p className="flex-1 text-sm leading-relaxed">如果你正在經歷很難熬的時刻，可以找人說說，有人願意聽。</p>
                <button type="button" aria-label="關閉求助資訊" onClick={onClose}
                    className="-m-1 shrink-0 rounded-full p-1 text-slate-500 hover:bg-slate-100">
                    <X size={18} />
                </button>
            </div>
            <ul className="mt-3 space-y-1.5 text-sm">
                <li>心理援助熱線 <a href="tel:12356" className="font-bold text-slate-900 underline">12356</a></li>
                <li>情況緊急請撥急救電話 <a href="tel:120" className="font-bold text-slate-900 underline">120</a></li>
            </ul>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">不在中國大陸時，請聯絡當地的急救電話或心理援助熱線。</p>
        </section>
    );
}
