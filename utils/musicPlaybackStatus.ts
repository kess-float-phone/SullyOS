/**
 * 音樂 App 此刻在放什麼（T-36）：MusicContext 在曲目、播放／暫停、一起聽名單變動時發布，
 * 不在 React 樹裡的模組（LINE 快照同步）讀這份，不必掛進音樂後處理鉤子。
 */
export interface MusicPlaybackStatus {
  songId: number;
  title: string;
  artists: string;
  playing: boolean;
  /** 發布當下的播放位置與總長（秒）。 */
  positionSec: number;
  durationSec: number;
  /** 正在一起聽的角色 id。 */
  listeningWith: string[];
  /** 發布時間（ms epoch）。 */
  at: number;
}

import { recordListen } from './musicListenHistory';

export const MUSIC_PLAYBACK_CHANGED = 'sully-music-playback-changed';

let status: MusicPlaybackStatus | null = null;

export function readMusicPlaybackStatus(): MusicPlaybackStatus | null {
  return status;
}

export function publishMusicPlaybackStatus(next: MusicPlaybackStatus | null): void {
  status = next;
  recordListen(next);
  try { window.dispatchEvent(new Event(MUSIC_PLAYBACK_CHANGED)); } catch { /* 非瀏覽器環境 */ }
}
