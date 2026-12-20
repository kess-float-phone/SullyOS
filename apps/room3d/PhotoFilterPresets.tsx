import {createLocalId} from '../../utils/localId.js';
import React,{useState} from 'react';
import type {PhotoLook} from './photoEffects';
import {readPhotoLooks,writePhotoLooks,samePhotoLook,type SavedPhotoLook} from './photoLookStorage';

export default function PhotoLookLibrary({look,onApply}:{look:PhotoLook;onApply:(look:PhotoLook)=>void}){
 const [items,setItems]=useState(readPhotoLooks),[name,setName]=useState(''),[error,setError]=useState(''),[removed,setRemoved]=useState<SavedPhotoLook>();
 const commit=(next:SavedPhotoLook[])=>{try{writePhotoLooks(next);setItems(next);setError('');return true;}catch{setError('預設儲存失敗，本機儲存空間可能已滿。');return false;}};
 const save=()=>{const title=name.trim();if(!title)return;if(items.length>=60){setError('最多儲存 60 組預設，請先移除不需要的預設。');return;}if(commit([...items,{id:createLocalId(),name:title,look:{...look}}]))setName('');};
 return <details className="photo-look-library"><summary>我的濾鏡庫 <span>{items.length} 組</span></summary>
  <p>儲存目前色調和四項參數，下次拍照也能用。</p>
  <form onSubmit={e=>{e.preventDefault();save();}}><input aria-label="濾鏡預設名稱" placeholder="給這組濾鏡起個名字" maxLength={24} value={name} onChange={e=>setName(e.target.value)}/><button disabled={!name.trim()} type="submit">儲存目前</button></form>
  {!items.length&&<p>還沒有收藏的濾鏡，調到喜歡的效果就存下來吧。</p>}
  {items.map(item=><div className="photo-look-row" key={item.id}>
   <button className="photo-look-apply" aria-pressed={samePhotoLook(look,item.look)} onClick={()=>onApply({...item.look})}><strong>{item.name}</strong><span>{item.look.glow.toFixed(2)} / {item.look.fringe.toFixed(2)} / {item.look.vignette.toFixed(2)} / {item.look.exposure.toFixed(2)}</span></button>
   <button aria-label={`刪除濾鏡 ${item.name}`} onClick={()=>{if(commit(items.filter(p=>p.id!==item.id)))setRemoved(item);}}>×</button>
  </div>)}
  {removed&&<p>已移除「{removed.name}」<button onClick={()=>{if(commit([...items,removed]))setRemoved(undefined);}}>撤銷</button></p>}
  {error&&<p role="alert">{error}</p>}
 </details>;
}
