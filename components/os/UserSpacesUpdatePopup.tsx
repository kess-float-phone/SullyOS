import React, { useEffect, useId, useRef } from 'react';
import { Users, X } from '@phosphor-icons/react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import './NavigationBallNotice.css';

export const USER_SPACES_UPDATE_KEY = 'sullyos_update_user_spaces_v1_seen';

/** A shared, explicit acknowledgement; opening the notice never creates or switches a user. */
export default function UserSpacesUpdatePopup({ onDone, onVisit }: { onDone: () => void; onVisit: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null), finished = useRef(false);
    const titleId = useId();
    useEffect(() => {
        const node = dialog.current; node?.showModal();
        return () => node?.close();
    }, []);
    const finish = (action: () => void) => {
        if (finished.current) return;
        finished.current = true;
        try { localStorage.setItem(USER_SPACES_UPDATE_KEY, '1'); } catch { /* Storage failure must not trap the user. */ }
        action();
    };
    useLocalBackHandler(() => { finish(onDone); return true; }, 100);
    return <dialog ref={dialog} className="navigation-ball-notice" aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); finish(onDone); }}>
        <button type="button" className="navigation-ball-notice-close" aria-label="關閉多使用者空間介紹" onClick={() => finish(onDone)}><X size={20} /></button>
        <div className="navigation-ball-notice-symbol" aria-hidden="true"><Users size={30} color="white" /></div>
        <p className="navigation-ball-notice-eyebrow">糯米機 · 本次更新</p>
        <h2 id={titleId}>多使用者空間來了</h2>
        <p>不同的身份，各有自己的生活。<br />在「檔案 → 使用者空間」新建或切換。</p>
        <ul>
            <li><strong>角色和經歷分開。</strong>每個使用者擁有自己的角色、桌面、聊天和記憶；系統設定共用，不用重新配。</li>
            <li><strong>在 TA 面前的我。</strong>同一個人，只想補充不同側面？在檔案裡為每位角色設定專屬頭像、稱呼、外貌和額外資訊；換一個身份，就新建使用者。</li>
            <li><strong>熟悉的角色，也能重新認識。</strong>在神經連結從其他使用者載入角色，可按分組全選。複製設定和設定，不帶聊天、記憶與相處記錄；素材共用，不重複佔空間。</li>
            <li><strong>主動訊息照常來。</strong>切換使用者不會暫停其他角色，點通知會自動進入對應使用者的聊天。</li>
            <li><strong>備份與刪除可按使用者管理。</strong>整合匯出可選目前或所有使用者；刪除使用者會清空其專屬存檔，需兩次 10 秒確認，其他使用者仍在使用的素材會保留。</li>
        </ul>
        <footer><button type="button" onClick={() => finish(onDone)}>知道了</button><button type="button" onClick={() => finish(onVisit)}>去檔案看看</button></footer>
    </dialog>;
}
