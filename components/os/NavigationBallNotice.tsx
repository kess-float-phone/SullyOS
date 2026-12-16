import React, { useEffect, useId, useRef } from 'react';
import { X } from '@phosphor-icons/react';
import './NavigationBallNotice.css';

export const NAVIGATION_BALL_NOTICE_KEY = 'sullyos_navigation_ball_intro_v1_seen';
/** Use the existing release queue; only an explicit dismissal acknowledges this notice. */
export default function NavigationBallNotice({ onDone, onConfigure }: { onDone: () => void; onConfigure: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), finished = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const node = dialog.current; node?.showModal();
    return () => node?.close();
  }, []);
  const finish = (action: () => void) => {
    if (finished.current) return;
    finished.current = true;
    try { localStorage.setItem(NAVIGATION_BALL_NOTICE_KEY, '1'); } catch { /* Closing must remain usable. */ }
    action();
  };
  return <dialog ref={dialog} className="navigation-ball-notice" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); finish(onDone); }}>
    <button type="button" className="navigation-ball-notice-close" aria-label="關閉懸浮球介紹" onClick={() => finish(onDone)}><X size={20} /></button>
    <div className="navigation-ball-notice-symbol" aria-hidden="true"><span /></div>
    <p className="navigation-ball-notice-eyebrow">糯米機 · 快捷導航</p>
    <h2 id={titleId}>懸浮球來了</h2>
    <p>常用入口，放在手邊。</p>
    <ul>
      <li>拖動調整位置，點開可回桌面、返回或開啟 API 設定。</li>
      <li>4 個自訂槽位，可選 App、角色和分割槽，直達常用頁面。</li>
      <li>預設關閉。在「設定 → 懸浮球設定」開啟；找不到球時，可用「懸浮球復位搶救」。</li>
    </ul>
    <footer><button type="button" onClick={() => finish(onDone)}>知道了</button><button type="button" onClick={() => finish(onConfigure)}>去設定</button></footer>
  </dialog>;
}
