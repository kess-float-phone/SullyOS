import React,{useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import './DecorationGuide.css';
import {packageHas} from '../../utils/iosPackage';
const steps=[
 ['collection','你的聊天裝扮，都在這裡','這裡展示你製作和匯入的白框、氣泡、頭像框、聊天背景、心象與提示音。按分類挑選，點開就能預覽。','下一步'],
 ['mine','看看目前角色用了什麼裝扮','點右上角「我的」，查看這個角色的搭配。',''],
 ['outfit','這是目前聊天角色的搭配','在搭配欄可自由組合收藏的作品。儲存的搭配只留在這裡，不會加入作品預設。預覽使用範例聊天。','知道了'],
 ['outfit-back','回到你的作品收藏','點左上角「返回」，接著看看怎麼匯入和分享。',''],
 ['import','把喜歡的裝扮帶回來','點「匯入裝扮」。分享碼、CSS、檔案和分享圖片都從這裡匯入。',''],
 ['import-page','同一個入口，多種匯入方式','會自動辨識分享碼。舊 CSS 沒有署名時，請先確認是自製或外部匯入。你也可以從檔案或相簿挑選。','看看分享'],
 ['share','把自己的創作分享出去','點「分享裝扮」，開啟作者頁面。',''],
 // iOS 包不带美化投稿（见 docs/ios-package.md），这一步不介绍码分享。
 packageHas('beautySubmission')
  ?['share-page','檔案、圖片或分享碼','檔案和圖片可直接匯出。分享碼須先投稿，審核通過後就會取得。所有作品與投稿都在作者頁面。','完成引導']
  :['share-page','檔案或分享圖片','檔案和圖片可直接匯出，對方從「匯入裝扮」就能使用。','完成引導'],
] as const;
export default function DecorationGuide({step,onNext,onSkip}:{step:number;onNext:()=>void;onSkip:()=>void}){
 const item=steps[step];const [blocked,setBlocked]=useState(()=>!!document.querySelector('dialog[open]'));
 useEffect(()=>{const check=()=>setBlocked(!!document.querySelector('dialog[open]'));const observer=new MutationObserver(check);observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});check();return()=>observer.disconnect();},[]);
 const [rect,setRect]=useState<{left:number;top:number;width:number;height:number}|null>(null);
 useEffect(()=>{
  setRect(null);
  if(!item||blocked)return;
  const target=document.querySelector<HTMLElement>(`[data-dress-guide="${item[0]}"]`);
  if(!target)return;
  target.scrollIntoView?.({block:'nearest',inline:'nearest'});
  const place=()=>{const r=target.getBoundingClientRect();setRect({left:r.left,top:r.top,width:r.width,height:r.height});};
  const observer=new ResizeObserver(place);observer.observe(target);place();
  window.addEventListener('resize',place);document.addEventListener('scroll',place,true);
  return()=>{observer.disconnect();window.removeEventListener('resize',place);document.removeEventListener('scroll',place,true);};
 },[step,item,blocked]);
 if(!item||blocked)return null;
 return createPortal(<div className="dress-guide-layer">
  {rect&&<div aria-hidden="true" className="dress-guide-focus" style={rect}/>}
  <section role="region" aria-label="聊天裝扮使用引導" aria-live="polite" className="dress-guide-note">
   <header><small>認識聊天裝扮 · {step+1}/{steps.length}</small><button onClick={onSkip}>跳過引導</button></header>
   <h3>{item[1]}</h3><p>{item[2]}</p>
   {item[3]?<button className="dress-guide-next" onClick={onNext}>{item[3]} →</button>:<small className="dress-guide-wait">輕點高亮的按鈕，繼續體驗</small>}
  </section>
 </div>,document.body);
}
