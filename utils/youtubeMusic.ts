/**
 * YouTube 音乐：统一曲目模型、播放器适配器、搜索服务、一起听会话。
 *
 * 架构（见 docs/youtube-music.md）：
 *   - MusicTrack 是本地 / YouTube 共用的曲目模型；Song（MusicContext）
 *     与 MusicTrack 之间用 songToMusicTrack / musicTrackToSong 互转。
 *   - MusicPlayerAdapter 是播放路径的统一接口；YouTubePlayerAdapter 包住
 *     IFrame Player API，本地歌直接走 MusicContext 里的 <audio>。
 *     YouTube 播放器必须保持可见；音乐页与聊天共用 PhoneShell 外壳
 *     上同一宿主，不移动 iframe。宿主不合格就停止播放。
 *   - 搜索：主路径是浏览器拿 App 设置里的 youtubeApiKey（用户自己粘贴的
 *     BYOK，和橘子汽水 Key 同一个做法）直接调 YouTube Data API v3；
 *     没有 Key 时才走中心 Worker 代理 /youtube/search（Worker 读自己的
 *     YOUTUBE_API_KEY Secret），代理只是可选项、不是必需的。Key 绝不进
 *     VITE_ 环境变量（构建产物会把环境变量打进前端 JS，人人可见），
 *     备份时遵守用户的 API 密钥开关（见 utils/backupSecrets.ts）。
 *   - 角色只能知道曲目的元数据（标题/艺人/来源/状态/进度），听不到
 *     声音本身；一起听的状态经 ListeningSession 同步（见下）。
 */
import type { Song } from '../context/MusicContext';
import type { CharPlaylistSong } from '../types';
import { appleTrackId } from './appleMusic';

/* ───────────── 统一曲目 ───────────── */
export type MusicSource = 'youtube' | 'apple-music' | 'local';

export interface MusicTrack {
  /** 统一 id：YouTube 是 `yt:<videoId>`，本地歌是数字 id 的字符串 */
  id: string;
  source: MusicSource;
  title: string;
  artist: string;
  coverUrl?: string;
  /** 秒 */
  duration?: number;
  videoId?: string;
  /** 本地歌的 <audio> 直链（YouTube 没有，走 IFrame） */
  audioUrl?: string;
  /** YouTube 影片簡介：給對話上下文用，讓角色知道影片在講什麼 */
  description?: string;
}

export const youtubeTrackId = (videoId: string): string => `yt:${videoId}`;

