import React from 'react';
import type { LineFold } from '../../utils/lineChatDisplay';

/** 私聊裡連續 LINE 訊息的折疊列：低調小字，原地展開／收合。 */
const LineFoldRow: React.FC<{ fold: LineFold; onToggle: (key: string) => void }> = ({ fold, onToggle }) => (
    <div className="flex justify-center my-1.5 px-4">
        <button type="button" aria-expanded={fold.open} onClick={() => onToggle(fold.key)}
            className="text-[11px] text-slate-400 hover:text-slate-500 transition-colors">
            {fold.open ? '▾' : '▸'} 期間有 {fold.count} 則 LINE 訊息
        </button>
    </div>
);

export default LineFoldRow;
