import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,MagnifyingGlassPlus,X} from '@phosphor-icons/react';
import {HOME_UPDATE_KEY,HOME_UPDATE_PAGES} from '../../utils/homeUpdate';
import './home-update.css';

function ScreenshotZoom({children,onClose}:{children:React.ReactNode;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const previous=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>{dialog.current?.close();if(previous?.isConnected)previous.focus();};},[]);
 return <dialog ref={dialog} className="home-release-zoom" aria-label="截圖大圖" onCancel={event=>{event.preventDefault();event.stopPropagation();onClose();}}><button autoFocus onClick={onClose}>收起大圖 <X size={19}/></button>{children}</dialog>;
}

export default function HomeUpdatePopup({onDone,onVisit,onGuide}:{onDone:()=>void;onVisit:()=>void;onGuide:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),scroll=useRef<HTMLDivElement>(null);
 const [page,setPage]=useState(0),[zoom,setZoom]=useState(false),[failed,setFailed]=useState(false);
 const item=HOME_UPDATE_PAGES[page];
 useEffect(()=>{const previous=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>{dialog.current?.close();if(previous?.isConnected)previous.focus();};},[]);
 useEffect(()=>{scroll.current?.scrollTo?.({top:0});setFailed(false);},[page]);
 const finish=(callback:()=>void)=>{try{localStorage.setItem(HOME_UPDATE_KEY,'1');}catch{/* Closing remains available when storage is full. */}callback();};
 const image=<img src={`${import.meta.env.BASE_URL}assets/updates/home3d-beta/${item.image}`} alt={item.alt} onError={()=>setFailed(true)} draggable={false}/>;
 return <dialog ref={dialog} className="home-release" aria-labelledby="home-release-title" onCancel={event=>{event.preventDefault();if(zoom)setZoom(false);else finish(onDone);}}>
  <header className="home-release-header"><span>SullyOS · 糯米機</span><span>大型更新 / 3D 家園 <b>測試版</b></span><button aria-label="關閉家園更新介紹" onClick={()=>finish(onDone)}><X size={20}/></button></header>
  <div ref={scroll} className="home-release-scroll">
   <div key={page} className="home-release-page">
    <figure className={`home-release-figure ${page===0?'home-release-cover':''}`}><button className="home-release-shot" aria-label={`放大截圖：${item.label}`} onClick={()=>setZoom(true)} disabled={failed}>{failed?<span>截圖暫時未載入，可先閱讀下方說明。</span>:image}<span className="home-release-enlarge"><MagnifyingGlassPlus size={16}/> 點圖放大</span></button><figcaption>實際介面 · 演示角色與對話</figcaption></figure>
    <div className="home-release-copy"><p className="home-release-kicker">0{page+1} / {item.label}</p><h2 id="home-release-title">{item.title}</h2><p className="home-release-text">{item.text}</p><p className="home-release-route">{item.route}</p><p className="home-release-note">{item.note}</p>{page===0&&<p className="home-release-beta">測試版持續打磨中。首次進入先確定家園設定、配色和雙方形象。</p>}</div>
   </div>
  </div>
  <footer className="home-release-footer"><nav aria-label="家園更新介紹分頁">{HOME_UPDATE_PAGES.map((entry,i)=><button key={entry.label} aria-label={`第 ${i+1} 頁：${entry.label}`} aria-current={page===i?'step':undefined} onClick={()=>setPage(i)}><span/></button>)}</nav><div className="home-release-actions"><button className="home-release-back" disabled={page===0} onClick={()=>setPage(page-1)} aria-label="上一頁"><ArrowLeft size={19}/></button>{page<HOME_UPDATE_PAGES.length-1?<button className="home-release-primary" onClick={()=>setPage(page+1)}>下一頁 <ArrowRight size={18}/></button>:<button className="home-release-primary" onClick={()=>finish(onVisit)}>去 3D 家園看看 <ArrowRight size={18}/></button>}</div><button className="home-release-guide" onClick={()=>finish(onGuide)}>完整圖文說明</button></footer>
  {zoom&&<ScreenshotZoom onClose={()=>setZoom(false)}>{image}<p>{item.route}</p></ScreenshotZoom>}
 </dialog>;
}