/** Song.id 是 number；YouTube 曲目进队列时用 videoId 的稳定哈希当 id。 */
export const youtubeSongNumericId = (videoId: string): number => {
  let h = 2166136261;
  for (let i = 0; i < videoId.length; i++) {
    h ^= videoId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // 负数 id 段留给 YouTube，避免和本地歌的正数 id 撞上
  return -(Math.abs(h) % 2147483647) - 1;
};

export const songToMusicTrack = (song: Song): MusicTrack => {
  if (song.source === 'apple-music' && song.appleMusicId) {
    return { id: appleTrackId(song.appleMusicId), source: 'apple-music', title: song.name,
      artist: song.artists, coverUrl: song.albumPic || undefined, duration: song.duration || undefined };
  }
  if (song.source === 'youtube' && song.videoId) {
    return {
      id: youtubeTrackId(song.videoId),
      source: 'youtube',
      title: song.name,
      artist: song.artists,
      coverUrl: song.albumPic || undefined,
      duration: song.duration || undefined,
      videoId: song.videoId,
      description: song.description || undefined,
    };
  }
  return {
    id: String(song.id),
    source: 'local',
    title: song.name,
    artist: song.artists,
    coverUrl: song.albumPic || undefined,
    duration: song.duration || undefined,
  };
};

export const musicTrackToSong = (track: MusicTrack): Song => {
  if (track.source === 'youtube' && track.videoId) {
    return {
      id: youtubeSongNumericId(track.videoId),
      name: track.title,
      artists: track.artist,
      album: '',
      albumPic: track.coverUrl || '',
      duration: track.duration || 0,
      fee: 0,
      source: 'youtube',
      videoId: track.videoId,
      description: track.description || undefined,
    };
  }
  return {
    id: Number(track.id) || 0,
    name: track.title,
    artists: track.artist,
    album: '',
    albumPic: track.coverUrl || '',
    duration: track.duration || 0,
    fee: 0,
    local: true,
  };
};

/* ───────────── 播放器适配器 ───────────── */
export type AdapterPlayerState = 'unstarted' | 'playing' | 'paused' | 'buffering' | 'ended' | 'cued';

export interface MusicPlayerAdapter {
  /** 播放器挂载到哪个 DOM 容器（YouTube 需要真实可见的 iframe 容器；audio 不用）。 */
  attach(container: HTMLElement | null): void;
  detach(): void;
  load(track: MusicTrack): void;
  play(): void;
  pause(): void;
  seekTo(seconds: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): AdapterPlayerState;
  onStateChange(cb: (state: AdapterPlayerState) => void): () => void;
  onError(cb: (message: string) => void): () => void;
  destroy(): void;
}

type Listener<T> = (arg: T) => void;

const makeEmitter = <T>() => {
  const set = new Set<Listener<T>>();
  return {
    emit: (arg: T) => { for (const cb of [...set]) { try { cb(arg); } catch {} } },
    on: (cb: Listener<T>) => { set.add(cb); return () => { set.delete(cb); }; },
  };
};

/** IFrame Player API 的错误码 → 可读提示（见 docs/youtube-music.md）。 */
export const YOUTUBE_IFRAME_ERRORS: Record<number, string> = {
  2: '视频参数无效（YouTube 错误 2）',
  5: 'HTML5 播放器出错（YouTube 错误 5），请重试',
  100: '该视频不存在或已被设为私享（YouTube 错误 100）',
  101: '视频所有者禁止在其他网站播放（YouTube 错误 101）',
  150: '视频所有者禁止在其他网站播放（YouTube 错误 150）',
  153: '该视频不可嵌入播放（YouTube 错误 153）',
};

export const youtubeIframeErrorMessage = (code: number): string =>
  YOUTUBE_IFRAME_ERRORS[code] || `YouTube 播放出错（错误 ${code}）`;

// YT 官方状态码：-1 未开始，0 结束，1 播放中，2 暂停，3 缓冲，5 已提示播放位置
const YT_STATE_MAP: Record<number, AdapterPlayerState> = {
  [-1]: 'unstarted',
  0: 'ended',
  1: 'playing',
  2: 'paused',
  3: 'buffering',
  5: 'cued',
};

type YTPlayerLike = {
  loadVideoById: (id: string | { videoId: string; startSeconds?: number }) => void;
  cueVideoById: (id: string) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getIframe: () => HTMLIFrameElement | null;
  destroy: () => void;
};

let ytApiPromise: Promise<any> | null = null;

/** 只加载一次 IFrame API；浏览器环境外（测试）直接 reject，调用方按无播放器处理。 */
export const loadYouTubeIframeApi = (): Promise<any> => {
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      reject(new Error('YouTube IFrame API 需要浏览器环境'));
      return;
    }
    const w = window as any;
    if (w.YT?.Player) { resolve(w.YT); return; }
    const prev = w.onYouTubeIframeAPIReady;
    const tag = document.createElement('script');
    const fail = () => {
      cleanup();
      tag.remove();
      reject(new Error('YouTube IFrame API 載入失敗，請重試。'));
    };
    const onReady = () => {
      if (!w.YT?.Player) return;
      cleanup();
      try { if (typeof prev === 'function') prev(); } catch {}
      resolve(w.YT);
    };
    const timer = window.setTimeout(fail, 12000);
    function cleanup() {
      window.clearTimeout(timer);
      tag.onerror = null;
      if (w.onYouTubeIframeAPIReady === onReady) w.onYouTubeIframeAPIReady = prev;
    }
    w.onYouTubeIframeAPIReady = onReady;
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.onerror = fail;
    document.head.appendChild(tag);
  });
  // 加载失败允许下次重试
  ytApiPromise.catch(() => { ytApiPromise = null; });
  return ytApiPromise;
};

