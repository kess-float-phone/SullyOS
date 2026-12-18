/**
 * 我的歌單（T-43）：使用者自己的歌單，形狀沿用角色歌單 CharPlaylist，
 * 存在這臺裝置的 localStorage（沿既有播放佇列／本機專輯的持久化模式，
 * 見 MusicContext 的 sully_music_state_v1 / sully_music_local_album_v1）。
 *
 * 收藏：既有 liked 只限本機歌、YouTube 歌不能收進喜歡（MusicContext），
 * 所以這裡內建一份「我的收藏」系統清單，任何來源的歌都能收藏進來；
 * 歌單本身也可標星收藏（置頂）。不改角色歌單、不進 YouTube 帳號。
 */
import type { Song } from '../context/MusicContext';
import type { CharPlaylist, CharPlaylistSong } from '../types';
import { musicTrackToSong, youtubeSongNumericId, youtubeTrackId, type YouTubeSearchItem } from './youtubeMusic';

/** 我的歌單裡的歌曲快照：CharPlaylistSong + 本機／Apple 播放引用。 */
export interface MyPlaylistSong extends CharPlaylistSong {
  origin?: 'youtube' | 'local' | 'apple-music';
  /** 本機匯入檔（utils/localMusic.ts 的 id），播的時候回 IndexedDB 取檔。 */
  localFileId?: number;
  /** 寫歌 App 生成歌的 IndexedDB asset key。 */
  localAssetKey?: string;
  localMimeType?: string;
  appleMusicId?: string;
}

/** 我的歌單：沿 CharPlaylist 形狀，加收藏星標與系統清單標記。 */
export interface MyPlaylist extends Omit<CharPlaylist, 'songs'> {
  songs: MyPlaylistSong[];
  /** 標星收藏的歌單在列表置頂。 */
  favorite?: boolean;
  /** 系統清單（我的收藏）：不可改名／刪除。 */
  system?: 'favorites';
  /**
   * 從 YouTube 帳號同步來的歌單（T-47，utils/youtubeLibrarySync.ts）：內容照 YouTube 鏡像，
   * 每次「立即同步」整份覆蓋；本地不能改歌、改名或刪除，只能標星。自建歌單沒有這個欄位。
   */
  youtubeSource?: { kind: 'playlist' | 'likes'; id: string; syncedAt: number };
}

export const MY_PLAYLISTS_LS_KEY = 'sully_my_playlists_v1';
export const FAVORITES_PLAYLIST_ID = 'my-favorites';
export const FAVORITES_PLAYLIST_TITLE = '我的收藏';

const COVER_STYLES = ['gradient-01', 'gradient-02', 'gradient-03', 'gradient-04', 'gradient-05', 'gradient-06'];

/** 歌曲去重鍵：同一首歌不論從哪個入口加進來都只算一首。 */
export function myPlaylistSongKey(song: MyPlaylistSong): string {
  if (song.videoId) return `yt:${song.videoId}`;
  if (song.appleMusicId) return `am:${song.appleMusicId}`;
  if (song.localFileId != null) return `local-file:${song.localFileId}`;
  if (song.localAssetKey) return `local-asset:${song.localAssetKey}`;
  return `id:${song.id}`;
}

export function myPlaylistSongFromSong(song: Song, now = Date.now()): MyPlaylistSong {
  return {
    id: song.id,
    name: song.name || '未命名曲目',
    artists: song.artists || '',
    album: song.album || '',
    albumPic: song.albumPic || '',
    duration: song.duration || 0,
    fee: song.fee || 0,
    addedAt: now,
    origin: song.source === 'youtube' ? 'youtube' : song.source === 'apple-music' ? 'apple-music' : 'local',
    videoId: song.videoId || undefined,
    localFileId: song.localFileId,
    localAssetKey: song.localAssetKey || undefined,
    localMimeType: song.localMimeType || undefined,
    appleMusicId: song.appleMusicId || undefined,
  };
}

export function myPlaylistSongFromYouTubeItem(item: YouTubeSearchItem, now = Date.now()): MyPlaylistSong {
  return {
    id: youtubeSongNumericId(item.videoId),
    name: item.title || 'YouTube 影片',
    artists: item.channelTitle || '',
    album: 'YouTube',
    albumPic: item.coverUrl || '',
    duration: item.durationSec || 0,
    fee: 0,
    addedAt: now,
    origin: 'youtube',
    videoId: item.videoId,
  };
}

