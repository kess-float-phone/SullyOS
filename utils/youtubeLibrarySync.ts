/**
 * YouTube 帳號歌單同步（T-47）：把使用者自己的 YouTube 歌單＋喜歡的影片，單向匯入「我的歌單」。
 *
 *   - 只讀（youtube.readonly），不寫回 YouTube。
 *   - 手動「立即同步」才跑，不加背景排程。
 *   - 每份同步歌單標來源（MyPlaylist.youtubeSource），內容照 YouTube 鏡像：
 *     YouTube 上刪掉的歌單，本地也刪；歌曲照 YouTube 順序、按 videoId 去重。
 *   - 使用者自建的歌單與「我的收藏」完全不碰。
 *   - 任何一步失敗就整次放棄、不動本地資料，不會因為只抓到一半就把本地歌單刪掉。
 *
 * playlists.list?mine=true 只回使用者自己建的歌單，不含系統清單（喜歡的影片、稍後觀看，
 * YouTube Music 的「喜歡的音樂」LM 也不是它回的一般歌單），所以喜歡的影片另外用
 * videos.list?myRating=like 抓。YouTube Music 按讚的歌就是對同一支影片評「喜歡」，
 * 理論上會出現在這份清單裡；實際帳號上的覆蓋範圍要真機驗收確認（見 docs/youtube-music.md）。
 */
import { parseGoogleVideosDurations, parseIso8601Duration, YOUTUBE_API_BASE } from './youtubeMusic';
import {
  ensureFavorites,
  myPlaylistSongFromYouTubeItem,
  type MyPlaylist,
  type MyPlaylistSong,
} from './myPlaylists';

/** 每份清單最多匯入幾首（YouTube 每頁 50 筆，最多 100 頁），也避免撐爆本機儲存。 */
export const YT_SYNC_MAX_ITEMS_PER_LIST = 5000;
export const YT_LIKES_PLAYLIST_ID = 'yt-likes';
export const YT_LIKES_TITLE = '喜歡的影片';
const COVER_STYLES = ['gradient-01', 'gradient-02', 'gradient-03', 'gradient-04', 'gradient-05', 'gradient-06'];

export interface RemoteYouTubeVideo {
  videoId: string;
  title: string;
  channelTitle: string;
  coverUrl: string;
  durationSec?: number;
}

export interface RemoteYouTubeList {
  kind: 'playlist' | 'likes';
  id: string;
  title: string;
  description: string;
  videos: RemoteYouTubeVideo[];
  /** 超過上限沒抓完 */
  truncated?: boolean;
}

export class YouTubeSyncError extends Error {
  status?: number;
  reason: 'auth' | 'quota' | 'forbidden' | 'network' | 'api';
  constructor(reason: YouTubeSyncError['reason'], message: string, status?: number) {
    super(message);
    this.name = 'YouTubeSyncError';
    this.reason = reason;
    this.status = status;
  }
}

const syncErrorFromResponse = (status: number, json: any): YouTubeSyncError => {
  const detail = typeof json?.error?.message === 'string' ? json.error.message : '';
  const reason = json?.error?.errors?.[0]?.reason || '';
  if (status === 401) return new YouTubeSyncError('auth', 'YouTube 授權失效了，請重新連結', status);
  if (status === 403 && /quota/i.test(`${reason} ${detail}`)) {
    return new YouTubeSyncError('quota', 'YouTube 今天的免費配額用完了（每天 10,000 單位），明天再同步', status);
  }
  if (status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(`${reason} ${detail}`)) {
    return new YouTubeSyncError('forbidden', '這個 Google Cloud 專案還沒啟用 YouTube Data API v3', status);
  }
  if (status === 403) return new YouTubeSyncError('forbidden', detail || 'YouTube 拒絕了這次讀取', status);
  return new YouTubeSyncError('api', detail || `YouTube 讀取失敗（HTTP ${status}）`, status);
};