/**
 * YouTube IFrame 播放器适配器。
 * attach 只接收可见且符合最低尺寸的 PhoneShell 宿主（政策见 docs/youtube-music.md）。
 * PhoneShell 提供一个固定宿主；路由切换不搬运 iframe，只变更布局。
 * 宿主不可见或不足最小尺寸时暂停并清理，以免隐藏播放。
 * 首次点播会在播放器就绪时尝试；若浏览器拦截，需要再点一次可见的播放按钮。
 */
export class YouTubePlayerAdapter implements MusicPlayerAdapter {
  private container: HTMLElement | null = null;
  private player: YTPlayerLike | null = null;
  private pendingTrack: MusicTrack | null = null;
  private resumeAtSec = 0;
  private ready = false;
  private state: AdapterPlayerState = 'unstarted';
  private stateEmitter = makeEmitter<AdapterPlayerState>();
  private errorEmitter = makeEmitter<string>();
  private destroyed = false;

  private initializing = false;
  private requestedPlay = false;
  private generation = 0;
  private failed = false;
  private mountedVideoId: string | undefined;
  private autoplayBlockedEmitter = makeEmitter<void>();

  attach(container: HTMLElement | null): void {
    if (this.container === container) return;
    if (this.player || this.initializing) this.suspend();
    this.container = container;
    if (container && this.pendingTrack) void this.createPlayer(this.pendingTrack);
  }

  detach(): void { this.attach(null); }

  suspend(): void {
    ++this.generation;
    this.initializing = false;
    this.requestedPlay = false;
    if (this.player) {
      if (this.ready && !this.failed && this.pendingTrack?.videoId === this.mountedVideoId) {
        // 剛重建、還沒開始播時 getCurrentTime 可能是 0：不拿它蓋掉原本的續播錨點。
        try { const t = this.player.getCurrentTime?.() || 0; if (t > 0) this.resumeAtSec = t; } catch {}
      }
      try { this.player.pauseVideo(); } catch {}
      try { this.player.destroy(); } catch {}
      this.container?.replaceChildren();
    }
    this.player = null;
    this.mountedVideoId = undefined;
    this.failed = false;
    this.ready = false;
    this.state = 'paused';
    this.stateEmitter.emit('paused');
  }

  /** Explicit user tap: resume the same player, or retry a failed/uninitialized one. */
  retryOrPlay(): void {
    if (!this.pendingTrack || !this.container || (this.state === 'playing' && !this.failed)) return;
    if (this.failed) this.suspend();
    if (!this.ready) this.requestedPlay = true;
    if (!this.player) {
      void this.createPlayer(this.pendingTrack);
    } else if (this.ready) {
      this.play();
    }
  }

  hasTrack(videoId?: string): boolean { return !!videoId && this.pendingTrack?.videoId === videoId; }

  onAutoplayBlocked(cb: () => void): () => void { return this.autoplayBlockedEmitter.on(cb); }

  load(track: MusicTrack, startWhenReady = false): void {
    if (track.source !== 'youtube' || !track.videoId) return;
    const changed = this.pendingTrack?.videoId !== track.videoId;
    if (changed) this.resumeAtSec = 0;
    this.pendingTrack = track;
    if (this.failed) this.suspend();
    this.requestedPlay = startWhenReady;
    if (!this.container) return;
    if (this.player) {
      if (this.ready) {
        if (changed) {
          try {
            if (startWhenReady) this.player.loadVideoById(track.videoId);
            else this.player.cueVideoById(track.videoId);
            this.mountedVideoId = track.videoId;
          } catch {}
        } else if (startWhenReady && this.state !== 'playing') {
          this.play();
        }
        this.requestedPlay = false;
      }
      return;
    }
    void this.createPlayer(track);
  }

