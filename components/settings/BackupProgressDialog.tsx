import React, { useEffect, useState } from 'react';
import './BackupProgressDialog.css';

// Translate only known system headings; filenames and diagnostic content remain exact.
const operationHeadings = new Map(Object.entries({
    正在初始化打包引擎: '正在準備備份',
    正在写备份目录: '正在寫入備份目錄',
    正在打包图片和附件: '正在打包圖片和附件',
    正在写出: '正在寫入',
    正在解析备份文件: '正在讀取備份檔案',
    正在恢复备份: '正在還原備份',
}));

function ElapsedTime({ startedAt }: { startedAt: number }) {
    const elapsed = () => Math.max(0, Math.floor((performance.now() - startedAt) / 1000));
    const [seconds, setSeconds] = useState(elapsed);
    useEffect(() => {
        const update = () => setSeconds(elapsed());
        const timer = window.setInterval(update, 500);
        document.addEventListener('visibilitychange', update);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', update);
        };
    }, [startedAt]);
    const pad = (n: number) => String(n).padStart(2, '0');
    const hours = Math.floor(seconds / 3600);
    return <span role="timer" aria-label="備份已用時間">已用 {hours > 0 && hours + ':'}{pad(Math.floor(seconds / 60) % 60)}:{pad(seconds % 60)}</span>;
}

export default function BackupProgressDialog({ startedAt, message, progress, onCancel }: {
    startedAt: number;
    message: string;
    progress: number;
    onCancel?: () => void;
}) {
    // The same status text is also used in diagnostics and outside Settings.
    const [first, ...lines] = message.replace(/(?: · |\n)[总總][进進]度[约約] \d+%/g, '').split('\n');
    const inline = first.match(/（([^（）\n]+ [条條项項則])）$/);
    const rawHeading = (inline ? first.slice(0, inline.index) : first).replace(/(?:\.{3}|…)$/, '');
    const heading = operationHeadings.get(rawHeading) ?? (rawHeading === '正在写出 ZIP' ? '正在寫入 ZIP' : rawHeading);
    const section = lines.find(line => /^(?:当前部分|目前部分)：/.test(line))?.slice(5);
    const file = lines.find(line => /^(当前文件|目前檔案|备份|備份)：/.test(line))?.replace(/^(当前文件|目前檔案|备份|備份)：/, '');
    const rawCount = lines.find(line => /^(条目：|項目：|已读 |已讀 )/.test(line) || (line.includes(' / ') && / [条條项項則]$/.test(line)));
    const count = rawCount?.replace(/^(?:条目|項目)：(\d+)\/(\d+)$/, (_, a, b) =>
        Number(a).toLocaleString() + ' / ' + Number(b).toLocaleString()) ?? inline?.[1];
    const shownCount = count?.replace(/^已读 (?=[\d,])/, '已讀 ').replace(/ 条$/, ' 則').replace(/ 项$/, ' 項');
    const percent = Math.max(0, Math.min(100, Math.floor(progress)));
    return <section role="dialog" aria-modal="true" aria-labelledby="backup-operation-heading" className="backup-progress-dialog">
        <header><h2 id="backup-operation-heading" title={heading}>{heading}</h2><ElapsedTime startedAt={startedAt} /></header>
        <div className="backup-progress-detail">
            <p title={section}>{section}</p>
            <p title={file}>{file}</p>
        </div>
        <div className="backup-progress-numbers"><span>{shownCount}</span><span>總進度約 {percent}%</span></div>
        <div className="backup-progress-track" role="progressbar" aria-label="備份總進度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className="bg-primary" style={{ width: percent + '%' }} />
        </div>
        <footer><span>請留在這個畫面</span>{onCancel && <button type="button" onClick={onCancel}>取消匯出</button>}</footer>
    </section>;
}
