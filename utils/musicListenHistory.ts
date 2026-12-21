/**
 * 最近在 App 放過的歌：給 LINE 快照（recentListening）用，讓角色在 LINE 上也記得前幾天一起聽過什麼。
 * MusicContext 每次發布播放狀態（utils/musicPlaybackStatus.ts）時記一筆；連續放同一首只更新時間與一起聽的人。
 * 只存歌名、歌手、時間和一起聽的角色 id，不存 videoId、歌詞、歌單。
 * 按使用者空間分鍵；sullyos_notice_ 前綴是這台設備的狀態，不進備份（docs/backup-pipeline.md）。
 */
import type { MusicPlaybackStatus } from './musicPlaybackStatus';
import { SESSION_SPACE_ID } from './userSpaces';

export interface ListenHistoryEntry {
    title: string;
    artists?: string;
    /** 第一次記到這首（ms epoch）。 */
    startedAt: number;
    /** 最後一次記到還在放（ms epoch）。 */
    lastAt: number;
    /** 放的期間曾經一起聽的角色 id。 */
    with: string[];
}

const KEY_PREFIX = 'sullyos_notice_music_listen_history_v1:';
export const LISTEN_HISTORY_LIMIT = 30;
export const LISTEN_HISTORY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** 同一首隔這麼久再放算新的一次。 */
const SAME_PLAY_GAP_MS = 30 * 60 * 1000;

const key = () => `${KEY_PREFIX}${SESSION_SPACE_ID}`;
const clip = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

const valid = (item: unknown): item is ListenHistoryEntry => {
    const entry = item as ListenHistoryEntry;
    return !!entry && typeof entry.title === 'string' && !!entry.title
        && Number.isFinite(entry.startedAt) && Number.isFinite(entry.lastAt) && Array.isArray(entry.with);
};

export function readListenHistory(now: number = Date.now()): ListenHistoryEntry[] {
    try {
        const list = JSON.parse(localStorage.getItem(key()) || '[]');
        return Array.isArray(list) ? list.filter(valid).filter(entry => now - entry.lastAt <= LISTEN_HISTORY_MAX_AGE_MS) : [];
    } catch { return []; }
}

/** 播放狀態每次發布都可以呼叫；沒在放或沒有歌名就不記。寫不進去（無痕、空間滿）就放棄，不影響播放。 */
export function recordListen(status: MusicPlaybackStatus | null): void {
    if (!status?.playing) return;
    const title = clip(status.title || '', 120);
    if (!title) return;
    const artists = clip(status.artists || '', 80);
    const at = Number.isFinite(status.at) ? status.at : Date.now();
    const list = readListenHistory(at);
    const last = list[list.length - 1];
    if (last && last.title === title && (last.artists ?? '') === artists && at - last.lastAt <= SAME_PLAY_GAP_MS) {
        last.lastAt = Math.max(last.lastAt, at);
        last.with = [...new Set([...last.with, ...status.listeningWith])];
    } else {
        list.push({ title, ...(artists ? { artists } : {}), startedAt: at, lastAt: at, with: [...new Set(status.listeningWith)] });
    }
    try { localStorage.setItem(key(), JSON.stringify(list.slice(-LISTEN_HISTORY_LIMIT))); } catch { /* 記不下就算了 */ }
}
