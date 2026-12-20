import React, { useState } from 'react';
import { useOS } from '../../context/OSContext';
import { listUserSpaces, SESSION_SPACE_ID, saveUserSpaces, isUserSpaceDeleting, type UserSpace } from '../../utils/userSpaces';
import { createUserSpace, switchUserSpace, persistSpaceCatalog } from '../../utils/userSpaceData';
import UserSpaceDeleteDialog from './UserSpaceDeleteDialog';

export default function UserSpacePanel() {
    const { userProfile, addToast } = useOS();
    const [spaces, setSpaces] = useState(listUserSpaces);
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [managing, setManaging] = useState(false);
    const [deleting, setDeleting] = useState<UserSpace | null>(null);
    const run = async (action: () => Promise<void>) => {
        setBusy(true);
        try { await action(); } catch (e) { addToast(e instanceof Error ? e.message : '操作失敗', 'error'); }
        finally { setBusy(false); }
    };
    return <section className="bg-white rounded-2xl p-5 border border-slate-100 space-y-3">
        <div className="flex items-center justify-between"><h2 className="font-bold text-sm text-slate-700">使用者空間</h2><button disabled={busy} onClick={() => setManaging(!managing)} className="text-xs text-slate-400 py-1">{managing ? '完成' : '管理使用者'}</button></div>
        <p className="text-xs text-slate-500 leading-relaxed">編輯資料會延續原有經歷；另一個身份可以新建空間。角色和相處記錄獨立，系統設定共用。</p>
        <div className="flex flex-wrap gap-2">{spaces.map(space => <button key={space.id} disabled={busy || space.id === SESSION_SPACE_ID || isUserSpaceDeleting(space.id)}
            onClick={() => void run(async () => {
                saveUserSpaces(listUserSpaces().map(s => s.id === SESSION_SPACE_ID ? { ...s, name: userProfile.name || s.name } : s));
                await switchUserSpace(space.id);
            })}
            className={`px-3 py-2 rounded-xl text-xs ${space.id === SESSION_SPACE_ID ? 'bg-primary text-white' : 'bg-slate-100 text-slate-700'}`}>
            {space.id === SESSION_SPACE_ID ? userProfile.name || space.name : space.name}{space.id === SESSION_SPACE_ID ? ' · 目前' : isUserSpaceDeleting(space.id) ? ' · 待刪除' : ''}</button>)}</div>
        {managing && <div className="space-y-2 border-t border-slate-100 pt-3">
            <p className="text-xs text-slate-400">至少保留一個使用者。刪除目前使用者前，請先切換到另一個使用者。</p>
            {spaces.filter(s => s.id !== SESSION_SPACE_ID).map(space => <div key={space.id} className="flex items-center justify-between gap-3 text-sm"><span className="truncate">{space.name}</span><button disabled={busy || spaces.length < 2} onClick={() => setDeleting(space)} className="shrink-0 text-xs text-red-500 py-2">{isUserSpaceDeleting(space.id) ? '繼續刪除' : '刪除使用者'}</button></div>)}
        </div>}
        <div className="flex gap-2"><input aria-label="新使用者名稱稱" value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder="新使用者名稱稱" className="min-w-0 flex-1 bg-slate-50 rounded-xl px-3 py-2 text-sm" />
            <button disabled={busy || !name.trim()} className="px-3 py-2 rounded-xl bg-slate-800 text-white text-xs disabled:opacity-40" onClick={() => void run(async () => {
                saveUserSpaces(listUserSpaces().map(s => s.id === SESSION_SPACE_ID ? { ...s, name: userProfile.name || s.name } : s));
                const created = await createUserSpace(name);
                setSpaces(listUserSpaces()); setName(''); await persistSpaceCatalog(); await switchUserSpace(created.id);
            })}>{busy ? '處理中…' : '新建並進入'}</button></div>
        <p className="text-[11px] text-slate-400">新空間沒有角色，可在神經連結中建立、匯入或繼承。切換前請先結束正在進行的對話。</p>
        {deleting && <UserSpaceDeleteDialog key={deleting.id} space={deleting} onClose={() => { setDeleting(null); setSpaces(listUserSpaces()); }} onDeleted={result => {
            setDeleting(null); setSpaces(listUserSpaces());
            addToast(result.cloudPending ? '使用者已刪除，雲端正在繼續清理' : '使用者及其存檔已刪除', 'success');
            if (result.assetsRetained) addToast('部分閒置素材暫時保留，未影響使用者資料清理', 'info');
        }} />}
    </section>;
}
