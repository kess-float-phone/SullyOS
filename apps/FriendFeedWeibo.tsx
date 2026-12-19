import React,{useEffect,useId,useRef,useState} from 'react';
import Checkbox from '../components/os/Checkbox';
import {ArrowRight,CaretDown,CheckCircle,QrCode,LinkSimple,ArrowClockwise} from '@phosphor-icons/react';
import {getProxyWorkerUrl,PROXY_WORKER_CHANGED_EVENT} from '../utils/proxyWorker';
import {disconnectWeibo,readWeiboConnection,startWeiboLogin,pollWeiboLogin,WEIBO_CONNECTION_CHANGED,
    saveWeiboBinding,setWeiboStream,syncWeibo,syncWeiboHome,syncWeiboOwnPosts,weiboSyncMessage,saveWeiboHomeMode,saveWeiboSyncLimit,type WeiboSyncResult} from '../utils/friendFeedWeibo';
import {resolveFriendFeedSettings} from '../utils/friendFeedSettings';
import {saveFriendFollows,type FriendFeedState} from '../utils/friendFeed';
import {followedAuthors} from '../utils/friendFeedActivity';
import type {CharacterGroup,CharacterProfile} from '../types';
import {FriendFeedGroupedList} from './FriendFeedGroupedList';

export function FriendFeedWeiboConnection({circleId,onTimeline}:{circleId?:string;onTimeline?:()=>void}={}) {
    const [connection,setConnection]=useState(readWeiboConnection),[proxy,setProxy]=useState(getProxyWorkerUrl);
    const [accepted,setAccepted]=useState(false),[image,setImage]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
    const [confirmingDisconnect,setConfirmingDisconnect]=useState(false);
    const controller=useRef<AbortController>(), timer=useRef<ReturnType<typeof setTimeout>>();
    useEffect(()=>{
        const clear=()=>{controller.current?.abort();clearTimeout(timer.current);setImage('');setBusy(false);setConfirmingDisconnect(false);};
        const changed=()=>{clear();setProxy(getProxyWorkerUrl());setConnection(readWeiboConnection());setAccepted(false);};
        const connected=()=>{setConnection(readWeiboConnection());setConfirmingDisconnect(false);};
        window.addEventListener(PROXY_WORKER_CHANGED_EVENT,changed);window.addEventListener(WEIBO_CONNECTION_CHANGED,connected);
        return ()=>{controller.current?.abort();clearTimeout(timer.current);window.removeEventListener(PROXY_WORKER_CHANGED_EVENT,changed);window.removeEventListener(WEIBO_CONNECTION_CHANGED,connected);};
    },[]);
    const readMine=async(abort:AbortController)=>{
        if(!circleId){setStatus('已登录，请先选择生活圈再同步');setBusy(false);return;}
        setBusy(true);setStatus('正在读取账号资料、我的微博和关注动态…');
        try{const results=await Promise.allSettled([syncWeiboHome(circleId,abort.signal),syncWeiboOwnPosts(circleId,false,abort.signal)]);
            if(!abort.signal.aborted)setStatus(results.map((result,index)=>result.status==='rejected'
                ?`${index?'我的微博':'首页关注'}：${result.reason instanceof Error?result.reason.message:'读取失败'}`
                :(index?'我的微博：':('profileError' in result.value&&result.value.profileError?'账号资料读取失败：'+result.value.profileError+'；':'账号资料已更新；')+'首页关注：')+weiboSyncMessage(result.value)).join('；'));}
        catch(e){if(!abort.signal.aborted)setStatus(e instanceof Error?e.message:'微博读取失败，请重试');}
        finally{if(!abort.signal.aborted)setBusy(false);}
    };
    const connect=async()=>{
        controller.current?.abort();clearTimeout(timer.current);const abort=new AbortController();controller.current=abort;
        setBusy(true);setStatus('正在准备二维码…');
        try {
            let ticket=await startWeiboLogin(abort.signal);if(abort.signal.aborted)return;setImage(ticket.image!);setStatus('用微博 App 扫码，并在手机上确认');
            const poll=async()=>{try{const next=await pollWeiboLogin(ticket,abort.signal);if(abort.signal.aborted)return;ticket={...ticket,...next};
                if(next.phase==='connected'){setImage('');setConnection(readWeiboConnection());await readMine(abort);return;}
                setStatus(next.phase==='scanned'?'已扫码，请在微博 App 确认':'等待扫码');timer.current=setTimeout(poll,2500);
            }catch(e){if(!abort.signal.aborted){setStatus(e instanceof Error?e.message:'连接失败');setBusy(false);setImage('');}}};
            timer.current=setTimeout(poll,2500);
        }catch(e){if(!abort.signal.aborted){setStatus(e instanceof Error?e.message:'连接失败');setBusy(false);}}
    };
    return <section className="friend-feed-weibo-connection">
        <header className="ff-settings-intro"><span className="ff-settings-kicker">帳號與來源</span><h2>連線微博</h2><p>掃碼後，同步我的微博和首頁關注動態。</p></header>
        <div className="ff-connection-route"><LinkSimple size={20} aria-hidden="true"/><div><span>目前連線服務</span><code className="friend-feed-proxy">{proxy}</code><small>跟隨系統「網路代理」設定</small></div><span className="ff-connection-state" data-connected={!!connection}>{connection?'已連線':'未連線'}</span></div>
        <details className="friend-feed-privacy ff-disclosure"><summary><span>這會涉及哪些隱私？</span><CaretDown size={16} aria-hidden="true"/></summary>
            <p>掃碼會產生微博登入憑據，相當於登入狀態，屬於敏感資訊。目前代理會處理這份憑據，以及讀取到的主頁、關注動態、原評論和你主動讀取的關註名單；代理運營者在技術上能夠接觸這些資料。</p>
            <p>登入憑據只儲存在本機目前瀏覽器對話，讀取時透過 HTTPS 傳送給上述代理轉發。公共代理不儲存帳號或憑據，不需要每位使用者配置伺服器；同步內容儲存在本機。本專案沒有檢視帳號的管理後臺，部署者仍需避免記錄敏感請求日誌。</p>
            <p>功能只讀取，不替你在微博發帖、評論、按讚或關注。你可在網路代理設定中使用自己的 Worker。只有允許角色閱讀後，選中的內容才會傳送給你設定的 AI 服務；登入憑據不會傳送。</p>
            <p>斷開會清除本機連線；若需撤銷微博端登入，請在微博的帳號安全設定中管理登入裝置。</p>
            <p>配圖優先直連微博圖片伺服器；載入失敗時由目前代理轉貼圖片地址，不攜帶微博登入憑據。圖片僅用於展示，不自動傳送給 AI。</p>
        </details>
        <div className="ff-scan-stage" aria-live="polite">
            {image?<img className="friend-feed-qr" src={image} alt="微博登入二維碼" referrerPolicy="no-referrer"/>:connection?<CheckCircle size={52} weight="light" aria-hidden="true"/>:<QrCode size={68} weight="light" aria-hidden="true"/>}
            <strong>{connection?'微博已連線':image?'用微博 App 掃一掃':busy?'正在準備二維碼':'掃碼連線你的帳號'}</strong>
            <p>{connection?`UID ${connection.uid}`:image?'請在手機上確認登入':'確認登入後，讀取暱稱、頭像、我的微博和首頁關注動態。'}</p>
        </div>
        {connection?<>
            <button type="button" className="ff-setting-button ff-setting-primary ff-full-width" disabled={busy||!circleId} onClick={()=>{controller.current?.abort();const abort=new AbortController();controller.current=abort;void readMine(abort);}}>{busy?'正在讀取微博…':'同步微博首頁'}</button>
            {onTimeline&&<button type="button" className="ff-setting-link ff-full-width" onClick={onTimeline}>檢視動態<ArrowRight size={17} aria-hidden="true"/></button>}
            {confirmingDisconnect?(
                <div className="ff-setting-actions">
                    <button type="button" className="ff-setting-button ff-setting-secondary" onClick={()=>{controller.current?.abort();clearTimeout(timer.current);setBusy(false);setConfirmingDisconnect(false);disconnectWeibo();setStatus('已断开，已同步内容保留');}}>確認斷開連線</button>
                    <button type="button" className="ff-setting-link" onClick={()=>setConfirmingDisconnect(false)}>取消</button>
                </div>
            ):(
                <button type="button" className="ff-setting-button ff-setting-secondary ff-full-width" onClick={()=>setConfirmingDisconnect(true)}>斷開連線</button>
            )}
        </>:<>
            <label className="friend-feed-cover-option ff-consent"><Checkbox checked={accepted} onChange={setAccepted} disabled={busy}/>
                <span>我瞭解登入憑據和讀取內容會經過上述代理，願意連線</span></label>
            {!busy&&<button type="button" className="ff-setting-button ff-setting-primary ff-full-width" disabled={!accepted} onClick={()=>void connect()}>掃碼連線微博<ArrowRight size={17} aria-hidden="true"/></button>}
            {busy&&<button type="button" className="ff-setting-button ff-setting-secondary ff-full-width" onClick={()=>{controller.current?.abort();clearTimeout(timer.current);setBusy(false);setImage('');setStatus('已取消扫码');}}>取消掃碼</button>}
        </>}
        {status&&<p className="ff-setting-status" role="status">{status}</p>}
    </section>;
}

