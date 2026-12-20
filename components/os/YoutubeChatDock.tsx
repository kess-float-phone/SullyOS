/**
 * 聊天室裡的一起聽卡片：影片本體仍是 PhoneShell 那一個播放器，這裡只有
 * 1. 聊天室頂欄下方的空位（播放器停靠過來，訊息從它下面開始，不會被蓋住）；
 * 2. 影片右邊的歌名、跟著唱的兩三行歌詞和按鈕。收藏、歌單、歌詞都用音樂 App 現成的資料。
 */
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ArrowsOutSimple, Heart, MicrophoneStage, Minus, Pause, Play, Playlist, ArrowClockwise, X } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useMusic } from '../../context/MusicContext';
import { AppID } from '../../types';
import { trackEvent } from '../../utils/analytics';
import { useModalOpenMarker } from '../../utils/modalOpenMarker';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { isPlayerLiked, loadMyPlaylists, myPlaylistSongFromSong, saveMyPlaylists, setFavoriteSong, type MyPlaylistSong } from '../../utils/myPlaylists';
import { getChatDockHeight, requestMusicReturnToChat, setChatDockSlot, subscribeChatDock } from '../../utils/musicPlayerSurface';
import { centerActiveLyric } from '../../utils/lyricScroll';
import { C as MUSIC } from '../../apps/music/MusicUI';
import { AddToMyPlaylistSheet } from '../../apps/music/MyPlaylistsPage';

/** 預設沿用音樂 App 的配色；聊天介面是深色時，由外層設定 --chat-dock-* 換色。 */
export const DOCK_COLORS = {
  bg: `var(--chat-dock-bg, ${MUSIC.bg})`,
  line: `var(--chat-dock-line, ${MUSIC.bgTint})`,
  text: `var(--chat-dock-text, ${MUSIC.text})`,
  muted: `var(--chat-dock-muted, ${MUSIC.muted})`,
  faint: `var(--chat-dock-muted, ${MUSIC.faint})`,
  primary: `var(--chat-dock-primary, ${MUSIC.primary})`,
};
const C = DOCK_COLORS;

/** 聊天室頂欄下方的空位；沒在放 YouTube 時高度是 0。 */
export const YoutubeChatDockSlot: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  const height = useSyncExternalStore(subscribeChatDock, getChatDockHeight, getChatDockHeight);
  useLayoutEffect(() => {
    setChatDockSlot(ref.current);
    return () => setChatDockSlot(null);
  }, []);
  return <div ref={ref} data-youtube-chat-slot aria-hidden="true" className="mx-3 shrink-0" style={{ height, marginTop: height ? 8 : 0 }} />;
};

const iconButton = 'flex h-10 min-w-0 flex-1 items-center justify-center rounded-full active:opacity-60';

const LYRIC_MASK = 'linear-gradient(to bottom, transparent, black 24%, black 76%, transparent)';

/** 和音樂 App 一樣跟著捲動的歌詞；框高剛好看得到前一句、這一句、下一句。 */
const DockLyrics: React.FC<{ lines: { text: string }[]; active: number }> = ({ lines, active }) => {
  const boxRef = useRef<HTMLSpanElement>(null);
  useEffect(() => { centerActiveLyric(boxRef.current, active); }, [active, lines]);
  return <span ref={boxRef} data-chat-dock-lyric className="no-scrollbar block h-full w-full overflow-y-auto overscroll-contain"
    style={{ maskImage: LYRIC_MASK, WebkitMaskImage: LYRIC_MASK }}>
    <span className="block space-y-1.5 py-12">
      {lines.map((l, i) => <span key={i} data-lyric-idx={i} data-active={i === active || undefined}
        className="block break-words text-[13px] leading-snug transition-opacity duration-300"
        style={{ color: i === active ? C.text : C.muted, opacity: i === active ? 1 : 0.55, fontWeight: 500 }}>{l.text || '♪'}</span>)}
    </span>
  </span>;
};

