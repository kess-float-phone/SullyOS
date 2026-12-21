/**
 * T-36：LINE 快照的 listeningNow——她此刻在 App 裡放的歌，以及是不是正在和綁定的角色一起聽。
 * 只放歌名與歌手（不放 videoId、歌單、歌詞）。Worker 只拼進她本人的 1 對 1 私訊，
 * 並在這首歌預計結束後不再提（App 進背景後 iOS 會停播，快照不一定來得及更新）。
 */
import { readMusicPlaybackStatus, type MusicPlaybackStatus } from './musicPlaybackStatus';
import { readListenHistory, type ListenHistoryEntry } from './musicListenHistory';

export interface LineListeningNow {
  title: string;
  artists?: string;
  /** 正在和這個角色一起聽。 */
  together: boolean;
  /** 這首歌（以發布當下的進度推算）開始播放的時間，ms epoch。 */
  startedAt: number;
  /** 預計播完的時間；不知道長度時不帶。 */
  endsAt?: number;
}

/** 最近幾天在 App 放過的歌（新的在前）：讓角色在 LINE 被問到「昨天聽的歌」時答得出來。 */
export interface LineRecentListening {
  title: string;
  artists?: string;
  /** 開始放的時間，ms epoch。 */
  at: number;
  /** 放的期間曾和這個角色一起聽。 */
  together: boolean;
}
export const LINE_RECENT_LISTENING_DAYS = 3;
export const LINE_RECENT_LISTENING_LIMIT = 8;

export function buildLineRecentListening(
  characterId: string,
  now: number = Date.now(),
  history: ListenHistoryEntry[] = readListenHistory(now),
): LineRecentListening[] {
  return history
    .filter(entry => now - entry.lastAt <= LINE_RECENT_LISTENING_DAYS * 24 * 60 * 60 * 1000)
    .slice(-LINE_RECENT_LISTENING_LIMIT)
    .reverse()
    .map(entry => ({
      title: entry.title,
      ...(entry.artists ? { artists: entry.artists } : {}),
      at: entry.startedAt,
      together: entry.with.includes(characterId),
    }));
}

const clip = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

export function buildLineListeningNow(
  characterId: string,
  status: MusicPlaybackStatus | null = readMusicPlaybackStatus(),
): LineListeningNow | undefined {
  if (!status?.playing) return undefined;
  const title = clip(status.title || '', 120);
  if (!title) return undefined;
  const artists = clip(status.artists || '', 80);
  const startedAt = Math.round(status.at - Math.max(0, status.positionSec) * 1000);
  const endsAt = status.durationSec > 0 ? Math.round(startedAt + status.durationSec * 1000) : undefined;
  return {
    title,
    ...(artists ? { artists } : {}),
    together: status.listeningWith.includes(characterId),
    startedAt,
    ...(endsAt ? { endsAt } : {}),
  };
}