export function FriendFeedProfileControls({feed,ownerId,circleId,characters,groups=[],onConnect}:{feed:FriendFeedState;ownerId:string;circleId:string;characters:CharacterProfile[];groups?:CharacterGroup[];onConnect:()=>void}) {
    const binding=feed.weiboBindings?.find(b=>b.ownerId===ownerId);
    const [uid,setUid]=useState(binding?.uid||''),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
    useEffect(()=>{setUid(binding?.uid||'');setStatus('');},[ownerId,binding?.uid]);
    const run=async(action:()=>Promise<void|WeiboSyncResult>)=>{if(busy)return;setBusy(true);setStatus('');try{const result=await action();setStatus(result?weiboSyncMessage(result):'设置已保存');}catch(e){setStatus(e instanceof Error?e.message:'操作失败');}finally{setBusy(false);}};
    const authors=[{id:'user',name:'我',groupId:'__bibi_user__'},...characters.filter(c=>feed.circles.find(c=>c.id===circleId)?.memberIds.includes(c.id)).map(c=>({id:c.id,name:c.name,groupId:c.groupId})),
        ...feed.posts.filter(p=>p.circleId===circleId&&p.authorId.startsWith('weibo:')).map(p=>({id:p.authorId,name:p.authorName,groupId:'__bibi_weibo__'}))]
        .filter((a,i,all)=>a.id!==ownerId&&all.findIndex(b=>b.id===a.id)===i);
    return <details open className="friend-feed-profile-controls ff-disclosure"><summary><span>主頁設定 · 微博與關注</span><small>{binding?.enabled?'已綁定':'未綁定'}</small><CaretDown size={16} aria-hidden="true"/></summary>
        <div className="ff-disclosure-body"><div className="ff-settings-section">
        <label className="ff-setting-field">綁定微博主頁<input value={uid} onChange={e=>setUid(e.target.value)} placeholder="微博 UID 或 /u/數字 主頁連結" disabled={busy}/></label>
        <p>{ownerId==='user'?'同步到我的動態，按釋出時間混排。':'綁定內容視為這個 RP 角色自己發過的動態；不會登入或操作被綁定的帳號。'}</p>
        {ownerId==='user'&&<button className="ff-setting-link" type="button" disabled={busy} onClick={()=>{const c=readWeiboConnection();if(c)setUid(c.uid);else onConnect();}}>使用登入帳號<ArrowRight size={14} aria-hidden="true"/></button>}
        <div className="ff-setting-actions"><button className="ff-setting-button ff-setting-primary" type="button" disabled={busy||!uid.trim()} onClick={()=>void run(()=>saveWeiboBinding(ownerId,uid))}>儲存綁定並開啟</button>
            {binding?.enabled&&<button className="ff-setting-link" type="button" disabled={busy} onClick={()=>void run(()=>saveWeiboBinding(ownerId,binding.uid,false))}>關閉這個來源</button>}
        </div>
        {binding?.enabled&&<div className="ff-setting-actions"><button className="ff-setting-button ff-setting-secondary" type="button" disabled={busy} onClick={()=>void run(()=>ownerId==='user'?syncWeiboOwnPosts(circleId):syncWeibo(circleId,ownerId))}><ArrowClockwise size={16} aria-hidden="true"/>同步最新微博</button>
            <button className="ff-setting-link" type="button" disabled={busy||binding.page===null} onClick={()=>void run(()=>syncWeibo(circleId,ownerId,true))}>載入更早微博</button></div>}
        </div>
        <button className="ff-settings-navigation" type="button" onClick={onConnect}><LinkSimple size={18} aria-hidden="true"/><span>管理微博連線<small>掃碼、連線狀態與隱私</small></span><ArrowRight size={17} aria-hidden="true"/></button>
        {ownerId!=='user'&&<fieldset className="ff-follow-options" disabled={busy}><legend>TA 關注誰</legend><p>只訂閱嗶嗶的新動態，不會修改微博關注列表。</p>
            <FriendFeedGroupedList items={authors.map(a=>({...a,searchText:a.name}))} groups={[{id:'__bibi_user__',name:'我',order:-1},...groups,{id:'__bibi_weibo__',name:'微博账号',order:Number.MAX_SAFE_INTEGER}]} label="主頁關注" disabled={busy} renderItem={a=><label className="ff-toggle-row" key={a.id}>
            <span>{a.name}</span><input type="checkbox" checked={followedAuthors(feed,ownerId).includes(a.id)} onChange={e=>void run(()=>saveFriendFollows(ownerId,e.target.checked?[...followedAuthors(feed,ownerId),a.id]:followedAuthors(feed,ownerId).filter(id=>id!==a.id)))}/></label>}/></fieldset>}
        {status&&<p className="ff-setting-status" role="status">{status}</p>}</div>
    </details>;
}

