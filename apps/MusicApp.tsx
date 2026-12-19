
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOS } from '../context/OSContext';
import { useMusic, Song, type MusicCfg } from '../context/MusicContext';
import { musicTrackToSong, youtubeSearchItemToTrack, type YouTubeSearchItem } from '../utils/youtubeMusic';
import { DB } from '../utils/db';
import { trackEvent } from '../utils/analytics';
import { Crosshair, Gear, Play as PlayIcon, Pause as PauseIcon } from '@phosphor-icons/react';
import {
  C, Sparkle, CrossStar, MizuHeader, SearchBar, SongRow, MiniPlayer,
  VinylDisc, GlassProgress, PlayControls, BokehBg, TinyAvatar,
  SubActions, FIELD_BORDER,
} from './music/MusicUI';
import CharacterPlaylistPage from './music/CharacterPlaylistPage';
import MyPlaylistsPage, { AddToMyPlaylistSheet } from './music/MyPlaylistsPage';
import { youtubeOAuthOrigin, youtubeOAuthSupported } from '../utils/youtubeOAuth';
import {
  isPlayerLiked, loadMyPlaylists, myPlaylistSongFromSong, myPlaylistSongFromYouTubeItem,
  saveMyPlaylists, setFavoriteSong, type MyPlaylist, type MyPlaylistSong,
} from '../utils/myPlaylists';
import LocalLibraryPage from './music/LocalLibraryPage';
import YouTubeConnectPanel from './music/YouTubeConnectPanel';
import AppleMusicSearchPanel from './music/AppleMusicSearchPanel';
import LyricVersionSheet from './music/LyricVersionSheet';
import { YOUTUBE_PLAYER_BOTTOM, YOUTUBE_PLAYER_RESERVE } from '../components/os/YoutubeMiniPlayer';
import { AppID } from '../types';
import { clearMusicReturnToChat, peekMusicReturnToChat, setMusicSubview } from '../utils/musicPlayerSurface';
import { guessSongFromYouTube } from '../utils/lrclib';
import { shareOrDownloadBlob } from '../utils/shareExport';

