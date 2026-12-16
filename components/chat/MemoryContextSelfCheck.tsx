import React, { useState } from 'react';
import Modal from '../os/Modal';
import type { CharacterProfile } from '../../types';

export const memorySelfCheckKey = (id: string) => `memory-context-self-check:v1:${id}`;
export const activeLegacyMonths = (char: Pick<CharacterProfile, 'memoryPalaceEnabled' | 'activeMemoryMonths'>) =>
    char.memoryPalaceEnabled ? [...new Set(char.activeMemoryMonths || [])].sort() : [];

export default function MemoryContextSelfCheck({ character, active, onDisable }: {
    character: CharacterProfile;
    active: boolean;
    onDisable: (months: string[]) => void;
}) {
    const [answered, setAnswered] = useState(() => {
        try { return localStorage.getItem(memorySelfCheckKey(character.id)) === 'done'; } catch { return false; }
    });
    const [help, setHelp] = useState(false);
    const months = activeLegacyMonths(character);
    const finish = () => {
        setAnswered(true);
        try { localStorage.setItem(memorySelfCheckKey(character.id), 'done'); } catch { /* Keep the session decision if storage is unavailable. */ }
    };
    const label = months.map(month => {
        const match = /^(\d{4})-(\d{2})$/.exec(month);
        return match ? `${match[1]}年${Number(match[2])}月` : month;
    }).join('、');
    return <>
        <Modal isOpen={active && !answered && months.length > 0} title="請自查" onClose={finish} footer={
            <div className="flex w-full flex-col gap-2">
                <button type="button" className="w-full py-3 rounded-2xl bg-primary text-white font-bold" onClick={() => { onDisable(months); finish(); }}>是</button>
                <button type="button" className="w-full py-3 rounded-2xl bg-slate-100 text-slate-600 font-bold" onClick={() => { finish(); setHelp(true); }}>我看不懂</button>
                <button type="button" className="w-full py-3 rounded-2xl bg-slate-100 text-slate-600 font-bold" onClick={finish}>否</button>
            </div>
        }>
            <p className="text-sm leading-relaxed text-slate-700 break-words">檢測到{character.name}已啟用記憶宮殿，而神經連結中目前開啟了{label}的全域記憶進入上下文，是否需要關閉？</p>
            <p className="mt-3 text-xs leading-relaxed text-slate-500">神經連結中的舊版總結可按月份加入上下文；記憶宮殿會按需召回已成功歸檔的記憶，通常覆蓋啟用後整理的內容，但不保證包含啟用前的記錄。例如 10 月才開啟宮殿，10 月以前的經歷可能仍需依靠神經連結，因此這裡只提醒您自查，不會自動關閉。</p>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">選擇“是”只關閉上述月份的小眼睛，不刪除記憶；月度精煉總結仍會保留在上下文中。以後可在神經連結中重新開啟。</p>
        </Modal>
        <Modal isOpen={active && help} title="暫時無需處理" onClose={() => setHelp(false)} footer={<button type="button" className="w-full py-3 rounded-2xl bg-primary text-white font-bold" onClick={() => setHelp(false)}>確定</button>}>
            <p className="text-sm leading-relaxed text-slate-600">暫時無需處理，有疑問時歡迎在 DC 社群回饋。</p>
        </Modal>
    </>;
}
