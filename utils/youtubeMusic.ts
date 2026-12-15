/**
 * YouTube 音乐：统一曲目模型、播放器适配器、搜索服务、一起听会话。
 *
 * 架构（见 docs/youtube-music.md）：
 *   - MusicTrack 是网易云 / YouTube 共用的曲目模型；Song（MusicContext）
 *     与 MusicTrack 之间用 songToMusicTrack / musicTrackToSong 互转。
 *   - MusicPlayerAdapter 统一两种播放路径：NetEasePlayerAdapter 包住
 *     全局 <audio> 元素（现有路径不动），YouTubePlayerAdapter 包住
 *     IFrame Player API。YouTube 播放器必须保持可见（平台规定：不能
 *     藏起来只放背景音、不能拆音频视频、不能挡广告），所以它挂在
 *     音乐 App 播放页里，由 MusicApp 提供挂载容器。
 *   - 搜索：主路径是浏览器拿 App 设置里的 youtubeApiKey（用户自己粘贴的
 *     BYOK，和橘子汽水 Key 同一个做法）直接调 YouTube Data API v3；
 *     没有 Key 时才走中心 Worker 代理 /youtube/search（Worker 读自己的
 *     YOUTUBE_API_KEY Secret），代理只是可选项、不是必需的。Key 绝不进
 *     VITE_ 环境变量（构建产物会把环境变量打进前端 JS，人人可见），
 *     也不进备份（见 utils/backupSecrets.ts）。
 *   - 角色只能知道曲目的元数据（标题/艺人/来源/状态/进度），听不到
 *     声音本身；一起听的状态经 ListeningSession 同步（见下）。
 */
import type { Song } from '../context/MusicContext';

/* ───────────── 统一曲目 ───────────── */
export type MusicSource = 'netease' | 'youtube';

export interface MusicTrack {
  /** 统一 id：网易云是数字 id 的字符串，YouTube 是 `yt:<videoId>` */
  id: string;
  source: MusicSource;
  title: string;
  artist: string;
  coverUrl?: string;
  /** 秒 */
  duration?: number;
  videoId?: string;
  /** 网易云直链（YouTube 没有，走 IFrame） */
  audioUrl?: string;
}

export const youtubeTrackId = (videoId: string): string => `yt:${videoId}`;

/** Song.id 是 number；YouTube 曲目进队列时用 videoId 的稳定哈希当 id。 */
export const youtubeSongNumericId = (videoId: string): number => {
  let h = 2166136261;
  for (let i = 0; i < videoId.length; i++) {
    h ^= videoId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // 负数 id 段留给 YouTube，避免和网易云数字 id 撞上
  return -(Math.abs(h) % 2147483647) - 1;
};

export const songToMusicTrack = (song: Song): MusicTrack => {
  if (song.source === 'youtube' && song.videoId) {
    return {
      id: youtubeTrackId(song.videoId),
      source: 'youtube',
      title: song.name,
      artist: song.artists,
      coverUrl: song.albumPic || undefined,
      duration: song.duration || undefined,
      videoId: song.videoId,
    };
  }
  return {
    id: String(song.id),
    source: 'netease',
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
    source: 'netease',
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

/** 现有 <audio> 路径的薄适配器：不改动播放逻辑，只是包一层统一接口。 */
export class NetEasePlayerAdapter implements MusicPlayerAdapter {
  private audio: HTMLAudioElement;
  private stateEmitter = makeEmitter<AdapterPlayerState>();
  private errorEmitter = makeEmitter<string>();
  private disposers: Array<() => void> = [];

  constructor(audio: HTMLAudioElement) {
    this.audio = audio;
    const onPlay = () => this.stateEmitter.emit('playing');
    const onPause = () => this.stateEmitter.emit(this.audio.ended ? 'ended' : 'paused');
    const onEnded = () => this.stateEmitter.emit('ended');
    const onWaiting = () => this.stateEmitter.emit('buffering');
    const onPlaying = () => this.stateEmitter.emit('playing');
    const onError = () => this.errorEmitter.emit('音频播放失败');
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('error', onError);
    this.disposers.push(() => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('error', onError);
    });
  }

  attach(): void { /* <audio> 不需要 DOM 容器 */ }
  detach(): void {}

  load(track: MusicTrack): void {
    if (track.audioUrl) {
      this.audio.src = track.audioUrl;
      this.audio.load();
    }
  }
  play(): void { this.audio.play().catch(() => {}); }
  pause(): void { this.audio.pause(); }
  seekTo(seconds: number): void {
    if (isFinite(seconds) && seconds >= 0) this.audio.currentTime = seconds;
  }
  getCurrentTime(): number { return this.audio.currentTime || 0; }
  getDuration(): number { return isFinite(this.audio.duration) ? this.audio.duration : 0; }
  getPlayerState(): AdapterPlayerState {
    if (this.audio.ended) return 'ended';
    if (this.audio.seeking) return 'buffering';
    return this.audio.paused ? 'paused' : 'playing';
  }
  onStateChange(cb: Listener<AdapterPlayerState>): () => void { return this.stateEmitter.on(cb); }
  onError(cb: Listener<string>): () => void { return this.errorEmitter.on(cb); }
  destroy(): void { this.disposers.forEach(d => d()); this.disposers = []; }
}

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
    w.onYouTubeIframeAPIReady = () => {
      try { if (typeof prev === 'function') prev(); } catch {}
      resolve(w.YT);
    };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.onerror = () => reject(new Error('YouTube IFrame API 加载失败'));
    document.head.appendChild(tag);
  });
  // 加载失败允许下次重试
  ytApiPromise.catch(() => { ytApiPromise = null; });
  return ytApiPromise;
};

