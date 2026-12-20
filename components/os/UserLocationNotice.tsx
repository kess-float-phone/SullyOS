import React, { useEffect, useId, useRef } from 'react';
import { MapPin, X } from '@phosphor-icons/react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import './NavigationBallNotice.css';

export const USER_LOCATION_NOTICE_KEY = 'sullyos_real_location_intro_v1_seen';

/** Opening this announcement never enables the feature or requests a location. */
export default function UserLocationNotice({ onDone, onConfigure }: { onDone: () => void; onConfigure: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), finished = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const node = dialog.current; node?.showModal();
    return () => node?.close();
  }, []);
  const finish = (action: () => void) => {
    if (finished.current) return;
    finished.current = true;
    try { localStorage.setItem(USER_LOCATION_NOTICE_KEY, '1'); } catch { /* Closing must remain usable. */ }
    action();
  };
  useLocalBackHandler(() => { finish(onDone); return true; }, 100);
  return <dialog ref={dialog} className="navigation-ball-notice" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); finish(onDone); }}>
    <button type="button" className="navigation-ball-notice-close" aria-label="關閉真實定位介紹" onClick={() => finish(onDone)}><X size={20} /></button>
    <div className="navigation-ball-notice-symbol" aria-hidden="true"><MapPin size={30} color="white" /></div>
    <p className="navigation-ball-notice-eyebrow">糯米機 · 即時感知</p>
    <h2 id={titleId}>真實定位來了</h2>
    <p>讓角色知道你現在在哪。預設關閉，可在「設定 → 擴充套件連線 → 即時感知 → 真實定位」開啟。</p>
    <ul>
      <li>不用 Key 也能定位到區鎮；想顯示街道、附近地點，可設定高德 Key，申請時請選擇 <strong>Web服務</strong>。</li>
      <li>API 中轉站理論上能看到你發給角色的聊天內容。地址不想發出去，就設定隱藏地點：<br /><b>具體地址 → 在家附近</b>。</li>
    </ul>
    <footer><button type="button" onClick={() => finish(onDone)}>知道了</button><button type="button" onClick={() => finish(onConfigure)}>去設定</button></footer>
  </dialog>;
}