  private async createPlayer(track: MusicTrack): Promise<void> {
    const host = this.container;
    if (this.destroyed || !host || !track.videoId || this.player || this.initializing) return;
    if (!host.isConnected || host.clientWidth < 200 || host.clientHeight < 200) return;
    const generation = ++this.generation;
    this.initializing = true;
    const current = () => generation === this.generation && !this.destroyed && this.container === host;
    let YT: any;
    try {
      YT = await loadYouTubeIframeApi();
    } catch (e: any) {
      if (current()) {
        this.initializing = false; this.failed = true;
        this.errorEmitter.emit(e?.message || 'YouTube IFrame API 加载失败');
      }
      return;
    }
    if (!current()) return;
    this.initializing = false;
    if (!host.isConnected || host.clientWidth < 200 || host.clientHeight < 200) return;
    // API 加载期间可能已经切了歌：以最新的 pendingTrack 为准
    const latest = this.pendingTrack;
    if (!latest?.videoId) return;
    host.replaceChildren();
    const el = document.createElement('div');
    host.appendChild(el);
    try {
      this.mountedVideoId = latest.videoId;
      this.player = new YT.Player(el, {
        videoId: latest.videoId,
        width: '100%', height: '100%',
        playerVars: {
          playsinline: 1, rel: 0, modestbranding: 1,
          ...(this.resumeAtSec > 0 ? { start: Math.floor(this.resumeAtSec) } : {}),
        },
        events: {
          onReady: () => {
            if (!current()) return;
            this.ready = true;
            const iframe = this.player?.getIframe?.();
            if (iframe) { iframe.style.width = '100%'; iframe.style.height = '100%'; }
            // Best effort for the explicit request. WebKit may require another real
            // tap after async initialization; onAutoplayBlocked exposes this fallback.
            const shouldPlay = this.requestedPlay;
            this.requestedPlay = false;
            const newest = this.pendingTrack?.videoId;
            if (newest && newest !== this.mountedVideoId) {
              if (shouldPlay) this.player?.loadVideoById(newest);
              else this.player?.cueVideoById(newest);
              this.mountedVideoId = newest;
            } else if (shouldPlay) {
              this.play();
            }
          },
          onAutoplayBlocked: () => { if (current()) this.autoplayBlockedEmitter.emit(); },
          onStateChange: (ev: any) => {
            if (!current()) return;
            const next = YT_STATE_MAP[ev?.data] || 'unstarted';
            this.state = next;
            this.stateEmitter.emit(next);
          },
          onError: (ev: any) => {
            if (!current()) return;
            this.failed = true;
            const code = typeof ev?.data === 'number' ? ev.data : -1;
            this.errorEmitter.emit(youtubeIframeErrorMessage(code));
          },
        },
      });
      // Fill the single host before and after YouTube fires onReady.
      const iframe = this.player.getIframe?.();
      if (iframe) { iframe.style.width = '100%'; iframe.style.height = '100%'; }
    } catch (e: any) {
      if (!current()) return;
      this.failed = true;
      this.errorEmitter.emit(e?.message || 'YouTube 播放器创建失败');
    }
  }

  play(): void { try { this.player?.playVideo(); } catch {} }
  pause(): void { try { this.player?.pauseVideo(); } catch {} }
  seekTo(seconds: number): void {
    if (!isFinite(seconds) || seconds < 0) return;
    // 播放器被拆掉時拖進度也記下來，下次建播放器從這裡開始。
    this.resumeAtSec = seconds;
    try { this.player?.seekTo(seconds, true); } catch {}
  }
  /**
   * 目前位置。播放器拆掉（回桌面、鎖屏、空間不夠）或剛重建還沒開始播時，回傳續播錨點
   * resumeAtSec，不回 0：進度條、歌詞和角色看到的位置都停在斷點。
   */
  getCurrentTime(): number {
    let live = 0;
    try { live = (this.ready && this.player?.getCurrentTime?.()) || 0; } catch {}
    return live > 0 ? live : this.resumeAtSec;
  }
  getDuration(): number {
    try {
      const d = this.player?.getDuration?.() || 0;
      return isFinite(d) ? d : 0;
    } catch { return 0; }
  }
  getPlayerState(): AdapterPlayerState { return this.state; }
  onStateChange(cb: Listener<AdapterPlayerState>): () => void { return this.stateEmitter.on(cb); }
  onError(cb: Listener<string>): () => void { return this.errorEmitter.on(cb); }
  destroy(): void {
    this.destroyed = true;
    this.detach();
    this.pendingTrack = null;
  }
}

