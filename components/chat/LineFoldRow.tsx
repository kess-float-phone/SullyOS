import React from 'react';
import type { LineFold, LineRecordEntry } from '../../utils/lineChatDisplay';

/** 私聊裡連續 LINE 訊息的折疊列：低調小字，原地展開／收合。 */
const LineFoldRow: React.FC<{ fold: LineFold; onToggle: (key: string) => void }> = ({ fold, onToggle }) => (
    <div className="flex justify-center my-1.5 px-4">
        <button type="button" aria-expanded={fold.open} onClick={() => onToggle(fold.key)}
            className="text-[11px] text-slate-400 hover:text-slate-500 transition-colors">
            {fold.open ? '▾' : '▸'} 期間有 {fold.count} 則 LINE 訊息
        </button>
    </div>
);

const clock = (at: number) => new Date(at).toLocaleTimeString('zh-Hant', { hour: '2-digit', minute: '2-digit', hour12: false });

/** 直接在 LINE 上聊、沒進私聊的訊息：唯讀小字，只有時間、發送者和 App 有保留的原文。 */
export const LineRecordRows: React.FC<{ records: readonly LineRecordEntry[]; charName: string }> = ({ records, charName }) => (
    <div className="mx-6 my-1 space-y-1">
        {records.map(record => (
            <div key={record.id} className="text-[12px] leading-snug text-slate-500">
                <span className="text-[11px] text-slate-400 mr-1.5">
                    {clock(record.at)} · {record.speaker === 'user' ? '你' : record.speaker === 'assistant' ? charName : 'LINE'}
                </span>
                <span className="whitespace-pre-wrap break-words">{record.text ?? '（App 沒有保留這則內容）'}</span>
            </div>
        ))}
    </div>
);

export default LineFoldRow;
