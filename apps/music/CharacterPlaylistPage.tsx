import React, { useEffect, useRef, useState } from 'react';
import { DB } from '../../utils/db';
import type { CharacterProfile, CharPlaylist, CharPlaylistSong } from '../../types';
import { isImageValue } from '../../utils/blobRef';
import { youtubeTrackId, type MusicTrack } from '../../utils/youtubeMusic';
import { BokehBg, C, CoverArt, MizuHeader, TinyAvatar } from './MusicUI';

type Props = {
  characters: ReadonlyArray<Pick<CharacterProfile, 'id' | 'name' | 'avatar'>>;
  onBack: () => void;
  onPlayTrack: (track: MusicTrack) => Promise<boolean>;
  onPlayPlaylist: (tracks: MusicTrack[]) => Promise<boolean>;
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

/** 整單播放佇列：略過舊版（無有效 videoId）曲目，同一 videoId 只排一次，順序照歌單。 */
export function playlistPlayableTracks(songs: ReadonlyArray<CharPlaylistSong>): MusicTrack[] {
  const seen = new Set<string>();
  const tracks: MusicTrack[] = [];
  for (const song of songs) {
    const track = savedYouTubeTrack(song);
    if (!track || seen.has(track.videoId!)) continue;
    seen.add(track.videoId!);
    tracks.push(track);
  }
  return tracks;
}

// coverStyle 是 gradient-01~06 識別字（全站無既有色票對照），在此自建對照，
// 色調沿用雫主題的粉紫霧面；未知識別字落回 gradient-01。
const COVER_GRADIENTS: Record<string, string> = {
  'gradient-01': 'linear-gradient(135deg, #f4c2cf, #cfc3e8)',
  'gradient-02': 'linear-gradient(135deg, #a8d8f0, #cdc6e9)',
  'gradient-03': 'linear-gradient(135deg, #b5e3d0, #a8d8f0)',
  'gradient-04': 'linear-gradient(135deg, #f9d5b8, #f4c2cf)',
  'gradient-05': 'linear-gradient(135deg, #f6e7b8, #f9d5b8)',
  'gradient-06': 'linear-gradient(135deg, #b3a8ce, #807c9d)',
};
export function coverGradient(coverStyle: string | undefined): string {
  return COVER_GRADIENTS[coverStyle ?? ''] ?? COVER_GRADIENTS['gradient-01'];
}

type LoadState = { charId: string; kind: 'ready'; lists: CharPlaylist[] } | { charId: string; kind: 'error' };

export default function CharacterPlaylistPage({ characters, onBack, onPlayTrack, onPlayPlaylist, reserveYouTubeSpace }: Props) {
  const [preferredId, setPreferredId] = useState('');
  const selectedId = characters.some(char => char.id === preferredId) ? preferredId : (characters[0]?.id ?? '');
  const [loadState, setLoadState] = useState<LoadState>();
  const [reloadCount, setReloadCount] = useState(0);
  const [playError, setPlayError] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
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

  const runPlay = async (key: string, action: () => Promise<boolean>) => {
    if (playRequest.current) return;
    playRequest.current = true;
    setPendingKey(key);
    setPlayError(null);
    try {
      if (!await action()) setPlayError('無法開啟播放器，請再試一次。');
    } catch {
      setPlayError('無法開啟播放器，請再試一次。');
    } finally {
      playRequest.current = false;
      setPendingKey(null);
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
          <p className="mb-1.5 text-xs" style={{ color: C.muted }}>選擇角色</p>
          <div role="group" aria-label="選擇角色" className="flex gap-2 overflow-x-auto pb-1">
            {characters.map(char => {
              const selected = char.id === selectedId;
              return <button key={char.id} type="button" disabled={!!pendingKey} aria-pressed={selected}
                aria-label={`選擇角色 ${char.name}`} title={char.name}
                onClick={() => { setPlayError(null); setPreferredId(char.id); }}
                className="flex max-w-[168px] shrink-0 items-center gap-2 rounded-full py-1.5 pl-1.5 pr-3 disabled:opacity-50"
                style={{
                  color: C.text,
                  background: selected ? C.soft : 'rgba(255,255,255,0.8)',
                  border: `1px solid ${selected ? C.primary : C.faint + '66'}`,
                }}>
                <TinyAvatar avatar={char.avatar} name={char.name} size={24} ring={selected ? C.primary : C.sakura} />
                <span className="max-w-[104px] truncate text-sm">{char.name}</span>
              </button>;
            })}
          </div>
          {playError && <p role="alert" className="mt-3 text-sm" style={{ color: C.text }}>{playError}</p>}
          {!visibleState && <p role="status" className="mt-3 text-sm" style={{ color: C.muted }}>讀取歌單中…</p>}
          {visibleState?.kind === 'error' && <div className="mt-3 flex items-center gap-2 text-sm">
            <p role="alert">讀取歌單失敗。</p>
            <button type="button" className="underline" onClick={() => setReloadCount(n => n + 1)}>重試讀取</button>
          </div>}
          {visibleState?.kind === 'ready' && visibleState.lists.length === 0 &&
            <p role="status" className="mt-3 text-sm" style={{ color: C.muted }}>這位角色還沒有歌單。可以在本機私聊請他找一首歌並收藏。</p>}
          {visibleState?.kind === 'ready' && visibleState.lists.length > 0 &&
            <p className="mt-3 text-xs" style={{ color: C.muted }}>共 {visibleState.lists.length} 份歌單</p>}
          {visibleState?.kind === 'ready' && visibleState.lists.map(list => {
            const songs = list.songs ?? [];
            const playableTracks = playlistPlayableTracks(songs);
            const title = list.title || '未命名歌單';
            // 封面優先首曲 albumPic；coverStyle 若存的是圖（舊資料）也用它；
            // 都沒有或載入失敗時，CoverArt 兜底底色改用 coverStyle 漸層。
            const coverValue = songs[0]?.albumPic || (isImageValue(list.coverStyle) ? list.coverStyle : '');
            const playAllKey = `playlist:${list.id}`;
            return (
            <section key={list.id} className="mt-4 rounded-2xl bg-white/80 px-3 py-3" aria-label={title}>
              <div className="flex items-start gap-3">
                <CoverArt value={coverValue} iconSize={22}
                  className="h-14 w-14 shrink-0 rounded-2xl object-cover"
                  style={{ background: coverGradient(list.coverStyle) }} />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-sm font-semibold" title={title} style={{ color: C.text }}>{title}</h2>
                  {!!list.description && <p className="mt-0.5 line-clamp-2 break-words text-xs" title={list.description} style={{ color: C.muted }}>{list.description}</p>}
                  <p className="mt-1 text-xs" style={{ color: C.muted }}>{songs.length} 首 · {playableTracks.length} 首可播放</p>
                </div>
              </div>
              <button type="button" disabled={!playableTracks.length || !!pendingKey}
                aria-label={`整單播放 ${title}`}
                onClick={() => void runPlay(playAllKey, () => onPlayPlaylist(playableTracks))}
                className="mt-3 w-full rounded-full py-2 text-sm font-medium disabled:opacity-50"
                style={playableTracks.length
                  ? { color: 'white', background: C.primary }
                  : { color: C.muted, background: C.bgTint }}>
                {!playableTracks.length ? '沒有可播放的曲目' : pendingKey === playAllKey ? '開啟中…' : '整單播放'}
              </button>
              {!songs.length ? <p className="mt-2 text-xs" style={{ color: C.muted }}>這份歌單還沒有曲目。</p> :
                <ul className="mt-1 divide-y divide-slate-100">
                  {songs.map((song, index) => {
                    const track = savedYouTubeTrack(song);
                    const name = song.name || '未命名曲目';
                    return <li className="flex items-center gap-2.5 py-2" key={`${song.id}:${index}`}>
                      <CoverArt value={song.albumPic || ''} iconSize={16}
                        className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm" title={name} style={{ color: C.text }}>{name}</p>
                        {song.artists && <p className="truncate text-xs" title={song.artists} style={{ color: C.muted }}>{song.artists}</p>}
                      </div>
                      {track ? <button type="button" disabled={!!pendingKey} onClick={() => void runPlay(track.id, () => onPlayTrack(track))}
                        aria-label={`播放 ${name}`} className="shrink-0 rounded-full px-3 py-1 text-xs disabled:opacity-50"
                        style={{ color: C.primary, border: `1px solid ${C.primary}40` }}>
                        {pendingKey === track.id ? '開啟中…' : '播放'}
                      </button> : <span className="shrink-0 text-xs" style={{ color: C.muted }}>舊版曲目，無法播放</span>}
                    </li>;
                  })}
                </ul>}
            </section>
            );
          })}
        </>}
      </div>
    </div>
  );
}
