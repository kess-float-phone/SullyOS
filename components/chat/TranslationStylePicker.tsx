import React from 'react';
import type { ChatTranslationMode } from '../../utils/chatTranslationStyle';

export default function TranslationStylePicker({ value, onChange }: {
    value: ChatTranslationMode;
    onChange?: (value: ChatTranslationMode) => void;
}) {
    return <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="mb-1 text-[11px] font-semibold text-slate-500">譯文顯示</legend>
        <div className="divide-y divide-slate-100">
            {([
                ['collapsed', '點一下切換', '預設收起譯文，點「譯」切換。'],
                ['bubble', '同時展開', '原文和譯文都顯示在泡泡裡。'],
                ['subtitle', '外掛字幕', '譯文顯示在原文下方，不會撐大泡泡。'],
            ] as const).map(([id, label, detail]) => (
                <label key={id} className="flex min-h-11 cursor-pointer items-center gap-2 py-2 text-[11px]">
                    <input type="radio" name="chat-translation-style" value={id} checked={value === id}
                        onChange={() => onChange?.(id)} aria-label={label} className="h-3.5 w-3.5 shrink-0 accent-primary" />
                    <span className="min-w-0"><span className={value === id ? 'font-semibold text-primary' : 'text-slate-700'}>{label}</span>
                        <span className="mt-0.5 block text-[10px] leading-normal text-slate-400">{detail}</span></span>
                </label>
            ))}
        </div>
    </fieldset>;
}
