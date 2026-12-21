/**
 * 聊天室裡的一起聽卡片：影片本體仍是 PhoneShell 那一個播放器，這裡只有
 * 1. 聊天室頂欄下方的空位（播放器停靠過來，訊息從它下面開始，不會被蓋住）；
 * 2. 影片右邊的歌名、跟著唱的兩三行歌詞和按鈕。收藏、歌單、歌詞、上下首都用音樂 App 現成的資料和播放邏輯，
 *    歌詞樣式也直接用音樂 App 播放頁那一套（lyricTextStyle）。
 */
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ArrowsOutSimple, Heart, Minus, Pause, Play, Playlist, ArrowClockwise, SkipBack, SkipForward, X } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useMusic } from '../../context/MusicContext';
import { AppID } from '../../types';
import { trackEvent } from '../../utils/analytics';
import { useModalOpenMarker } from '../../utils/modalOpenMarker';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { isPlayerLiked, loadMyPlaylists, myPlaylistPlayableQueue, myPlaylistSongFromSong, saveMyPlaylists, setFavoriteSong, sortMyPlaylists, type MyPlaylist, type MyPlaylistSong } from '../../utils/myPlaylists';
import { getChatDockHeight, requestMusicReturnToChat, setChatDockSlot, subscribeChatDock } from '../../utils/musicPlayerSurface';
import { centerActiveLyric } from '../../utils/lyricScroll';
import { C as MUSIC, lyricLineBoxStyle, lyricTextStyle, type LyricPalette } from '../../apps/music/MusicUI';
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

/** 音樂 App 的歌詞配色；整合聊天深色時由 --chat-dock-lyric-* 換成深底看得清的同色系。 */
const DOCK_LYRIC_PALETTE: LyricPalette = {
  faint: `var(--chat-dock-lyric-faint, ${MUSIC.faint})`,
  gradient: [`var(--chat-dock-lyric-a, ${MUSIC.primary})`, `var(--chat-dock-lyric-b, ${MUSIC.accent})`, 'var(--chat-dock-lyric-c, #9a6bc5)'],
  shadow: `drop-shadow(0 0 8px var(--chat-dock-lyric-glow, ${MUSIC.glow}a0))`,
};

/** 和音樂 App 一樣跟著捲動的歌詞；框高剛好看得到前一句、這一句、下一句。 */
const DockLyrics: React.FC<{ lines: { text: string }[]; active: number }> = ({ lines, active }) => {
  const boxRef = useRef<HTMLSpanElement>(null);
  useEffect(() => { centerActiveLyric(boxRef.current, active); }, [active, lines]);
  return <span ref={boxRef} data-chat-dock-lyric className="no-scrollbar block h-full w-full overflow-y-auto overscroll-contain"
    style={{ maskImage: LYRIC_MASK, WebkitMaskImage: LYRIC_MASK }}>
    <span className="block space-y-1.5 py-12">
      {lines.map((l, i) => <span key={i} data-lyric-idx={i} data-active={i === active || undefined}
        className="block text-center transition-transform duration-300 will-change-transform" style={lyricLineBoxStyle(i === active)}>
        <span className="inline-block text-[13px] leading-snug" style={lyricTextStyle(i === active, DOCK_LYRIC_PALETTE)}>{l.text || '♪'}</span>
      </span>)}
    </span>
  </span>;
};

