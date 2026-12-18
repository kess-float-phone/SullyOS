/**
 * Music 子視圖信號：讓 PhoneShell 的 YouTube 宿主知道音樂 App 目前在哪個子視圖，
 * 決定播放器是全寬（播放主頁）還是精簡收合（其他子視圖／聊天室）。
 * 影片本身永遠不縮小、不隱藏（200×200 下限，見 docs/youtube-music.md）；
 * 收合只收寬度到下限並精簡控制列。
 */

export type MusicSubview = 'search' | 'player' | 'settings' | 'local' | 'youtube' | 'playlists' | 'my-playlists';

export type YoutubePlayerMode = 'full' | 'compact' | 'hidden';

/** 收合寬度＝影片下限寬，不可再小。 */
export const YOUTUBE_COMPACT_WIDTH = 200;

let currentSubview: MusicSubview = 'search';
const listeners = new Set<() => void>();

export function getMusicSubview(): MusicSubview {
  return currentSubview;
}

export function setMusicSubview(view: MusicSubview): void {
  if (view === currentSubview) return;
  currentSubview = view;
  listeners.forEach(listener => listener());
}

export function subscribeMusicSubview(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * 播放器呈現模式：
 * - 音樂播放主頁：full（全寬，現況）
 * - 音樂其他子視圖、聊天室：compact（精簡收合，搜尋／本地頁控制走既有 MiniPlayer）
 * - 其他 App：hidden（現況，宿主移除 iframe 暫停）
 */
export function resolveYoutubePlayerMode(
  surface: 'music' | 'chat' | 'other',
  subview: MusicSubview,
): YoutubePlayerMode {
  if (surface === 'chat') return 'compact';
  if (surface !== 'music') return 'hidden';
  return subview === 'player' ? 'full' : 'compact';
}