function emptyFavorites(now: number): MyPlaylist {
  return {
    id: FAVORITES_PLAYLIST_ID,
    title: FAVORITES_PLAYLIST_TITLE,
    description: '收藏的歌都在這裡',
    coverStyle: 'gradient-04',
    songs: [],
    system: 'favorites',
    createdAt: now,
    updatedAt: now,
  };
}

/** 保證「我的收藏」存在且排第一；其餘順序不動。 */
export function ensureFavorites(lists: MyPlaylist[], now = Date.now()): MyPlaylist[] {
  const fav = lists.find(l => l.id === FAVORITES_PLAYLIST_ID);
  if (!fav) return [emptyFavorites(now), ...lists];
  const normalized = { ...fav, title: FAVORITES_PLAYLIST_TITLE, system: 'favorites' as const };
  return [normalized, ...lists.filter(l => l.id !== FAVORITES_PLAYLIST_ID)];
}

/** 列表顯示順序：我的收藏 → 標星歌單 → 其餘（各自維持原順序）。 */
export function sortMyPlaylists(lists: MyPlaylist[]): MyPlaylist[] {
  const withFav = ensureFavorites(lists);
  const [fav, ...rest] = withFav;
  return [fav, ...rest.filter(l => l.favorite), ...rest.filter(l => !l.favorite)];
}

export interface MyPlaylistsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): MyPlaylistsStorage | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

function sanitizeSong(raw: unknown): MyPlaylistSong | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Partial<MyPlaylistSong>;
  if (typeof s.id !== 'number' || typeof s.name !== 'string') return null;
  return {
    id: s.id,
    name: s.name,
    artists: typeof s.artists === 'string' ? s.artists : '',
    album: typeof s.album === 'string' ? s.album : '',
    albumPic: typeof s.albumPic === 'string' ? s.albumPic : '',
    duration: typeof s.duration === 'number' && Number.isFinite(s.duration) ? s.duration : 0,
    fee: typeof s.fee === 'number' ? s.fee : 0,
    addedAt: typeof s.addedAt === 'number' ? s.addedAt : undefined,
    origin: s.origin === 'youtube' || s.origin === 'local' || s.origin === 'apple-music' ? s.origin : undefined,
    videoId: typeof s.videoId === 'string' ? s.videoId : undefined,
    localFileId: typeof s.localFileId === 'number' ? s.localFileId : undefined,
    localAssetKey: typeof s.localAssetKey === 'string' ? s.localAssetKey : undefined,
    localMimeType: typeof s.localMimeType === 'string' ? s.localMimeType : undefined,
    appleMusicId: typeof s.appleMusicId === 'string' ? s.appleMusicId : undefined,
  };
}

function sanitizeYouTubeSource(raw: unknown): MyPlaylist['youtubeSource'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Partial<NonNullable<MyPlaylist['youtubeSource']>>;
  if ((src.kind !== 'playlist' && src.kind !== 'likes') || typeof src.id !== 'string' || !src.id) return undefined;
  return { kind: src.kind, id: src.id, syncedAt: typeof src.syncedAt === 'number' ? src.syncedAt : 0 };
}

function sanitizePlaylist(raw: unknown): MyPlaylist | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<MyPlaylist>;
  if (typeof p.id !== 'string' || !p.id || typeof p.title !== 'string') return null;
  const songs = Array.isArray(p.songs)
    ? p.songs.map(sanitizeSong).filter((s): s is MyPlaylistSong => !!s)
    : [];
  return {
    id: p.id,
    title: p.title,
    description: typeof p.description === 'string' ? p.description : '',
    coverStyle: typeof p.coverStyle === 'string' && p.coverStyle ? p.coverStyle : 'gradient-01',
    songs,
    favorite: p.favorite === true || undefined,
    system: p.id === FAVORITES_PLAYLIST_ID ? 'favorites' : undefined,
    youtubeSource: sanitizeYouTubeSource(p.youtubeSource),
    createdAt: typeof p.createdAt === 'number' ? p.createdAt : 0,
    updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : 0,
  };
}

export function loadMyPlaylists(storage: MyPlaylistsStorage | null = defaultStorage()): MyPlaylist[] {
  if (!storage) return ensureFavorites([]);
  try {
    const raw = storage.getItem(MY_PLAYLISTS_LS_KEY);
    if (!raw) return ensureFavorites([]);
    const parsed = JSON.parse(raw) as unknown;
    const lists = Array.isArray(parsed)
      ? parsed.map(sanitizePlaylist).filter((p): p is MyPlaylist => !!p)
      : [];
    return ensureFavorites(lists);
  } catch {
    return ensureFavorites([]);
  }
}

