/**
 * T-34：角色請她挑歌（music_offer_pick）時留在聊天裡的卡片。
 * 點一下在聊天室裡挑歌（ListenSongPicker），選完留在聊天室。只有卡片對應的那筆邀請還有效（同一個角色、同一個時間、10 分鐘內、
 * 沒被別的角色覆蓋、App 沒重開）才寫「選好就會一起聽」；否則說明這次邀請已結束，不再承諾加入。
 */
import React, { useEffect, useState } from 'react';
import { useOptionalMusic, type Song } from '../../context/MusicContext';
import ListenSongPicker from './ListenSongPicker';
import { PENDING_LISTEN_INVITE_TTL_MS, type PendingListenInvite } from '../../utils/listenTogether';

export function listenPickCardState(
    charId: string,
    inviteAt: number | undefined,
    pending: PendingListenInvite | null,
    listeningWith: readonly string[],
    now = Date.now(),
): 'active' | 'joined' | 'ended' {
    if (inviteAt != null && pending && pending.charId === charId && pending.by === 'character'
        && pending.at === inviteAt && now - pending.at <= PENDING_LISTEN_INVITE_TTL_MS) return 'active';
    return listeningWith.includes(charId) ? 'joined' : 'ended';
}

const ListenPickCard: React.FC<{ charId: string; charName: string; inviteAt?: number }> = ({ charId, charName, inviteAt }) => {
    const [picking, setPicking] = useState(false);
    const music = useOptionalMusic();
    const pendingListenInvite = music?.pendingListenInvite ?? null;
    const listeningTogetherWith = music?.listeningTogetherWith ?? [];
    const [now, setNow] = useState(() => Date.now());
    const state = listenPickCardState(charId, inviteAt, pendingListenInvite, listeningTogetherWith, now);
    // 有效時排一次到期重繪，10 分鐘一到卡片自己改口。
    useEffect(() => {
        if (state !== 'active' || !pendingListenInvite) return;
        const wait = pendingListenInvite.at + PENDING_LISTEN_INVITE_TTL_MS - Date.now() + 50;
        const timer = setTimeout(() => setNow(Date.now()), Math.max(0, wait));
        return () => clearTimeout(timer);
    }, [state, pendingListenInvite]);
    const name = charName || 'Ta';
    const pick = (song: Song) => {
        if (!music) return;
        // 卡片那筆邀請還在：歌一換他就自己加入；已經作廢就當作她重新邀他。
        if (music.current?.id === song.id) {
            if (state === 'active') music.addListeningPartner(charId);
            else music.inviteListeningPartner(charId);
            if (!music.playing) music.togglePlay();
            return;
        }
        if (state !== 'active') music.requestListenInviteAfterPick(charId);
        void music.playSong(song);
    };
    const subtitle = state === 'active' ? `選好一首，${name} 就會一起聽`
        : state === 'joined' ? `${name} 正在和你一起聽`
        : '這次邀請已經結束了';
    return (<>
        <button
            type="button"
            onClick={(e) => { e.stopPropagation(); if (music) setPicking(true); }}
            className="sully-chat-card-face w-64 rounded-2xl overflow-hidden shadow-sm border text-left active:opacity-90 transition-opacity"
            style={{ borderColor: 'var(--hub-listen-line, #f3d9e6)', background: 'var(--hub-listen-face, linear-gradient(135deg, #fff2f7 0%, #f5edff 55%, #eaf1ff 100%))' }}
        >
            <div className="px-3 pt-3 pb-2">
                <div className="text-[9px] tracking-[0.3em] uppercase font-semibold" style={{ color: 'var(--hub-listen-label, #9c6fc2)', opacity: 0.8 }}>
                    Listening Together
                </div>
                <div className="mt-1 text-sm font-bold leading-snug" style={{ color: 'var(--hub-listen-title, #2a1f4d)', fontFamily: `'Noto Serif','Georgia',serif` }}>
                    {name} 想聽你挑的歌
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hub-listen-text, #6b5b8f)' }} data-testid="listen-pick-subtitle">
                    {subtitle}
                </div>
            </div>
            <div className="mx-3 mb-3 flex items-center justify-center gap-1.5 rounded-xl py-2 text-[13px] font-semibold text-white"
                style={{ background: 'linear-gradient(135deg, #ff8fb8, #a98bff)' }}>
                <span aria-hidden>♪</span> {state === 'active' ? '去挑一首' : '再挑一首'}
            </div>
        </button>
        {picking && <ListenSongPicker charName={name} onPick={pick} onClose={() => setPicking(false)} />}
    </>);
};

export default ListenPickCard;
