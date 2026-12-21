/**
 * 全局音乐播放上下文
 *
 * 本地音轨使用常驻 <audio>，YouTube 使用 PhoneShell 的可见宿主。
 * 播放队列和设置由本 Context 管理；YouTube 不做锁屏或不可见时的后台播放。
 */
import React, {
  createContext, useCallback, useContext, useEffect,
  useMemo, useRef, useState,
} from 'react';
import { DB } from '../utils/db';
import { stripLocalValue } from '../utils/backupSecrets';
import { getProxyWorkerUrl, PROXY_WORKER_CHANGED_EVENT } from '../utils/proxyWorker';
import type { PostProcessMusicHooks } from '../utils/applyAssistantPostProcessing';
import { resolveRefToDataUrl } from '../utils/blobRef';
import { formatUnknownError } from '../utils/errorSelfCheck';
import { readLocalTrackFile } from '../utils/localMusic';
import { trackEvent } from '../utils/analytics';
import { clearAppleRoleMusic, type RoleMusicProvider } from '../utils/musicTools';
import { pendingListenInviteStep, type PendingListenInvite } from '../utils/listenTogether';
import { publishMusicPlaybackStatus } from '../utils/musicPlaybackStatus';
import { appleTrackId, prepareAppleMusic, searchAppleCatalog, type AppleMusicPlayer } from '../utils/appleMusic';
import {
  findSyncedLyrics, forgetLyricsForTrack, guessSongFromYouTube, loadSavedLyrics, saveLyricsForTrack,
  searchSyncedLyrics, type LrclibRecord,
} from '../utils/lrclib';
import {
  createListeningSession, musicTrackToSong, recalibrateSession, searchYouTube,
  savedYouTubeTrack, songToMusicTrack, YouTubePlayerAdapter, youtubeTrackId,
  type ListeningSession, type ListeningSessionStatus, type MusicTrack, type YouTubeSearchItem,
} from '../utils/youtubeMusic';

/* ───────────── 类型 ───────────── */
/** 播放模式：列表循環／隨機播放／單曲循環（播放頁切換，存 MusicCfg 持久化）。 */
export type MusicPlayMode = 'loop' | 'shuffle' | 'single';

export interface MusicCfg {
  /**
   * YouTube Data API v3 的 Key（BYOK：使用者在連線設定裡自己貼上，和橘子汽水
   * Key 同一个做法）。每个部署的人贴自己的 Key，不用搭服务器就能用 YouTube
   * 搜歌；没填时搜索走 Worker 代理（Worker 读自己的 YOUTUBE_API_KEY
   * Secret），代理只是可选项。绝不放 VITE_ 环境变量。备份时按
   * utils/backupSecrets.ts 的登记去掉（见 sully_music_cfg_v1 的规则）。
   */
  youtubeApiKey: string;
  /**
   * YouTube 帳號同步（T-47）用的 OAuth Client ID：使用者在連線設定自己填（BYOK，同 youtubeApiKey，
   * 絕不放 VITE_）。Token Model：不用 client secret、不存 refresh token；access token 每次同步才取，
   * 只放記憶體（utils/youtubeOAuth.ts），這裡只有不屬於機密的 Client ID。
   */
  youtubeOAuthClientId?: string;
  onlineSource?: 'youtube' | 'apple-music';
  appleMusicDeveloperToken?: string;
  /**
   * 播放模式（T-45 收編）：原本只是 MusicProvider 的 useState、重開 App 就回
   * 列表循環；現在跟連線憑證同一份設定持久化，播放頁切換即寫回。舊資料沒有
   * 這欄時預設 'loop'（與收編前行為一致）。
   */
  playMode?: MusicPlayMode;
}

export interface Song {
  id: number;
  name: string;
  artists: string;
  album: string;
  albumPic: string;
  duration: number;
  fee: number;
  // ── Local-source extensions (used for AI-generated songs from 写歌 App) ──
  /** 本地歌（写歌 App 生成或本地曲库导入）——走 IndexedDB 里的音频 blob 播放。 */
  local?: boolean;
  /** IndexedDB key (under DB.assets) where the audio Blob lives. */
  localAssetKey?: string;
  /** 本地曲库里导入的文件（utils/localMusic.ts）。有它就是用户自己导入的音频。 */
  localFileId?: number;
  /** Optional MIME type — used to set <audio> source correctly. */
  localMimeType?: string;
  /** Cover gradient/color for songs without album art. */
  localCoverStyle?: string;
  /** 音源：'youtube' 时用 videoId 走 IFrame 播放器；不填就是本地歌（写歌 App 生成或本地曲库导入），走 <audio>。 */
  source?: 'youtube' | 'apple-music';
  appleMusicId?: string;
  appleMusicUrl?: string;
  /** YouTube 视频 id（source === 'youtube' 时必填）。 */
  videoId?: string;
  /** YouTube 影片簡介（搜尋／連結帶來的描述）：給對話上下文用，讓角色知道影片在講什麼。 */
  description?: string;
  /** Char ID(s) credited as co-author. */
  customAuthorCharIds?: string[];
  /** Raw lyric text (with [Verse]/[Chorus] markers OK) — for synced display. */
  localLyrics?: string;
  /** Manual timestamps (seconds) per visible lyric line — overrides auto distribution. */
  lyricLineTimings?: number[];
}

export interface LyricLine { t: number; text: string; }

/**
 * YouTube 歌的自動歌詞狀態（本地歌照舊用自己的歌詞，不查 LRCLIB）：
 * searching 查詢中；found 已有帶時間戳的歌詞；missing 沒有對得上的版本；failed 歌詞服務出錯。
 */
export type LyricLookupStatus = 'idle' | 'searching' | 'found' | 'missing' | 'failed';

/** 自動歌詞按曲目記：YouTube 用 `yt:<videoId>`。本地歌不走這條。 */
export const songLyricKey = (song?: Song | null): string | null =>
  song?.source === 'youtube' && song.videoId ? youtubeTrackId(song.videoId) : song?.source === 'apple-music' && song.appleMusicId ? appleTrackId(song.appleMusicId) : null;

/* ───────────── 默认 / 常量 ───────────── */
const LS_CFG_KEY = 'sully_music_cfg_v1';
const LS_STATE_KEY = 'sully_music_state_v1';
const LS_LOCAL_ALBUM_KEY = 'sully_music_local_album_v1';

