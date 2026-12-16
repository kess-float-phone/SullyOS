import React, {useEffect, useRef, useState} from 'react';
import BibiIcon from '../components/os/BibiIcon';
import type {APIConfig, CharacterProfile, DialogueApiConfig} from '../types';
import type {FriendFeedSettings} from '../utils/friendFeedSettings';
import {resolveDialogueApi} from '../utils/characterApi';

export default function FriendFeedSetup({characters,api,appApi,settings,onApi,onCharacters,onPreferences,onWeibo,onDone,busy}: {
    characters:CharacterProfile[];api?:APIConfig;appApi?:DialogueApiConfig|null;settings:FriendFeedSettings;busy:boolean;
    onApi:()=>void;onCharacters:()=>void;onPreferences:(section:'accounts'|'interaction')=>void;onWeibo?:()=>void;onDone:()=>void;
}) {
    const deadline=useRef(performance.now()+10_000);
    const [remaining,setRemaining]=useState(10);
    useEffect(()=>{
        const tick=()=>{const seconds=Math.max(0,Math.ceil((deadline.current-performance.now())/1000));setRemaining(seconds);return seconds;};
        const timer=setInterval(()=>{if(tick()===0)clearInterval(timer);},250);
        return()=>clearInterval(timer);
    },[]);
    const participants=characters.filter(c=>(settings.characterWeights[c.id]??10)>0);
    const ready=participants.filter(c=>{const config=resolveDialogueApi(api||{} as APIConfig,c,appApi);return !!config.baseUrl?.trim()&&!!config.model?.trim();}).length;
    const emotion=participants.filter(c=>c.emotionConfig?.enabled).length;
    return <section className="ff-setup" aria-label="嗶嗶入門引導">
        <header><BibiIcon size={60}/><div><small>第一次來，先打個招呼</small><h2>把你的小廣場準備好</h2></div></header>
        <p>自己發圖文不用 API。想讓朋友們發動態、接話，先選好 API；其餘按自己的喜好調整。</p>
        <ol>
            <li><div><strong>嗶嗶 API</strong><span>{appApi?'已使用嗶嗶獨立 API。':'目前跟隨角色 API，未設定則跟隨全域。'}{participants.length?`${ready}/${participants.length} 位參與角色已填寫地址和模型`:'新增角色後檢查設定'}，尚未測試連通性。可以在這裡單獨選一份。</span></div><button type="button" onClick={onApi}>選擇 API</button></li>
            <li><div><strong>朋友與小號</strong><span>目前 {participants.length} 位角色參與。可以設定抽取權重、話題標籤、小號和路人比例；權重為 0 的角色不參與抽取。</span></div><button type="button" onClick={characters.length?()=>onPreferences('accounts'):onCharacters}>{characters.length?'調整朋友':'新增角色'}</button></li>
            <li><div><strong>互動與圖片</strong><span>重新整理首頁、發表評論會呼叫一次對話 API。角色有 20% 機率在情緒副 API 執行時順便瀏覽動態；目前 {emotion} 位參與角色已開啟情緒功能。在自己發的圖片貼文下接話時，評論模型會收到原帖配圖；開啟聊天的獨立識圖後，第一次會逐張辨識。</span></div><button type="button" onClick={()=>onPreferences('interaction')}>設定互動</button></li>
            {onWeibo&&<li><div><strong>真實微博 · 可選</strong><span>想混入真實貼文再掃碼連線自己的帳號。使用公用代理時，不必自行部署；角色閱讀真實內容需另行開啟；留言只留在本機。</span></div><button type="button" onClick={onWeibo}>連線微博</button></li>}
        </ol>
        <p className="ff-setup-note">角色實際發帖、評論和轉貼會留下輕量記憶卡；單純同步微博不會寫成角色記憶。這裡只檢查設定，不會自動生成內容或測試 API。</p>
        <button type="button" className="friend-feed-primary" disabled={busy||remaining>0} onClick={()=>{if(!busy&&performance.now()>=deadline.current)onDone();}}>{busy?'正在儲存…':remaining>0?`請先閱讀 · ${remaining}s`:'知道了，開始逛'}</button>
        <small>以後可以從嗶嗶設定重新開啟這份引導。</small>
    </section>;
}