/* ───────────── YouTube 搜索 ─────────────
 *
 * 主路径（BYOK）：浏览器直接调 YouTube Data API v3，Key 是用户在 App
 * 设置里自己粘贴的 youtubeApiKey（和橘子汽水 Key 同一个做法，每个部署
 * 的人贴自己的 Key，不用搭服务器就能用）。Key 放请求参数里是这套 API
 * 的标准做法；建 Key 时应在 Google Cloud Console 里把它限制为
 * 「仅 YouTube Data API v3」+ HTTP 来源限制（见 docs/youtube-music.md）。
 * 可选路径：没填 Key 时走中心 Worker 代理 /youtube/search，Worker 用
 * 自己的 YOUTUBE_API_KEY Secret。代理不是必需的。
 * VITE_ 环境变量绝不能放 Key：构建时会把值打进前端 JS，人人可见。
 */
export const YOUTUBE_SEARCH_MAX_RESULTS = 15;
export const YOUTUBE_SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
export const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';

export interface YouTubeSearchItem {
  videoId: string;
  title: string;
  channelTitle: string;
  coverUrl: string;
  /** 秒；拿不到时省略 */
  durationSec?: number;
  /** 影片簡介（snippet.description）：給對話上下文用，讓角色知道影片在講什麼 */
  description?: string;
}

export const buildYouTubeSearchParams = (query: string, maxResults = YOUTUBE_SEARCH_MAX_RESULTS) => ({
  part: 'snippet',
  type: 'video',
  videoEmbeddable: 'true',
  videoSyndicated: 'true',
  maxResults: String(Math.max(1, Math.min(YOUTUBE_SEARCH_MAX_RESULTS, maxResults))),
  q: query.trim(),
});

/** ISO 8601 时长（PT1H2M3S / PT4M5S / PT33S）→ 秒。 */
export const parseIso8601Duration = (iso: unknown): number => {
  if (typeof iso !== 'string') return 0;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso.trim());
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
};

/**
 * 从一段文本/链接里揪出 YouTube 视频 id（聊天里「贴链接 → 播放」的入口）。
 * 认这些形：
 *   https://www.youtube.com/watch?v=VIDEOID
 *   https://youtu.be/VIDEOID
 *   https://www.youtube.com/shorts/VIDEOID · /embed/VIDEOID · /live/VIDEOID · /v/VIDEOID
 *   https://music.youtube.com/watch?v=VIDEOID（同上）
 * id 必须是 11 位 [A-Za-z0-9_-]，否则不认（避免把 playlist 之类的参数当成视频）。
 * 只返回第一个命中的；不是 YouTube 链接 → null。
 */
export const extractYouTubeVideoId = (text: string): string | null => {
  if (!text) return null;
  const m = text.match(
    /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^#\s]*?v=|shorts\/|embed\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/,
  );
  return m ? m[1] : null;
};

/**
 * 聊天里的网页卡片（webpage_card）转成可播放的 YouTube 曲目。
 * 只有卡片链接是 YouTube 视频时才返回；标题/作者/封面取卡片上已有的（apizero
 * 视频解析或网页抓取给的），没有就用占位——播放器放出来以后迷你播放器再显示。
 * 不是 YouTube 视频 → null。
 */