const YoutubeChatDockPanel: React.FC<{ bar: boolean; onPlay: () => void; onCollapse: () => void; onExpand: () => void; onStop: () => void }> = ({ bar, onPlay, onCollapse, onExpand, onStop }) => {
  const { addToast, openApp } = useOS();
  const { current, playing, lyric, activeLyricIdx, lyricStatus, youtubePlaybackIssue } = useMusic();
  const [lists, setLists] = useState(() => loadMyPlaylists());
  const [adding, setAdding] = useState<MyPlaylistSong | null>(null);
  useEffect(() => { setLists(loadMyPlaylists()); }, [current?.id]);
  if (!current) return null;

  const snapshot = myPlaylistSongFromSong(current);
  const liked = isPlayerLiked(lists, snapshot);
  const toggleFavorite = () => {
    const next = setFavoriteSong(loadMyPlaylists(), snapshot, !liked);
    saveMyPlaylists(next);
    setLists(next);
    addToast(liked ? '已取消收藏' : '已加入「我的收藏」', liked ? 'info' : 'success');
    trackEvent('收藏或取消收藏当前歌', { action: liked ? 'unlike' : 'like' });
  };
  const openLyrics = () => { requestMusicReturnToChat(); openApp(AppID.Music); };
  const notice = youtubePlaybackIssue
    || (lyric?.length ? null : lyricStatus === 'searching' ? '正在找歌詞…' : lyricStatus === 'missing' ? '這首沒有歌詞' : '♪');
  const playLabel = playing ? '暫停 YouTube' : '播放或重試 YouTube';
  const play = <button type="button" onClick={onPlay} aria-label={playLabel} className={bar ? 'shrink-0 p-2.5' : iconButton} style={{ color: C.primary }}>
    {playing ? <Pause size={20} weight="fill" /> : youtubePlaybackIssue ? <ArrowClockwise size={20} weight="bold" /> : <Play size={20} weight="fill" />}</button>;
  const close = <button type="button" onClick={onStop} aria-label="停止播放並關閉" className="shrink-0 p-2.5" style={{ color: C.muted }}><X size={16} weight="bold" /></button>;

  if (bar) return <div className="flex h-full w-full items-center px-1">
    {play}
    <p className="min-w-0 flex-1 truncate text-xs" style={{ color: C.text }}>{current.name}</p>
    <button type="button" onClick={onExpand} aria-label="展開一起聽卡片" className="shrink-0 p-2.5" style={{ color: C.muted }}><ArrowsOutSimple size={16} weight="bold" /></button>
    {close}
  </div>;

  return <div className="flex h-full min-w-0 flex-1 flex-col pb-1 pl-3 pr-1">
    <div className="flex items-start">
      <div className="min-w-0 flex-1 pt-2.5">
        <p className="truncate text-sm font-semibold" title={current.name} style={{ color: C.text }}>{current.name}</p>
        <p className="truncate text-[11px]" style={{ color: C.muted }}>{current.artists}</p>
      </div>
      {!playing && <button type="button" onClick={onCollapse} aria-label="收合成細條" className="shrink-0 p-2.5" style={{ color: C.muted }}><Minus size={16} weight="bold" /></button>}
      {close}
    </div>
    <button type="button" onClick={openLyrics} aria-label="到音樂 App 看完整歌詞" className="flex min-h-0 w-full flex-1 items-center pr-2 text-left">
      {notice
        ? <span data-chat-dock-lyric className="line-clamp-3 break-words text-[13px] leading-relaxed" style={{ color: C.primary }}>{notice}</span>
        : <DockLyrics lines={lyric} active={activeLyricIdx} />}
    </button>
    <div className="flex pr-1">
      {play}
      <button type="button" onClick={toggleFavorite} aria-label={liked ? '取消收藏' : '收藏這首歌'} aria-pressed={liked} className={iconButton} style={{ color: C.primary }}><Heart size={20} weight={liked ? 'fill' : 'regular'} /></button>
      <button type="button" onClick={() => setAdding(snapshot)} aria-label="加入歌單" className={iconButton} style={{ color: C.primary }}><Playlist size={20} /></button>
      <button type="button" onClick={openLyrics} aria-label="到音樂 App 看歌詞" className={iconButton} style={{ color: C.primary }}><MicrophoneStage size={20} /></button>
    </div>
    {adding && <AddSheet song={adding} onToast={addToast} onClose={() => { setAdding(null); setLists(loadMyPlaylists()); }} />}
  </div>;
};

/** 層級低於播放器（z-54）：YouTube 不准任何東西蓋住播放器。 */
const AddSheet: React.FC<React.ComponentProps<typeof AddToMyPlaylistSheet>> = props => {
  useModalOpenMarker(true);
  useLocalBackHandler(() => { props.onClose(); return true; }, 40);
  return createPortal(<div className="absolute inset-0 z-[53]"><AddToMyPlaylistSheet {...props} /></div>,
    document.querySelector('.sully-shell-content') ?? document.body);
};

export default YoutubeChatDockPanel;