async function getJson(path: string, params: Record<string, string>, token: string, doFetch: typeof fetch): Promise<any> {
  const url = `${YOUTUBE_API_BASE}/${path}?${new URLSearchParams(params).toString()}`;
  let res: Response;
  try {
    res = await doFetch(url, { headers: { Authorization: `Bearer ${token}` } });
  } catch (e: any) {
    throw new YouTubeSyncError('network', `連不上 YouTube：${e?.message || '網路錯誤'}`);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw syncErrorFromResponse(res.status, json);
  return json;
}

/** 逐頁抓，直到沒有下一頁或到上限。回傳所有 items 和有沒有被截斷。 */
async function getAllPages(
  path: string,
  params: Record<string, string>,
  token: string,
  doFetch: typeof fetch,
  maxItems: number,
): Promise<{ items: any[]; truncated: boolean }> {
  const items: any[] = [];
  let pageToken = '';
  do {
    const json = await getJson(path, { ...params, maxResults: '50', ...(pageToken ? { pageToken } : {}) }, token, doFetch);
    if (Array.isArray(json?.items)) items.push(...json.items);
    pageToken = typeof json?.nextPageToken === 'string' ? json.nextPageToken : '';
    if (items.length >= maxItems) return { items: items.slice(0, maxItems), truncated: !!pageToken || items.length > maxItems };
  } while (pageToken);
  return { items, truncated: false };
}

const thumb = (sn: any): string =>
  sn?.thumbnails?.high?.url || sn?.thumbnails?.medium?.url || sn?.thumbnails?.default?.url || '';

/** playlistItems → 影片；已刪除／私人影片（沒有上傳者頻道）跳過。 */
export function parsePlaylistItems(items: any[]): RemoteYouTubeVideo[] {
  const out: RemoteYouTubeVideo[] = [];
  for (const it of items) {
    const sn = it?.snippet || {};
    const videoId = it?.contentDetails?.videoId || sn?.resourceId?.videoId;
    if (typeof videoId !== 'string' || !videoId) continue;
    if (typeof sn.videoOwnerChannelTitle !== 'string') continue; // 已刪除或私人影片
    out.push({
      videoId,
      title: typeof sn.title === 'string' ? sn.title : '',
      channelTitle: sn.videoOwnerChannelTitle.replace(/ - Topic$/, ''),
      coverUrl: thumb(sn),
    });
  }
  return out;
}

/** videos.list（myRating=like）→ 影片，這支 API 直接帶時長。 */
export function parseLikedVideos(items: any[]): RemoteYouTubeVideo[] {
  const out: RemoteYouTubeVideo[] = [];
  for (const v of items) {
    const videoId = typeof v?.id === 'string' ? v.id : '';
    if (!videoId) continue;
    const sn = v?.snippet || {};
    const dur = parseIso8601Duration(v?.contentDetails?.duration);
    out.push({
      videoId,
      title: typeof sn.title === 'string' ? sn.title : '',
      channelTitle: typeof sn.channelTitle === 'string' ? sn.channelTitle.replace(/ - Topic$/, '') : '',
      coverUrl: thumb(sn),
      ...(dur > 0 ? { durationSec: dur } : {}),
    });
  }
  return out;
}

/** playlistItems 不帶時長：50 支一批補 videos.list contentDetails（補不到不算錯）。 */
async function fillDurations(videos: RemoteYouTubeVideo[], token: string, doFetch: typeof fetch): Promise<void> {
  const missing = [...new Set(videos.filter(v => !v.durationSec).map(v => v.videoId))];
  const durations: Record<string, number> = {};
  for (let i = 0; i < missing.length; i += 50) {
    const json = await getJson('videos', { part: 'contentDetails', id: missing.slice(i, i + 50).join(','), maxResults: '50' }, token, doFetch);
    Object.assign(durations, parseGoogleVideosDurations(json));
  }
  for (const v of videos) if (!v.durationSec && durations[v.videoId]) v.durationSec = durations[v.videoId];
}

export interface FetchProgress { done: number; total: number; title: string }

/** 抓使用者的 YouTube 歌單（mine=true）＋喜歡的影片。 */
export async function fetchYouTubeLibrary(opts: {
  accessToken: string;
  doFetch?: typeof fetch;
  maxItemsPerList?: number;
  onProgress?: (p: FetchProgress) => void;
}): Promise<RemoteYouTubeList[]> {
  const doFetch = opts.doFetch ?? fetch;
  const token = opts.accessToken;
  const maxItems = opts.maxItemsPerList ?? YT_SYNC_MAX_ITEMS_PER_LIST;
  const { items: playlistItems } = await getAllPages('playlists', { part: 'snippet,contentDetails', mine: 'true' }, token, doFetch, 1000);
  const total = playlistItems.length + 1;
  const lists: RemoteYouTubeList[] = [];
  let done = 0;
  for (const p of playlistItems) {
    const id = typeof p?.id === 'string' ? p.id : '';
    if (!id) continue;
    const title = typeof p?.snippet?.title === 'string' && p.snippet.title.trim() ? p.snippet.title.trim() : '未命名歌單';
    opts.onProgress?.({ done, total, title });
    const { items, truncated } = await getAllPages('playlistItems', { part: 'snippet,contentDetails', playlistId: id }, token, doFetch, maxItems);
    const videos = parsePlaylistItems(items);
    await fillDurations(videos, token, doFetch);
    lists.push({
      kind: 'playlist', id, title,
      description: typeof p?.snippet?.description === 'string' ? p.snippet.description.trim() : '',
      videos, ...(truncated ? { truncated } : {}),
    });
    done += 1;
  }
  opts.onProgress?.({ done, total, title: YT_LIKES_TITLE });
  const liked = await getAllPages('videos', { part: 'snippet,contentDetails', myRating: 'like' }, token, doFetch, maxItems);
  lists.push({
    kind: 'likes', id: 'likes', title: YT_LIKES_TITLE, description: '你在 YouTube／YouTube Music 按讚的影片',
    videos: parseLikedVideos(liked.items), ...(liked.truncated ? { truncated: true } : {}),
  });
  opts.onProgress?.({ done: total, total, title: YT_LIKES_TITLE });
  return lists;
}

export const syncedPlaylistId = (remote: Pick<RemoteYouTubeList, 'kind' | 'id'>): string =>
  remote.kind === 'likes' ? YT_LIKES_PLAYLIST_ID : `yt-pl-${remote.id}`;

export interface MergeResult {
  lists: MyPlaylist[];
  added: number;
  updated: number;
  removed: number;
  songs: number;
  truncated: string[];
}

/**
 * 把抓到的 YouTube 清單合進本地歌單（純函式，方便測試）：
 *   - 同步歌單照 YouTube 鏡像：標題、簡介、歌曲（照順序、videoId 去重）整份覆蓋；
 *     本地保留標星、封面樣式、建立時間；同一首歌保留第一次加入的時間。
 *   - 本地有、YouTube 上已經沒有的同步歌單 → 刪掉。
 *   - 自建歌單、我的收藏原封不動，順序不變；新同步的歌單接在最後。
 */
export function mergeYouTubeLibrary(local: MyPlaylist[], remote: RemoteYouTubeList[], now = Date.now()): MergeResult {
  const remoteById = new Map(remote.map(r => [syncedPlaylistId(r), r]));
  let added = 0; let updated = 0; let removed = 0; let songs = 0;
  const truncated: string[] = [];
  const build = (r: RemoteYouTubeList, prev?: MyPlaylist): MyPlaylist => {
    const prevAdded = new Map((prev?.songs || []).filter(s => s.videoId).map(s => [s.videoId!, s.addedAt]));
    const seen = new Set<string>();
    const out: MyPlaylistSong[] = [];
    for (const v of r.videos) {
      if (seen.has(v.videoId)) continue;
      seen.add(v.videoId);
      out.push(myPlaylistSongFromYouTubeItem(
        { videoId: v.videoId, title: v.title, channelTitle: v.channelTitle, coverUrl: v.coverUrl, durationSec: v.durationSec },
        prevAdded.get(v.videoId) ?? now,
      ));
    }
    songs += out.length;
    if (r.truncated) truncated.push(r.title);
    return {
      id: syncedPlaylistId(r),
      title: r.title,
      description: r.description,
      coverStyle: prev?.coverStyle || COVER_STYLES[(local.length + added) % COVER_STYLES.length],
      songs: out,
      favorite: prev?.favorite,
      youtubeSource: { kind: r.kind, id: r.id, syncedAt: now },
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    };
  };
  const next: MyPlaylist[] = [];
  const kept = new Set<string>();
  for (const l of local) {
    if (!l.youtubeSource) { next.push(l); continue; }
    const r = remoteById.get(l.id);
    if (!r) { removed += 1; continue; }
    next.push(build(r, l));
    kept.add(l.id);
    updated += 1;
  }
  for (const r of remote) {
    const id = syncedPlaylistId(r);
    if (kept.has(id)) continue;
    kept.add(id);
    next.push(build(r));
    added += 1;
  }
  return { lists: ensureFavorites(next, now), added, updated, removed, songs, truncated };
}

/** 中斷連結時順便清掉同步來的歌單（使用者選擇時才做），自建歌單不碰。 */
export const removeSyncedPlaylists = (lists: MyPlaylist[]): MyPlaylist[] =>
  ensureFavorites(lists.filter(l => !l.youtubeSource));
