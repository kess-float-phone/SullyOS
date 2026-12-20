/**
 * T-34：角色自己挑了一首（music_search_and_play / music_play）時留在聊天裡的卡片。
 * 手機瀏覽器擋沒有點擊的有聲播放（YouTube IFrame API 的 onAutoplayBlocked），所以角色只負責挑：
 * 她按「一起聽」才開始播，播起來後角色加入一起聽；按「不要這首」，下一輪告訴角色她沒選這首。
 * 「不要」寫回這則訊息的 metadata，重開聊天也不會再問。
 */
import React, { useState } from 'react';
import { loadMusicHooks, useOptionalMusic } from '../../context/MusicContext';
import { DB } from '../../utils/db';
import { clearMusicActionMiss, noteMusicActionMiss } from '../../utils/listenTogether';
import type { MusicTrack } from '../../utils/youtubeMusic';

export type ListenOfferState = 'open' | 'together' | 'declined';

export function listenOfferCardState(
    charId: string,
    videoId: string | undefined,
    declined: boolean,
    currentVideoId: string | undefined,
    listeningWith: readonly string[],
): ListenOfferState {
    if (videoId && currentVideoId === videoId && listeningWith.includes(charId)) return 'together';
    return declined ? 'declined' : 'open';
}

const ListenOfferCard: React.FC<{
    messageId?: number; charId: string; charName: string; track: MusicTrack; declined?: boolean;
}> = ({ messageId, charId, charName, track, declined: declinedAtLoad }) => {
    const music = useOptionalMusic();
    const [declined, setDeclined] = useState(!!declinedAtLoad);
    const [busy, setBusy] = useState(false);
    const state = listenOfferCardState(charId, track.videoId, declined, music?.current?.videoId,
        music?.listeningTogetherWith ?? []);
    const name = charName || 'Ta';

    const accept = async (e: React.MouseEvent) => {
        e.stopPropagation();
        const hooks = loadMusicHooks();
        if (!hooks?.queueYoutubeTrack || busy) return;
        setBusy(true);
        try {
            // 在點擊裡開播（瀏覽器才認這是使用者的動作）；播起來那一刻角色加入。
            if (await hooks.queueYoutubeTrack(track, { autoplay: true })) {
                hooks.listenTogetherOnTrack?.(charId, track);
                if (declined) { setDeclined(false); clearMusicActionMiss(charId); }
            }
        } finally { setBusy(false); }
    };
    const decline = (e: React.MouseEvent) => {
        e.stopPropagation();
        setDeclined(true);
        noteMusicActionMiss(charId, '放歌一起聽', `她沒選你挑的《${track.title}》`);
        if (messageId != null) void DB.updateMessageMetadata(messageId, prev => ({ ...prev, offerDeclined: true })).catch(() => {});
    };

    return (
        <div className="sully-chat-card-face w-64 rounded-2xl overflow-hidden shadow-sm border"
            style={{ borderColor: 'var(--hub-listen-line, #f3d9e6)', background: 'var(--hub-listen-face, linear-gradient(135deg, #fff2f7 0%, #f5edff 55%, #eaf1ff 100%))' }}>
            <div className="flex gap-3 px-3 pt-3">
                {track.coverUrl
                    ? <img src={track.coverUrl} alt="" referrerPolicy="no-referrer" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
                    : <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg text-white"
                        style={{ background: 'linear-gradient(135deg, #8b7ab8 0%, #6b95c7 100%)' }}>♪</div>}
                <div className="min-w-0">
                    <div className="text-[9px] tracking-[0.3em] uppercase font-semibold" style={{ color: 'var(--hub-listen-label, #9c6fc2)', opacity: 0.8 }}>
                        Listening Together
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hub-listen-text, #6b5b8f)' }}>{name} 挑了這首</div>
                    <div className="text-sm font-bold leading-snug line-clamp-2" style={{ color: 'var(--hub-listen-title, #2a1f4d)', fontFamily: `'Noto Serif','Georgia',serif` }}>
                        {track.title || '未命名'}
                    </div>
                    <div className="text-[10px] truncate" style={{ color: 'var(--hub-listen-text, #6b5b8f)' }}>{track.artist || '—'}</div>
                </div>
            </div>
            <div className="p-3" data-testid="listen-offer-state">
                {state === 'together'
                    ? <div className="rounded-xl py-2 text-center text-[13px] font-semibold" style={{ color: 'var(--hub-listen-strong, #5a49a8)', background: 'rgba(195,178,255,0.25)' }}>
                        正在和 {name} 一起聽
                    </div>
                    : state === 'declined'
                    ? <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--hub-listen-muted, #a89bc5)' }}>
                        <span>沒選這首</span>
                        <button type="button" onClick={accept} disabled={busy} className="font-semibold" style={{ color: 'var(--hub-listen-strong, #7a5db0)' }}>還是聽</button>
                    </div>
                    : <div className="flex gap-2">
                        <button type="button" onClick={accept} disabled={busy}
                            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2 text-[13px] font-semibold text-white active:opacity-80 disabled:opacity-60"
                            style={{ background: 'linear-gradient(135deg, #ff8fb8, #a98bff)' }}>
                            <span aria-hidden>▶</span> 一起聽
                        </button>
                        <button type="button" onClick={decline}
                            className="rounded-xl border px-3 py-2 text-[13px] font-semibold active:opacity-80"
                            style={{ borderColor: 'var(--hub-listen-line, #e0d9f0)', color: 'var(--hub-listen-text, #6b5b8f)' }}>
                            不要這首
                        </button>
                    </div>}
            </div>
        </div>
    );
};

export default ListenOfferCard;
