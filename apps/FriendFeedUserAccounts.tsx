import React, {useState} from 'react';
import {createLocalId} from '../utils/localId.js';
import type {FriendFeedSettings} from '../utils/friendFeedSettings';

export default function FriendFeedUserAccounts({value,onChange,disabled}:{value:FriendFeedSettings;onChange:(value:FriendFeedSettings)=>void;disabled:boolean}) {
    const accounts=value.userAccounts||[];
    const [confirmingRemoveId,setConfirmingRemoveId]=useState<string|null>(null);
    return <section className="ff-preferences-section" aria-label="我的帳號與小號">
        <p className="friend-feed-settings-hint">在嗶嗶裡使用不同的網上身份。公開簡介只隨相關嗶嗶內容提供，不修改你的檔案或常駐私聊人設。</p>
        <label className="ff-setting-field">嗶嗶網名<input aria-label="我的嗶嗶網名" value={value.userNickname||''} maxLength={40} disabled={disabled} placeholder="留空使用檔案裡的名字" onChange={e=>onChange({...value,userNickname:e.target.value})}/></label>
        <label className="ff-setting-field">主號網上人設 / 公開簡介<textarea aria-label="我的主号公开简介" value={value.userBio||''} maxLength={1000} rows={3} disabled={disabled} placeholder="例如：记录两个人生活的情侣博主。只填写希望网友知道的内容。" onChange={e=>onChange({...value,userBio:e.target.value})}/></label>
        {accounts.map((account,index)=><fieldset className="ff-account-editor" key={account.id} disabled={disabled}>
            <legend>我的小號 {index+1}</legend>
            <label className="ff-setting-field">帳號名<input aria-label={`我的小號 ${index+1} 帳號名`} value={account.name} required maxLength={40} onChange={e=>onChange({...value,userAccounts:accounts.map(a=>a.id===account.id?{...a,name:e.target.value}:a)})}/></label>
            <label className="ff-setting-field">網上人設 / 公開簡介<textarea aria-label={`我的小号 ${index+1} 公开简介`} value={account.bio||''} maxLength={1000} rows={3} placeholder="这个账号公开经营什么内容、呈现什么形象？不要填写想对网友保密的身份。" onChange={e=>onChange({...value,userAccounts:accounts.map(a=>a.id===account.id?{...a,bio:e.target.value}:a)})}/></label>
            <label className="ff-setting-field">話題標籤<input value={account.tags.join('，')} maxLength={240} placeholder="攝影，咖啡，日常" onChange={e=>onChange({...value,userAccounts:accounts.map(a=>a.id===account.id?{...a,tags:e.target.value.split(/[,，、]/).slice(0,8)}:a)})}/></label>
            {confirmingRemoveId===account.id?(
                <div className="ff-setting-actions">
                    <button className="ff-setting-button ff-setting-secondary" type="button" onClick={()=>{setConfirmingRemoveId(null);onChange({...value,userAccounts:accounts.filter(a=>a.id!==account.id)});}}>確認移除小號</button>
                    <button className="ff-setting-link" type="button" onClick={()=>setConfirmingRemoveId(null)}>取消</button>
                </div>
            ):(
                <button className="ff-setting-link" type="button" onClick={()=>setConfirmingRemoveId(account.id)}>移除這個小號</button>
            )}
        </fieldset>)}
        <button className="ff-setting-button ff-setting-secondary" type="button" disabled={disabled||accounts.length>=3} onClick={()=>onChange({...value,userAccounts:[...accounts,{id:createLocalId(),name:`我的小号 ${accounts.length+1}`,bio:'',purpose:'',tags:[]}]})}>新增我的小號 · {accounts.length}/3</button>
        <p className="friend-feed-settings-hint">新小號預設沒人知道是你，互關也不會自動掉馬。儲存後到「關注與身份關係」，選中這個帳號，設定哪些角色知道。明確自報身份或私聊告知後，角色也能認出。</p>
        <p className="friend-feed-settings-hint">發帖和評論時可選擇自己的帳號。小號屬於目前使用者，不另建聊天記憶；移除後保留歷史內容。模型不會代替你的任何帳號發言。</p>
    </section>;
}