/**
 * YouTube IFrame 播放器适配器。
 * 播放器必须保持可见：attach 的容器由音乐 App 播放页渲染，不能 display:none、
 * 不能移出可视区、不能用透明/1px 遮罩盖住（YouTube 政策，见 docs/youtube-music.md）。
 * iOS 上首次播放仍需用户点一下（自动播放限制），load 后只 cue，不自动 play。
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

  attach(container: HTMLElement | null): void {
    this.container = container;
    if (!container) return;
    if (this.player || !this.pendingTrack) return;
    this.createPlayer(this.pendingTrack);
  }

  detach(): void {
    this.container = null;
  }

  /**
   * 暂停并销毁播放器，但记住当前曲目与进度：播放器必须保持可见才能出声，
   * 切出播放页（容器卸载）时就停掉；回到播放页重新 attach 时从断点续播。
   */
  suspend(): void {
    try { this.resumeAtSec = this.player?.getCurrentTime?.() || 0; } catch { this.resumeAtSec = 0; }
    try { this.player?.pauseVideo(); } catch {}
    try { this.player?.destroy(); } catch {}
    this.player = null;
    this.ready = false;
    this.state = 'paused';
    this.stateEmitter.emit('paused');
  }

  load(track: MusicTrack): void {
    if (track.source !== 'youtube' || !track.videoId) return;
    this.pendingTrack = track;
    this.resumeAtSec = 0;
    if (!this.container) return; // 容器还没挂上：等 attach 时再建播放器
    if (this.player) {
      if (this.ready) {
        try { this.player.loadVideoById(track.videoId); } catch {}
      }
      return;
    }
    this.createPlayer(track);
  }

  private async createPlayer(track: MusicTrack): Promise<void> {
    if (this.destroyed || !this.container || !track.videoId) return;
    let YT: any;
    try {
      YT = await loadYouTubeIframeApi();
    } catch (e: any) {
      this.errorEmitter.emit(e?.message || 'YouTube IFrame API 加载失败');
      return;
    }
    if (this.destroyed || !this.container) return;
    // API 加载期间可能已经切了歌：以最新的 pendingTrack 为准
    const latest = this.pendingTrack;
    if (!latest?.videoId) return;
    const host = this.container;
    // 容器里可能已有旧 iframe（重建时），先清掉
    host.innerHTML = '';
    const el = document.createElement('div');
    host.appendChild(el);
    try {
      this.player = new YT.Player(el, {
        videoId: latest.videoId,
        playerVars: {
          playsinline: 1, rel: 0, modestbranding: 1,
          ...(this.resumeAtSec > 0 ? { start: Math.floor(this.resumeAtSec) } : {}),
        },
        events: {
          onReady: () => { this.ready = true; },
          onStateChange: (ev: any) => {
            const next = YT_STATE_MAP[ev?.data] || 'unstarted';
            this.state = next;
            this.stateEmitter.emit(next);
          },
          onError: (ev: any) => {
            const code = typeof ev?.data === 'number' ? ev.data : -1;
            this.errorEmitter.emit(youtubeIframeErrorMessage(code));
          },
        },
      });
    } catch (e: any) {
      this.errorEmitter.emit(e?.message || 'YouTube 播放器创建失败');
    }
  }

  play(): void { try { this.player?.playVideo(); } catch {} }
  pause(): void { try { this.player?.pauseVideo(); } catch {} }
  seekTo(seconds: number): void {
    if (!isFinite(seconds) || seconds < 0) return;
    try { this.player?.seekTo(seconds, true); } catch {}
  }
  getCurrentTime(): number {
    try { return this.player?.getCurrentTime?.() || 0; } catch { return 0; }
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
    try { this.player?.destroy(); } catch {}
    this.player = null;
    this.container = null;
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
