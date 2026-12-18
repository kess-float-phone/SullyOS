import React,{useEffect,useRef} from 'react';
import {DECORATION_UPDATE_KEY} from '../../utils/decorationGuide';
import './DecorationGuide.css';
export default function DecorationUpdatePopup({onClose}:{onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close();},[]);
 const close=()=>{try{localStorage.setItem(DECORATION_UPDATE_KEY,'1');}catch{}onClose();};
 return <dialog ref={dialog} className="dress-update" aria-labelledby="dress-update-title" onCancel={e=>{e.preventDefault();close();}}>
  <div className="dress-update-content"><div className="dress-update-kicker">CHATAPP · 換裝時間</div><h2 id="dress-update-title">喜歡的裝扮，<br/>終於聚在一起。</h2><p>白框也搬進來了。製作、收藏、搭配和分享，現在都在「聊天裝扮」。</p>
   <div className="dress-update-demo" aria-hidden="true"><span className="dress-update-bubble">給聊天換個喜歡的樣子。</span><span className="dress-update-bubble">這一套，就很像我們 ♡</span></div>
   <nav aria-label="整合的裝扮分類">{['白框','氣泡','頭像框','聊天背景','心象','提示音'].map(s=><span key={s}>{s}</span>)}</nav>
   <p>「我的」檢視目前角色的搭配；匯入喜歡的作品，或到統一作者頁分享你的創作。原有設定和收藏都會保留。</p>
  </div><footer><button autoFocus onClick={close}>知道了</button><small>聊天 → ＋ → 聊天裝扮 · 首次進入會有操作引導</small></footer>
 </dialog>;
}
