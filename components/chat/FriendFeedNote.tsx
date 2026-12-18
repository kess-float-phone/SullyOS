import React from 'react';
import {ChatCircle} from '@phosphor-icons/react';
import type {FriendFeedCommentNote} from '../../utils/friendFeedEmotion';
import './friendFeedNote.css';

/** A quiet timeline annotation: one preview line, details only when requested. */
export function FriendFeedNote({note}: {note: FriendFeedCommentNote}) {
    if(note.kind==='identity')return <details className="sully-chat-card-face friend-feed-note">
        <summary><ChatCircle size={13} aria-hidden="true"/><span>嗶嗶 · 認出了一個帳號</span><small>展開</small><span className="friend-feed-note-preview">{note.comment}</span></summary>
        <div className="friend-feed-note-detail"><p>{note.comment}</p><p><span>確認依據</span>{note.postExcerpt}</p></div>
    </details>;
    return <details className="sully-chat-card-face friend-feed-note">
        <summary><ChatCircle size={13} aria-hidden="true"/><span>嗶嗶 · {note.kind === 'repost' ? '轉發了真實貼文' : note.kind === 'post' ? '發了條動態' : note.kind === 'replied' ? '評論被回覆' : note.kind === 'received' ? '收到新評論' : '留了句評論'}</span><small>展開</small>
            <span className="friend-feed-note-preview">{note.kind === 'post' || note.kind === 'repost' ? note.postExcerpt : note.comment}</span></summary>
        <div className="friend-feed-note-detail">
            {note.accountName && <p><span>使用的帳號</span>{note.accountName}</p>}
            <p><span>{note.kind&&note.kind!=='replied' ? '你釋出的動態' : `${note.postAuthor}的動態`}</span>{note.postExcerpt}</p>
            {note.replyTo && <p><span>回應的評論</span>{note.replyTo}</p>}
            {note.kind !== 'post' && note.kind !== 'repost' && <p><span>{note.kind === 'received'||note.kind==='replied' ? '收到的評論' : '已釋出的評論'}</span>{note.comment}</p>}
            {note.source && <p><span>原帖 · {note.source.author}</span>{note.source.text}</p>}
        </div>
    </details>;
}
