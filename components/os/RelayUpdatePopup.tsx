import React, { useEffect, useId, useRef } from 'react';
import { PlugsConnected, X } from '@phosphor-icons/react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { classifyWebDeployment } from '../../utils/deploymentSource';
import './NavigationBallNotice.css';

export const RELAY_UPDATE_KEY = 'sullyos_update_amsg2_relay_v1_seen';

/**
 * 二改网页用不了官方中转（见 docs/amsg2-relay.md「只给官方渠道用」），就别给它们推这条。
 * shortcut: 只按网址同步判断，APK 一律当官方；重签的二改 APK 也会看到，设置里的开关照样拦着
 */
export const shouldOfferRelayNotice = (href: string): boolean => classifyWebDeployment(href) !== 'unofficial';

export default function RelayUpdatePopup({ onDone, onVisit }: { onDone: () => void; onVisit: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null), finished = useRef(false);
    const titleId = useId();
    useEffect(() => {
        const node = dialog.current; node?.showModal();
        return () => node?.close();
    }, []);
    const finish = (action: () => void) => {
        if (finished.current) return;
        finished.current = true;
        try { localStorage.setItem(RELAY_UPDATE_KEY, '1'); } catch { /* 存不进去也得能关掉 */ }
        action();
    };
    useLocalBackHandler(() => { finish(onDone); return true; }, 100);
    return <dialog ref={dialog} className="navigation-ball-notice" aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); finish(onDone); }}>
        <button type="button" className="navigation-ball-notice-close" aria-label="關閉大陸連線最佳化介紹" onClick={() => finish(onDone)}><X size={20} /></button>
        <div className="navigation-ball-notice-symbol" aria-hidden="true"><PlugsConnected size={30} color="white" /></div>
        <p className="navigation-ball-notice-eyebrow">糯米機 · 本次更新</p>
        <h2 id={titleId}>大陸連線最佳化</h2>
        <p>大陸網路連不上自己的 Worker、主動訊息收發不了？<br />現在可以經官方中轉連過去。</p>
        <ul>
            <li><strong>在群裡領令牌。</strong>在 SullyOS 的 Discord 群裡領取中轉令牌（需要「已驗證」身份組）。令牌只顯示一次，再領一次就是重置。</li>
            <li><strong>填進設定就能用。</strong>在「設定 → 主動訊息 2.0 → 後端 Worker」開啟「大陸連線最佳化」，貼上令牌。連的還是你自己的 Worker，關掉就恢復直連。</li>
            <li><strong>開啟前請讀完說明。</strong>中轉要解開連線才能轉發，技術上能看到經過的內容，但不儲存；只按帳號記每天用了多少流量，設定裡可以查。</li>
            <li><strong>只給官方版本用。</strong>中轉由維護者自費搭建，會盡力維護，但不保證一直可用。</li>
        </ul>
        <footer><button type="button" onClick={() => finish(onDone)}>知道了</button><button type="button" onClick={() => finish(onVisit)}>去設定看看</button></footer>
    </dialog>;
}