export function FriendFeedWeiboTimeline({feed,circleId,onConnect,showConnectionLink=true}:{feed:FriendFeedState;circleId:string;onConnect:()=>void;showConnectionLink?:boolean}) {
    const syncGroup=useId();
    const stream=feed.weiboStreams?.find(s=>s.circleId===circleId);
    const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
    const run=async(action:()=>Promise<void|WeiboSyncResult>)=>{if(busy)return;setBusy(true);setStatus('');try{const result=await action();setStatus(result?weiboSyncMessage(result):'设置已保存');}catch(e){setStatus(e instanceof Error?e.message:'同步失败');}finally{setBusy(false);}};
    return <details open className="friend-feed-profile-controls ff-disclosure"><summary><span>微博同步</span><small>{feed.syncLimit||50} 條</small><CaretDown size={16} aria-hidden="true"/></summary>
        <div className="ff-disclosure-body">
        <label className="ff-setting-field">微博首頁模式<select aria-label="微博首頁模式" value={resolveFriendFeedSettings(feed.settings).weiboHomeMode} disabled={busy} onChange={e=>void run(()=>saveWeiboHomeMode(e.target.value==='latest'?'latest':'default'))}>
            <option value="default">預設關注 · 重新整理換一批</option><option value="latest">最新關注 · 按時間排序</option></select></label>
        <p>預設關注保留微博推薦順序，重新整理重新讀取一批；最新關注讀取按時間排列的關注動態。獨立「微博首頁」保留所選順序，混合動態仍按釋出時間展示。</p>
        <p>模式只影響微博讀取與展示，不改變角色閱讀授權。第一次同步和翻歷史不會通知角色。</p>
        {showConnectionLink&&<button className="ff-settings-navigation" type="button" onClick={onConnect}><LinkSimple size={18} aria-hidden="true"/><span>管理微博連線<small>使用系統設定中的網路代理</small></span><ArrowRight size={17} aria-hidden="true"/></button>}
        <fieldset className="ff-sync-limit" disabled={busy}><legend>同步保留上限</legend><div>{[25,50,100,200].map(n=><label key={n}><input type="radio" name={syncGroup} checked={(feed.syncLimit||50)===n} onChange={()=>void run(()=>saveWeiboSyncLimit(n))}/><span>{n}<small> 條</small></span></label>)}</div></fieldset>
        <label className="ff-toggle-row"><span>加入微博關注流<small>同步我登入帳號關注的人</small></span><input aria-label="加入我登入帳號的微博關注流" type="checkbox" checked={!!stream?.enabled} disabled={busy} onChange={e=>void run(()=>setWeiboStream(circleId,e.target.checked))}/></label>
        <div className="ff-setting-actions"><button className="ff-setting-button ff-setting-primary" type="button" disabled={busy} onClick={()=>void run(async()=>{
            const bindings=(feed.weiboBindings||[]).filter(binding=>binding.enabled&&(binding.ownerId==='user'||feed.circles.find(c=>c.id===circleId)?.memberIds.includes(binding.ownerId)));
            if(!bindings.length&&!stream?.enabled)throw Error('尚未开启微博来源，请在「管理微博连接」同步微博首页，或绑定一个主页');
            const total:WeiboSyncResult={received:0,added:0,existing:0,hidden:0};
            const failures:string[]=[];
            for(const ownerId of [...bindings.map(b=>b.ownerId),...(stream?.enabled?['following']:[])]){
                try{const result=await syncWeibo(circleId,ownerId);
                    for(const key of ['received','added','existing','hidden'] as const)total[key]+=result[key];}
                catch(e){failures.push(`${ownerId==='user'?'我的微博':ownerId==='following'?'关注首页':'绑定主页'}：${e instanceof Error?e.message:'读取失败'}`);}
            }
            if(failures.length)throw Error(weiboSyncMessage(total)+'；'+failures.join('；'));
            return total;
        })}><ArrowClockwise size={16} aria-hidden="true"/>同步最新動態</button>{stream?.enabled&&<button className="ff-setting-link" type="button" disabled={busy||stream.cursor===null} onClick={()=>void run(()=>syncWeibo(circleId,'following',true))}>載入更早關注動態</button>}</div>
        {status&&<p className="ff-setting-status" role="status">{status}</p>}</div>
    </details>;
}
