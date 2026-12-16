import React,{useState} from 'react';
import type {CharacterGroup,CharacterProfile,UserProfile} from '../types';
import FriendFeedCharacterPicker, {FriendFeedGroupedList} from './FriendFeedGroupedList';
import type {FriendFeedState} from '../utils/friendFeed';
import {updateFriendRelation} from '../utils/friendFeed';
import {activeFriendAccounts,friendAccountName,friendAccountRef,knowsFriendAccount} from '../utils/friendFeedGraph';
import FriendFeedAvatar from './FriendFeedAvatar';
import './friendFeedRelations.css';

export default function FriendFeedRelations({feed,characters,groups=[],user,onProfile,onChange=updateFriendRelation,initialOwner='user',onOwnerChange}:{feed:FriendFeedState;characters:CharacterProfile[];groups?:CharacterGroup[];user:UserProfile;onProfile?:(id:string)=>void;onChange?:typeof updateFriendRelation;initialOwner?:string;onOwnerChange?:(id:string)=>void}) {
    const [selectedOwner,setOwner]=useState(initialOwner),[selected,setSelected]=useState(''),[preview,setPreview]=useState(false);
    const owner=selectedOwner==='user'||characters.some(c=>c.id===selectedOwner)?selectedOwner:'user';
    const [busy,setBusy]=useState(false),[error,setError]=useState('');
    const accounts=activeFriendAccounts(feed,characters),own=accounts.filter(a=>a.ownerId===owner);
    const source=own.find(a=>a.id===selected)||own[0],graph=feed.accountGraph;
    const name=(a:typeof accounts[number])=>friendAccountName(feed,a,characters,user.name);
    const ownerName=(id:string)=>id==='user'?'用户':characters.find(c=>c.id===id)?.name||'已移除角色';
    const published=new Set(feed.posts.flatMap(p=>[p,...p.comments]).map(p=>friendAccountRef(feed,p)?.id));
    const targets=accounts.filter(a=>a.ownerId!==owner&&(!preview||a.accountId==='main'||published.has(a.id)||knowsFriendAccount(feed,owner,a)||!!source&&graph?.follows[source.id]?.includes(a.id)))
        .sort((a,b)=>name(a).localeCompare(name(b),'zh-CN'));
    const characterMap=new Map(characters.map(c=>[c.id,c]));
    const targetRows=targets.map(a=>({...a,groupId:a.ownerId==='user'?'__bibi_user__':characterMap.get(a.ownerId)?.groupId,
        searchText:name(a)+(!preview?` ${ownerName(a.ownerId)}`:'')}));
    const change=async(value:Parameters<typeof updateFriendRelation>[0])=>{
        if(busy)return;setBusy(true);setError('');
        try{await onChange(value);}catch(e){setError(e instanceof Error?e.message:'保存失败');}finally{setBusy(false);}
    };
    return <div className="ff-relations">
        <FriendFeedCharacterPicker label="關係所屬人物" characters={characters} groups={groups} value={owner} includeUser disabled={busy}
            onChange={id=>{setOwner(id);onOwnerChange?.(id);setSelected('');setPreview(false);}}/>
        {own.length>1&&<label className="ff-setting-field">使用哪個帳號<select aria-label="發起關注的帳號" value={source?.id||''} onChange={e=>setSelected(e.target.value)}>
            {own.map(a=><option value={a.id} key={a.id}>{name(a)}{a.accountId==='main'?' · 主號':''}</option>)}
        </select></label>}
        {owner!=='user'&&<div className="ff-relation-modes" role="group" aria-label="關係檢視模式">
            <button type="button" aria-pressed={!preview} onClick={()=>setPreview(false)}>管理關係</button>
            <button type="button" aria-pressed={preview} onClick={()=>setPreview(true)}>以 {ownerName(owner)} 視角檢視</button>
        </div>}
        <p className="ff-relation-caption">{preview?'只顯示 TA 能知道的身份。未認出的帳號不會按主人歸組。':'修改立即儲存。使用者小號互關不會暴露身份；其他帳號沿用互關認知，不會順帶認出其他小號。'}</p>
        {error&&<p role="alert" className="friend-feed-error">{error}</p>}
        {owner==='user'&&source&&<section className="ff-preferences-section" aria-label="誰知道這個帳號是我">
            <h3>誰知道「{name(source)}」是我</h3>
            <p className="ff-relation-caption">只影響這個帳號。取消勾選不會刪除已經發生的聊天與記憶；新的明確身份說明仍可讓角色認出。</p>
            <FriendFeedGroupedList items={characters.map(c=>({...c,searchText:c.name}))} groups={groups} label="知情角色" searchLabel="搜尋知情角色" disabled={busy} renderItem={char=><label className="ff-toggle-row" key={char.id}>
                <span>{char.name}</span><input type="checkbox" aria-label={`${char.name}知道${name(source)}是我`} disabled={busy} checked={knowsFriendAccount(feed,char.id,source)} onChange={e=>void change({kind:'known',viewerId:char.id,targetId:source.id,value:e.target.checked})}/>
            </label>}/>
        </section>}
        <div className="ff-relation-list" aria-label={preview?'角色可見帳號':'帳號關係列表'}>
            {source&&<h3>{preview?`${ownerName(owner)} 能看到的帳號`:`「${name(source)}」的關注`}</h3>}
            {source&&<FriendFeedGroupedList key={`${owner}:${preview}`} stateKey={`relations:${owner}:${preview}`} items={targetRows} groups={[{id:'__bibi_user__',name:'我',order:-1},...groups]}
                label="關係帳號" searchLabel="搜尋帳號" showGroups={!preview} disabled={busy} renderItem={a=>{
                const following=graph?.follows[source.id]?.includes(a.id)===true,back=graph?.follows[a.id]?.includes(source.id)===true,known=knowsFriendAccount(feed,owner,a);
                return <article className="ff-relation-item" key={a.id}>
                    <div className="ff-relation-person"><FriendFeedAvatar name={name(a)} avatar={a.accountId==='main'?(a.ownerId==='user'?user.avatar:characterMap.get(a.ownerId)?.avatar):undefined}/>
                        <div><strong>{name(a)}</strong><small>{preview?(known?`你知道是 ${ownerName(a.ownerId)}`:'身分不明'):`${ownerName(a.ownerId)} · ${a.accountId==='main'?'主帳號':'小帳號'}`}</small></div>
                        {onProfile&&!preview&&<button type="button" className="ff-setting-link" onClick={()=>onProfile(a.id)}>主頁 ↗</button>}
                    </div>
                    <div className="ff-relation-edges">
                        {preview?<><span>{following?'已關注':'未關注'}{following&&back?' · 互關':''}</span><span>{known?'認得身份':'只認網名'}</span></>:<>
                            <label><input type="checkbox" role="switch" aria-label={`關注 ${name(a)}`} checked={following} disabled={busy} onChange={e=>void change({kind:'follow',sourceId:source.id,targetId:a.id,value:e.target.checked})}/>{following&&back?'互相關注':'關注這個號'}</label>
                            {owner!=='user'&&<label><input type="checkbox" role="switch" aria-label={`知道 ${name(a)} 是誰`} checked={known} disabled={busy} onChange={e=>void change({kind:'known',viewerId:owner,targetId:a.id,value:e.target.checked})}/>知道是 {ownerName(a.ownerId)}</label>}
                        </>}
                    </div>
                </article>;
            }}/>}
        </div>
        {!targets.length&&<p className="ff-relation-caption">沒有匹配的帳號。</p>}
        {owner!=='user'&&<p className="ff-relation-caption">身份認知由這個角色的所有帳號共用。取關不會忘記身份；取消“知道是誰”不會刪除已有私聊、世界書或記憶中的資訊。之後看到新的明確掉馬說明，或你重新告訴 TA，仍可再次認出。</p>}
    </div>;
}