// ------------------------- 工具 -------------------------
const fmtTime = (s: number) => {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${m}:${ss.toString().padStart(2, '0')}`;
};

type View = 'search' | 'settings' | 'player' | 'local' | 'youtube' | 'playlists' | 'my-playlists';

/** 一起听 — 用户主动邀请角色一起听当前这首。
 * 角色加入后会在聊天里收到这首歌（经 ListeningSession 进 prompt），
 * 切歌 / 结束时自动解除。以前只有角色自己决定加入，入口藏在 prompt 里，
 * 用户在播放页看不到、也点不了。 */
const TogetherListenSection: React.FC<{
  current: Song;
  characters: { id: string; name: string; avatar?: string }[];
  companions: { id: string; name: string; avatar?: string }[];
  onInvite: (charId: string) => void;
  onKick: (charId: string) => void;
  onEnd: () => void;
}> = ({ current, characters, companions, onInvite, onKick, onEnd }) => {
  const [picking, setPicking] = useState(false);
  const listening = companions.length > 0;
  return (
    <div className="shrink-0 mt-2 w-full max-w-sm">
      {listening ? (
        <div className="rounded-2xl px-3 py-2 shizuku-glass flex items-center gap-2"
          style={{ boxShadow: `0 2px 16px ${C.glow}08` }}>
          <div className="flex items-center -space-x-1.5">
            {companions.map(c => (
              <button key={c.id} onClick={() => onKick(c.id)} title={`點一下讓 ${c.name} 先離開`}
                className="rounded-full shrink-0 active:scale-90 transition-transform">
                <TinyAvatar avatar={c.avatar} name={c.name} size={24} ring={C.primary} />
              </button>
            ))}
          </div>
          <span className="flex-1 min-w-0 text-[10px] truncate" style={{ color: C.muted }}>
            正在和 {companions.map(c => c.name).join('、')} 一起聽
          </span>
          <button onClick={onEnd} className="text-[10px] underline shrink-0" style={{ color: C.muted }}>
            結束
          </button>
        </div>
      ) : (
        <div>
          <button
            onClick={() => setPicking(v => !v)}
            className="w-full py-2 rounded-2xl text-[11px] tracking-wider transition-all"
            style={{
              background: `linear-gradient(135deg, ${C.primary}18, ${C.accent}18)`,
              border: `1px solid ${C.primary}40`,
              color: C.primary,
            }}
          >
            {picking ? '收起' : '♪ 一起聽'}
          </button>
          {picking && (
            <div className="mt-2 flex flex-wrap gap-2 justify-center">
              {characters.length === 0 && (
                <span className="text-[10px]" style={{ color: C.faint }}>還沒有角色</span>
              )}
              {characters.map(c => (
                <button
                  key={c.id}
                  onClick={() => { onInvite(c.id); setPicking(false); }}
                  className="flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full text-[10px] active:scale-95 transition-transform"
                  style={{ background: C.glass, border: `1px solid ${C.primary}30`, color: C.text }}
                >
                  <TinyAvatar avatar={c.avatar} name={c.name} size={20} ring={C.primary} />
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ========================= 主组件 =========================
const MusicApp: React.FC = () => {
  const { closeApp, openApp, addToast, characters, userProfile } = useOS();
  // 從聊天室的一起聽卡片點進來看歌詞：播放頁的返回直接回聊天室。
  const [fromChat] = useState(peekMusicReturnToChat);
  useEffect(() => { clearMusicReturnToChat(); }, []);
  const {
    cfg, setCfg, disconnectAppleMusic,
    current, playing, progress, duration, loadingSong,
    lyric, tlyric, activeLyricIdx,
    lyricStatus, lyricSource, lyricCandidates,
    searchLyricVersions, chooseLyricVersion, importLyricsLrc, resetLyricsForCurrent,
    playSong, togglePlay, nextSong, prevSong, seek,
    liked, toggleLike, setToastHandler,
    listeningTogetherWith, inviteListeningPartner, removeListeningPartner, endListeningSession,
    addLocalSong,
    playMode, setPlayMode,
    regeneratingId, regeneratingStatus,
    searchYouTubeTracks, queueYoutubeTrack,
  } = useMusic();
  const usesAppleMusic = cfg.onlineSource === 'apple-music';
  const isStreaming = current?.source === 'youtube' || current?.source === 'apple-music';
  const isCurrentRegenerating = !!current && current.id === regeneratingId;
  const [showYtKey, setShowYtKey] = useState(false);
  // YouTube 搜歌状态
  const [ytResults, setYtResults] = useState<YouTubeSearchItem[]>([]);
  // 搜尋結果「＋」加入我的歌單 sheet（T-43）
  const [addToMyPlaylistSong, setAddToMyPlaylistSong] = useState<MyPlaylistSong | null>(null);
  // 播放頁收藏（T-44）：收藏＝加入「我的收藏」預設歌單（T-43 store），
  // 愛心判定查使用者歌單，本地生成歌相容既有 liked（一起寫的歌）。
  const [myPlaylists, setMyPlaylists] = useState<MyPlaylist[]>(() => loadMyPlaylists());
  const refreshMyPlaylists = useCallback(() => setMyPlaylists(loadMyPlaylists()), []);
  // 切歌／進播放頁時重讀（歌單頁或加入 sheet 可能剛改過 store）
  useEffect(() => { refreshMyPlaylists(); }, [current?.id, refreshMyPlaylists]);
  const currentSnapshot = current ? myPlaylistSongFromSong(current) : null;
  const playerLiked = !!currentSnapshot && isPlayerLiked(myPlaylists, currentSnapshot, liked);
  const togglePlayerFavorite = useCallback(async () => {
    if (!current || !currentSnapshot) return;
    const target = !playerLiked;
    const next = setFavoriteSong(loadMyPlaylists(), currentSnapshot, target);
    saveMyPlaylists(next);
    setMyPlaylists(next);
    // 本地生成歌同步既有「一起寫的歌」liked 行為與資料（狀態不同才 toggle，
    // toggleLike 自帶 toast；其餘來源用收藏 toast，避免雙 toast）。
    const isLocalGenerated = !!current.local && current.localFileId == null && !isStreaming;
    if (isLocalGenerated && liked !== target) {
      await toggleLike();
    } else {
      addToast(target ? '已加入「我的收藏」' : '已取消收藏', target ? 'success' : 'info');
    }
    trackEvent('收藏或取消收藏当前歌', { action: target ? 'like' : 'unlike' });
  }, [current, currentSnapshot, playerLiked, liked, isStreaming, toggleLike, addToast]);
  const [ytSearching, setYtSearching] = useState(false);
  // 把对轴入口和单曲循环按钮移到 SubActions 里，避免散乱
  // 下载本地生成的歌曲到本地文件系统
  const downloadCurrentLocal = useCallback(async () => {
    if (!current?.local || !current.localAssetKey) return;
    try {
      const entry = await DB.getAssetRaw(current.localAssetKey).catch(() => null) as
        | { blob?: Blob; mimeType?: string }
        | Blob
        | null;
      const blob: Blob | null = entry instanceof Blob
        ? entry
        : (entry?.blob instanceof Blob ? entry.blob : null);
      if (!blob) { addToast('音訊檔案遺失', 'error'); return; }
      const mime = current.localMimeType || (entry && !(entry instanceof Blob) ? entry.mimeType : '') || blob.type || 'audio/mpeg';
      const ext = /wav/i.test(mime) ? 'wav' : /ogg/i.test(mime) ? 'ogg' : /flac/i.test(mime) ? 'flac' : /m4a|aac|mp4/i.test(mime) ? 'm4a' : 'mp3';
      const safe = (current.name || 'song').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
      const result = await shareOrDownloadBlob({ blob, fileName: `${safe}.${ext}`, shareTitle: current.name || '生成的歌曲' });
      if (result === 'cancelled') return;
      addToast(result === 'shared' ? '已開啟系統儲存/分享' : '已開始下載', 'success');
      trackEvent('下载生成的歌到本地文件');
    } catch {
      addToast('下載失敗', 'error');
    }
  }, [current, addToast]);

  const cyclePlayMode = useCallback(() => {
    const order: ('loop' | 'single' | 'shuffle')[] = ['loop', 'single', 'shuffle'];
    const next = order[(order.indexOf(playMode) + 1) % order.length];
    setPlayMode(next);
    trackEvent('切换播放模式', { mode: next });
    addToast(next === 'loop' ? '列表循環' : next === 'single' ? '單曲循環' : '隨機播放', 'info');
  }, [playMode, setPlayMode, addToast]);

  // 伴听 char 名单（用于 MiniPlayer / 播放页徽章）—— 带头像，给"小情侣"头像块用
  const companions = useMemo(() => {
    return listeningTogetherWith
      .map(id => characters.find(c => c.id === id))
      .filter((c): c is typeof characters[number] => !!c)
      .map(c => ({ id: c.id, name: c.name, avatar: c.avatar }));
  }, [listeningTogetherWith, characters]);

  // 当前歌在哪些 char 的歌单里（用于 MiniPlayer 的"也收藏"提示）
  const charsWithSong = useMemo(() => {
    if (!current) return [];
    return characters
      .map(c => {
        const pl = c.musicProfile?.playlists.find(p => p.songs.some(s => s.id === current.id));
        return pl ? { id: c.id, name: c.name, playlistTitle: pl.title } : null;
      })
      .filter((x): x is { id: string; name: string; playlistTitle: string } => !!x);
  }, [current, characters]);

  // 把 OS toast 注入到 Music Context（这样全局播放报错也能弹 toast）
  useEffect(() => { setToastHandler(addToast); }, [addToast, setToastHandler]);

  // 首页就是 YouTube 搜索（YouTube-first）；本地音乐在搜索页右上角的「本地音乐」入口。
  const [view, setView] = useState<View>('search');
  // 顯示開關掛在整個 App 上，離開連線設定頁要收回，否則下次進來 Key 還是明文
  useEffect(() => { if (view !== 'settings') { setShowYtKey(false); } }, [view]);
  // 連線設定草稿（T-45）：進頁時從 cfg 複製一份，編輯只改草稿，
  // 按「儲存」才真的 setCfg 存檔；直接返回不套用。null＝不在編輯中。
  const [cfgDraft, setCfgDraft] = useState<MusicCfg | null>(null);
  const openConnectionSettings = useCallback(() => {
    setCfgDraft({ ...cfg });
    setView('settings');
  }, [cfg]);
  // 從捷徑等其他路徑直接進設定頁時，草稿還沒建就先補一份（不覆蓋編輯中的草稿）。
  useEffect(() => {
    if (view === 'settings' && cfgDraft === null) setCfgDraft({ ...cfg });
  }, [view, cfgDraft, cfg]);
  // ── 手动对轴 modal state ──
  const [showLyricSync, setShowLyricSync] = useState(false);
  const [showLyricVersions, setShowLyricVersions] = useState(false);
  const [syncDraft, setSyncDraft] = useState<number[]>([]);
  useAppShortcut(ShortcutAppID.Music, intent => {
    setView((intent.entryId || 'search') as View);
  });
  const [keyword, setKeyword] = useState('');
  const lyricBoxRef = useRef<HTMLDivElement | null>(null);

  // 歌词自动滚动：把 current line 对齐到滚动容器视觉中心
  // 注意 offsetTop 依赖 offsetParent，容器没 position:relative 时会跨到祖先节点、值偏大，
  // 导致 current line 被推到中心上方。改用 getBoundingClientRect 对齐，和 DOM 嵌套解耦。
  useEffect(() => {
    if (view !== 'player') return;
    const box = lyricBoxRef.current; if (!box || activeLyricIdx < 0) return;
    const el = box.querySelector<HTMLDivElement>(`[data-lyric-idx="${activeLyricIdx}"]`);
    if (!el) return;
    const boxRect = box.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const elTopInBox = elRect.top - boxRect.top + box.scrollTop;
    box.scrollTo({ top: elTopInBox - box.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' });
  }, [activeLyricIdx, view]);

  // ── YouTube 搜索 ──
  // 只在提交时调（不要按 keystroke 调）：每次搜索都要花 YouTube API 配额。
  // Key 在设置里填了就直调 YouTube Data API，不过 Worker；没填才走 Worker 代理。
  const doYouTubeSearch = useCallback(async () => {
    const kw = keyword.trim(); if (!kw) return;
    setYtSearching(true);
    trackEvent('搜索一首歌');
    try {
      const items = await searchYouTubeTracks(kw);
      setYtResults(items);
      if (!items.length) addToast('找不到', 'info');
    } catch (e: any) {
      addToast(`搜尋失敗：${e.message}`, 'error');
    } finally {
      setYtSearching(false);
    }
  }, [keyword, searchYouTubeTracks, addToast]);

  const playYoutubeResult = useCallback(async (item: YouTubeSearchItem) => {
    trackEvent('播放搜索结果里的一首歌');
    await queueYoutubeTrack(youtubeSearchItemToTrack(item), { autoplay: true });
  }, [queueYoutubeTrack]);

  // Open the player layout on selection; the iframe lives in PhoneShell.
  // 只在「剛選了一首新的 YouTube 歌、且人正在搜尋頁」時自動切過去：
  // 用 ref 記住已為哪首切過，免得回搜尋頁、或在連線設定頁時被同一首歌反覆搶回；
  // 使用者明確開了連線設定／歌單／本機音樂等頁面時，換歌也不能把人搶回播放頁
  //（Kess 2026-12-16：點齒輪進連線設定頁後被搶走，只剩一個沒歌詞的空播放頁）。
  const autoPlayerForId = useRef<number | string | null>(null);
  useEffect(() => {
    if (!current || !isStreaming) { autoPlayerForId.current = null; return; }
    if (autoPlayerForId.current === current.id) return;
    autoPlayerForId.current = current.id;
    if (view === 'search') setView('player');
  }, [current?.id, isStreaming, view]);

  // ════════════════ 搜索页（首页，YouTube-first） ════════════════
  const hasYtKey = cfg.youtubeApiKey.trim().length > 0;
  const renderSearch = () => (
    <div className="flex flex-col h-full relative"
      style={{ background: `linear-gradient(180deg, #ffffff 0%, ${C.bg} 50%, ${C.bgDeep} 100%)` }}>
      <BokehBg />
      <MizuHeader
        title="未來音楽"
        onClose={closeApp}
        right={
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="連線設定"
              onClick={openConnectionSettings}
              className="p-1.5 rounded-full transition-all shrink-0"
              style={{ color: C.primary }}
            >
              <Gear size={16} weight="bold" />
            </button>
          </div>
        }
      />
      {current?.source === 'youtube' && <div aria-hidden="true" className="shrink-0" style={{ height: YOUTUBE_PLAYER_RESERVE }} />}
      {/* 四分類入口並排（T-43）：我的歌單／角色歌單／本機音樂／YouTube 搜尋（本頁） */}
      <div className="grid grid-cols-4 gap-1.5 px-5 pb-2 relative z-10" role="group" aria-label="音樂分類">
        {([
          { label: '我的歌單', view: 'my-playlists' as View, active: false },
          { label: '角色歌單', view: 'playlists' as View, active: false },
          { label: '本機音樂', view: 'local' as View, active: false },
          { label: 'YouTube 搜尋', view: 'search' as View, active: true },
        ]).map(cat => (
          <button
            key={cat.label}
            type="button"
            aria-pressed={cat.active}
            onClick={() => setView(cat.view)}
            className="truncate whitespace-nowrap rounded-full px-1 py-1.5 text-[11px] transition-all"
            title={cat.label}
            style={cat.active
              ? { color: 'white', background: C.primary, border: `1px solid ${C.primary}` }
              : { color: C.primary, border: `1px solid ${C.primary}40`, background: C.glass }}
          >
            {cat.label}
          </button>
        ))}
      </div>
      {usesAppleMusic ? <AppleMusicSearchPanel developerToken={cfg.appleMusicDeveloperToken ?? ''}
        openSettings={openConnectionSettings} current={current} characters={characters} playSong={playSong} disconnect={disconnectAppleMusic} /> : <>
      <SearchBar value={keyword} onChange={setKeyword} onSearch={doYouTubeSearch} searching={ytSearching} />

      {/* YouTube 连接状态 — 没填 Key 时搜歌走 Worker 代理也能用，填了更快更稳 */}
      <div className="px-5 pb-2 relative z-10">
        <button
          onClick={() => setView('youtube')}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] cursor-pointer"
          style={{
            background: hasYtKey ? `${C.primary}14` : `${C.vip}14`,
            color: hasYtKey ? C.primary : C.vip,
            border: `1px solid ${hasYtKey ? C.primary + '30' : C.vip + '30'}`,
          }}
        >
          {hasYtKey ? 'YouTube Key 已填 · 更換' : '設定 YouTube 搜歌'}
        </button>
      </div>

      {/* 歌曲列表 */}
      <div className="flex-1 overflow-y-auto px-2 pb-24 relative z-10 shizuku-scrollbar">
        {ytResults.length === 0 && !ytSearching && (
          <div className="text-center mt-16 space-y-4">
            <div className="relative inline-block">
              <Sparkle size={24} className="mx-auto" color={C.glow} delay={0} />
              <Sparkle size={12} className="absolute -top-1 -right-3" color={C.sakura} delay={0.8} />
              <Sparkle size={8} className="absolute -bottom-2 -left-2" color={C.lavender} delay={1.5} />
            </div>
            <div className="text-xs italic" style={{ color: C.muted, fontFamily: `'Georgia', serif` }}>
              {hasYtKey ? '搜一首想聽的歌' : '可先試搜；搜不到再設定 YouTube Key'}
            </div>
          </div>
        )}
        {ytResults.map(item => (
          <div key={item.videoId} className="flex items-center">
            <div className="min-w-0 flex-1">
              <SongRow
                name={item.title}
                artists={item.channelTitle}
                album="YouTube"
                albumPic={item.coverUrl}
                duration={fmtTime(item.durationSec || 0)}
                isVip={false}
                isActive={current?.videoId === item.videoId}
                onClick={() => playYoutubeResult(item)}
              />
            </div>
            <button
              type="button"
              aria-label={`加入我的歌單 ${item.title}`}
              title="加入我的歌單"
              onClick={() => setAddToMyPlaylistSong(myPlaylistSongFromYouTubeItem(item))}
              className="shrink-0 rounded-full px-2 py-1 text-sm leading-none"
              style={{ color: C.primary, border: `1px solid ${C.primary}40`, background: C.glass }}
            >
              ＋
            </button>
          </div>
        ))}
      </div>

      </>}
      {current && (
        <MiniPlayer
          name={current.name}
          artists={current.artists}
          albumPic={current.albumPic}
          playing={playing}
          onTap={() => { setView('player'); trackEvent('打开播放页'); }}
          onPrev={() => { prevSong(); trackEvent('切歌（上一首/下一首）', { direction: 'prev' }); }}
          onToggle={togglePlay}
          onNext={() => { nextSong(); trackEvent('切歌（上一首/下一首）', { direction: 'next' }); }}
          userAvatar={userProfile?.avatar}
          userName={userProfile?.name}
          companions={companions}
          onKickCompanion={charId => { removeListeningPartner(charId); trackEvent('结束和角色的一起听'); }}
          charsWithSong={charsWithSong}
          regenStatus={isCurrentRegenerating ? regeneratingStatus : undefined}
        />
      )}
    </div>
  );


  // ════════════════ 播放页 ════════════════
  const renderPlayer = () => {
    if (!current) return null;
    return (
      <div className="flex flex-col h-full relative"
        style={{ background: `linear-gradient(180deg, #ffffff 0%, ${C.bg} 60%, ${C.bgDeep} 100%)` }}>
        <BokehBg />
        <MizuHeader title="正在播放" onBack={() => { if (fromChat) openApp(AppID.Chat); else setView('search'); }}
          right={
            <button
              type="button"
              aria-label="連線設定"
              onClick={openConnectionSettings}
              className="p-1.5 rounded-full transition-all shrink-0"
              style={{ color: C.primary }}
            >
              <Gear size={16} weight="bold" />
            </button>
          }
        />

        <div className="flex-1 flex flex-col items-center px-5 pt-4 pb-3 relative z-10 overflow-hidden">
          {current.source === 'youtube' ? (
            // The stable PhoneShell overlay sits in this space; never mount another iframe here.
            <div aria-hidden="true" className="shrink-0" style={{ height: YOUTUBE_PLAYER_RESERVE }} />
          ) : (
            <div className="shrink-0 mt-1 relative">
              <VinylDisc albumPic={current.albumPic} playing={playing} size={150} />
            {/* 重录中覆盖层 — 只在本地歌且 regeneratingId 匹配时显示 */}
            {isCurrentRegenerating && (
              <div className="absolute inset-0 rounded-full flex items-center justify-center pointer-events-none"
                style={{
                  background: `radial-gradient(circle, rgba(0,0,0,0.55) 30%, rgba(0,0,0,0.35) 70%)`,
                  backdropFilter: 'blur(6px)',
                  WebkitBackdropFilter: 'blur(6px)',
                  boxShadow: `0 0 30px ${C.glow}80`,
                  animation: 'shizuku-glow 2s ease-in-out infinite',
                }}
              >
                <div className="text-center space-y-1.5 px-3">
                  <div className="w-7 h-7 mx-auto border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <div className="text-[10px] tracking-[0.2em] text-white font-semibold" style={{ fontFamily: 'Georgia, serif' }}>
                    正在重錄
                  </div>
                  <div className="text-[9px] text-white/80 truncate max-w-[120px]" style={{ fontFamily: 'monospace' }}>
                    {regeneratingStatus || '處理中…'}
                  </div>
                </div>
              </div>
            )}
            </div>
          )}

          {/* 横幅形式的重录提示 — 进入播放页第一时间看到状态 */}
          {isCurrentRegenerating && (
            <div className="mt-3 px-3 py-1.5 rounded-full flex items-center gap-2 text-[10px] tracking-wider"
              style={{
                background: `linear-gradient(135deg, ${C.primary}15, ${C.lavender}25)`,
                border: `1px solid ${C.glow}60`,
                color: C.primary,
              }}
            >
              <span>新版本即將到來 · {regeneratingStatus || '處理中'}</span>
            </div>
          )}

          <section className="mt-5 text-center space-y-1.5 shrink-0 px-2 w-full max-w-full">
            <h2 title={current.name}
              className="font-light tracking-tight leading-snug line-clamp-2 break-words"
              style={{ color: C.primary, fontFamily: `'Noto Serif','Georgia',serif`, fontSize: '22px' }}>
              {current.name}
            </h2>
            <p title={current.artists}
              className="text-[10px] uppercase opacity-70 truncate"
              style={{ color: C.muted, fontFamily: `'Space Grotesk','SF Mono',monospace`, letterSpacing: '0.2em' }}>
              {current.artists}
            </p>
          </section>

          <div
            ref={lyricBoxRef}
            className="flex-1 w-full my-3 min-h-0 overflow-y-auto text-center scroll-smooth shizuku-scrollbar px-4"
            style={{
              maskImage: 'linear-gradient(to bottom, transparent, black 18%, black 82%, transparent)',
              WebkitMaskImage: 'linear-gradient(to bottom, transparent, black 18%, black 82%, transparent)',
            }}
          >
            {lyric.length === 0 ? (
              <div className="pt-6 flex flex-col items-center gap-2" style={{ color: C.faint }}>
                <span className="text-[11px] italic tracking-wider" style={{ fontFamily: `'Noto Serif','Georgia',serif` }}>
                  {loadingSong ? '載入中…'
                    : !isStreaming ? '暫無歌詞'
                    : lyricStatus === 'searching' ? '正在找歌詞…'
                    : lyricStatus === 'failed' ? '歌詞服務暫時連不上'
                    : '找不到對得上這個版本的歌詞'}
                </span>
                {isStreaming && (lyricStatus === 'missing' || lyricStatus === 'failed') && (
                  <button onClick={() => { setShowLyricVersions(true); trackEvent('打开歌词版本选择'); }}
                    className="text-[11px] px-3 py-1 rounded-full shizuku-glass" style={{ color: C.primary }}>
                    選版本或匯入 LRC
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-5 py-10">
                {lyric.map((l, i) => {
                  const tr = tlyric.find(t => Math.abs(t.t - l.t) < 0.2);
                  const active = i === activeLyricIdx;
                  // 关键：字号 / 字重不随 active 变 —— 变了会触发重排换行。
                  //     只让外层盒子用 transform:scale 视觉放大，不动内部文字度量。
                  return (
                    <div key={i} data-lyric-idx={i}
                      className="transition-transform duration-300 will-change-transform"
                      style={{
                        transform: active ? 'scale(1.05)' : 'scale(1)',
                        transformOrigin: 'center center',
                        opacity: active ? 1 : 0.45,
                      }}>
                      <div className="flex items-center justify-center gap-2 px-3">
                        <CrossStar
                          size={12}
                          color={C.sakura}
                          delay={0}
                          solid={active}
                          className={active ? '' : 'opacity-0'}
                        />
                        <div
                          className="text-[16px] leading-[1.65]"
                          style={{
                            fontFamily: `'Noto Serif','Georgia',serif`,
                            fontWeight: 400,
                            maxWidth: '100%',
                            wordBreak: 'break-word',
                            color: active ? undefined : C.faint,
                            ...(active
                              ? {
                                  background: `linear-gradient(135deg, ${C.primary} 0%, ${C.accent} 50%, #9a6bc5 100%)`,
                                  WebkitBackgroundClip: 'text',
                                  WebkitTextFillColor: 'transparent',
                                  backgroundClip: 'text',
                                  filter: `drop-shadow(0 0 14px ${C.glow}a0) drop-shadow(0 0 4px ${C.sakura}80)`,
                                }
                              : {}),
                          }}
                        >
                          {l.text}
                        </div>
                        <CrossStar
                          size={12}
                          color={C.lavender}
                          delay={0.9}
                          solid={active}
                          className={active ? '' : 'opacity-0'}
                        />
                      </div>
                      {tr && (
                        <div
                          className="text-[12px] leading-[1.6] mt-1.5 px-3"
                          style={{
                            fontWeight: 400,
                            maxWidth: '100%',
                            wordBreak: 'break-word',
                            opacity: active ? 0.78 : 0.4,
                            color: active ? C.accent : C.faint,
                          }}
                        >
                          {tr.text}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {isStreaming && lyric.length > 0 && (
            <button onClick={() => { setShowLyricVersions(true); trackEvent('打开歌词版本选择'); }}
              className="shrink-0 -mt-1 mb-1 text-[10px] tracking-wider" style={{ color: C.faint }}>
              {lyricSource === 'manual' ? '歌詞：你匯入的 LRC' : '歌詞：LRCLIB'} · 不對？換版本
            </button>
          )}

          <div className="w-full shrink-0 max-w-sm">
            <GlassProgress progress={progress} duration={duration} fmtTime={fmtTime} onSeek={seek} />
          </div>

          <div className="shrink-0 relative">
            <PlayControls
              playing={playing}
              loading={loadingSong}
              onPrev={() => { prevSong(); trackEvent('切歌（上一首/下一首）', { direction: 'prev' }); }}
              onToggle={togglePlay}
              onNext={() => { nextSong(); trackEvent('切歌（上一首/下一首）', { direction: 'next' }); }}
            />
          </div>

          <div className="shrink-0 mt-3 w-full">
            <SubActions
              liked={playerLiked}
              likeStatus="ready"
              // 收藏＝加入「我的收藏」預設歌單（T-44）：YouTube／Apple／匯入本機／
              // 本地生成歌都有愛心；加入歌單接既有 onAdd 槽位開 T-43 加歌 sheet。
              onLike={togglePlayerFavorite}
              onAdd={() => setAddToMyPlaylistSong(myPlaylistSongFromSong(current))}
              showSync={!!(current.local && current.localLyrics && lyric.length > 0)}
              onSync={() => {
                setSyncDraft(lyric.map(l => l.t));
                setShowLyricSync(true);
                trackEvent('打开歌词对轴面板');
              }}
              showDownload={!!(current.local && current.localAssetKey)}
              onDownload={downloadCurrentLocal}
              playMode={playMode}
              onCyclePlayMode={cyclePlayMode}
            />
          </div>

          {/* 一起听 — 用户主动邀请角色一起听当前这首（以前只有角色自己决定加入，入口藏在 prompt 里） */}
          <TogetherListenSection
            current={current}
            characters={characters}
            companions={companions}
            onInvite={charId => { inviteListeningPartner(charId); trackEvent('邀请角色一起听'); }}
            onKick={charId => { removeListeningPartner(charId); trackEvent('结束和角色的一起听'); }}
            onEnd={endListeningSession}
          />
        </div>
      </div>
    );
  };

  // ════════════════ 連線設定頁 ════════════════
  // 這頁只有連線憑證（線上來源／Apple Music 權杖／YouTube API Key／YouTube 帳號同步的 OAuth 用戶端），
  // 所以叫「連線設定」；播放模式在播放頁切換、存 MusicCfg（T-45）。
  // 編輯走草稿：按「儲存」才真的 setCfg 存檔，直接返回不套用。
  const renderSettings = () => {
    const draft = cfgDraft ?? cfg;
    const draftUsesAppleMusic = draft.onlineSource === 'apple-music';
    const setDraft = (updates: Partial<MusicCfg>) =>
      setCfgDraft(prev => ({ ...(prev ?? cfg), ...updates }));
    const commit = () => {
      setCfg({ ...draft });
      setCfgDraft(null);
      addToast('已儲存', 'success');
      setView('search');
    };
    const leaveWithoutSaving = () => {
      setCfgDraft(null);
      setView('search');
    };
    return (
      <div className="flex flex-col h-full relative"
        style={{ background: `linear-gradient(180deg, #ffffff 0%, ${C.bg} 50%, ${C.bgDeep} 100%)` }}>
        <BokehBg />
        <MizuHeader title="連線設定" onBack={leaveWithoutSaving} />
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5 text-sm relative z-10 shizuku-scrollbar">
          {current?.source === 'youtube' && <div aria-hidden="true" className="shrink-0" style={{ height: YOUTUBE_PLAYER_RESERVE }} />}
          <fieldset className="rounded-2xl p-3.5 shizuku-glass space-y-2">
            <legend>線上音樂來源</legend>
            <label className="mr-4"><input type="radio" name="music-source"
              checked={!draftUsesAppleMusic} onChange={() => setDraft({ onlineSource: 'youtube' })} /> YouTube</label>
            <label><input type="radio" name="music-source"
              checked={draftUsesAppleMusic} onChange={() => setDraft({ onlineSource: 'apple-music' })} /> Apple Music</label>
            {draftUsesAppleMusic && <>
              <label className="block text-xs" htmlFor="music-apple-developer-token">Apple Music 開發者權杖</label>
              <input id="music-apple-developer-token" type="password" autoComplete="off" value={draft.appleMusicDeveloperToken ?? ''}
                onChange={e => setDraft({ appleMusicDeveloperToken: e.target.value })} className="w-full rounded-xl px-3 py-2 shizuku-glass" />
              <p className="text-xs">填入部署者為本網站簽發的開發者權杖，不是 Apple 帳號密碼或簽署私鑰。回到搜尋頁後，用你自己的 Apple Music 訂閱帳號登入。</p>
            </>}
          </fieldset>
          {/* YouTube API Key（BYOK）：每个部署的人贴自己的 Key，不用搭服务器。
              填了就直调 YouTube Data API 搜歌；没填时搜歌走 Worker 代理（如果部署了的话）。
              Key 只存在这台设备，备份时去掉。绝不放 VITE_ 环境变量。 */}
          <div className="rounded-2xl p-3.5 shizuku-glass" style={{ boxShadow: `0 2px 16px ${C.glow}08` }}>
            <div className="text-[10px] mb-2 tracking-wider flex items-center justify-between" style={{ color: C.muted }}>
              <span className="flex items-center gap-1.5">
                <Sparkle size={6} color={C.sakura} delay={0.5} /> YouTube API Key
              </span>
              {draft.youtubeApiKey.trim() && showYtKey ? (
                <button type="button" onClick={() => setShowYtKey(false)} className="text-[10px] underline" style={{ color: C.primary }}>
                  隱藏
                </button>
              ) : null}
            </div>
            {draft.youtubeApiKey.trim() && !showYtKey ? (
              <div className="w-full rounded-xl px-3 py-2.5 text-[11px] shizuku-glass flex items-center justify-between" style={{ color: C.muted }}>
                <span>已填寫（{draft.youtubeApiKey.trim().length} 字元，已隱藏）</span>
                <button type="button" onClick={() => setShowYtKey(true)} className="text-[10px] font-medium shrink-0 ml-2" style={{ color: C.primary }}>顯示 / 編輯</button>
              </div>
            ) : (
              <input
                type={showYtKey ? 'text' : 'password'}
                className="w-full rounded-xl px-3 py-2 outline-none text-[10px] shizuku-glass"
                value={draft.youtubeApiKey}
                onFocus={() => setShowYtKey(true)}
                onChange={e => {
                  const next = e.target.value;
                  setDraft({ youtubeApiKey: next });
                  setShowYtKey(Boolean(next.trim()));
                }}
                placeholder="AIza…（貼上你的 YouTube Data API Key）"
                autoComplete="off"
                style={{ color: C.text, fontFamily: 'monospace', border: FIELD_BORDER }}
              />
            )}
            <div className="text-[9px] mt-1.5 italic" style={{ color: C.faint }}>
              {draft.youtubeApiKey.trim()
                ? '這把 Key 只用來搜歌。備份時可選擇是否包含金鑰。'
                : '貼上自己的 YouTube Data API Key。已知的 YouTube 連結不需要 Key 就能播放。建議限制為僅 YouTube Data API；網址限制只適用網頁版。'}
            </div>
          </div>
          {/* YouTube 帳號同步（T-47，OAuth BYOK，Token Model）：只填使用者自己在 Google Cloud 建的 Client ID
              （不是機密），不用 client secret、不存任何 token。絕不放 VITE_。 */}
          <div className="rounded-2xl p-3.5 shizuku-glass space-y-2" style={{ boxShadow: `0 2px 16px ${C.glow}08` }}>
            <div className="text-[10px] tracking-wider flex items-center gap-1.5" style={{ color: C.muted }}>
              <Sparkle size={6} color={C.sakura} delay={0.8} /> YouTube 帳號同步（OAuth）
            </div>
            <label className="block text-[10px]" htmlFor="music-yt-oauth-client-id" style={{ color: C.muted }}>OAuth Client ID</label>
            <input id="music-yt-oauth-client-id" type="text" autoComplete="off" spellCheck={false}
              value={draft.youtubeOAuthClientId ?? ''}
              onChange={e => setDraft({ youtubeOAuthClientId: e.target.value })}
              placeholder="…apps.googleusercontent.com"
              className="w-full rounded-xl px-3 py-2 outline-none text-[10px] shizuku-glass"
              style={{ color: C.text, fontFamily: 'monospace', border: FIELD_BORDER }} />
            {youtubeOAuthSupported() ? (
              <details className="text-[10px]" style={{ color: C.muted }}>
                <summary className="cursor-pointer" style={{ color: C.primary }}>怎麼建立（約 5 分鐘）</summary>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                  <li>到 Google Cloud Console 建一個專案，在「API 和服務 → 程式庫」啟用 YouTube Data API v3。</li>
                  <li>「OAuth 同意畫面」選外部，填 App 名稱與信箱；範圍加 youtube.readonly；「測試使用者」加上你自己的 Google 帳號（或按「發佈應用程式」）。</li>
                  <li>「憑證 → 建立憑證 → OAuth 用戶端 ID」選「網頁應用程式」，在「已授權的 JavaScript 來源」貼上：
                    <code className="mt-0.5 block break-all select-all" style={{ color: C.text }}>{youtubeOAuthOrigin()}</code>
                    （重新導向 URI 不用填，也不需要用戶端密鑰）
                  </li>
                  <li>把用戶端 ID 貼到上面，按「儲存」，再到「我的歌單」按「立即同步」，在 Google 視窗允許讀取。</li>
                </ol>
              </details>
            ) : (
              <p className="text-[10px]" style={{ color: C.muted }}>安裝包版本還不能同步 YouTube 帳號，請用網頁版。</p>
            )}
            <div className="text-[9px] italic" style={{ color: C.faint }}>
              只讀你的 YouTube 歌單與喜歡的影片，不會改你的 YouTube。這裡只存 Client ID；每次同步才向 Google 取授權，只放記憶體、用完就丟，不會存下來。
            </div>
          </div>
          <div className="space-y-3 pt-1">
            <p className="text-[10px] text-center" style={{ color: C.muted }}>
              修改後按「儲存」才生效；直接返回不會套用。
            </p>
            <button onClick={commit}
              className="w-full py-3 rounded-2xl text-xs text-white tracking-wider transition-all relative overflow-hidden"
              style={{ background: `linear-gradient(135deg, ${C.primary}, ${C.accent})`, boxShadow: `0 3px 18px ${C.glow}30` }}>
              <span className="relative z-10">儲存</span>
              <div className="absolute inset-0 pointer-events-none" style={{
                background: `linear-gradient(90deg, transparent 30%, rgba(255,255,255,0.25) 50%, transparent 70%)`,
                backgroundSize: '200% 100%', animation: 'shizuku-shimmer 3s ease-in-out infinite',
              }} />
            </button>
          </div>
        </div>
      </div>
    );
  };

  // 播放頁沒歌可放（例如按了 YouTube 播放器的 X 停掉）就顯示搜尋頁，不留一張沒有返回鍵的空白頁。
  const page = view === 'player' && !current ? 'search' : view;

  // 子視圖信號給 PhoneShell 的 YouTube 宿主：播放主頁全寬，其他子視圖精簡收合。
  useEffect(() => { setMusicSubview(page); }, [page]);
  // 進播放頁重讀我的歌單（歌單頁可能剛改過收藏，愛心要即時同步）
  useEffect(() => { if (page === 'player') refreshMyPlaylists(); }, [page, refreshMyPlaylists]);
  useEffect(() => () => setMusicSubview('search'), []);

  return (
    <div className="absolute inset-0 overflow-hidden">
      {page === 'search' && renderSearch()}
      {page === 'player' && renderPlayer()}
      {page === 'settings' && renderSettings()}
      {page === 'youtube' && (
        <YouTubeConnectPanel onBack={() => setView('search')} reserveYouTubeSpace={current?.source === 'youtube'} />
      )}
      {page === 'playlists' && (
        <CharacterPlaylistPage
          characters={characters}
          reserveYouTubeSpace={current?.source === 'youtube'}
          onBack={() => setView('search')}
          onPlayTrack={async (track) => {
            const opened = await queueYoutubeTrack(track, { autoplay: true });
            if (opened) setView('player');
            return opened;
          }}
          onPlayPlaylist={async (tracks) => {
            if (!tracks.length) return false;
            // 整單播放沿用既有佇列：整份換成這份歌單的可播放曲目，從第一首播。
            const songs = tracks.map(musicTrackToSong);
            await playSong(songs[0], { replaceQueue: songs, startIdx: 0 });
            setView('player');
            return true;
          }}
        />
      )}
      {page === 'my-playlists' && (
        <MyPlaylistsPage
          reserveYouTubeSpace={current?.source === 'youtube'}
          currentSong={current}
          onBack={() => setView('search')}
          onToast={addToast}
          onOpenSettings={() => setView('settings')}
          onPlayQueue={async (queue, startIdx) => {
            if (!queue.length) return;
            // 整單連續播放沿用既有佇列：整份換成這份歌單的可播放曲目，從 startIdx 播。
            await playSong(queue[startIdx], { replaceQueue: queue, startIdx });
            setView('player');
          }}
        />
      )}
      {page === 'local' && (
        <LocalLibraryPage
          onBack={() => setView('search')}
          onOpenPlayer={() => setView('player')}
        />
      )}
      {/* 加入我的歌單 sheet（T-43）：搜尋結果與播放頁「加入歌單」共用，關閉後重讀 store 同步愛心 */}
      {addToMyPlaylistSong && (
        <AddToMyPlaylistSheet
          song={addToMyPlaylistSong}
          onClose={() => { setAddToMyPlaylistSong(null); refreshMyPlaylists(); }}
          onToast={addToast}
        />
      )}
      {/* 手动对轴 modal — 全屏覆盖，不开新 view */}
      {showLyricVersions && current && isStreaming && (() => {
        const guess = current.source === 'apple-music' ? { track: current.name, artist: current.artists } : guessSongFromYouTube(current.name, current.artists);
        return (
          <LyricVersionSheet
            guess={guess}
            clearTopPx={current.source === 'youtube' ? YOUTUBE_PLAYER_BOTTOM : 0}
            initialCandidates={lyricCandidates}
            durationSec={duration > 0 ? duration : current.duration}
            onSearch={searchLyricVersions}
            onChoose={rec => {
              if (!chooseLyricVersion(rec)) { addToast('這個版本沒有可用的時間軸', 'error'); return; }
              setShowLyricVersions(false);
              addToast('已換成這個歌詞版本', 'success');
              trackEvent('选用歌词版本', { source: 'lrclib' });
            }}
            onImport={text => {
              if (!importLyricsLrc(text)) { addToast('沒有讀到時間戳，需要 LRC 格式（例如 [01:23.45] 歌詞）', 'error'); return; }
              setShowLyricVersions(false);
              addToast('已匯入歌詞', 'success');
              trackEvent('选用歌词版本', { source: 'manual' });
            }}
            onAuto={() => { resetLyricsForCurrent(); setShowLyricVersions(false); }}
            onClose={() => setShowLyricVersions(false)}
          />
        );
      })()}

      {showLyricSync && current && current.local && (() => {
        const fmt = (s: number) => {
          if (!isFinite(s)) return '0:00.0';
          const m = Math.floor(s / 60);
          const sec = (s % 60).toFixed(1).padStart(4, '0');
          return `${m}:${sec}`;
        };
        const setLineTime = (idx: number, t: number) => {
          setSyncDraft(prev => {
            const next = [...prev];
            next[idx] = Math.max(0, t);
            return next;
          });
        };
        const tapCurrent = (idx: number) => setLineTime(idx, progress);
        const resetAuto = () => {
          if (!duration || duration <= 0) return;
          const intro = Math.min(2, duration * 0.05);
          const outro = Math.min(3, duration * 0.05);
          const usable = Math.max(duration - intro - outro, duration * 0.6);
          const step = usable / lyric.length;
          setSyncDraft(lyric.map((_, i) => intro + i * step));
        };
        const saveSync = () => {
          if (!current) return;
          // 把 draft 写到 song.lyricLineTimings 里 → addLocalSong 上行覆盖
          const updated: Song = { ...current, lyricLineTimings: syncDraft };
          addLocalSong(updated);
          // 重新 playSong 让 LyricLine 立即用新时间
          playSong(updated, { alsoSetQueue: false });
          setShowLyricSync(false);
          addToast('對軸已儲存 ✦', 'success');
          trackEvent('保存歌词对轴');
        };

        return (
          <div className="absolute inset-0 z-50 flex flex-col"
            style={{ background: `linear-gradient(180deg, #ffffff 0%, ${C.bg} 60%, ${C.bgDeep} 100%)` }}>
            <BokehBg />
            {/* Header */}
            <div className="relative z-10 shizuku-glass-strong"
              style={{ borderBottom: `1px solid rgba(255,255,255,0.3)`, paddingTop: 'var(--chrome-top)' }}>
              <div className="flex items-center justify-between h-12 px-4">
                <button onClick={() => setShowLyricSync(false)} className="text-[11px] px-2 py-1 rounded-full" style={{ color: C.muted }}>取消</button>
                <div className="flex items-center gap-1.5">
                  <Crosshair size={13} weight="duotone" color={C.primary} />
                  <span className="text-[12px] tracking-[0.25em]" style={{ color: C.primary, fontFamily: 'Georgia, serif' }}>歌詞對軸</span>
                </div>
                <button onClick={saveSync} className="text-[11px] font-bold px-3 py-1 rounded-full"
                  style={{
                    background: `linear-gradient(135deg, ${C.primary}, ${C.accent})`,
                    color: 'white',
                    boxShadow: `0 2px 10px ${C.glow}50`,
                  }}>儲存</button>
              </div>
            </div>

            {/* Live progress + transport */}
            <div className="relative z-10 px-4 pt-3 pb-2 shrink-0">
              <div className="flex items-center gap-2 mb-2">
                <button onClick={togglePlay}
                  className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 active:scale-95 transition-transform"
                  style={{
                    background: `linear-gradient(135deg, ${C.primary}, ${C.accent})`,
                    color: 'white',
                    boxShadow: `0 3px 12px ${C.glow}50`,
                  }}
                >
                  {playing ? <PauseIcon size={14} weight="fill" /> : <PlayIcon size={14} weight="fill" />}
                </button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between text-[10px] mb-1" style={{ color: C.muted, fontFamily: 'monospace' }}>
                    <span style={{ color: C.primary, fontWeight: 600 }}>{fmt(progress)}</span>
                    <span>{fmt(duration)}</span>
                  </div>
                  <div className="h-1 rounded-full shizuku-glass cursor-pointer relative"
                    onClick={(e) => {
                      const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
                      seek((e.clientX - rect.left) / rect.width);
                    }}
                  >
                    <div className="absolute top-0 left-0 h-full rounded-full"
                      style={{
                        width: `${duration > 0 ? (progress / duration) * 100 : 0}%`,
                        background: `linear-gradient(90deg, ${C.primary}, ${C.glow})`,
                      }} />
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <button onClick={resetAuto} className="text-[10px] underline" style={{ color: C.muted }}>
                  重設為平均分布
                </button>
                <p className="text-[10px] flex-1 text-right" style={{ color: C.muted }}>
                  播放時點 ⊙，把目前時間設給該句
                </p>
              </div>
            </div>

            {/* Lyric list with tap-to-set */}
            <div className="flex-1 overflow-y-auto px-3 pb-6 shizuku-scrollbar relative z-10 pt-1">
              {lyric.length === 0 ? (
                <div className="text-center text-[11px] py-12" style={{ color: C.faint }}>沒有歌詞可對軸</div>
              ) : (
                <div className="space-y-1.5">
                  {lyric.map((l, i) => {
                    const t = syncDraft[i] ?? l.t;
                    const isActive = i === activeLyricIdx;
                    return (
                      <div key={i}
                        className="flex items-center gap-2 rounded-xl px-2.5 py-2 transition-all"
                        style={{
                          background: isActive
                            ? `linear-gradient(135deg, ${C.glow}25, ${C.lavender}18)`
                            : 'rgba(255,255,255,0.5)',
                          border: `1px solid ${isActive ? C.glow + '60' : C.faint + '30'}`,
                          boxShadow: isActive ? `0 2px 12px ${C.glow}30` : 'none',
                        }}
                      >
                        <span className="text-[9px] tabular-nums w-5 text-center shrink-0" style={{ color: C.faint }}>{i + 1}</span>
                        <button
                          onClick={() => tapCurrent(i)}
                          className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 active:scale-90 transition-all"
                          style={{
                            background: `${C.primary}15`,
                            border: `1px solid ${C.primary}30`,
                            color: C.primary,
                          }}
                          title="把這句設為目前播放時間"
                        >
                          ⊙
                        </button>
                        <div className="flex-1 min-w-0">
                          <div className="text-[12px] truncate" style={{ color: isActive ? C.primary : C.text, fontWeight: isActive ? 600 : 400 }}>
                            {l.text}
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className="text-[9px] tabular-nums" style={{ color: C.muted, fontFamily: 'monospace' }}>{fmt(t)}</span>
                            <button
                              onClick={() => setLineTime(i, t - 0.2)}
                              className="text-[9px] px-1 rounded"
                              style={{ color: C.faint }}
                            >−.2s</button>
                            <button
                              onClick={() => setLineTime(i, t + 0.2)}
                              className="text-[9px] px-1 rounded"
                              style={{ color: C.faint }}
                            >+.2s</button>
                            <button
                              onClick={() => seek(duration > 0 ? t / duration : 0)}
                              className="text-[9px] px-1 rounded ml-auto"
                              style={{ color: C.accent }}
                            >跳到這裡</button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

    </div>
  );
};

export default MusicApp;
import { useAppShortcut } from '../utils/appShortcutLaunch';
import { AppID as ShortcutAppID } from '../types';
