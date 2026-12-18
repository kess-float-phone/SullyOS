import React from 'react';
import './NovemberWorkStats.css';

const figures = [
    ['306', '次提交'],
    ['30+', '項新功能'],
    ['111', '次優化與修復'],
    ['192', '個 DC 答疑區新帖'],
] as const;

export function NovemberWorkStats() {
    return <dl className="november-work-stats" aria-label="11 月更新與社群答疑">
        {figures.map(([value, label]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>;
}
