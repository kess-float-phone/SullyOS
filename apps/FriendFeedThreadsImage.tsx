import React, {useRef, useState} from 'react';
import FriendFeedImages from './FriendFeedImages';

/** A Worker's own error message (it carries a code); other exceptions stay generic so no raw text leaks. */
export function workerReason(e: unknown): string {
    const code = e instanceof Error ? (e as Error & {code?: unknown}).code : undefined;
    return typeof code === 'string' && code && e instanceof Error ? e.message : '';
}

/** One Threads post's pictures (single or carousel) in the shared feed grid and viewer. */
export default function FriendFeedThreadsImage({mediaUrls, onRefresh, carousel = false}: {mediaUrls: string[]; onRefresh?: () => Promise<void>; carousel?: boolean}) {
    const [failed, setFailed] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [retried, setRetried] = useState(0);
    const [error, setError] = useState('');
    const pending = useRef(false);
    async function refresh() {
        if (!onRefresh || pending.current) return;
        pending.current = true;
        setRefreshing(true);
        setError('');
        try {
            await onRefresh();
            setFailed(false);
            setRetried(n => n + 1);
        } catch (e) {
            setError(workerReason(e) || 'Threads 沒有提供可用的圖片，請試著開啟原文。');
        } finally {
            setRefreshing(false);
            pending.current = false;
        }
    }
    return <>
        <FriendFeedImages key={retried} threads images={mediaUrls.map(url => ({url, thumbnail: url}))}
            onUnavailable={() => setFailed(true)}/>
        {onRefresh && (failed || !mediaUrls.length) && <button type="button" className="text-sm underline" disabled={refreshing}
            onClick={() => void refresh()}>{refreshing ? '重新載入中…' : '重新載入圖片'}</button>}
        {error && <p role="status" className="break-words text-sm opacity-70">圖片沒有重新載入：{error}</p>}
        {error && carousel && !mediaUrls.length && <p className="text-sm opacity-70">這篇是多圖貼文，但還沒有拿到各張圖片的網址。Worker 若還沒更新到支援多圖的版本，請先更新 Worker，再按「立即同步」。</p>}
    </>;
}
