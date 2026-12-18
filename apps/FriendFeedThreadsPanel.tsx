import React, { useEffect, useRef, useState } from 'react';
import type { ThreadsPost } from '../types';
import { fetchThreadsReplies, getLocalThreadsPosts, openLocalThreadsPosts, pullThreadsNow, refreshThreadsImage, type ThreadsReply } from '../utils/threadsSync';
import type { ThreadsLocalReply } from '../utils/threadsLocalReply';
import { threadsPostImageUrls } from '../utils/threadsImageUrl';
import FriendFeedThreadsImage, { workerReason } from './FriendFeedThreadsImage';
import FriendFeedImages from './FriendFeedImages';
import { threadsPermalink } from '../utils/threadsChatDraft';

interface Props {
    workerUrl: string;
    workerToken: string;
    canReply: boolean;
    onReply: (post: ThreadsPost) => Promise<ThreadsLocalReply>;
    onLoadReplies?: () => Promise<Record<string, ThreadsLocalReply>>;
    onSettings?: () => void;
    refreshRequest?: number;
}

/**
 * What a post with no text of its own is. Threads returns empty text for reposts (REPOST_FACADE),
 * video- or audio-only posts, and TEXT_POST with only a GIF, poll or link (Meta docs: GIFs and
 * polls come back as TEXT_POST). None of these are a sync failure.
 */
export function threadsEmptyLabel(mediaType: string): string {
    switch (mediaType.toUpperCase()) {
        case 'REPOST_FACADE': return '這篇是轉發的貼文';
        case 'VIDEO': return '這篇只有影片';
        case 'AUDIO': return '這篇只有語音';
        default: return '這篇沒有文字，可能只有 GIF、投票或連結';
    }
}

