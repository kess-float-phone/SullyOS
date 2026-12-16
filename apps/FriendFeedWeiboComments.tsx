import React, {useEffect, useRef, useState} from 'react';
import {ArrowClockwise} from '@phosphor-icons/react';
import type {FriendPost} from '../utils/friendFeed';
import {readWeiboConnection, syncWeiboComments} from '../utils/friendFeedWeibo';
import FriendFeedAvatar from './FriendFeedAvatar';

export default function FriendFeedWeiboComments({post,onReply,onProfile}:{post:FriendPost;onReply?:(id:string)=>void;onProfile?:(uid:string)=>void}) {
    const [busy,setBusy]=useState(false), [error,setError]=useState('');
    const active=useRef(true), running=useRef(false);
    async function load(older=false) {
        if(running.current)return;running.current=true;setBusy(true);setError('');
        try{await syncWeiboComments(post.id,older);}
        catch(e){if(active.current)setError(e instanceof Error?e.message:'暂时读不到原评论');}
        finally{running.current=false;if(active.current)setBusy(false);}
    }
    useEffect(()=>{active.current=true;
        if(!post.weiboComments && readWeiboConnection())void load();
        return()=>{active.current=false;};
    },[post.id]);
    const page=post.weiboComments;
    return <section className="ff-detail-discussion ff-original-comments" aria-label="微博原評論">
        <header><h2>微博原評論 <small>{page?.rows.length||0}</small></h2>
            <button aria-label="重新整理微博原評論" disabled={busy} onClick={()=>void load()}><ArrowClockwise size={18} className={busy?'friend-feed-spinner':''}/></button></header>
        <p className="ff-discussion-hint">按時間 · 角色預設看最近 10 條，接話留在本地討論。</p>
        {busy&&<p role="status" className="ff-discussion-hint">正在讀取微博原評論…</p>}
        {error&&<p role="alert" className="ff-discussion-hint">{error}</p>}
        {!page&&!busy&&!error&&<button className="ff-following-load" onClick={()=>void load()}>讀取微博原評論</button>}
        {page&&!page.rows.length&&<p className="ff-comments-empty">暫時沒有可讀取的原評論。</p>}
        {page?.rows.map(c=><article className="ff-detail-comment" key={c.id}>
            <FriendFeedAvatar name={c.authorName}/><div>{onProfile?<button className="ff-setting-link" onClick={()=>onProfile(c.authorId)}>{c.authorName}</button>:<strong>{c.authorName}</strong>}
                {c.parentId&&<small className="ff-discussion-hint"> · 樓中樓回覆</small>}
                <p>{c.text}</p><time>{new Date(c.createdAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>
                {onReply&&<button type="button" className="ff-comment-reply" aria-label={`在這裡回覆${c.authorName}的微博評論`} onClick={()=>onReply(c.id)}>在這裡回覆</button>}
            </div></article>)}
        {page?.cursor&&page.rows.length<200&&<button className="ff-following-load" disabled={busy} onClick={()=>void load(true)}>檢視更早的原評論</button>}
    </section>;
}