const YoutubeChatDockPanel: React.FC<{ bar: boolean; onPlay: () => void; onCollapse: () => void; onExpand: () => void; onStop: () => void }> = ({ bar, onPlay, onCollapse, onExpand, onStop }) => {
  const { addToast, openApp } = useOS();
  const { current, playing, lyric, activeLyricIdx, lyricStatus, youtubePlaybackIssue, queue, playMode, prevSong, nextSong, playSong, keepListeningPartnerAcrossSwitch } = useMusic();
  const [lists, setLists] = useState(() => loadMyPlaylists());
  const [adding, setAdding] = useState<MyPlaylistSong | null>(null);
  const [picking, setPicking] = useState(false);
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
  // 換歌沿用音樂 App 的佇列與播放模式；正在一起聽的角色跟著進下一首（不像別處換歌就結束）。
  const willSwitch = (queue?.length ?? 0) > 1;
  const skip = (direction: 'prev' | 'next') => {
    if (willSwitch && (direction === 'prev' || playMode !== 'single')) keepListeningPartnerAcrossSwitch?.();
    if (direction === 'prev') prevSong(); else nextSong();
    trackEvent('切歌（上一首/下一首）', { direction });
  };
  const playList = (list: MyPlaylist) => {
    const songs = myPlaylistPlayableQueue(list.songs);
    if (!songs.length) { addToast('這份歌單沒有可播放的曲目', 'info'); return; }
    setPicking(false);
    if (songs[0].id !== current.id) keepListeningPartnerAcrossSwitch?.();
    void playSong(songs[0], { replaceQueue: songs, startIdx: 0 });
  };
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
      <button type="button" onClick={() => skip('prev')} aria-label="上一首" className={iconButton} style={{ color: C.primary }}><SkipBack size={18} weight="fill" /></button>
      {play}
      <button type="button" onClick={() => skip('next')} aria-label="下一首" className={iconButton} style={{ color: C.primary }}><SkipForward size={18} weight="fill" /></button>
      <button type="button" onClick={toggleFavorite} aria-label={liked ? '取消收藏' : '收藏這首歌'} aria-pressed={liked} className={iconButton} style={{ color: C.primary }}><Heart size={20} weight={liked ? 'fill' : 'regular'} /></button>
      <button type="button" onClick={() => { setLists(loadMyPlaylists()); setPicking(true); }} aria-label="歌單" className={iconButton} style={{ color: C.primary }}><Playlist size={20} /></button>
    </div>
    {picking && <PlaylistSheet lists={lists} onPlay={playList}
      onAdd={() => { setPicking(false); setAdding(snapshot); }} onClose={() => setPicking(false)} />}
    {adding && <AddSheet song={adding} onToast={addToast} onClose={() => { setAdding(null); setLists(loadMyPlaylists()); }} />}
  </div>;
};

/** 從卡片換一份歌單來放，或把這首加進歌單。樣式沿用音樂 App 的加入歌單面板。 */
const PlaylistSheet: React.FC<{ lists: MyPlaylist[]; onPlay: (list: MyPlaylist) => void; onAdd: () => void; onClose: () => void }> = ({ lists, onPlay, onAdd, onClose }) => {
  useModalOpenMarker(true);
  useLocalBackHandler(() => { onClose(); return true; }, 40);
  const sorted = sortMyPlaylists(lists).filter(list => list.songs.length > 0);
  return createPortal(<div className="absolute inset-0 z-[53] flex items-end" role="dialog" aria-label="歌單"
    style={{ background: 'rgba(40,36,60,0.35)' }} onClick={onClose}>
    <div className="max-h-[75%] w-full overflow-y-auto rounded-t-3xl px-5 pb-[max(1.5rem,var(--safe-bottom,0px))] pt-4"
      style={{ background: MUSIC.bg }} onClick={e => e.stopPropagation()}>
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-semibold" style={{ color: MUSIC.text }}>換一份歌單來聽</h2>
        <button type="button" aria-label="關閉" onClick={onClose} className="shrink-0 rounded-full px-2 py-1 text-sm" style={{ color: MUSIC.muted }}>✕</button>
      </div>
      {sorted.length
        ? <ul className="mt-3 divide-y divide-slate-100 rounded-2xl bg-white/80 px-3">
          {sorted.map(list => <li key={list.id}>
            <button type="button" onClick={() => onPlay(list)} aria-label={`播放歌單 ${list.title}`} className="flex w-full items-center gap-3 py-2.5 text-left">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm" title={list.title} style={{ color: MUSIC.text }}>{list.title}</span>
                <span className="block text-xs" style={{ color: MUSIC.muted }}>{list.songs.length} 首</span>
              </span>
              <Play size={16} weight="fill" className="shrink-0" style={{ color: MUSIC.primary }} />
            </button>
          </li>)}
        </ul>
        : <p className="mt-3 text-xs" style={{ color: MUSIC.muted }}>還沒有放了歌的歌單。</p>}
      <button type="button" onClick={onAdd} className="mt-3 w-full rounded-full py-2 text-sm font-medium text-white" style={{ background: MUSIC.primary }}>把這首加入歌單</button>
    </div>
  </div>, document.querySelector('.sully-shell-content') ?? document.body);
};

/** 層級低於播放器（z-54）：YouTube 不准任何東西蓋住播放器。 */
const AddSheet: React.FC<React.ComponentProps<typeof AddToMyPlaylistSheet>> = props => {
  useModalOpenMarker(true);
  useLocalBackHandler(() => { props.onClose(); return true; }, 40);
  return createPortal(<div className="absolute inset-0 z-[53]"><AddToMyPlaylistSheet {...props} /></div>,
    document.querySelector('.sully-shell-content') ?? document.body);
};

export default YoutubeChatDockPanel;