/** 存歌單；回傳有沒有存進去（空間不足時不擋 UI，但同步要知道沒存成）。 */
export function saveMyPlaylists(lists: MyPlaylist[], storage: MyPlaylistsStorage | null = defaultStorage()): boolean {
  if (!storage) return false;
  try { storage.setItem(MY_PLAYLISTS_LS_KEY, JSON.stringify(ensureFavorites(lists))); return true; } catch { return false; }
}

export function createMyPlaylist(
  lists: MyPlaylist[],
  title: string,
  now = Date.now(),
  id = `my-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
): { lists: MyPlaylist[]; playlist: MyPlaylist } {
  const clean = title.trim() || '未命名歌單';
  const playlist: MyPlaylist = {
    id,
    title: clean,
    description: '',
    coverStyle: COVER_STYLES[lists.length % COVER_STYLES.length],
    songs: [],
    createdAt: now,
    updatedAt: now,
  };
  return { lists: ensureFavorites([...lists, playlist], now), playlist };
}

/** 改名／編輯簡介（系統清單、YouTube 同步歌單不可改）。標題空白視為不改。 */
export function updateMyPlaylist(
  lists: MyPlaylist[],
  playlistId: string,
  patch: { title?: string; description?: string },
  now = Date.now(),
): MyPlaylist[] {
  return lists.map(l => {
    if (l.id !== playlistId || l.system || l.youtubeSource) return l;
    const title = patch.title?.trim() ? patch.title.trim() : l.title;
    const description = patch.description != null ? patch.description.trim() : l.description;
    return { ...l, title, description, updatedAt: now };
  });
}

/** 刪除歌單（系統清單、YouTube 同步歌單不可在本地刪；同步歌單跟著 YouTube 走）。 */
export function deleteMyPlaylist(lists: MyPlaylist[], playlistId: string): MyPlaylist[] {
  return ensureFavorites(lists.filter(l => l.id !== playlistId || !!l.system || !!l.youtubeSource));
}

/** 標星／取消標星收藏歌單（系統清單不參與）。 */
export function toggleMyPlaylistFavorite(lists: MyPlaylist[], playlistId: string, now = Date.now()): MyPlaylist[] {
  return lists.map(l => (l.id === playlistId && !l.system
    ? { ...l, favorite: l.favorite ? undefined : true, updatedAt: now }
    : l));
}

/** 加歌進歌單；已在裡面就不重複加。回傳是否真的加了。 */
export function addSongToMyPlaylist(
  lists: MyPlaylist[],
  playlistId: string,
  song: MyPlaylistSong,
  now = Date.now(),
): { lists: MyPlaylist[]; added: boolean } {
  let added = false;
  const next = lists.map(l => {
    if (l.id !== playlistId || l.youtubeSource) return l;
    if (l.songs.some(s => myPlaylistSongKey(s) === myPlaylistSongKey(song))) return l;
    added = true;
    return { ...l, songs: [...l.songs, song], updatedAt: now };
  });
  return { lists: ensureFavorites(next, now), added };
}

export function removeSongFromMyPlaylist(
  lists: MyPlaylist[],
  playlistId: string,
  songKey: string,
  now = Date.now(),
): MyPlaylist[] {
  return lists.map(l => (l.id === playlistId && !l.youtubeSource
    ? { ...l, songs: l.songs.filter(s => myPlaylistSongKey(s) !== songKey), updatedAt: now }
    : l));
}

/** 編輯排序：把一首歌上移／下移一格（到邊界不動）。 */
export function moveSongInMyPlaylist(
  lists: MyPlaylist[],
  playlistId: string,
  songKey: string,
  direction: -1 | 1,
  now = Date.now(),
): MyPlaylist[] {
  return lists.map(l => {
    if (l.id !== playlistId || l.youtubeSource) return l;
    const idx = l.songs.findIndex(s => myPlaylistSongKey(s) === songKey);
    const target = idx + direction;
    if (idx < 0 || target < 0 || target >= l.songs.length) return l;
    const songs = [...l.songs];
    [songs[idx], songs[target]] = [songs[target], songs[idx]];
    return { ...l, songs, updatedAt: now };
  });
}

export function isFavoriteSong(lists: MyPlaylist[], song: MyPlaylistSong): boolean {
  const fav = lists.find(l => l.id === FAVORITES_PLAYLIST_ID);
  return !!fav?.songs.some(s => myPlaylistSongKey(s) === myPlaylistSongKey(song));
}

/** 收藏／取消收藏一首歌（進出「我的收藏」）。 */
export function toggleFavoriteSong(
  lists: MyPlaylist[],
  song: MyPlaylistSong,
  now = Date.now(),
): { lists: MyPlaylist[]; favorited: boolean } {
  if (isFavoriteSong(lists, song)) {
    return {
      lists: removeSongFromMyPlaylist(ensureFavorites(lists, now), FAVORITES_PLAYLIST_ID, myPlaylistSongKey(song), now),
      favorited: false,
    };
  }
  const { lists: next } = addSongToMyPlaylist(lists, FAVORITES_PLAYLIST_ID, song, now);
  return { lists: next, favorited: true };
}

/** 把一首歌設為收藏／取消收藏（冪等；播放頁愛心用，目標狀態由呼叫端決定）。 */
export function setFavoriteSong(
  lists: MyPlaylist[],
  song: MyPlaylistSong,
  favorited: boolean,
  now = Date.now(),
): MyPlaylist[] {
  if (isFavoriteSong(lists, song) === favorited) return ensureFavorites(lists, now);
  return toggleFavoriteSong(lists, song, now).lists;
}

/**
 * 播放頁愛心判定（T-44）：查使用者歌單的「我的收藏」，
 * 本地生成歌再相容既有 liked（一起寫的歌）資料，任一成立就算已收藏。
 */
export function isPlayerLiked(
  lists: MyPlaylist[],
  song: MyPlaylistSong,
  legacyLiked = false,
): boolean {
  return legacyLiked || isFavoriteSong(lists, song);
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** 一首快照能不能播；能播就組回 Song（沿 playSong 的逐曲分流）。 */
export function myPlaylistSongToSong(song: MyPlaylistSong): Song | null {
  if (song.videoId && VIDEO_ID_RE.test(song.videoId)) {
    return musicTrackToSong({
      id: youtubeTrackId(song.videoId),
      videoId: song.videoId,
      source: 'youtube',
      title: song.name || 'YouTube 影片',
      artist: song.artists || '',
      coverUrl: song.albumPic || undefined,
      duration: song.duration > 0 ? song.duration : undefined,
    });
  }
  if (song.appleMusicId) {
    return {
      id: song.id, name: song.name, artists: song.artists, album: song.album,
      albumPic: song.albumPic, duration: song.duration, fee: song.fee,
      source: 'apple-music', appleMusicId: song.appleMusicId,
    };
  }
  if (song.localFileId != null || song.localAssetKey) {
    return {
      id: song.id, name: song.name, artists: song.artists, album: song.album,
      albumPic: song.albumPic, duration: song.duration, fee: song.fee,
      local: true,
      localFileId: song.localFileId,
      localAssetKey: song.localAssetKey,
      localMimeType: song.localMimeType,
    };
  }
  return null;
}

/**
 * 整單播放佇列組裝：照歌單順序、略過播不了的（舊版／引用遺失）、
 * 同一首只排一次。呼叫端用 playSong(queue[startIdx], { replaceQueue: queue, startIdx })。
 */
export function myPlaylistPlayableQueue(songs: ReadonlyArray<MyPlaylistSong>): Song[] {
  const seen = new Set<string>();
  const queue: Song[] = [];
  for (const song of songs) {
    const key = myPlaylistSongKey(song);
    if (seen.has(key)) continue;
    const playable = myPlaylistSongToSong(song);
    if (!playable) continue;
    seen.add(key);
    queue.push(playable);
  }
  return queue;
}

/** 單曲播放時在整單佇列裡的位置（播不了或不在單內回 -1）。 */
export function myPlaylistQueueIndex(songs: ReadonlyArray<MyPlaylistSong>, songKey: string): number {
  const seen = new Set<string>();
  let index = 0;
  for (const song of songs) {
    const key = myPlaylistSongKey(song);
    if (seen.has(key) || !myPlaylistSongToSong(song)) continue;
    if (key === songKey) return index;
    seen.add(key);
    index += 1;
  }
  return -1;
}
