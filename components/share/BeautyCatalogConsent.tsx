import React, {useEffect, useRef, useState} from 'react';
import BeautyPresetPreview, {type BeautyPreviewHandle} from './BeautyPresetPreview';
import {encodeBeautyCatalogCover, readBeautyCatalogCover} from '../../utils/beautyCatalogCover';

/** Capture the same synthetic preview the author sees; never capture their real chat. */
export default function BeautyCatalogConsent({pack,cover,onCover}:{pack:unknown;cover:string;onCover:(cover:string)=>void}){
  const latestPack=useRef(pack);latestPack.current=pack;
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const preview=useRef<BeautyPreviewHandle>(null);
  const upload=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  return <div className="beauty-catalog-consent">
    <p>審核通過後，作品、署名、聯絡說明、留言及預覽素材會在裝扮庫公開，可被下載。取消公開後快取可能短暫保留，已下載的副本無法收回。</p>
    <BeautyPresetPreview ref={preview} data={pack}/>
    <button type="button" disabled={busy} onClick={async()=>{
      const startedPack=pack;
      setBusy(true);setError('');onCover('');
      try{
        if(!preview.current)throw Error('请等待预览载入');
        const source=await preview.current.capture();
        if(alive.current&&latestPack.current===startedPack)onCover(encodeBeautyCatalogCover(source,source.width,source.height));
      }catch(e){setError(e instanceof Error?e.message:'封面生成失败，请重试');}finally{setBusy(false);}
    }}>{busy?'正在生成封面…':cover?'重新生成封面':'生成裝扮庫封面'}</button>
    <p>圖床限制導致生成失敗時，可擷取上方示例預覽，再上傳為封面。請只保留作品預覽，不要包含真實聊天或個人資訊；封面將隨作品一起審核。</p>
    <input ref={upload} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={async event=>{
      const file=event.target.files?.[0];event.target.value='';if(!file||busy)return;
      const startedPack=pack;
      setBusy(true);setError('');onCover('');
      try{const next=await readBeautyCatalogCover(file);if(alive.current&&latestPack.current===startedPack)onCover(next);}
      catch(e){setError(e instanceof Error?e.message:'截图读取失败，请换一张图片');}
      finally{setBusy(false);}
    }}/>
    <button type="button" disabled={busy} onClick={()=>upload.current?.click()}>上傳預覽截圖</button>
    {cover&&<div><img src={cover} alt="即將公開的裝扮庫封面" style={{maxWidth:120,maxHeight:200,objectFit:'contain'}}/><p>封面已就緒，將隨作品一起審核。</p></div>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}
