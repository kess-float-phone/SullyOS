// @vitest-environment jsdom
// 最近在 App 放過的歌：給 LINE 快照的 recentListening。
import { beforeEach, describe, expect, it } from 'vitest';
import { LISTEN_HISTORY_LIMIT, LISTEN_HISTORY_MAX_AGE_MS, readListenHistory, recordListen } from './musicListenHistory';
import { buildLineRecentListening } from './lineListeningNow';
import { publishMusicPlaybackStatus, type MusicPlaybackStatus } from './musicPlaybackStatus';
import { SESSION_SPACE_ID } from './userSpaces';

const T0 = new Date('2026-12-20T21:30:00+08:00').getTime();
const play = (patch: Partial<MusicPlaybackStatus> = {}): MusicPlaybackStatus => ({
    songId: 1, title: '晴天', artists: '周杰倫', playing: true, positionSec: 0, durationSec: 270, listeningWith: [], at: T0, ...patch,
});

beforeEach(() => localStorage.clear());

describe('收聽紀錄', () => {
    it('連續放同一首只記一筆，期間加入一起聽的人都記下', () => {
        recordListen(play());
        recordListen(play({ at: T0 + 60_000, listeningWith: ['caleb'] }));
        recordListen(play({ at: T0 + 120_000, playing: false, listeningWith: [] }));
        expect(readListenHistory(T0 + 180_000)).toEqual([
            { title: '晴天', artists: '周杰倫', startedAt: T0, lastAt: T0 + 60_000, with: ['caleb'] },
        ]);
    });

    it('換歌、或同一首隔 30 分鐘以上再放，算新的一筆', () => {
        recordListen(play());
        recordListen(play({ songId: 2, title: '稻香', at: T0 + 300_000 }));
        recordListen(play({ songId: 2, title: '稻香', at: T0 + 300_000 + 31 * 60_000 }));
        expect(readListenHistory(T0 + 3_600_000).map(entry => entry.title)).toEqual(['晴天', '稻香', '稻香']);
    });

    it('沒在放、沒有歌名不記；最多留 30 筆，超過 7 天的讀不到', () => {
        recordListen(null);
        recordListen(play({ playing: false }));
        recordListen(play({ title: '  ' }));
        expect(readListenHistory(T0)).toEqual([]);
        for (let i = 0; i < LISTEN_HISTORY_LIMIT + 5; i++) recordListen(play({ songId: i, title: `歌${i}`, at: T0 + i * 60_000 }));
        const list = readListenHistory(T0 + 3_600_000);
        expect(list).toHaveLength(LISTEN_HISTORY_LIMIT);
        expect(list[0].title).toBe('歌5');
        expect(readListenHistory(T0 + 40 * 60_000 + LISTEN_HISTORY_MAX_AGE_MS)).toEqual([]);
    });

    it('按使用者空間分鍵，壞資料當作沒有', () => {
        recordListen(play());
        expect(localStorage.getItem(`sullyos_notice_music_listen_history_v1:${SESSION_SPACE_ID}`)).toContain('晴天');
        localStorage.setItem(`sullyos_notice_music_listen_history_v1:${SESSION_SPACE_ID}`, '{壞');
        expect(readListenHistory(T0)).toEqual([]);
    });

    it('音樂 App 發布播放狀態時就記下（真正的接點）', () => {
        publishMusicPlaybackStatus(play({ listeningWith: ['caleb'] }));
        expect(readListenHistory(T0)[0]).toMatchObject({ title: '晴天', with: ['caleb'] });
        publishMusicPlaybackStatus(null);
    });
});

describe('LINE 快照的 recentListening', () => {
    it('只給三天內的，新的在前，是否和這個角色一起聽分開算，不帶 videoId 之類的欄位', () => {
        recordListen(play({ at: T0 - 4 * 24 * 3_600_000, title: '太舊' }));
        recordListen(play({ listeningWith: ['caleb'] }));
        recordListen(play({ songId: 2, title: '稻香', artists: '', at: T0 + 600_000 }));
        const now = T0 + 13 * 3_600_000;
        expect(buildLineRecentListening('caleb', now)).toEqual([
            { title: '稻香', at: T0 + 600_000, together: false },
            { title: '晴天', artists: '周杰倫', at: T0, together: true },
        ]);
        expect(buildLineRecentListening('other', now).map(item => item.together)).toEqual([false, false]);
    });
});
