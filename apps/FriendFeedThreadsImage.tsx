import React, {useRef, useState} from 'react';
import FriendFeedImages from './FriendFeedImages';

/** One Threads post's pictures (single or carousel) in the shared feed grid and viewer. */
export default function FriendFeedThreadsImage({mediaUrls, onRefresh}: {mediaUrls: string[]; onRefresh?: () => Promise<void>}) {
    const [failed, setFailed] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [retried, setRetried] = useState(0);
    const [error, setError] = useState(false);
    const pending = useRef(false);
    async function refresh() {
        if (!onRefresh || pending.current) return;
        pending.current = true;
        setRefreshing(true);
        setError(false);
        try {
            await onRefresh();
            setFailed(false);
            setRetried(n => n + 1);
        } catch {
            setError(true);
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
        {error && <p role="status" className="text-sm opacity-70">Threads 沒有提供可用的圖片，請試著開啟原文。</p>}
    </>;
}
