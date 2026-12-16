import React, { useEffect, useRef, useState } from 'react';
import { DB } from '../../utils/db';
import type { CharacterProfile, CharPlaylist, CharPlaylistSong } from '../../types';
import { youtubeTrackId, type MusicTrack } from '../../utils/youtubeMusic';
import { BokehBg, C, MizuHeader } from './MusicUI';

type Props = {
  characters: ReadonlyArray<Pick<CharacterProfile, 'id' | 'name'>>;
  onBack: () => void;
  onPlayTrack: (track: MusicTrack) => Promise<boolean>;
  reserveYouTubeSpace?: boolean;
};

export function savedYouTubeTrack(song: CharPlaylistSong): MusicTrack | null {
  const videoId = song.videoId;
  if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
  return {
    id: youtubeTrackId(videoId), videoId, source: 'youtube',
    title: song.name || 'YouTube 影片', artist: song.artists || '',
    coverUrl: song.albumPic || undefined,
    duration: Number.isFinite(song.duration) && song.duration > 0 ? song.duration : undefined,
  };
}

type LoadState = { charId: string; kind: 'ready'; lists: CharPlaylist[] } | { charId: string; kind: 'error' };

export default function CharacterPlaylistPage({ characters, onBack, onPlayTrack, reserveYouTubeSpace }: Props) {
  const [preferredId, setPreferredId] = useState('');
  const selectedId = characters.some(char => char.id === preferredId) ? preferredId : (characters[0]?.id ?? '');
  const [loadState, setLoadState] = useState<LoadState>();
  const [reloadCount, setReloadCount] = useState(0);
  const [playError, setPlayError] = useState<string | null>(null);
  const [pendingTrack, setPendingTrack] = useState<string | null>(null);
  const playRequest = useRef(false);

  useEffect(() => {
    if (!selectedId) return;
    let revision = 0;
    const load = async () => {
      const currentRevision = ++revision;
      try {
        const character = await DB.getCharacter(selectedId);
        if (currentRevision !== revision) return;
        setLoadState({ charId: selectedId, kind: 'ready', lists: character?.musicProfile?.playlists ?? [] });
      } catch {
        if (currentRevision === revision) setLoadState({ charId: selectedId, kind: 'error' });
      }
    };
    void load();
    const updated = (event: Event) => {
      if ((event as CustomEvent<{charId?: string}>).detail?.charId === selectedId) void load();
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('char-music-profile-updated', updated);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      ++revision;
      window.removeEventListener('char-music-profile-updated', updated);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [selectedId, reloadCount]);

  const play = async (track: MusicTrack) => {
    if (playRequest.current) return;
    playRequest.current = true;
    setPendingTrack(track.id);
    setPlayError(null);
    try {
      if (!await onPlayTrack(track)) setPlayError('無法開啟播放器，請再試一次。');
    } catch {
      setPlayError('無法開啟播放器，請再試一次。');
    } finally {
      playRequest.current = false;
      setPendingTrack(null);
    }
  };

  const visibleState = loadState?.charId === selectedId ? loadState : undefined;
  return (
    <div className="relative flex h-full flex-col" style={{ background: C.bg }}>
      <BokehBg />
      <MizuHeader title="角色歌單" onBack={onBack} />
      <div className="relative z-10 min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        {reserveYouTubeSpace && <div aria-hidden="true" className="shrink-0" style={{ height: 246 }} />}
        <p className="mb-3 text-xs" style={{ color: C.muted }}>這是角色存在這臺裝置的歌單，不會改你的 YouTube 歌單。</p>
        {!selectedId ? <p role="status" className="text-sm" style={{ color: C.muted }}>還沒有可以檢視的角色。</p> : <>
          <label className="flex flex-col gap-1 text-xs" style={{ color: C.muted }}>
            選擇角色
            <select value={selectedId} onChange={event => { setPlayError(null); setPreferredId(event.target.value); }}
              disabled={!!pendingTrack}
              className="rounded-xl px-3 py-2 text-sm" style={{ color: C.text, background: 'white' }}>
              {characters.map(char => <option key={char.id} value={char.id}>{char.name}</option>)}
            </select>
          </label>
          {playError && <p role="alert" className="mt-3 text-sm" style={{ color: C.text }}>{playError}</p>}
          {!visibleState && <p role="status" className="mt-3 text-sm" style={{ color: C.muted }}>讀取歌單中…</p>}
          {visibleState?.kind === 'error' && <div className="mt-3 flex items-center gap-2 text-sm">
            <p role="alert">讀取歌單失敗。</p>
            <button type="button" className="underline" onClick={() => setReloadCount(n => n + 1)}>重試讀取</button>
          </div>}
          {visibleState?.kind === 'ready' && visibleState.lists.length === 0 &&
            <p role="status" className="mt-3 text-sm" style={{ color: C.muted }}>這位角色還沒有歌單。可以在本機私聊請他找一首歌並收藏。</p>}
          {visibleState?.kind === 'ready' && visibleState.lists.map(list => (
            <section key={list.id} className="mt-4 rounded-2xl bg-white/80 px-3 py-2" aria-label={list.title || '未命名歌單'}>
              <h2 className="break-words text-sm font-semibold" style={{ color: C.text }}>{list.title || '未命名歌單'}</h2>
              {!!list.description && <p className="break-words text-xs" style={{ color: C.muted }}>{list.description}</p>}
              {!list.songs?.length ? <p className="mt-1 text-xs" style={{ color: C.muted }}>這份歌單還沒有曲目。</p> :
                <ul className="divide-y divide-slate-100">
                  {list.songs.map((song, index) => {
                    const track = savedYouTubeTrack(song);
                    const name = song.name || '未命名曲目';
                    return <li className="flex items-center gap-2 py-2" key={`${song.id}:${index}`}>
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm" style={{ color: C.text }}>{name}</p>
                        {song.artists && <p className="break-words text-xs" style={{ color: C.muted }}>{song.artists}</p>}
                      </div>
                      {track ? <button type="button" disabled={!!pendingTrack} onClick={() => void play(track)}
                        aria-label={`播放 ${name}`} className="shrink-0 rounded-full px-3 py-1 text-xs disabled:opacity-50"
                        style={{ color: C.primary, border: `1px solid ${C.primary}40` }}>
                        {pendingTrack === track.id ? '開啟中…' : '播放'}
                      </button> : <span className="shrink-0 text-xs" style={{ color: C.muted }}>舊版曲目，無法播放</span>}
                    </li>;
                  })}
                </ul>}
            </section>
          ))}
        </>}
      </div>
    </div>
  );
}
