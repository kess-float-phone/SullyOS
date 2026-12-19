/**
 * 聊天室裡的挑歌面板：挑歌卡「去挑一首」和 ＋ 號選單「一起聽」共用，選完留在聊天室。
 * 搜尋、歌曲列、收藏與歌單都沿用音樂 App 的元件和資料，這裡不另存。
 * 掛在外殼裡、層級低於 YouTube 播放器（z-54）：YouTube 不准任何東西蓋住播放器。
 */
import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMusic, type Song } from '../../context/MusicContext';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { useModalOpenMarker } from '../../utils/modalOpenMarker';
import { trackEvent } from '../../utils/analytics';
import { loadMyPlaylists, myPlaylistPlayableQueue, sortMyPlaylists } from '../../utils/myPlaylists';
import { musicTrackToSong, youtubeSearchItemToTrack } from '../../utils/youtubeMusic';
import { C, SearchBar, SongRow } from '../../apps/music/MusicUI';

const time = (seconds: number) => seconds > 0
    ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : '—';
const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** 播放器在上方時，面板從它下面開始，標題和搜尋列才不會被它擋住；放不下就照一般高度。 */
const sheetHeight = (): string => {
    const player = document.querySelector('[data-youtube-player-surface]')?.getBoundingClientRect();
    const room = player?.height ? window.innerHeight - player.bottom - 8 : 0;
    return room >= 240 ? `min(55%, ${Math.floor(room)}px)` : '55%';
};

const ListenSongPicker: React.FC<{ charName: string; onPick: (song: Song) => void; onClose: () => void }> = ({ charName, onPick, onClose }) => {
    const { cfg, current, queue, searchYouTubeTracks } = useMusic();
    const canSearch = cfg.onlineSource !== 'apple-music';
    const [keyword, setKeyword] = useState('');
    const [results, setResults] = useState<Song[] | null>(null);
    const [searching, setSearching] = useState(false);
    const [notice, setNotice] = useState('');
    const [height] = useState(sheetHeight);
    const lists = useMemo(() => sortMyPlaylists(loadMyPlaylists())
        .map(list => ({ id: list.id, title: list.title, songs: myPlaylistPlayableQueue(list.songs) }))
        .filter(list => list.songs.length > 0), []);
    // 最近放過的在佇列尾端，倒過來先看到。
    const recent = useMemo(() => [...queue].reverse().slice(0, 30), [queue]);
    useModalOpenMarker(true);
    useLocalBackHandler(() => { onClose(); return true; }, 40);

    const search = async () => {
        const query = keyword.trim();
        if (!query || searching) return;
        setSearching(true); setNotice('');
        trackEvent('搜索一首歌');
        try {
            const items = await searchYouTubeTracks(query);
            setResults(items.map(item => musicTrackToSong(youtubeSearchItemToTrack(item))));
            if (!items.length) setNotice('找不到');
        } catch (error) {
            setNotice(`搜尋失敗：${error instanceof Error ? error.message : String(error)}`);
        } finally { setSearching(false); }
    };
    const section = (title: string, songs: Song[]) => songs.length > 0 && <section key={title}>
        <h3 className="px-3 pb-1 pt-2 text-xs font-semibold" style={{ color: C.muted }}>{title}</h3>
        {songs.map(song => <SongRow key={song.id} name={song.name} artists={song.artists} album={song.album}
            albumPic={song.albumPic} duration={time(song.duration)} isVip={false} isActive={current?.id === song.id}
            onClick={() => { onPick(song); onClose(); }} />)}
    </section>;

    return createPortal(
        <div className="absolute inset-0 z-[53] flex items-end" role="dialog" aria-modal="true" aria-label={`挑一首和${charName}一起聽`}
            style={{ background: 'rgba(40,36,60,0.35)' }} onPointerDown={stop} onTouchStart={stop} onTouchEnd={stop} onContextMenu={stop}
            onClick={e => { e.stopPropagation(); onClose(); }}>
            <div className="flex w-full flex-col overflow-hidden rounded-t-3xl pt-4 text-slate-800"
                style={{ height, background: C.bg, paddingBottom: 'var(--safe-bottom, 0px)' }} onClick={stop}>
                <div className="flex shrink-0 items-center gap-2 px-5">
                    <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" style={{ color: C.text }}>挑一首和{charName}一起聽</h2>
                    <button type="button" aria-label="關閉" onClick={onClose} className="shrink-0 rounded-full px-2 py-1 text-sm" style={{ color: C.muted }}>✕</button>
                </div>
                {canSearch && <div className="shrink-0"><SearchBar value={keyword} onChange={setKeyword} searching={searching} onSearch={() => { void search(); }} /></div>}
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
                    {notice && <p role="status" className="px-3 py-2 text-xs" style={{ color: C.muted }}>{notice}</p>}
                    {results?.length ? section('搜尋結果', results) : <>
                        {section('最近', recent)}
                        {lists.map(list => section(list.title, list.songs))}
                        {!recent.length && !lists.length && !notice && <p className="py-8 text-center text-xs" style={{ color: C.muted }}>
                            {canSearch ? '搜一首想聽的歌' : '先到音樂 App 搜尋 Apple Music，或把歌加入歌單'}</p>}
                    </>}
                </div>
            </div>
        </div>,
        document.querySelector('.sully-shell-content') ?? document.body,
    );
};

export default ListenSongPicker;
