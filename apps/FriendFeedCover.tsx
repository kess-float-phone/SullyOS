import React, {useEffect, useRef, useState} from 'react';
import {ImageSquare} from '@phosphor-icons/react';
import {putImageBlob,useBlobRefUrl} from '../utils/blobRef';
import {processImageToBlob} from '../utils/file';
import {saveFriendFeedCover} from '../utils/friendFeedCover';
import './friendFeedCover.css';

export function FriendFeedCoverLayer({value,onEdit}:{value?:string;onEdit?:()=>void}) {
    const src=useBlobRefUrl(value),[failed,setFailed]=useState(false);
    useEffect(()=>setFailed(false),[src]);
    return <div className="ff-cover-layer">
        {src&&!failed&&<img className="ff-cover-image" src={src} alt="主頁封面" onError={()=>setFailed(true)}/>}
        {onEdit&&<button type="button" className="ff-cover-edit" aria-label="更換主頁封面" title="點選更換封面" onClick={onEdit}/>}
    </div>;
}

export default function FriendFeedCoverEditor({ownerId,value,onBack,onSaved,onBusy}:{ownerId:string;value?:string;onBack:()=>void;onSaved:()=>void;onBusy:(value:boolean)=>void}) {
    const [blob,setBlob]=useState<Blob>(),[reset,setReset]=useState(false),[preview,setPreview]=useState('');
    const saved=useBlobRefUrl(value),[busy,setBusy]=useState(false),[error,setError]=useState('');
    const alive=useRef(true),working=useRef(false);
    useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
    useEffect(()=>{if(!blob){setPreview('');return;}const url=URL.createObjectURL(blob);setPreview(url);return()=>URL.revokeObjectURL(url);},[blob]);
    const run=async(action:()=>Promise<void>)=>{if(working.current)return;working.current=true;setBusy(true);onBusy(true);setError('');
        try{await action();}catch(e){if(alive.current)setError(e instanceof Error?e.message:'封面保存失败');}
        finally{working.current=false;onBusy(false);if(alive.current)setBusy(false);}
    };
    const select=(event:React.ChangeEvent<HTMLInputElement>)=>{
        const file=event.target.files?.[0];event.target.value='';if(!file)return;
        if(!['image/jpeg','image/png','image/webp','image/gif','image/avif'].includes(file.type)||file.size>10*1024*1024){setError('请选择 10 MB 以内的图片');return;}
        void run(async()=>{const next=await processImageToBlob(file,{maxWidth:1600,quality:.85});if(alive.current){setBlob(next);setReset(false);}});
    };
    const save=()=>void run(async()=>{
        const image=reset?undefined:blob?await putImageBlob(blob):value;
        if(!alive.current)return;
        await saveFriendFeedCover(ownerId,image);
        // Release the navigation guard before returning to the parent page.
        onBusy(false);if(alive.current)onSaved();
    });
    const image=reset?'':preview||saved;
    return <div className="friend-feed-form ff-settings-page ff-cover-editor">
        <div className="ff-cover-preview">{image?<img src={image} alt="封面預覽"/>:<span>使用主題預設封面</span>}</div>
        <label className="ff-cover-upload"><ImageSquare size={20}/>{busy?'正在處理…':'選擇本地圖片'}<input type="file" aria-label="選擇主頁封面" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={busy} onChange={select}/></label>
        <p className="ff-setting-status">圖片儲存在本機，居中裁切顯示。橫向圖片更適合作封面。</p>
        <button type="button" className="ff-setting-link" disabled={busy} onClick={()=>{setReset(true);setBlob(undefined);}}>恢復預設封面</button>
        {error&&<p role="alert" className="friend-feed-error">{error}</p>}
        <div className="friend-feed-form-actions"><button type="button" disabled={busy} onClick={onBack}>取消</button><button type="button" disabled={busy} className="friend-feed-primary" onClick={save}>{busy?'正在儲存…':'儲存封面'}</button></div>
    </div>;
}
