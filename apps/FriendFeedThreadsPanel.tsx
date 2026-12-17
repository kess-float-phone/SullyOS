import React, { useEffect, useRef, useState } from 'react';
import type { ThreadsPost } from '../types';
import { getLocalThreadsPosts, pullThreadsNow, refreshThreadsImage, syncThreadsFromWorker } from '../utils/threadsSync';
import type { ThreadsLocalReply } from '../utils/threadsLocalReply';
import FriendFeedThreadsImage from './FriendFeedThreadsImage';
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
            let syncFailed = false;
            if (refresh) await pullThreadsNow(workerUrl, workerToken);
            else if (workerUrl && workerToken) await syncThreadsFromWorker(workerUrl, workerToken).catch(() => { syncFailed = true; });
            if (generation !== version.current) return;
            const rows = await getLocalThreadsPosts(workerUrl);
            if (generation === version.current) {
                setPosts(rows);
                if (syncFailed && rows.length === 0) setError('讀取 Threads 失敗，請檢查連線後再試一次。');
            }
        } catch {
            if (generation === version.current) setError('讀取 Threads 失敗，請檢查連線後再試一次。');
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
                <p className="text-sm opacity-70">點「讓他回這篇」會把貼文文字交給既有對話模型。模型不會看到圖片或影片。回覆只留在這裡與角色私聊，不會發布到 Threads。</p>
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
            const isImage = post.mediaType?.toUpperCase() === 'IMAGE';
            const mediaType = (post.mediaType || '').toUpperCase();
            const emptyLabel = !post.text && !isImage
                ? post.mediaUrl && mediaType === 'CAROUSEL_ALBUM'
                    ? '這篇只有圖片'
                    : post.mediaUrl && mediaType === 'VIDEO'
                        ? '這篇只有影片'
                        : '這篇沒有文字'
                : null;
            const permalink = threadsPermalink(post.permalink);
            return <article key={post.id} className="space-y-2 rounded-xl border p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="rounded-full border px-2 py-0.5 text-xs">Threads</span>
                    <strong className="break-all">{post.username ? '@' + post.username : (post.account === 'her' ? '已授權帳號' : '公開帳號')}</strong>
                    {Number.isFinite(post.postedAt) && post.postedAt > 0 && <span className="text-xs opacity-70">{new Date(post.postedAt).toLocaleString('zh-TW')}</span>}
                </div>
                {(post.text || emptyLabel) && <p className="whitespace-pre-wrap break-words text-sm">{post.text || emptyLabel + (permalink && emptyLabel !== '這篇沒有文字' ? '，點原文查看。' : '。')}</p>}
                {isImage && <FriendFeedThreadsImage key={post.mediaUrl ?? ''} mediaUrl={post.mediaUrl}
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
                </div>
                {Object.hasOwn(replies, post.id) && <div className="rounded-lg border p-2 text-sm">
                    <strong>{replies[post.id].characterName} · 本機回覆</strong>
                    <p className="whitespace-pre-wrap break-words">{replies[post.id].text}</p>
                </div>}
                {replyErrors.has(post.id) && <p role="alert" className="text-sm text-red-700">沒有完成回覆。請確認角色與 API 設定，再試一次。</p>}
            </article>;
        })}
        {posts.length > limit && <button type="button" className="text-sm underline" onClick={() => setLimit(n => n + 20)}>顯示較早的貼文</button>}
    </section>;
}