export const youtubeTrackFromWebpage = (webpage: {
  url?: string; finalUrl?: string; title?: string; image?: string;
  description?: string;
  video?: { authorName?: string };
} | null | undefined): MusicTrack | null => {
  if (!webpage) return null;
  const videoId = extractYouTubeVideoId(webpage.finalUrl || webpage.url || '');
  if (!videoId) return null;
  return {
    id: youtubeTrackId(videoId),
    source: 'youtube',
    title: (webpage.title || '').trim() || 'YouTube 视频',
    artist: (webpage.video?.authorName || '').trim(),
    coverUrl: webpage.image || undefined,
    videoId,
    description: (webpage.description || '').trim() || undefined,
  };
};

/** Worker 代理返回的已归一化形状：{ items: [{ videoId, title, ... }] } */
export const parseYouTubeSearchResponse = (json: any): YouTubeSearchItem[] => {
  const items = Array.isArray(json?.items) ? json.items : [];
  const out: YouTubeSearchItem[] = [];
  for (const it of items) {
    const videoId = typeof it?.videoId === 'string' ? it.videoId : '';
    const title = typeof it?.title === 'string' ? it.title : '';
    if (!videoId || !title) continue;
    out.push({
      videoId,
      title,
      channelTitle: typeof it?.channelTitle === 'string' ? it.channelTitle : '',
      coverUrl: typeof it?.coverUrl === 'string' ? it.coverUrl : '',
      ...(typeof it?.durationSec === 'number' && it.durationSec > 0 ? { durationSec: it.durationSec } : {}),
      ...(typeof it?.description === 'string' && it.description.trim()
        ? { description: it.description.trim() } : {}),
    });
  }
  return out;
};

/** YouTube Data API 原始 search 响应形状（直接调用时用）。 */
export const parseGoogleSearchResponse = (
  json: any,
  durations: Record<string, number> = {},
): YouTubeSearchItem[] => {
  const items = Array.isArray(json?.items) ? json.items : [];
  const out: YouTubeSearchItem[] = [];
  for (const it of items) {
    const videoId = typeof it?.id?.videoId === 'string' ? it.id.videoId : '';
    const sn = it?.snippet || {};
    const title = typeof sn.title === 'string' ? sn.title : '';
    if (!videoId || !title) continue;
    const dur = durations[videoId] || 0;
    out.push({
      videoId,
      title,
      channelTitle: typeof sn.channelTitle === 'string' ? sn.channelTitle : '',
      coverUrl: sn.thumbnails?.high?.url || sn.thumbnails?.medium?.url || sn.thumbnails?.default?.url || '',
      ...(dur > 0 ? { durationSec: dur } : {}),
      ...(typeof sn.description === 'string' && sn.description.trim()
        ? { description: sn.description.trim() } : {}),
    });
  }
  return out;
};

/** YouTube Data API 原始 videos 响应 → videoId → 秒。 */
export const parseGoogleVideosDurations = (json: any): Record<string, number> => {
  const out: Record<string, number> = {};
  const items = Array.isArray(json?.items) ? json.items : [];
  for (const v of items) {
    if (typeof v?.id === 'string' && v.id) {
      const sec = parseIso8601Duration(v?.contentDetails?.duration);
      if (sec > 0) out[v.id] = sec;
    }
  }
  return out;
};

const searchCache = new Map<string, { items: YouTubeSearchItem[]; expires: number }>();

/** 测试用：清掉搜索缓存。 */
export const __clearYouTubeSearchCache = () => searchCache.clear();

export interface YouTubeSearchOptions {
  workerUrl: string;
  /** App 设置里的 youtubeApiKey（BYOK 主路径）；没填就走 Worker 代理。 */
  apiKey?: string;
  query: string;
  maxResults?: number;
  fetchImpl?: typeof fetch;
}

export class YouTubeSearchError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'YouTubeSearchError';
    this.status = status;
  }
}

