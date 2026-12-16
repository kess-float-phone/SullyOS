import React, { useEffect, useRef, useState } from 'react';
import type { ThreadsPost } from '../types';
import { getLocalThreadsPosts, pullThreadsNow } from '../utils/threadsSync';
import { threadsPermalink } from '../utils/threadsChatDraft';

interface Props {
    workerUrl: string;
    workerToken: string;
    characterName?: string;
    onDiscuss: (post: ThreadsPost) => void;
}

export default function FriendFeedThreadsPanel({ workerUrl, workerToken, characterName, onDiscuss }: Props) {
    const [posts, setPosts] = useState<ThreadsPost[]>([]);
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [limit, setLimit] = useState(20);
    const version = useRef(0);

    const load = async (refresh: boolean) => {
        const generation = ++version.current;
        setBusy(true);
        setError('');
        try {
            if (refresh) await pullThreadsNow(workerUrl, workerToken);
            const rows = await getLocalThreadsPosts();
            if (generation === version.current) setPosts(rows);
        } catch (e) {
            if (generation === version.current) setError(e instanceof Error ? e.message : '讀取 Threads 失敗');
        } finally {
            if (generation === version.current) { setReady(true); setBusy(false); }
        }
    };

    useEffect(() => {
        void load(false);
        return () => { version.current++; };
    }, [workerUrl, workerToken]);

    return <section aria-label="Threads 貼文" className="mx-auto w-full max-w-xl space-y-3 p-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
            <div>
                <h2 className="text-base font-semibold">Threads</h2>
                <p className="text-sm opacity-70">這裡只看貼文。點「跟他聊這篇」會加到{characterName ? `與 ${characterName} 的` : ''}私聊草稿，不會送出。</p>
            </div>
            <button type="button" className="rounded-full border px-3 py-1.5 text-sm disabled:opacity-50"
                disabled={busy || !workerUrl || !workerToken} onClick={() => void load(true)}>
                {busy ? '讀取中…' : '立即同步'}
            </button>
        </header>
        {error && <p role="alert" className="break-words text-sm text-red-700">{error}</p>}
        {ready && posts.length === 0 && !error && <p className="text-sm opacity-70">還沒有貼文。先按「立即同步」。</p>}
        {posts.slice(0, limit).map(post => {
            const permalink = threadsPermalink(post.permalink);
            return <article key={post.id} className="space-y-2 rounded-xl border p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="rounded-full border px-2 py-0.5 text-xs">Threads</span>
                    <strong className="break-all">{post.username ? '@' + post.username : (post.account === 'her' ? '讀取帳號' : '發布帳號')}</strong>
                    {Number.isFinite(post.postedAt) && post.postedAt > 0 && <span className="text-xs opacity-70">{new Date(post.postedAt).toLocaleString('zh-TW')}</span>}
                </div>
                <p className="whitespace-pre-wrap break-words text-sm">{post.text || '這篇沒有文字。'}</p>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                    {permalink && <a href={permalink} target="_blank" rel="noopener noreferrer" className="underline">在 Threads 看原文</a>}
                    <button type="button" disabled={!characterName} className="rounded-full border px-3 py-1 disabled:opacity-50"
                        aria-label={characterName ? '跟他聊這篇（' + characterName + '）' : '跟他聊這篇'}
                        onClick={() => onDiscuss(post)}>跟他聊這篇</button>
                </div>
            </article>;
        })}
        {posts.length > limit && <button type="button" className="text-sm underline" onClick={() => setLimit(n => n + 20)}>顯示較早的貼文</button>}
    </section>;
}
