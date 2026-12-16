import React from 'react';
import {Bell} from '@phosphor-icons/react';
import type {FriendFeedState} from '../utils/friendFeed';
import {friendUserInbox} from '../utils/friendFeedInbox';

export function FriendFeedInboxButton({unread,onClick}:{unread:number;onClick:()=>void}){
    return <button type="button" className="ff-inbox-button" aria-label={`互動提醒${unread?`，${unread} 条未读`:''}`} onClick={onClick}><Bell size={21}/>{unread>0&&<span>{unread>99?'99+':unread}</span>}</button>;
}
export default function FriendFeedInbox({feed,onOpen,onReadAll}:{feed:FriendFeedState;onOpen:(postId:string,commentId:string)=>void;onReadAll:(ids:string[])=>void}){
    const rows=friendUserInbox(feed),unread=rows.filter(r=>!r.notice.read);
    return <section className="ff-inbox" aria-label="嗶嗶互動提醒"><header><h2>有人接你的話啦</h2><button type="button" disabled={!unread.length} onClick={()=>onReadAll(unread.map(r=>r.notice.id))}>全部已讀</button></header>
        <p>評論你的動態，或回覆你的評論，都會留在這裡。只看提醒不會呼叫 API。</p>
        {!rows.length&&<p className="friend-feed-empty">還沒有新互動，先去廣場逛逛吧。</p>}
        {rows.map(({notice,post,comment})=><button key={notice.id} type="button" className="ff-inbox-item" data-unread={!notice.read} onClick={()=>onOpen(post.id,comment.id)}>
            <strong>{comment.authorName}<span>{notice.kind==='reply'?'回覆了你的評論':'評論了你的動態'}</span>{!notice.read&&<i aria-label="未讀"/>}</strong>
            <p>{comment.text}</p><blockquote>{notice.kind==='reply'?comment.localReply?.text:post.text||'圖片動態'}</blockquote>
            <time>{new Date(notice.createdAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>
        </button>)}
    </section>;
}