const googleApiErrorMessage = (status: number, json: any): string => {
  const detail = typeof json?.error?.message === 'string' ? json.error.message : '';
  if (status === 400) {
    return 'YouTube API Key 无效：请检查设置里粘贴的 Key 是否正确，并确认已在 Google Cloud Console 启用 YouTube Data API v3';
  }
  if (status === 403) {
    if (/quota/i.test(detail)) return 'YouTube 免费配额已用完（每天 10,000 单位），明天再试或换个 Key';
    return 'Key 没有调用 YouTube Data API 的权限（可能没启用 API，或被来源限制拦住了）';
  }
  return detail || `YouTube 搜索失败（HTTP ${status}）`;
};

/** 主路径：浏览器直调 YouTube Data API v3（BYOK）。 */
async function searchYouTubeDirect(
  apiKey: string,
  query: string,
  maxResults: number,
  doFetch: typeof fetch,
): Promise<YouTubeSearchItem[]> {
  const params = buildYouTubeSearchParams(query, maxResults);
  const searchUrl = `${YOUTUBE_API_BASE}/search?${new URLSearchParams({ ...params, key: apiKey }).toString()}`;
  let res: Response;
  try {
    res = await doFetch(searchUrl);
  } catch (e: any) {
    throw new YouTubeSearchError(`YouTube 搜索请求失败：${e?.message || '网络错误'}`);
  }
  const searchJson: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new YouTubeSearchError(googleApiErrorMessage(res.status, searchJson), res.status);
  // search 不返回时长，再打一次 videos（1 配额单位）补 contentDetails
  const ids = (Array.isArray(searchJson.items) ? searchJson.items : [])
    .map((it: any) => it?.id?.videoId)
    .filter((id: unknown): id is string => typeof id === 'string' && !!id);
  let durations: Record<string, number> = {};
  if (ids.length > 0) {
    try {
      const videosUrl = `${YOUTUBE_API_BASE}/videos?${new URLSearchParams({
        part: 'contentDetails', id: ids.join(','), key: apiKey,
      }).toString()}`;
      const videosRes = await doFetch(videosUrl);
      if (videosRes.ok) durations = parseGoogleVideosDurations(await videosRes.json().catch(() => ({})));
    } catch { /* 时长补不到不影响出结果 */ }
  }
  return parseGoogleSearchResponse(searchJson, durations);
}

/** 可选路径：走中心 Worker 代理（Worker 用自己的 YOUTUBE_API_KEY Secret）。 */
async function searchYouTubeViaProxy(
  workerUrl: string,
  query: string,
  maxResults: number,
  doFetch: typeof fetch,
): Promise<YouTubeSearchItem[]> {
  const params = buildYouTubeSearchParams(query, maxResults);
  const url = `${workerUrl}/youtube/search?${new URLSearchParams(params).toString()}`;
  let res: Response;
  try {
    res = await doFetch(url);
  } catch (e: any) {
    throw new YouTubeSearchError(`YouTube 搜索请求失败：${e?.message || '网络错误'}`);
  }
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) {
      throw new YouTubeSearchError('YouTube API Key 还没配好：请在音乐设置里粘贴自己的 Key，或给 Worker 配 YOUTUBE_API_KEY Secret', 401);
    }
    throw new YouTubeSearchError(json?.error || `YouTube 搜索失败（HTTP ${res.status}）`, res.status);
  }
  return parseYouTubeSearchResponse(json);
}

/**
 * 只在提交时调用（不要按 keystroke 调）：每次搜索都要花 YouTube API 配额
 * （search 100 单位 + videos 1 单位）。短期缓存 5 分钟，同一查询直接
 * 返回缓存结果。Key 在 App 设置里填了就直调，不过 Worker；没填才走代理。
 */
