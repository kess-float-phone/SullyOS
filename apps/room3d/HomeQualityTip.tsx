import React,{useEffect,useRef,useState} from 'react';
import type {HomeEditor} from './editor.js';

const TIP_KEY='sully-home3d-quality-tip-v1';
export default function HomeQualityTip({editor,active}:{editor:HomeEditor;active:boolean}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [seen,setSeen]=useState(()=>{try{return localStorage.getItem(TIP_KEY)==='seen';}catch{return false;}});
 useEffect(()=>{const el=dialog.current;if(!el)return;if(active&&!seen){if(!el.open)el.showModal();}else if(el.open)el.close();},[active,seen]);
 const dismiss=()=>{try{localStorage.setItem(TIP_KEY,'seen');}catch{}setSeen(true);};
 return <dialog ref={dialog} className="home-quality-tip" aria-labelledby="home-quality-tip-title" onCancel={dismiss}>
  <h2 id="home-quality-tip-title">畫質可以隨時調整</h2>
  <p>清晰畫質優先看清小人的五官。想減少發熱或耗電，可以試試均衡或省電。</p>
  <p>點房間頂部的「畫質」就能調整，選擇會記在這臺裝置上。</p>
  <div><button type="button" onClick={dismiss}>知道了</button><button type="button" onClick={()=>{dismiss();editor.openPanel('quality');}}>調整畫質</button></div>
 </dialog>;
}