export default function FriendFeedThreadsPanel({ workerUrl, workerToken, canReply, onReply, onLoadReplies, onSettings, refreshRequest = 0 }: Props) {
    const [posts, setPosts] = useState<ThreadsPost[]>([]);
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [limit, setLimit] = useState(20);
    const version = useRef(0);
    const activeLoad = useRef(0);
    const lastRefreshRequest = useRef(refreshRequest);
    const [replies, setReplies] = useState<Record<string, ThreadsLocalReply>>(() => Object.create(null));
    const [replyErrors, setReplyErrors] = useState<ReadonlySet<string>>(new Set());
    const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
    const pendingIds = useRef(new Set<string>());
    const sourceVersion = useRef(0);
    type Comments = {state: 'loading'} | {state: 'error'; reason: string} | {state: 'open' | 'closed'; replies: ThreadsReply[]; more: boolean};
    const [comments, setComments] = useState<Record<string, Comments>>({});
    const toggleComments = async (post: ThreadsPost) => {
        const current = comments[post.id];
        if (current?.state === 'loading') return;
        if (current?.state === 'open' || current?.state === 'closed') {
            setComments(previous => ({...previous, [post.id]: {...current, state: current.state === 'open' ? 'closed' : 'open'}}));
            return;
        }
        const generation = sourceVersion.current;
        setComments(previous => ({...previous, [post.id]: {state: 'loading'}}));
        try {
            const loaded = await fetchThreadsReplies(workerUrl, workerToken, post.id);
            if (sourceVersion.current === generation) setComments(previous => ({...previous, [post.id]: {state: 'open', ...loaded}}));
        } catch (e) {
            // Show the Worker's own structured reason (old Worker, Meta refusal); never raw exception text.
            const reason = workerReason(e);
            if (sourceVersion.current === generation) setComments(previous => ({...previous, [post.id]: {state: 'error', reason}}));
        }
    };
    const reply = async (post: ThreadsPost) => {
        if (!canReply || pendingIds.current.has(post.id) || Object.hasOwn(replies, post.id)) return;
        const generation = sourceVersion.current;
        pendingIds.current.add(post.id);
        setPending(new Set(pendingIds.current));
        setReplyErrors(previous => new Set([...previous].filter(id => id !== post.id)));
        try {
            const answer = await onReply(post);
            if (sourceVersion.current === generation) setReplies(previous => ({...previous, [post.id]: answer}));
        } catch {
            if (sourceVersion.current === generation) setReplyErrors(previous => new Set([...previous, post.id]));
        } finally {
            if (sourceVersion.current === generation) {
                pendingIds.current.delete(post.id);
                setPending(new Set(pendingIds.current));
            }
        }
    };

    const load = async (refresh: boolean) => {
        if (activeLoad.current) return;
        const generation = ++version.current;
        activeLoad.current = generation;
        setBusy(true);
        setError('');
        try {
            // Opening the tab only shows what is on this device; only 立即同步 asks Threads for changes.
            let rows: ThreadsPost[];
            if (refresh) {
                await pullThreadsNow(workerUrl, workerToken);
                if (generation !== version.current) return;
                rows = await getLocalThreadsPosts(workerUrl);
            } else {
                let offline = false;
                rows = workerUrl && workerToken
                    ? await openLocalThreadsPosts(workerUrl, workerToken).catch(() => { offline = true; return getLocalThreadsPosts(workerUrl); })
                    : [];
                if (offline && rows.length === 0) throw new Error('offline');
            }
            if (generation === version.current) setPosts(rows);
        } catch {
            if (generation === version.current) setError(refresh
                ? '同步沒有完成（可能是 App 切到背景或連線中斷）。再按一次「立即同步」就好。'
                : '讀取 Threads 失敗，請檢查連線後再試一次。');
        } finally {
            if (activeLoad.current === generation) activeLoad.current = 0;
            if (generation === version.current) { setReady(true); setBusy(false); }
        }
    };

    useEffect(() => {
        setPosts([]);
        setReplies(Object.create(null));
        setReady(false);
        setPending(new Set());
        setReplyErrors(new Set());
        setComments({});
        pendingIds.current.clear();
        const generation = ++sourceVersion.current;
        void load(false);
        void onLoadReplies?.().then(rows => {
            if (sourceVersion.current === generation) setReplies(previous => ({...rows, ...previous}));
        }).catch(() => { /* Keep the feed usable if local reply history is unavailable. */ });
        return () => { version.current++; sourceVersion.current++; activeLoad.current = 0; };
    }, [workerUrl, workerToken]);

    useEffect(() => {
        if (lastRefreshRequest.current === refreshRequest) return;
        lastRefreshRequest.current = refreshRequest;
        void load(true);
    }, [refreshRequest]);

    return <section aria-label="Threads 貼文" className="mx-auto w-full max-w-xl space-y-3 p-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
            <div>
                <h2 className="text-base font-semibold">Threads</h2>
                <p className="text-sm opacity-70">點「讓他回這篇」會把貼文文字和圖片交給既有對話模型（有開識圖就先轉成文字描述），影片看不到。回覆只留在這裡與角色私聊，不會發布到 Threads。</p>
            </div>
            <div className="ff-setting-actions">
                <button type="button" className="ff-setting-button ff-setting-secondary"
                    disabled={busy || !workerUrl || !workerToken} onClick={() => void load(true)}>
                    {busy ? '讀取中…' : '立即同步'}
                </button>
                {onSettings&&<button type="button" className="ff-setting-link" onClick={onSettings}>連線設定</button>}
            </div>
        </header>
        {error && <p role="alert" className="break-words text-sm text-red-700">{error}</p>}
        {ready && posts.length === 0 && !error && <p className="text-sm opacity-70">還沒有貼文。先按「立即同步」。</p>}
        {posts.slice(0, limit).map(post => {
            const mediaType = (post.mediaType || '').toUpperCase();
            const images = threadsPostImageUrls(post);
            // Picture posts never get a text placeholder: the pictures are the content.
            const hasPictures = images.length > 0 || mediaType === 'IMAGE' || mediaType === 'CAROUSEL_ALBUM';
            const emptyLabel = !post.text && !hasPictures ? threadsEmptyLabel(mediaType) : null;
            const thread = comments[post.id];
            const permalink = threadsPermalink(post.permalink);
            return <article key={post.id} className="space-y-2 rounded-xl border p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="rounded-full border px-2 py-0.5 text-xs">Threads</span>
                    <strong className="break-all">{post.username ? '@' + post.username : (post.account === 'her' ? '已授權帳號' : '公開帳號')}</strong>
                    {Number.isFinite(post.postedAt) && post.postedAt > 0 && <span className="text-xs opacity-70">{new Date(post.postedAt).toLocaleString('zh-TW')}</span>}
                </div>
                {(post.text || emptyLabel) && <p className="whitespace-pre-wrap break-words text-sm">{post.text || emptyLabel + (permalink ? '，點原文查看。' : '。')}</p>}
                {hasPictures && <FriendFeedThreadsImage key={images.join('|')} mediaUrls={images} carousel={mediaType === 'CAROUSEL_ALBUM'}
                    onRefresh={post.account === 'her' && workerUrl && workerToken ? async () => {
                        const scope = sourceVersion.current;
                        const rows = await refreshThreadsImage(workerUrl, workerToken, post.id);
                        if (scope === sourceVersion.current) {
                            setPosts(rows);
                        }
                    } : undefined}/>}
                <div className="flex flex-wrap items-center gap-3 text-sm">
                    {permalink && <a href={permalink} target="_blank" rel="noopener noreferrer" className="underline">在 Threads 看原文</a>}
                    <button type="button" disabled={!canReply || pending.has(post.id) || Object.hasOwn(replies, post.id)}
                        className="rounded-full border px-3 py-1 disabled:opacity-50" onClick={() => void reply(post)}>
                        {pending.has(post.id) ? '回覆中…' : Object.hasOwn(replies, post.id) ? '已在本機回覆' : '讓他回這篇'}</button>
                    <button type="button" className="underline" disabled={thread?.state === 'loading' || !workerUrl || !workerToken}
                        aria-expanded={thread?.state === 'open'} onClick={() => void toggleComments(post)}>
                        {thread?.state === 'loading' ? '讀取留言中…' : thread?.state === 'open' ? '收起留言' : '看留言'}</button>
                </div>
                {Object.hasOwn(replies, post.id) && <div className="rounded-lg border p-2 text-sm">
                    <strong>{replies[post.id].characterName} · 本機回覆</strong>
                    <p className="whitespace-pre-wrap break-words">{replies[post.id].text}</p>
                </div>}
                {thread?.state === 'error' && <p role="alert" className="break-words text-sm text-red-700">{thread.reason ? `沒有讀到留言：${thread.reason}` : '沒有讀到留言，請稍後再按一次「看留言」。'}</p>}
                {thread?.state === 'open' && <div aria-label="留言" className="space-y-2 border-l-2 pl-3 text-sm">
                    {thread.replies.length === 0 && <p className="opacity-70">還沒有留言。</p>}
                    {thread.replies.map(item => <div key={item.id} className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                            <strong className="break-all">{item.username ? '@' + item.username : 'Threads 使用者'}</strong>
                            {item.postedAt > 0 && <span className="text-xs opacity-70">{new Date(item.postedAt).toLocaleString('zh-TW')}</span>}
                        </div>
                        {item.text && <p className="whitespace-pre-wrap break-words">{item.text}</p>}
                        {item.mediaUrls.length > 0 && <FriendFeedImages threads images={item.mediaUrls.map(url => ({url, thumbnail: url}))}/>}
                    </div>)}
                    {thread.more && <p className="opacity-70">只顯示前 50 則，其餘請在 Threads 看原文。</p>}
                </div>}
                {replyErrors.has(post.id) && <p role="alert" className="text-sm text-red-700">沒有完成回覆。請確認角色與 API 設定，再試一次。</p>}
            </article>;
        })}
        {posts.length > limit && <button type="button" className="text-sm underline" onClick={() => setLimit(n => n + 20)}>顯示較早的貼文</button>}
    </section>;
}