export async function searchYouTube(opts: YouTubeSearchOptions): Promise<YouTubeSearchItem[]> {
  const query = (opts.query || '').trim();
  if (!query) throw new YouTubeSearchError('请输入要搜的歌名或歌手');
  const apiKey = (opts.apiKey || '').trim();
  const workerUrl = (opts.workerUrl || '').replace(/\/+$/, '');
  if (!apiKey && !workerUrl) throw new YouTubeSearchError('音乐服务地址未配置');
  const maxResults = Math.max(1, Math.min(YOUTUBE_SEARCH_MAX_RESULTS, opts.maxResults ?? YOUTUBE_SEARCH_MAX_RESULTS));
  const cacheKey = `${query}|${maxResults}`;
  const now = Date.now();
  const hit = searchCache.get(cacheKey);
  if (hit && hit.expires > now) return hit.items;

  const doFetch = opts.fetchImpl || fetch;
  const items = apiKey
    ? await searchYouTubeDirect(apiKey, query, maxResults, doFetch)
    : await searchYouTubeViaProxy(workerUrl, query, maxResults, doFetch);
  searchCache.set(cacheKey, { items, expires: now + YOUTUBE_SEARCH_CACHE_TTL_MS });
  return items;
}

export const youtubeSearchItemToTrack = (item: YouTubeSearchItem): MusicTrack => ({
  id: youtubeTrackId(item.videoId),
  source: 'youtube',
  title: item.title,
  artist: item.channelTitle,
  coverUrl: item.coverUrl || undefined,
  duration: item.durationSec,
  videoId: item.videoId,
  description: item.description || undefined,
});

/* ───────────── 一起听会话 ───────────── */
export type ListeningSessionStatus = 'playing' | 'paused' | 'buffering' | 'ended';

export interface ListeningSession {
  sessionId: string;
  ownerId: string;
  characterId: string;
  track: MusicTrack;
  status: ListeningSessionStatus;
  /** 锚点：updatedAt 那一刻的进度（秒） */
  positionSec: number;
  playbackRate: number;
  updatedAt: number;
  revision: number;
  initiatedBy: 'user' | 'character';
}

export const createListeningSession = (input: {
  ownerId: string;
  characterId: string;
  track: MusicTrack;
  status?: ListeningSessionStatus;
  positionSec?: number;
  playbackRate?: number;
  initiatedBy?: 'user' | 'character';
  nowMs?: number;
}): ListeningSession => {
  const now = input.nowMs ?? Date.now();
  return {
    sessionId: `ls-${now}-${Math.floor(Math.random() * 1e6)}`,
    ownerId: input.ownerId,
    characterId: input.characterId,
    track: input.track,
    status: input.status ?? 'playing',
    positionSec: input.positionSec ?? 0,
    playbackRate: input.playbackRate ?? 1,
    updatedAt: now,
    revision: 1,
    initiatedBy: input.initiatedBy ?? 'user',
  };
};

/**
 * 估算此刻进度：P(t) = P0 + (t - t0) * r；只有 playing 才往前走，
 * paused / buffering / ended 都停在锚点。调用方在缓冲、广告、暂停、
 * 切歌（seek）时用 recalibrateSession 重新打锚。
 */
export const estimatePosition = (session: ListeningSession, nowMs: number = Date.now()): number => {
  const pos = session.status === 'playing'
    ? session.positionSec + ((nowMs - session.updatedAt) / 1000) * session.playbackRate
    : session.positionSec;
  const dur = session.track.duration;
  const clamped = Math.max(0, pos);
  return dur && dur > 0 ? Math.min(clamped, dur) : clamped;
};

export const recalibrateSession = (
  session: ListeningSession,
  patch: { positionSec?: number; playbackRate?: number; status?: ListeningSessionStatus; nowMs?: number },
): ListeningSession => ({
  ...session,
  positionSec: patch.positionSec ?? estimatePosition(session, patch.nowMs ?? Date.now()),
  ...(patch.playbackRate !== undefined ? { playbackRate: patch.playbackRate } : {}),
  ...(patch.status ? { status: patch.status } : {}),
  updatedAt: patch.nowMs ?? Date.now(),
  revision: session.revision + 1,
});

export const endListeningSession = (session: ListeningSession, nowMs: number = Date.now()): ListeningSession =>
  recalibrateSession(session, { status: 'ended', nowMs });

/** 角色歌單裡存的 YouTube 歌 → 可播放曲目；沒有有效 videoId 的舊曲目回 null。 */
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