const loadLocalAlbum = (): Song[] => {
  try {
    const raw = localStorage.getItem(LS_LOCAL_ALBUM_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
};
const saveLocalAlbum = (songs: Song[]) => {
  try { localStorage.setItem(LS_LOCAL_ALBUM_KEY, JSON.stringify(songs)); } catch {}
};
// YouTube 搜索走 Worker 代理（没填 Key 时）用的就是中心代理地址（设置 → 网络代理）。
export const MUSIC_DEFAULT_CFG: MusicCfg = {
  youtubeApiKey: '',
  playMode: 'loop',
};

/**
 * 把讀到的原始設定正規化成 MusicCfg：補預設、丟掉已移除的舊欄位
 * （cookie / quality / workerUrl）、playMode 不是合法值就回預設。
 * 舊版只有 3 欄位的資料照樣可讀。
 */
export const normalizeMusicCfg = (raw: unknown): MusicCfg => {
  const parsed = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const { cookie: _cookie, quality: _quality, workerUrl: _workerUrl, ...rest } =
    parsed as MusicCfg & { cookie?: unknown; quality?: unknown; workerUrl?: unknown };
  void _cookie; void _quality; void _workerUrl;
  const cfg: MusicCfg = { ...MUSIC_DEFAULT_CFG, ...rest };
  if (typeof cfg.youtubeApiKey !== 'string') cfg.youtubeApiKey = '';
  if (cfg.youtubeOAuthClientId != null && typeof cfg.youtubeOAuthClientId !== 'string') delete cfg.youtubeOAuthClientId;
  if (cfg.playMode !== 'loop' && cfg.playMode !== 'shuffle' && cfg.playMode !== 'single') {
    cfg.playMode = MUSIC_DEFAULT_CFG.playMode;
  }
  return cfg;
};

/* ───────────── 工具 ───────────── */
const normalizeHost = (u: string): string => (u || '').trim().replace(/\/+$/, '');

/**
 * 音乐请求实际要打的地址。YouTube 搜索走 Worker 代理（没填 Key 时）时用中心代理地址。
 */
export const resolveMusicWorkerUrl = (): string => normalizeHost(getProxyWorkerUrl());

const loadCfg = (): MusicCfg => {
  try {
    const raw = localStorage.getItem(LS_CFG_KEY);
    if (!raw) return { ...MUSIC_DEFAULT_CFG };
    const cleaned = stripLocalValue(LS_CFG_KEY, raw, true);
    if (cleaned === undefined) return { ...MUSIC_DEFAULT_CFG };
    if (cleaned !== raw) {
      try {
        if (localStorage.getItem(LS_CFG_KEY) === raw) localStorage.setItem(LS_CFG_KEY, cleaned);
      } catch { /* export guard still protects storage when cleanup fails */ }
    }
    return normalizeMusicCfg(JSON.parse(cleaned));
  } catch { return { ...MUSIC_DEFAULT_CFG }; }
};

/**
 * 实时播放快照 — 给 OSContext 主动消息流程读，避免 OSProvider 在 MusicProvider
 * 外层导致拿不到 useMusic()。MusicProvider mount 后会持续把当前播放状态写到这里。
 */
/**
 * 最近一次「一起听途中换歌」的记录 — 切歌本身不触发任何主动消息，
 * 只把信息留在这里，等 char 下一轮正常回复时经 prompt 注入"察觉"到换歌。
 */
export interface RecentTrackChange {
  previousSong: { id: number; name: string; artists: string };
  /** 换歌那一刻正在"一起听"的 char（只有这些 char 需要被提示） */
  charIds: string[];
  at: number;
}

/**
 * 最近一次 user 在音乐 App 里点「一起听」邀请 char 的记录 — 只用来让 char
 * 下一轮正常回复里让角色知道被邀请、自己决定怎么回，不触发主动消息。角色自己加入（tag /
 * 工具触发）不记在这里，只有 user 点邀请按钮才记。10 分钟内有效（见
 * chatRequestPayload 的 TRACK_CHANGE_FRESH_MS 同级窗口）。
 */
export interface RecentUserInvite {
  charId: string;
  at: number;
}

export interface MusicPlaybackSnapshot {
  current: Song | null;
  playing: boolean;
  lyric: LyricLine[];
  activeLyricIdx: number;
  /** YouTube 歌的歌詞是版本吻合、帶時間戳的（LRCLIB 自動對上、使用者選的版本或匯入的 LRC）。 */
  lyricSynced?: boolean;
  listeningTogetherWith: string[];
  cfg: MusicCfg;
  recentTrackChange?: RecentTrackChange | null;
  recentUserInvite?: RecentUserInvite | null;
  /** 当前一起听的会话（YouTube 和本地歌都走同一个会话模型） */
  listeningSession?: ListeningSession | null;
  /** 实时进度（秒）：YouTube 每 500ms 从适配器读，本地歌跟 <audio> timeupdate */
  progress?: number;
  /** 实时总时长（秒）：YouTube 从适配器读，本地歌从音频元数据 */
  duration?: number;
}
let __musicPlaybackSnapshot: MusicPlaybackSnapshot | null = null;
export const loadMusicPlaybackSnapshot = (): MusicPlaybackSnapshot | null => __musicPlaybackSnapshot;

/**
 * 这首歌能不能收进角色的歌单（给 prompt 的收歌用法开关用，也给 addSongToCharPlaylist 守门）。
 * - YouTube 的歌可以：歌单是角色本机的一份列表（不是 YouTube 歌单），按 videoId 存、按 videoId 播，
 *   不经过任何 YouTube API —— 所以这不是 YouTube 的限制，只是歌单的数据模型问题。
 * - 本地导入的文件不行：歌单条目没有可跨设备播放的引用，存了也放不了。
 * - 生成的歌（无 source）不行：同理，音频在本地资产里，歌单条目没地方挂。
 * - song 为空（没在放歌）返回 true：模型只在「正在听」时才有机会收歌，守门交给 addSongToCharPlaylist。
 */
export const canAddSongToCharPlaylist = (song?: Song | null): boolean =>
  song == null || (song.localFileId == null && song.source === 'youtube');

/**
 * 模块级 musicHooks 出口 — 给 ChatParser.MUSIC_ACTION 用的三个钩子打包成一个对象, 由
 * MusicProvider mount 后持续写入最新闭包. 让 useChatAI (本地 fetch 路径) 和
 * activeMsgRuntime (云端回复的冲刷) 都从这里取, 避免逻辑双份维护 / push 路径漏注入.
 * 行为细节见 chatParser.ts 的 MUSIC_ACTION 分支.
 */
let __musicHooks: PostProcessMusicHooks | null = null;
export const loadMusicHooks = (): PostProcessMusicHooks | null => __musicHooks;

const saveCfg = (cfg: MusicCfg) => {
  try { localStorage.setItem(LS_CFG_KEY, JSON.stringify(cfg)); } catch {}
};

/** 这首歌现在能不能放：本地歌（写歌 App 生成 / 本地曲库导入）或 YouTube 的歌。 */
const isPlayableSong = (s?: Song | null): boolean => !!s && (!!s.local || s.source === 'youtube' || (s.source === 'apple-music' && !!s.appleMusicId));

const loadState = (): { queue: Song[]; idx: number } => {
  try {
    const raw = localStorage.getItem(LS_STATE_KEY);
    if (!raw) return { queue: [], idx: -1 };
    const s = JSON.parse(raw);
    const state = { queue: Array.isArray(s.queue) ? s.queue : [], idx: typeof s.idx === 'number' ? s.idx : -1 };
    // 网易云已移除：旧队列里残留的网易云歌放不了，读出来直接丢掉（只改内存里这份，
    // 下次 saveState 写回的就是过滤后的）。
    const current = state.queue[state.idx];
    const queue = state.queue.filter(isPlayableSong);
    return { queue, idx: current ? queue.indexOf(current) : -1 };
  } catch { return { queue: [], idx: -1 }; }
};

const saveState = (queue: Song[], idx: number) => {
  try {
    if (queue.length === 0 && idx === -1 && !localStorage.getItem(LS_STATE_KEY)) return;
    localStorage.setItem(LS_STATE_KEY, JSON.stringify({ queue, idx }));
  } catch {}
};

export const parseLyric = (txt: string): LyricLine[] => {
  if (!txt) return [];
  const out: LyricLine[] = [];
  const re = /\[(\d+):(\d+)(?:\.(\d+))?\](.*)/;
  for (const line of txt.split(/\r?\n/)) {
    const m = re.exec(line); if (!m) continue;
    const mm = parseInt(m[1], 10), ss = parseInt(m[2], 10);
    const ms = m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) : 0;
    const text = m[4].trim(); if (!text) continue;
    out.push({ t: mm * 60 + ss + ms / 1000, text });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
};

/* ───────────── Context 定义 ───────────── */
type PlayMode = MusicPlayMode;

interface MusicContextType {
  cfg: MusicCfg;
  setCfg: (next: MusicCfg) => void;
  disconnectAppleMusic: () => Promise<void>;
  /** YouTube 搜索走 Worker 代理时的地址（设置里没填 Key 才用），来自 getProxyWorkerUrl() */
  effectiveWorkerUrl: string;

  // 播放队列 / 当前曲
  queue: Song[];
  setQueue: (next: Song[]) => void;
  idx: number;
  current: Song | null;

  // 播放状态
  playing: boolean;
  progress: number;
  duration: number;
  loadingSong: boolean;

  // 歌词
  lyric: LyricLine[];
  tlyric: LyricLine[];
  activeLyricIdx: number;
  /** YouTube 歌的自動歌詞（LRCLIB）狀態、來源與挑版本用的候選 */
  lyricStatus: LyricLookupStatus;
  lyricSource: 'lrclib' | 'manual' | null;
  lyricCandidates: LrclibRecord[];
  /** 換版本：用關鍵字重搜 LRCLIB（只回帶時間戳的） */
  searchLyricVersions: (query: string) => Promise<LrclibRecord[]>;
  /** 選一個 LRCLIB 版本，存成這首歌的歌詞 */
  chooseLyricVersion: (rec: LrclibRecord) => boolean;
  /** 匯入 LRC 文字（要有時間戳），存成這首歌的歌詞 */
  importLyricsLrc: (text: string) => boolean;
  /** 清掉這首歌選過／匯入的歌詞，重新自動找 */
  resetLyricsForCurrent: () => void;

  // 操作
  playSong: (song: Song, opts?: { alsoSetQueue?: boolean; replaceQueue?: Song[]; startIdx?: number }) => Promise<void>;
  togglePlay: () => void;
  nextSong: () => void;
  prevSong: () => void;
  seek: (pct: number) => void;
  /**
   * 停掉目前這首並清掉它（不是藏起來）：停播放器、清佇列、結束一起聽，
   * 播放器從聊天頁消失，重開 App 也不會回來。聊天頁小播放器的關閉鈕用。
   */
  stopCurrentTrack: () => void;

  // 播放模式 & 喜欢
  playMode: PlayMode;
  setPlayMode: (m: PlayMode) => void;
  liked: boolean;
  toggleLike: () => Promise<boolean>;

  // 一起听 — 当前哪些 char 和 user 一起听（仅视觉状态，不影响播放）
  // 歌曲切换 / 结束时自动清空
  listeningTogetherWith: string[];
  addListeningPartner: (charId: string) => void;
  removeListeningPartner: (charId: string) => void;
  clearListeningPartners: () => void;
  /** 等她选好歌才加入的那笔邀请（挑歌卡片据此判断还算不算数）；没有就是 null */
  pendingListenInvite: PendingListenInvite | null;
  /** 最近一次一起听途中换歌的记录（供 prompt 注入"察觉换歌"，不触发主动消息） */
  recentTrackChange: RecentTrackChange | null;
  /**
   * user 在音乐 App 里点「一起听」邀请 char（不是角色自己加入）—— 记一笔，
   * 供 prompt 注入"她刚邀请你一起听"（不给固定台词），不触发主动消息。
   */
  recentUserInvite: RecentUserInvite | null;
  /** user 点邀请按钮：加入一起听 + 记 recentUserInvite（角色自己加入走 addListeningPartner） */
  inviteListeningPartner: (charId: string) => void;
  /** 还没在放歌时点「一起听」：记下要邀谁，她选好歌（10 分钟内）就自动邀请 */
  requestListenInviteAfterPick: (charId: string) => void;
  /**
   * 她在聊天室一起听卡片上自己换歌（上一首／下一首／换歌单）时先调：正在一起听的角色
   * 跟着进下一首，不像别处换歌那样结束一起听。换歌的记录照记，角色下一轮仍会察觉换了歌。
   */
  keepListeningPartnerAcrossSwitch: () => void;

  // 一起听会话 — 共享的 now-playing 状态（曲目 / 状态 / 估算进度 / 修订号）。
  // 角色只能读到元数据，听不到声音。第一版只在本机维护、经快照进 prompt，
  // 不走 WebSocket、不做快照同步（见 docs/youtube-music.md）。
  listeningSession: ListeningSession | null;
  endListeningSession: () => void;

  // One stable visible slot outside the keyed PhoneShell app stage.
  registerYoutubePlayerContainer: (el: HTMLElement | null) => void;
  youtubePlaybackIssue: string | null;
  /** 搜 YouTube（只在提交时调；Key 在设置里填了就直调，不过 Worker） */
  searchYouTubeTracks: (query: string) => Promise<YouTubeSearchItem[]>;
  /** 把一首 YouTube 曲目排进队列；autoplay=true 时立即播放 */
  queueYoutubeTrack: (track: MusicTrack, opts?: { autoplay?: boolean }) => Promise<boolean>;
  /** 当前曲目的统一模型（给角色音乐工具读元数据用） */
  getCurrentTrack: () => MusicTrack | null;

  // toast 转发 (解耦)
  toast: (msg: string, type?: 'info' | 'success' | 'error') => void;
  setToastHandler: (h: (msg: string, type?: 'info' | 'success' | 'error') => void) => void;

  // 「一起写的歌」专辑 — 从 写歌 App 同步过来的本地生成歌
  localAlbumSongs: Song[];
  addLocalSong: (song: Song) => void;
  removeLocalSong: (songId: number) => void;
  /** 本地曲库删掉一个文件后调用：从队列里拿掉，正在放的就停下并释放 object URL。 */
  forgetLocalFile: (fileId: number) => void;
  // 实时重录状态 — 让音乐 App 即使在切到其他界面也能看到"正在重录"提示
  regeneratingId: number | null;
  regeneratingStatus: string;
  markRegenerating: (id: number | null, status?: string) => void;
}

const MusicContext = createContext<MusicContextType | undefined>(undefined);
export const MusicPreviewProvider = MusicContext.Provider;

/* ───────────── Provider ───────────── */
export const MusicProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [cfg, setCfgState] = useState<MusicCfg>(loadCfg);
  const setCfg = useCallback((next: MusicCfg) => {
    const prev = loadCfg();
    if (next.onlineSource !== prev.onlineSource || next.appleMusicDeveloperToken !== prev.appleMusicDeveloperToken) clearAppleRoleMusic();
    setCfgState(next);
    saveCfg(next);
  }, []);

  // 中心地址（设置 → 网络代理）。YouTube 搜索没填 Key 时走 Worker 代理，用的就是它。
  // 进 state 是为了让设置页显示的"当前生效地址"能跟着变——请求那边不看这份，每次现读中心配置。
  const [centralWorkerUrl, setCentralWorkerUrl] = useState<string>(getProxyWorkerUrl);
  useEffect(() => {
    const onProxyChanged = () => setCentralWorkerUrl(getProxyWorkerUrl());
    window.addEventListener(PROXY_WORKER_CHANGED_EVENT, onProxyChanged);
    return () => window.removeEventListener(PROXY_WORKER_CHANGED_EVENT, onProxyChanged);
  }, []);

  const effectiveWorkerUrl = resolveMusicWorkerUrl();

  const initialState = useMemo(loadState, []);
  const [queue, setQueueState] = useState<Song[]>(initialState.queue);
  const [idx, setIdx] = useState<number>(initialState.idx);
  const current = idx >= 0 && idx < queue.length ? queue[idx] : null;

  // 「一起写的歌」本地专辑 — 由写歌 App 同步过来的 ACE-Step / MiniMax 出歌
  const [localAlbumSongs, setLocalAlbumSongs] = useState<Song[]>(loadLocalAlbum);
  const addLocalSong = useCallback((song: Song) => {
    setLocalAlbumSongs(prev => {
      // 同 id 去重，新版本覆盖
      const filtered = prev.filter(s => s.id !== song.id);
      const next = [song, ...filtered];
      saveLocalAlbum(next);
      return next;
    });
    // Keep the queue object in sync too. MusicApp downloads from `current`,
    // so a stale queue entry would otherwise keep the pre-regeneration asset key.
    setQueueState(prev => prev.map(item => item.id === song.id ? song : item));
  }, []);
  const removeLocalSong = useCallback((songId: number) => {
    setLocalAlbumSongs(prev => {
      const next = prev.filter(s => s.id !== songId);
      saveLocalAlbum(next);
      return next;
    });
  }, []);

  // 重录状态 — 单个 id + 状态文案，跨 App 可见
  const [regeneratingId, setRegeneratingId] = useState<number | null>(null);
  const [regeneratingStatus, setRegeneratingStatus] = useState<string>('');
  const markRegenerating = useCallback((id: number | null, status: string = '') => {
    setRegeneratingId(id);
    setRegeneratingStatus(status);
  }, []);

  const setQueue = useCallback((next: Song[]) => {
    setQueueState(next);
  }, []);

  // 队列持久化。挂载时那一次跳过：读到什么就是什么，不必写回；
  // 读时已把旧队列里残留的已移除音源的歌过滤掉（见 loadState），写回会改掉存着的那份。
  const skipInitialSaveRef = useRef(true);
  useEffect(() => {
    if (skipInitialSaveRef.current) { skipInitialSaveRef.current = false; return; }
    saveState(queue, idx);
  }, [queue, idx]);

  // 响应 localStorage 镜像自愈（lsMirror 回填后派发 storage 事件）或跨标签页同步
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === LS_CFG_KEY) {
        clearAppleRoleMusic();
        setCfgState(loadCfg());
      }
      if (e.key === null || e.key === LS_STATE_KEY) {
        const nextState = loadState();
        setQueueState(nextState.queue);
        setIdx(nextState.idx);
      }
      if (e.key === null || e.key === LS_LOCAL_ALBUM_KEY) {
        setLocalAlbumSongs(loadLocalAlbum());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // 播放
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loadingSong, setLoadingSong] = useState(false);

  // 歌词
  const [lyric, setLyric] = useState<LyricLine[]>([]);
  const [tlyric, setTlyric] = useState<LyricLine[]>([]);
  const activeLyricIdx = useMemo(() => {
    if (!lyric.length) return -1;
    let i = 0;
    for (let k = 0; k < lyric.length; k++) if (lyric[k].t <= progress) i = k; else break;
    return i;
  }, [lyric, progress]);
  const [lyricStatus, setLyricStatus] = useState<LyricLookupStatus>('idle');
  const [lyricSource, setLyricSource] = useState<'lrclib' | 'manual' | null>(null);
  const [lyricCandidates, setLyricCandidates] = useState<LrclibRecord[]>([]);
  // playSong 每次載入 YouTube 歌都會先清空歌詞，同一首重載時靠這個讓下面的 effect 再跑一次。
  const [lyricReload, setLyricReload] = useState(0);

  // toast 转发
  const toastHandlerRef = useRef<(msg: string, type?: 'info' | 'success' | 'error') => void>(() => {});
  const toast = useCallback((msg: string, type: 'info' | 'success' | 'error' = 'info') => {
    try { toastHandlerRef.current(msg, type); } catch {}
  }, []);
  const setToastHandler = useCallback((h: (msg: string, type?: 'info' | 'success' | 'error') => void) => {
    toastHandlerRef.current = h;
  }, []);

  // legacy liked 只管本地生成歌：在 localAlbum（「一起寫的歌」）裡就算喜歡。
  // 播放頁收藏（T-44）重新定義為加入「我的收藏」預設歌單（utils/myPlaylists），
  // liked 判定由 MusicApp 合併查使用者歌單；這裡只保留本地生成歌的原行為。
  const liked = !!current && current.local && localAlbumSongs.some(s => s.id === current.id);
  const toggleLike = useCallback(async () => {
    if (!current) return false;
    // 串流歌與匯入檔不進「一起寫的歌」；收藏走播放頁愛心加入「我的收藏」。
    if (current.source === 'youtube' || current.source === 'apple-music' || current.localFileId != null) {
      toast('在播放頁點愛心，就能收藏進「我的收藏」', 'info');
      return false;
    }
    // ── 本地歌：toggle from album ──
    if (current.local) {
      const inAlbum = localAlbumSongs.some(s => s.id === current.id);
      if (inAlbum) {
        removeLocalSong(current.id);
        toast('已從「一起寫的歌」移除', 'info');
      } else {
        addLocalSong(current);
        toast('已加入「一起寫的歌」', 'success');
      }
      return true;
    }
    // 既不是本地生成歌也不是串流歌（舊佇列殘留的已移除音源）不可操作。
    toast('這首歌已不可用', 'error');
    return false;
  }, [current, localAlbumSongs, addLocalSong, removeLocalSong, toast]);

  // 播放模式：收編進 MusicCfg 持久化（T-45），播放頁切換即寫回設定，
  // 重開 App 沿用上次的模式；舊資料沒有 playMode 時預設列表循環。
  const playMode: PlayMode = cfg.playMode ?? 'loop';
  const setPlayMode = useCallback((mode: PlayMode) => {
    setCfg({ ...loadCfg(), playMode: mode });
  }, [setCfg]);

  // 一起听 - char 加入后在 miniPlayer / 播放页显示徽标；切歌 / 结束自动清空
  const [listeningTogetherWith, setListeningTogetherWith] = useState<string[]>([]);
  const addListeningPartner = useCallback((charId: string) => {
    setListeningTogetherWith(prev => prev.includes(charId) ? prev : [...prev, charId]);
  }, []);
  const removeListeningPartner = useCallback((charId: string) => {
    setListeningTogetherWith(prev => prev.filter(id => id !== charId));
  }, []);
  const clearListeningPartners = useCallback(() => {
    setListeningTogetherWith(prev => prev.length ? [] : prev);
  }, []);

  // user 在音乐 App 里点「一起听」邀请 char：记一笔，下一轮 prompt 让 char 知道被邀请（怎么回由角色决定）。
  // 角色自己加入（tag / 工具触发）走 addListeningPartner，不记在这里。
  const [recentUserInvite, setRecentUserInvite] = useState<RecentUserInvite | null>(null);
  const inviteListeningPartner = useCallback((charId: string) => {
    addListeningPartner(charId);
    setRecentUserInvite({ charId, at: Date.now() });
  }, [addListeningPartner]);

  // 一起听会话 — 共享的 now-playing 状态（见 ListeningSession）。
  // 会话的生命周期跟 listeningTogetherWith 走：有人加入就建、人都走了
  // 就结束、切歌就结束（换歌后 char 重新加入才建新的）。
  const [listeningSession, setListeningSession] = useState<ListeningSession | null>(null);
  const listeningSessionRef = useRef<ListeningSession | null>(null);
  listeningSessionRef.current = listeningSession;
  const endListeningSession = useCallback(() => {
    setListeningTogetherWith([]);
    setListeningSession(null);
  }, []);

  // 切歌后清空上一首的"一起听"。只结束状态，不触发主动消息 ——
  // 换歌信息记进 recentTrackChange，char 下一轮正常回复时经 prompt 注入察觉，
  // 自行决定是否重新加入。
  const previousSongRef = useRef<Song | null>(null);
  const listeningTogetherRef = useRef(listeningTogetherWith);
  listeningTogetherRef.current = listeningTogetherWith;
  // T-36：曲目、播放／暫停、一起聽名單變了就發布一次，給 LINE 快照同步讀（進度取發布當下的值）。
  const publishedSongIdRef = useRef<number | null>(null);
  useEffect(() => {
    // 剛切歌時 progress／duration 可能還是上一首的，這時從 0 算、長度取曲目自帶的。
    const sameSong = publishedSongIdRef.current === (current?.id ?? null);
    publishedSongIdRef.current = current?.id ?? null;
    publishMusicPlaybackStatus(current ? {
      songId: current.id, title: current.name, artists: current.artists, playing,
      positionSec: sameSong ? progress : 0,
      durationSec: current.duration || (sameSong ? duration : 0) || 0,
      listeningWith: listeningTogetherWith, at: Date.now(),
    } : null);
    // progress／duration 刻意不列：每秒都變，只在上面三樣變動時取一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, playing, listeningTogetherWith]);
  const [recentTrackChange, setRecentTrackChange] = useState<RecentTrackChange | null>(null);
  useEffect(() => {
    const previousSong = previousSongRef.current;
    if (previousSong && previousSong.id !== current?.id) {
      const wasListening = listeningTogetherRef.current;
      if (wasListening.length > 0) {
        setRecentTrackChange({
          previousSong: { id: previousSong.id, name: previousSong.name, artists: previousSong.artists },
          charIds: [...wasListening],
          at: Date.now(),
        });
      }
      setListeningTogetherWith([]);
      // 切歌 = 这次一起听结束（会话不跟着歌走，换歌后 char 重新加入才建新的）
      setListeningSession(null);
    }
    previousSongRef.current = current;
  }, [current]);

  // 没在放歌时点了「一起听」：等她选好歌再邀请（放在切歌清名单那个 effect 后面，
  // 同一次提交里先清旧名单、再把角色加进新这首的一起听）。
  // 角色请她挑歌、或角色自己放了一首，也走这里（by=character，不记 recentUserInvite）。
  const pendingListenInviteRef = useRef<PendingListenInvite | null>(null);
  // 同一份邀请的 state 镜像：挑歌卡片要跟着它更新（被覆盖、触发、清掉时卡片不再承诺加入）。
  const [pendingListenInvite, setPendingListenInviteState] = useState<PendingListenInvite | null>(null);
  const setPendingListenInvite = useCallback((next: PendingListenInvite | null) => {
    pendingListenInviteRef.current = next;
    setPendingListenInviteState(next);
  }, []);
  const requestListenInviteAfterPick = useCallback((charId: string) => {
    setPendingListenInvite({ charId, at: Date.now(), fromSongId: previousSongRef.current?.id ?? null, by: 'user' });
  }, [setPendingListenInvite]);
  const keepListeningPartnerAcrossSwitch = useCallback(() => {
    const charId = listeningTogetherRef.current[0];
    if (!charId) return;
    setPendingListenInvite({ charId, at: Date.now(), fromSongId: previousSongRef.current?.id ?? null, by: 'character' });
  }, [setPendingListenInvite]);
  /** 回传这笔邀请的时间，挑歌卡片记下它，只认同一笔。 */
  const offerListenPick = useCallback((charId: string): number => {
    const at = Date.now();
    setPendingListenInvite({ charId, at, fromSongId: previousSongRef.current?.id ?? null, by: 'character' });
    return at;
  }, [setPendingListenInvite]);
  const listenTogetherOnTrack = useCallback((charId: string, track: MusicTrack) => {
    const songId = musicTrackToSong(track).id;
    if (previousSongRef.current?.id === songId) { addListeningPartner(charId); return; }
    setPendingListenInvite({ charId, at: Date.now(), fromSongId: null, by: 'character', targetSongId: songId });
  }, [addListeningPartner, setPendingListenInvite]);
  useEffect(() => {
    const step = pendingListenInviteStep(pendingListenInviteRef.current, current?.id);
    if (step === 'wait') return;
    const pending = pendingListenInviteRef.current!;
    setPendingListenInvite(null);
    if (step !== 'fire') return;
    if (pending.by === 'user') inviteListeningPartner(pending.charId);
    else addListeningPartner(pending.charId);
  }, [current, inviteListeningPartner, addListeningPartner, setPendingListenInvite]);

  // 会话生命周期（跟 listeningTogetherWith 走）：
  //   有人加入且还没会话 → 建一个（锚点 = 此刻进度）；人都走了 → 结束。
  //   播放/暂停翻转 → 重新打锚（位置估算 P(t)=P0+(t-t0)*r 的 t0 就在这里换）。
  useEffect(() => {
    if (listeningTogetherWith.length === 0 || listeningSessionRef.current || !current) return;
    setListeningSession(createListeningSession({
      ownerId: 'user',
      characterId: listeningTogetherWith[0],
      track: songToMusicTrack(current),
      status: playing ? 'playing' : 'paused',
      positionSec: progress,
      // initiatedBy 目前没人读；user 点邀请的入口记在 recentUserInvite 里（prompt 用那个），
      // 不要拿这个字段判断"是不是 user 发起的"——它在这里写死 'character'。
      initiatedBy: 'character',
    }));
  }, [listeningTogetherWith, current, playing, progress]);
  useEffect(() => {
    if (listeningTogetherWith.length === 0) {
      setListeningSession(prev => (prev ? null : prev));
    }
  }, [listeningTogetherWith]);
  useEffect(() => {
    setListeningSession(prev => {
      if (!prev || prev.status === 'ended') return prev;
      const nextStatus: ListeningSessionStatus = playing ? 'playing' : 'paused';
      if (prev.status === nextStatus) return prev;
      return recalibrateSession(prev, { status: nextStatus });
    });
  }, [playing]);

  // 前进/后退 refs (避免循环依赖 & audio 事件闭包陷阱)
  const queueRef = useRef(queue); queueRef.current = queue;
  const idxRef = useRef(idx); idxRef.current = idx;
  const modeRef = useRef(playMode); modeRef.current = playMode;
  const cfgRef = useRef(cfg); cfgRef.current = cfg;
  const endedHandlerRef = useRef<() => void>(() => {});
  const playSeqRef = useRef(0);
  const applePlayerRef = useRef<AppleMusicPlayer | null>(null);
  const applePlayingId = useRef<string | null>(null);
  const applePlayChain = useRef(Promise.resolve());
  const disconnectAppleMusic = useCallback(async () => {
    clearAppleRoleMusic();
    ++playSeqRef.current;
    const player = applePlayerRef.current ?? await prepareAppleMusic(cfgRef.current.appleMusicDeveloperToken ?? '');
    applePlayingId.current = null;
    if (queueRef.current[idxRef.current]?.source === 'apple-music') { setLoadingSong(false); setPlaying(false); }
    await player.pause();
    await player.unauthorize();
  }, []);
  useEffect(() => {
    if (current?.source !== 'apple-music' || !current.appleMusicId) return;
    let last = 0, wasPlaying = false;
    const timer = window.setInterval(() => {
      const player = applePlayerRef.current;
      if (!player || applePlayingId.current !== current.appleMusicId) return;
      const t = Number.isFinite(player.currentPlaybackTime) ? player.currentPlaybackTime : 0;
      const d = Number.isFinite(player.currentPlaybackDuration) && player.currentPlaybackDuration > 0
        ? player.currentPlaybackDuration : current.duration;
      setProgress(t); setDuration(d); setPlaying(player.isPlaying);
      if (wasPlaying && !player.isPlaying && d > 0 && Math.max(t, last) >= d - 0.75) {
        applePlayingId.current = null;
        endedHandlerRef.current();
      }
      last = t; wasPlaying = player.isPlaying;
    }, 500);
    return () => window.clearInterval(timer);
  }, [current]);

  const youtubeAdapterRef = useRef<YouTubePlayerAdapter | null>(null);
  const youtubeContainerRef = useRef<HTMLElement | null>(null);
  const pendingYoutubeTrackRef = useRef<{ track: MusicTrack; playOnAttach: boolean } | null>(null);
  const [youtubePlaybackIssue, setYoutubePlaybackIssue] = useState<string | null>(null);
  const getYoutubeAdapter = useCallback(() => {
    if (!youtubeAdapterRef.current) youtubeAdapterRef.current = new YouTubePlayerAdapter();
    return youtubeAdapterRef.current;
  }, []);
  const registerYoutubePlayerContainer = useCallback((el: HTMLElement | null) => {
    // If the viewport was ineligible before the first iframe even existed,
    // recover the track later without carrying the old autoplay request across.
    if (!el && pendingYoutubeTrackRef.current) pendingYoutubeTrackRef.current.playOnAttach = false;
    if (youtubeContainerRef.current === el) return;
    youtubeContainerRef.current = el;
    const adapter = youtubeAdapterRef.current;
    if (!adapter) return;
    adapter.attach(el);
    if (el && pendingYoutubeTrackRef.current) {
      const pending = pendingYoutubeTrackRef.current;
      pendingYoutubeTrackRef.current = null;
      adapter.load(pending.track, pending.playOnAttach);
    }
  }, []);

  // IFrame 状态 / 报错 → 同步到 playing，并沿用 <audio> 那路的失败处理
  //（报错就清掉一起听伙伴，防止 UI 卡在残留状态）。
  useEffect(() => {
    const adapter = getYoutubeAdapter();
    const offState = adapter.onStateChange((state) => {
      if (state === 'ended') { endedHandlerRef.current(); return; }
      if (state === 'playing') { setPlaying(true); setYoutubePlaybackIssue(null); }
      if (state === 'paused') setPlaying(false);
    });
    const offError = adapter.onError((message) => {
      setPlaying(false);
      setListeningTogetherWith([]);
      setYoutubePlaybackIssue(message);
      toast(`播放失敗：${message}`, 'error');
    });
    const offBlocked = adapter.onAutoplayBlocked(() => setYoutubePlaybackIssue('自動播放被瀏覽器阻擋，請點播放。'));
    return () => { offState(); offError(); offBlocked(); };
  }, [getYoutubeAdapter, toast]);

  // YouTube 没有 timeupdate 事件：播放页开着时每 500ms 从适配器读进度/时长。
  useEffect(() => {
    if (current?.source !== 'youtube') return;
    const adapter = youtubeAdapterRef.current;
    if (!adapter) return;
    const tick = () => {
      setProgress(adapter.getCurrentTime());
      const d = adapter.getDuration();
      if (d > 0) setDuration(d);
      setPlaying(adapter.getPlayerState() === 'playing');
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [current]);

  // ── YouTube 自動歌詞（LRCLIB）──
  // 換到一首 YouTube 歌：先看本機有沒有使用者選過／匯入的歌詞；沒有就等拿到時長，
  // 用歌名＋歌手＋時長查 LRCLIB，只有版本吻合、帶時間戳的才自動用（見 utils/lrclib.ts）。
  const lyricKey = songLyricKey(current);
  const lyricKeyRef = useRef(lyricKey); lyricKeyRef.current = lyricKey;
  const lyricLookupStartedRef = useRef<string | null>(null);
  const lyricGeneration = useRef(0);
  const applyLrc = useCallback((lrc: string, source: 'lrclib' | 'manual'): boolean => {
    const lines = parseLyric(lrc);
    if (!lines.length) return false;
    setLyric(lines); setTlyric([]);
    setLyricSource(source); setLyricStatus('found');
    return true;
  }, []);
  useEffect(() => {
    ++lyricGeneration.current;
    lyricLookupStartedRef.current = null;
    setLyricCandidates([]);
    setLyricSource(null);
    if (!lyricKey) { setLyricStatus('idle'); return; }
    const saved = loadSavedLyrics(lyricKey);
    if (saved && applyLrc(saved.lrc, saved.source)) { lyricLookupStartedRef.current = lyricKey; return; }
    setLyricStatus('searching');
  }, [lyricKey, lyricReload, applyLrc]);
  const lyricDurationSec = current?.source === 'apple-music' ? current.duration || 0 : current?.source === 'youtube' ? (duration > 0 ? duration : current.duration || 0) : 0;
  const hasLyricDuration = lyricDurationSec > 0;
  useEffect(() => {
    if (!lyricKey || !current || !hasLyricDuration || lyricStatus !== 'searching') return;
    if (lyricLookupStartedRef.current === lyricKey) return;
    lyricLookupStartedRef.current = lyricKey;
    const key = lyricKey;
    const generation = lyricGeneration.current;
    const terms = current.source === 'apple-music' ? { track: current.name, artist: current.artists } : guessSongFromYouTube(current.name, current.artists);
    findSyncedLyrics({ ...terms, durationSec: lyricDurationSec })
      .then(res => {
        if (lyricKeyRef.current !== key || lyricGeneration.current !== generation) return;
        setLyricCandidates(res.candidates);
        const ok = !!res.match && applyLrc(res.match.syncedLyrics, 'lrclib');
        if (!ok) setLyricStatus('missing');
        trackEvent('自动抓歌词', { result: ok ? 'matched' : res.candidates.length ? 'candidates' : 'none' });
      })
      .catch(() => {
        if (lyricKeyRef.current !== key || lyricGeneration.current !== generation) return;
        setLyricStatus('failed');
        trackEvent('自动抓歌词', { result: 'failed' });
      });
    // lyricDurationSec 只在第一次拿到時長時用；之後每 500ms 的進度更新不重查。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lyricKey, hasLyricDuration, lyricStatus, current, applyLrc]);

  const searchLyricVersions = useCallback(async (query: string) => {
    const list = await searchSyncedLyrics(query, lyricDurationSec);
    return list;
  }, [lyricDurationSec]);
  const chooseLyricVersion = useCallback((rec: LrclibRecord) => {
    if (!lyricKey || !applyLrc(rec.syncedLyrics, 'lrclib')) return false;
    ++lyricGeneration.current;
    saveLyricsForTrack(lyricKey, { lrc: rec.syncedLyrics, source: 'lrclib', lrclibId: rec.id });
    return true;
  }, [lyricKey, applyLrc]);
  const importLyricsLrc = useCallback((text: string) => {
    if (!lyricKey || !applyLrc(text, 'manual')) return false;
    ++lyricGeneration.current;
    if (!saveLyricsForTrack(lyricKey, { lrc: text, source: 'manual' })) toast('歌詞已套用，但太長或空間不足，沒有存下來', 'info');
    return true;
  }, [lyricKey, applyLrc, toast]);
  const resetLyricsForCurrent = useCallback(() => {
    if (!lyricKey) return;
    forgetLyricsForTrack(lyricKey);
    setLyric([]); setTlyric([]);
    setLyricReload(n => n + 1);
  }, [lyricKey]);

  // 初始化 audio（仅 Provider 生命周期创建一次）
  useEffect(() => {
    const a = new Audio();
    a.preload = 'metadata';
    // 注意: 不要设置 crossOrigin — 这里只放本地导入的音频（blob URL），不需要跨域
    audioRef.current = a;

    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onTime = () => setProgress(a.currentTime);
    const onMeta = () => setDuration(a.duration || 0);
    // 播放出错 → 清掉 playing 状态 + 清掉"一起听"伙伴（防止 UI 卡在残留状态），并记录 MediaError 供报错自检诊断
    const onErr = () => {
      setPlaying(false);
      setListeningTogetherWith([]);
      // 主动清空或未加载曲目时不计为播放故障（浏览器对空 src 会派发 MEDIA_ERR_SRC_NOT_SUPPORTED）
      if (!a.getAttribute('src')) return;
      const mediaErrDesc = a.error ? formatUnknownError(a.error, '') : '';
      console.error('[Music] 音频播放失败', a.error || 'unknown media error');
      toast(mediaErrDesc ? `播放失败：${mediaErrDesc}` : '播放失败', 'error');
    };
    const onEnd = () => { endedHandlerRef.current(); };

    a.addEventListener('play', onPlay);
    a.addEventListener('pause', onPause);
    a.addEventListener('timeupdate', onTime);
    a.addEventListener('loadedmetadata', onMeta);
    a.addEventListener('error', onErr);
    a.addEventListener('ended', onEnd);

    return () => {
      a.removeEventListener('play', onPlay);
      a.removeEventListener('pause', onPause);
      a.removeEventListener('timeupdate', onTime);
      a.removeEventListener('loadedmetadata', onMeta);
      a.removeEventListener('error', onErr);
      a.removeEventListener('ended', onEnd);
      try { a.pause(); a.removeAttribute('src'); a.load(); } catch {}
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 播放单曲
  const playSong = useCallback(async (song: Song, opts: { alsoSetQueue?: boolean; replaceQueue?: Song[]; startIdx?: number } = {}) => {
    const { alsoSetQueue = true, replaceQueue, startIdx } = opts;

    if (replaceQueue) {
      setQueueState(replaceQueue);
      setIdx(typeof startIdx === 'number' ? startIdx : replaceQueue.findIndex(s => s.id === song.id));
    } else if (alsoSetQueue) {
      const qnow = queueRef.current;
      const existing = qnow.findIndex(s => s.id === song.id);
      if (existing >= 0) {
        setIdx(existing);
      } else {
        setQueueState(q => [...q, song]);
        setIdx(qnow.length);
      }
    }

    const seq = ++playSeqRef.current;
    if (song.source !== 'youtube') pendingYoutubeTrackRef.current = null;
    setLoadingSong(true); setLyric([]); setTlyric([]); setProgress(0); setDuration(0);
    try {
      if (song.source !== 'apple-music' && applePlayerRef.current && applePlayingId.current) {
        applePlayingId.current = null;
        void Promise.resolve(applePlayerRef.current.pause()).catch(() => {});
      }
      if (song.source === 'apple-music' && song.appleMusicId) {
        audioRef.current?.pause();
        youtubeAdapterRef.current?.suspend();
        const id = song.appleMusicId;
        setLyricReload(n => n + 1); setDuration(song.duration || 0); setPlaying(false);
        const player = await prepareAppleMusic(cfgRef.current.appleMusicDeveloperToken ?? '');
        if (seq !== playSeqRef.current) return;
        if (!player.isAuthorized) throw new Error('請先登入自己的 Apple Music 帳號。');
        applePlayerRef.current = player;
        const play = applePlayChain.current.then(async () => {
          if (seq !== playSeqRef.current) return;
          applePlayingId.current = null;
          await player.pause();
          if (seq !== playSeqRef.current) return;
          await player.setQueue({ song: id });
          if (seq !== playSeqRef.current) return;
          applePlayingId.current = id;
          try { await player.play(); }
          catch { throw new Error('無法播放，請確認 Apple Music 訂閱及瀏覽器權限。'); }
          if (seq !== playSeqRef.current) { applePlayingId.current = null; await player.pause(); return; }
          setPlaying(player.isPlaying);
        });
        applePlayChain.current = play.catch(() => {});
        await play; return;
      }
      // ── Local-source branch ── 本地生成的歌（写歌 App 出歌）和本地曲库导入的文件，从 IndexedDB 取 blob
      if (song.local && (song.localAssetKey || song.localFileId != null)) {
        const a = audioRef.current!;
        const entry = song.localFileId != null
          ? await readLocalTrackFile(song.localFileId).catch(() => null)
          : await DB.getAssetRaw(song.localAssetKey!).catch(() => null) as
            | { blob?: Blob; mimeType?: string }
            | Blob
            | null;
        if (seq !== playSeqRef.current) return;
        const blob: Blob | null = entry instanceof Blob ? entry : (entry?.blob instanceof Blob ? entry.blob : null);
        if (!blob) {
          toast('本地歌曲文件丢失', 'error');
          setLoadingSong(false);
          return;
        }
        youtubeAdapterRef.current?.suspend(); // 停掉 YouTube 那路，避免兩路同時出聲
        const prevSrc = a.src;
        if (prevSrc.startsWith('blob:')) URL.revokeObjectURL(prevSrc);
        a.src = URL.createObjectURL(blob);
        a.play().catch(() => {});

        // ── 本地歌词时间分布 ──
        // MiniMax / ACE-Step 不返回带时间戳的歌词，但我们写歌时就有原文。
        // 等 metadata 加载完拿到 duration → 把每行歌词均匀铺到时长上，
        // 实现「跟着歌词滚动」的播放器体验。
        if (song.localLyrics) {
          const distribute = () => {
            const dur = a.duration;
            if (!isFinite(dur) || dur <= 0) return;
            const lines = song.localLyrics!
              .split(/\r?\n/)
              .map(l => l.trim())
              // 跳过 [Verse]/[Chorus]/[Bridge] 等章节标记（纯时间标，不显示）
              // 也跳过空行
              .filter(l => l && !/^\[[^\]]+\]$/i.test(l));
            if (lines.length === 0) {
              setLyric([]);
              setTlyric([]);
              return;
            }
            // 用户手动对轴的优先用，没对过用平均分布兜底
            let synced: LyricLine[];
            if (song.lyricLineTimings && song.lyricLineTimings.length === lines.length) {
              synced = lines.map((text, i) => ({
                t: song.lyricLineTimings![i] ?? 0,
                text,
              }));
            } else {
              const intro = Math.min(2, dur * 0.05);
              const outro = Math.min(3, dur * 0.05);
              const usable = Math.max(dur - intro - outro, dur * 0.6);
              const step = usable / lines.length;
              synced = lines.map((text, i) => ({
                t: intro + i * step,
                text,
              }));
            }
            setLyric(synced);
            setTlyric([]);
          };
          if (a.readyState >= 1 && isFinite(a.duration) && a.duration > 0) {
            distribute();
          } else {
            const onMeta = () => { distribute(); a.removeEventListener('loadedmetadata', onMeta); };
            a.addEventListener('loadedmetadata', onMeta);
          }
        } else {
          setLyric([]);
          setTlyric([]);
        }

        if ('mediaSession' in navigator) {
          try {
            (navigator as any).mediaSession.metadata = new (window as any).MediaMetadata({
              title: song.name,
              artist: song.artists,
              album: song.album,
            });
          } catch {}
        }
        setLoadingSong(false);
        return;
      }

      // ── YouTube branch ── 走 IFrame 播放器（必须保持可见，容器在播放页或迷你播放器）。
      // 先停掉 <audio> 那路，避免两路同时出声。容器还没挂上时先把
      // 曲目记成 pending，等容器注册（registerYoutubePlayerContainer）再 load。
      if (song.source === 'youtube' && song.videoId) {
        const a = audioRef.current!;
        // 清掉上一首本地歌的 src：不然鎖屏「播放」會把殘留的本地歌放出來。
        a.pause();
        if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src);
        if (a.getAttribute('src')) { a.removeAttribute('src'); a.load(); }
        const track = songToMusicTrack(song);
        const adapter = getYoutubeAdapter();
        setLyric([]); setTlyric([]);
        setLyricReload(n => n + 1);
        setDuration(song.duration || 0);
        setYoutubePlaybackIssue(null);
        const activeContainer = youtubeContainerRef.current;
        if (activeContainer) {
          adapter.attach(activeContainer);
          adapter.load(track, true);
        } else {
          pendingYoutubeTrackRef.current = { track, playOnAttach: true };
        }
        if ('mediaSession' in navigator) {
          try {
            (navigator as any).mediaSession.metadata = new (window as any).MediaMetadata({
              title: song.name,
              artist: song.artists,
              album: song.album,
            });
          } catch {}
        }
        setLoadingSong(false);
        return;
      }

      // 走到这里的歌既不是本地也不是 YouTube——只能是旧队列里残留的已移除音源的歌，放不了。
      toast('这首歌已不可用', 'error');
      setLoadingSong(false);
      return;
    } catch (e: any) {
      if (seq === playSeqRef.current) {
        toast(`播放失败：${e.message}`, 'error');
      }
    } finally {
      if (seq === playSeqRef.current) {
        setLoadingSong(false);
      }
    }
  }, [toast]);

  // 下一首 / 上一首
  const nextSong = useCallback(() => {
    const q = queueRef.current; if (!q.length) return;
    const cur = idxRef.current; if (cur < 0) return;
    let n: number;
    if (modeRef.current === 'shuffle' && q.length > 1) {
      do { n = Math.floor(Math.random() * q.length); } while (n === cur);
    } else if (modeRef.current === 'single') {
      n = cur;
    } else {
      n = (cur + 1) % q.length;
    }
    setIdx(n); playSong(q[n], { alsoSetQueue: false });
  }, [playSong]);

  const prevSong = useCallback(() => {
    const q = queueRef.current; if (!q.length) return;
    const cur = idxRef.current; if (cur < 0) return;
    const n = (cur - 1 + q.length) % q.length;
    setIdx(n); playSong(q[n], { alsoSetQueue: false });
  }, [playSong]);

  // 自动下一首（end 事件）— 通过 ref 转发，以免 useEffect([], []) 闭包陷阱
  useEffect(() => {
    endedHandlerRef.current = () => {
      if (modeRef.current === 'single') {
        const song = queueRef.current[idxRef.current];
        if (song?.source === 'apple-music') { void playSong(song, { alsoSetQueue: false }); return; }
        const a = audioRef.current; if (a) { a.currentTime = 0; a.play().catch(() => {}); }
        return;
      }
      nextSong();
    };
  }, [nextSong, playSong]);

  const togglePlay = useCallback(() => {
    if (current?.source === 'apple-music') {
      const player = applePlayerRef.current;
      if (!player || applePlayingId.current !== current.appleMusicId) void playSong(current, { alsoSetQueue: false });
      else void Promise.resolve(player.isPlaying ? player.pause() : player.play())
        .catch(() => toast('無法播放 Apple Music，請確認訂閱及瀏覽器權限。', 'error'));
      return;
    }
    // Reuse the mounted YouTube player when possible. A restored queue loads
    // its track only after an explicit play tap.
    if (current?.source === 'youtube') {
      const adapter = youtubeAdapterRef.current;
      if (!adapter) return;
      if (adapter.getPlayerState() === 'playing') adapter.pause();
      else {
        if (adapter.hasTrack(current.videoId)) adapter.retryOrPlay();
        else void playSong(current, { alsoSetQueue: false });
      }
      return;
    }
    const a = audioRef.current; if (!a) return;
    // 刷新后 audio 元素是新创建的、尚未设置 src；此时按播放键应根据持久化的队列按需加载当前曲目
    if (!a.src) {
      const q = queueRef.current; const i = idxRef.current;
      const cur = i >= 0 && i < q.length ? q[i] : null;
      if (cur) playSong(cur, { alsoSetQueue: false });
      return;
    }
    if (a.paused) a.play().catch(() => {}); else a.pause();
  }, [playSong, current, toast]);

  const seek = useCallback((pct: number) => {
    if (current?.source === 'apple-music') {
      if (applePlayingId.current !== current.appleMusicId || !duration) return;
      const target = Math.max(0, Math.min(duration, duration * pct));
      void Promise.resolve(applePlayerRef.current?.seekToTime(target)).then(() => {
        setListeningSession(prev => prev ? recalibrateSession(prev, { positionSec: target }) : prev);
      }).catch(() => {});
      return;
    }
    if (current?.source === 'youtube') {
      const adapter = youtubeAdapterRef.current;
      const d = adapter?.getDuration() || duration;
      if (adapter && d > 0) {
        adapter.seekTo(d * pct);
        // 拖进度 = 重新打锚（会话位置估算的 t0 换掉）
        setListeningSession(prev => (prev ? recalibrateSession(prev, { positionSec: d * pct }) : prev));
      }
      return;
    }
    const a = audioRef.current; if (!a || !duration) return;
    a.currentTime = Math.max(0, Math.min(duration, duration * pct));
    setListeningSession(prev => (prev ? recalibrateSession(prev, { positionSec: duration * pct }) : prev));
  }, [duration, current]);

  // 只暂停、不切换（给角色音乐工具 music_pause 用；togglePlay 会反着来）
  const pausePlayback = useCallback(() => {
    if (current?.source === 'apple-music') {
      void Promise.resolve(applePlayerRef.current?.pause()).catch(() => {});
      return;
    }
    if (current?.source === 'youtube') {
      youtubeAdapterRef.current?.pause();
      return;
    }
    const a = audioRef.current;
    if (a && !a.paused) a.pause();
  }, [current]);

  // 停掉目前這首並清掉它（聊天頁小播放器的關閉鈕用）：不是只藏起來。
  // YouTube 走 adapter.suspend()（拆掉 iframe 播放器、停聲音）；本地走 <audio> 清 src；
  // 佇列清空、一起聽結束，播放器從聊天頁消失，重開 App 也不會回來
  //（佇列清空後會持久化，current 變 null）。
  const stopCurrentTrack = useCallback(() => {
    ++playSeqRef.current;
    if (current?.source === 'apple-music') {
      applePlayingId.current = null;
      void Promise.resolve(applePlayerRef.current?.pause()).catch(() => {});
      setLoadingSong(false);
    }
    if (current?.source === 'youtube') {
      youtubeAdapterRef.current?.suspend();
    } else if (current) {
      const a = audioRef.current;
      if (a) { a.pause(); a.removeAttribute('src'); a.load(); }
    }
    endListeningSession();
    setQueueState([]);
    setIdx(-1);
    setPlaying(false);
    setProgress(0);
    setDuration(0);
  }, [current, endListeningSession]);

  const forgetLocalFile = useCallback((fileId: number) => {
    const q = queueRef.current;
    const cur = q[idxRef.current];
    if (cur?.localFileId === fileId) {
      playSeqRef.current++; // 作废还在读文件的那次播放
      const a = audioRef.current;
      if (a) {
        a.pause();
        if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src);
        a.removeAttribute('src');
        a.load();
      }
      setProgress(0); setDuration(0); setLyric([]); setTlyric([]); setLoadingSong(false);
    }
    const next = q.filter(s => s.localFileId !== fileId);
    if (next.length === q.length) return;
    setQueueState(next);
    setIdx(cur ? next.indexOf(cur) : -1);
  }, []);

  // Media Session handlers (锁屏播放/暂停/上下首)
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = (navigator as any).mediaSession;
    try {
      ms.setActionHandler('play', () => {
        const active = queueRef.current[idxRef.current];
        if (active?.source === 'apple-music') {
          if (!applePlayerRef.current || applePlayingId.current !== active.appleMusicId) void playSong(active, { alsoSetQueue: false });
          else void applePlayerRef.current.play().catch(() => {});
          return;
        }
        if (active?.source === 'youtube') {
          const adapter = youtubeAdapterRef.current;
          if (adapter?.hasTrack(active.videoId)) adapter.retryOrPlay();
          else void playSong(active, { alsoSetQueue: false });
          return;
        }
        const a = audioRef.current; if (!a) return;
        if (!a.src) {
          const q = queueRef.current; const i = idxRef.current;
          const cur = i >= 0 && i < q.length ? q[i] : null;
          if (cur) playSong(cur, { alsoSetQueue: false });
          return;
        }
        if (a.paused) a.play().catch(() => {});
      });
      ms.setActionHandler('pause', () => {
        if (queueRef.current[idxRef.current]?.source === 'apple-music') {
          void Promise.resolve(applePlayerRef.current?.pause()).catch(() => {});
          return;
        }
        if (queueRef.current[idxRef.current]?.source === 'youtube') {
          youtubeAdapterRef.current?.pause();
          return;
        }
        const a = audioRef.current; if (a && !a.paused) a.pause();
      });
      ms.setActionHandler('nexttrack', () => nextSong());
      ms.setActionHandler('previoustrack', () => prevSong());
      ms.setActionHandler('seekto', (details: any) => {
        if (queueRef.current[idxRef.current]?.source === 'apple-music') {
          if (typeof details.seekTime === 'number') void Promise.resolve(applePlayerRef.current?.seekToTime(details.seekTime)).catch(() => {});
          return;
        }
        if (queueRef.current[idxRef.current]?.source === 'youtube') {
          if (typeof details.seekTime !== 'number') return;
          youtubeAdapterRef.current?.seekTo(details.seekTime);
          setListeningSession(prev => (prev ? recalibrateSession(prev, { positionSec: details.seekTime }) : prev));
          return;
        }
        const a = audioRef.current; if (!a) return;
        if (typeof details.seekTime === 'number') a.currentTime = details.seekTime;
      });
    } catch { /* ignore */ }
  }, [nextSong, prevSong, playSong]);

  // 播放状态同步到 mediaSession
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try { (navigator as any).mediaSession.playbackState = playing ? 'playing' : 'paused'; } catch {}
  }, [playing]);

  // 把当前播放状态写到模块级快照，供非 React 调用者（OSContext.runProactive
  // 等位于 MusicProvider 上层的代码）读取。useMusic() 在那一层用不了。
  useEffect(() => {
    __musicPlaybackSnapshot = {
      current,
      playing,
      lyric,
      activeLyricIdx,
      lyricSynced: lyricKey != null && lyricStatus === 'found',
      listeningTogetherWith,
      cfg: { youtubeApiKey: cfg.youtubeApiKey, onlineSource: cfg.onlineSource },
      recentTrackChange,
      recentUserInvite,
      listeningSession,
      progress,
      duration,
    };
  }, [current, playing, lyric, activeLyricIdx, lyricKey, lyricStatus, listeningTogetherWith, cfg, recentTrackChange, recentUserInvite, listeningSession, progress, duration]);

  // ── YouTube / 音乐工具的运行时 ──
  /** 搜 YouTube（只在提交时调；Key 在设置里填了就直调，不过 Worker） */
  const searchYouTubeTracks = useCallback((query: string) => {
    return searchYouTube({ workerUrl: effectiveWorkerUrl, apiKey: cfgRef.current.youtubeApiKey, query });
  }, [effectiveWorkerUrl]);
  /** 当前曲目的统一模型（给角色音乐工具读元数据用） */
  const roleMusicProvider = useCallback((): RoleMusicProvider => cfgRef.current.onlineSource === 'apple-music' ? 'apple-music' : 'youtube', []);
  const searchRoleAppleMusic = useCallback(async (query: string) => {
    const token = cfgRef.current.appleMusicDeveloperToken ?? '';
    const allowed = () => roleMusicProvider() === 'apple-music' && (cfgRef.current.appleMusicDeveloperToken ?? '') === token;
    if (!allowed()) throw new Error('請先選用 Apple Music。');
    const player = await prepareAppleMusic(token);
    if (!allowed() || !player.isAuthorized) throw new Error('請先選用並登入 Apple Music，再搜尋曲庫。');
    const results = await searchAppleCatalog(player, query);
    if (!allowed() || !player.isAuthorized) throw new Error('Apple Music 來源或帳號已變更。');
    return results;
  }, [roleMusicProvider]);
  const getCurrentTrack = useCallback((): MusicTrack | null => {
    const q = queueRef.current; const i = idxRef.current;
    const cur = i >= 0 && i < q.length ? q[i] : null;
    return cur ? songToMusicTrack(cur) : null;
  }, []);
  /** 把一首 YouTube 曲目排进队列；autoplay=true 时立即播放 */
  const queueYoutubeTrack = useCallback(async (track: MusicTrack, opts?: { autoplay?: boolean }): Promise<boolean> => {
    const song = musicTrackToSong(track);
    try {
      if (opts?.autoplay) {
        const adapter = youtubeAdapterRef.current;
        if (track.videoId && getCurrentTrack()?.videoId === track.videoId && adapter?.hasTrack(track.videoId)) {
          adapter.retryOrPlay();
        } else {
          await playSong(song);
        }
      } else {
        setQueueState(prev => (prev.some(s => s.id === song.id) ? prev : [...prev, song]));
      }
      return true;
    } catch {
      return false;
    }
  }, [playSong, getCurrentTrack]);

  // 把整组 musicHooks 写到模块级 slot — useChatAI 和 activeMsgRuntime 都从这里取.
  // current / addListeningPartner 变化时刷新闭包, 保证读到的是最新 React state.
  // joinListeningTogether / addSongToCharPlaylist 等钩子由聊天后处理（applyAssistantPostProcessing）调用，
  // 角色音乐工具经这里读当前曲目 / 会话。
  useEffect(() => {
    __musicHooks = {
      getListeningSnapshot: () => {
        if (!current) return null;
        return {
          songId: current.id,
          name: current.name,
          artists: current.artists,
          album: current.album,
          albumPic: current.albumPic,
          duration: current.duration,
          fee: current.fee,
          ...(current.source === 'youtube' ? { source: 'youtube' as const, videoId: current.videoId } : {}),
        };
      },
      joinListeningTogether: (cid: string) => {
        addListeningPartner(cid);
      },
      isListeningWith: (cid: string) => listeningTogetherRef.current.includes(cid),
      listenTogetherOnTrack,
      offerListenPick,
      findPlaylistTrack: async (cid: string, videoId: string) => {
        const character = await DB.getCharacter(cid);
        for (const pl of character?.musicProfile?.playlists ?? []) {
          const song = pl.songs.find(s => s.videoId === videoId);
          const track = song ? savedYouTubeTrack(song) : null;
          if (track) return track;
        }
        return null;
      },
      getCurrentTrack,
      getListeningSession: () => listeningSessionRef.current,
      searchYoutube: searchYouTubeTracks,
      roleMusicProvider, searchRoleAppleMusic,
      queueYoutubeTrack,
      pausePlayback,
      endListeningSession,
      // 把歌加进 char 自己的歌单：直接落 DB（歌单是角色本机的一份列表，不是 YouTube 歌单），
      // 落完广播 'char-music-profile-updated' 让 OSContext 把新歌单同步回内存里的角色
      //（顺带刷主动消息 2.0 的云端快照）。YouTube 的歌按 videoId 存、按 videoId 播；
      // 本地导入的文件拒绝（没有可跨设备播放的引用），生成的歌也拒绝（音频在本地资产里）。
      addSongToCharPlaylist: async (cid, song, target) => {
        // Local track ids are only a fallback to explain why a local file can't
        // be saved; never match a search-selected YouTube video by numeric id.
        if (!song.videoId && song.id === current?.id && current?.localFileId != null) {
          return { refused: 'local-file' as const };
        }
        let saved: Awaited<ReturnType<typeof DB.addYouTubeSongToCharacterPlaylist>>;
        try {
          saved = await DB.addYouTubeSongToCharacterPlaylist(cid, song, target);
        } catch {
          return null;
        }
        if (!saved) return null;
        const { updatedProfile, ...result } = saved;
        if (updatedProfile) {
          window.dispatchEvent(new CustomEvent('char-music-profile-updated', {
            detail: { charId: cid, musicProfile: updatedProfile },
          }));
        }
        return result;
      },
    };
  }, [current, addListeningPartner, getCurrentTrack, searchYouTubeTracks, roleMusicProvider, searchRoleAppleMusic, queueYoutubeTrack, pausePlayback, endListeningSession, listenTogetherOnTrack, offerListenPick]);

  const value: MusicContextType = {
    cfg, setCfg, effectiveWorkerUrl, disconnectAppleMusic,
    queue, setQueue, idx, current,
    playing, progress, duration, loadingSong,
    lyric, tlyric, activeLyricIdx,
    lyricStatus, lyricSource, lyricCandidates,
    searchLyricVersions, chooseLyricVersion, importLyricsLrc, resetLyricsForCurrent,
    playSong, togglePlay, nextSong, prevSong, seek, stopCurrentTrack,
    playMode, setPlayMode,
    liked, toggleLike,
    listeningTogetherWith, addListeningPartner, removeListeningPartner, clearListeningPartners, pendingListenInvite,
    recentTrackChange, recentUserInvite, inviteListeningPartner, requestListenInviteAfterPick, keepListeningPartnerAcrossSwitch,
    listeningSession, endListeningSession,
    registerYoutubePlayerContainer, youtubePlaybackIssue, searchYouTubeTracks, queueYoutubeTrack, getCurrentTrack,
    toast, setToastHandler,
    localAlbumSongs, addLocalSong, removeLocalSong, forgetLocalFile,
    regeneratingId, regeneratingStatus, markRegenerating,
  };

  return <MusicContext.Provider value={value}>{children}</MusicContext.Provider>;
};

/** 不在 MusicProvider 裡（例如預覽／測試夾具）時回 null，不丟錯。 */
export const useOptionalMusic = (): MusicContextType | null => useContext(MusicContext) ?? null;

export const useMusic = (): MusicContextType => {
  const ctx = useContext(MusicContext);
  if (!ctx) throw new Error('useMusic must be used within MusicProvider');
  return ctx;
};
