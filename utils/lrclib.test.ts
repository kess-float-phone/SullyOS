import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __clearLyricLookupCache, cjkPart, findSyncedLyrics, forgetLyricsForTrack, guessSongFromYouTube,
  LRCLIB_BASE, loadSavedLyrics, LS_SAVED_LYRICS_KEY, LyricLookupError, saveLyricsForTrack, searchSyncedLyrics,
} from './lrclib';

const rec = (over: Record<string, unknown> = {}) => ({
  id: 1, trackName: '告白氣球', artistName: '周杰倫', albumName: '周杰倫的床邊故事',
  duration: 215, instrumental: false, plainLyrics: '塞納河畔', syncedLyrics: '[00:01.00]塞納河畔 左岸的咖啡', ...over,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => { __clearLyricLookupCache(); localStorage.clear(); });
afterEach(() => vi.restoreAllMocks());

describe('guessSongFromYouTube：從影片標題猜歌名歌手', () => {
  it.each([
    ['周杰倫 Jay Chou【告白氣球 Love Confession】Official MV', 'JVR Music', '告白氣球 Love Confession', '周杰倫 Jay Chou'],
    ['Queen - Bohemian Rhapsody (Official Video Remastered)', 'Queen Official', 'Bohemian Rhapsody', 'Queen'],
    ['Shape of You', 'Ed Sheeran - Topic', 'Shape of You', 'Ed Sheeran'],
    ['光年之外 | G.E.M.鄧紫棋', 'GEM鄧紫棋', '光年之外', 'G.E.M.鄧紫棋'],
    ['Adele - Hello [HD]', 'AdeleVEVO', 'Hello', 'Adele'],
    ['張齊山DanieL - 死磕到底『我們能走到…』', '張齊山DanieL', '死磕到底', '張齊山DanieL'],
    ['周杰倫 - 【告白氣球】', 'JVR Music', '告白氣球', '周杰倫'],
  ])('%s', (title, channel, track, artist) => {
    expect(guessSongFromYouTube(title, channel)).toEqual({ track, artist });
  });

  it('保留不是雜訊的括號（例如歌名本身的副標）', () => {
    expect(guessSongFromYouTube('Artist - Song (Acoustic Version)', 'x').track).toBe('Song (Acoustic Version)');
  });

  it('中英並列時第二輪只留中日韓那段', () => {
    expect(cjkPart('告白氣球 Love Confession')).toBe('告白氣球');
    expect(cjkPart('Bohemian Rhapsody')).toBe('Bohemian Rhapsody');
  });
});

describe('findSyncedLyrics：歌名、歌手、時長都吻合且帶時間戳的才自動用', () => {
  it('/api/get 精確對上就直接用，帶上 Lrclib-Client 標頭與時長', async () => {
    const fetcher = vi.fn(async () => json(rec()));
    const res = await findSyncedLyrics({ track: '告白氣球', artist: '周杰倫', durationSec: 215.4 }, fetcher as any);
    expect(res.match?.id).toBe(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url.startsWith(`${LRCLIB_BASE}/api/get?`)).toBe(true);
    expect(new URL(url).searchParams.get('duration')).toBe('215');
    expect((init.headers as Record<string, string>)['Lrclib-Client']).toContain('SullyOS');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('精確查不到時用搜尋結果裡時長差 2 秒內的', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/api/get?')
      ? json({ name: 'TrackNotFound' }, 404)
      : json([rec({ id: 2, duration: 240 }), rec({ id: 3, duration: 216 })]));
    const res = await findSyncedLyrics({ track: '告白氣球', artist: '周杰倫', durationSec: 215 }, fetcher as any);
    expect(res.match?.id).toBe(3);
    expect(res.candidates.map(r => r.id)).toEqual([3, 2]);
  });

  it('MV 長度對不上：不自動用，只回候選；沒有時間戳或純音樂的不列', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/api/get?')
      ? json({ name: 'TrackNotFound' }, 404)
      : json([rec({ id: 4, duration: 230 }), rec({ id: 5, syncedLyrics: null }), rec({ id: 6, instrumental: true })]));
    const res = await findSyncedLyrics({ track: '告白氣球 Love Confession', artist: '周杰倫 Jay Chou', durationSec: 262 }, fetcher as any);
    expect(res.match).toBeNull();
    expect(res.candidates.map(r => r.id)).toEqual([4]);
    // get、track+artist、q、中日韓那段各一次
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(new URL(fetcher.mock.calls[3][0] as string).searchParams.get('track_name')).toBe('告白氣球');
  });

  it('時長一樣但歌手不同（Rafayel 深審案例）：不自動用，只列候選', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/api/get?')
      ? json({ name: 'TrackNotFound' }, 404)
      : json([rec({ id: 10, artistName: '別的歌手' }), rec({ id: 11, trackName: '另一首歌' })]));
    const res = await findSyncedLyrics({ track: '告白氣球', artist: '周杰倫', durationSec: 215 }, fetcher as any);
    expect(res.match).toBeNull();
    expect(res.candidates.map(r => r.id).sort()).toEqual([10, 11]);
  });

  it('/api/get 回來的歌手對不上也不自動用', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/api/get?')
      ? json(rec({ id: 12, artistName: '翻唱的人' }))
      : json([]));
    const res = await findSyncedLyrics({ track: '告白氣球', artist: '周杰倫', durationSec: 215 }, fetcher as any);
    expect(res.match).toBeNull();
  });

  it('歌名只部分相同（Daylight Again 對 Daylight）不自動用', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/api/get?')
      ? json(rec({ id: 20, trackName: 'Daylight Again', artistName: 'Band A' }))
      : json([rec({ id: 20, trackName: 'Daylight Again', artistName: 'Band A' })]));
    const res = await findSyncedLyrics({ track: 'Daylight', artist: 'Band A', durationSec: 215 }, fetcher as any);
    expect(res.match).toBeNull();
    expect(res.candidates.map(r => r.id)).toEqual([20]);
  });

  it('歌手只部分相同（Band Alpha 對 Band A）不自動用', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/api/get?')
      ? json(rec({ id: 21, trackName: 'Daylight', artistName: 'Band Alpha' }))
      : json([rec({ id: 21, trackName: 'Daylight', artistName: 'Band Alpha' })]));
    const res = await findSyncedLyrics({ track: 'Daylight', artist: 'Band A', durationSec: 215 }, fetcher as any);
    expect(res.match).toBeNull();
  });

  it('繁簡寫法不同（告白气球 對 告白氣球）不自動用，只列候選', async () => {
    const fetcher = vi.fn(async () => json([rec({ id: 22, trackName: '告白气球', artistName: '周杰伦' })]));
    const res = await findSyncedLyrics({ track: '告白氣球', artist: '周杰倫', durationSec: 215 }, fetcher as any);
    expect(res.match).toBeNull();
    expect(res.candidates.map(r => r.id)).toEqual([22]);
  });

  it('完全吻合但差 1 秒的，贏過時長剛好但名字只部分相同的', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/api/get?')
      ? json({ name: 'TrackNotFound' }, 404)
      : json([
        rec({ id: 23, trackName: 'Daylight Again', artistName: 'Band A', duration: 215 }),
        rec({ id: 24, trackName: 'Daylight', artistName: 'Band A', duration: 216 }),
      ]));
    const res = await findSyncedLyrics({ track: 'Daylight', artist: 'Band A', durationSec: 215 }, fetcher as any);
    expect(res.match?.id).toBe(24);
    expect(res.candidates.map(r => r.id)).toEqual([23, 24]);
  });

  it('猜不到歌手就不自動用，即使歌名時長都對', async () => {
    const fetcher = vi.fn(async () => json([rec({ id: 13 })]));
    const res = await findSyncedLyrics({ track: '告白氣球', artist: '', durationSec: 215 }, fetcher as any);
    expect(res.match).toBeNull();
    expect(res.candidates.map(r => r.id)).toEqual([13]);
  });

  it('歌名歌手寫法略有不同（中英並列、全半形、括號附註）仍算吻合', async () => {
    const fetcher = vi.fn(async () => json(rec({ id: 14, trackName: '告白氣球 (Love Confession)', artistName: 'Jay Chou' })));
    const res = await findSyncedLyrics({ track: '告白氣球 Love Confession', artist: '周杰倫 Jay Chou', durationSec: 215 }, fetcher as any);
    expect(res.match?.id).toBe(14);
  });

  it('還沒有時長就不自動採用', async () => {
    const fetcher = vi.fn(async () => json([rec()]));
    const res = await findSyncedLyrics({ track: '告白氣球', artist: '周杰倫', durationSec: 0 }, fetcher as any);
    expect(res.match).toBeNull();
    expect(res.candidates).toHaveLength(1);
  });

  it('同一首重查走快取；429 丟出限流錯誤且不快取', async () => {
    const ok = vi.fn(async () => json(rec({ trackName: 'A', artistName: 'B' })));
    await findSyncedLyrics({ track: 'A', artist: 'B', durationSec: 215 }, ok as any);
    await findSyncedLyrics({ track: 'A', artist: 'B', durationSec: 215 }, ok as any);
    expect(ok).toHaveBeenCalledTimes(1);
    const limited = vi.fn(async () => new Response('', { status: 429 }));
    await expect(findSyncedLyrics({ track: 'C', artist: 'D', durationSec: 100 }, limited as any))
      .rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(findSyncedLyrics({ track: 'C', artist: 'D', durationSec: 100 }, limited as any)).rejects.toBeInstanceOf(LyricLookupError);
    expect(limited).toHaveBeenCalledTimes(2);
  });

  it('連線失敗轉成 network 錯誤', async () => {
    const broken = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(findSyncedLyrics({ track: 'E', artist: 'F', durationSec: 100 }, broken as any)).rejects.toMatchObject({ kind: 'network' });
  });

  it('換版本搜尋按時長接近排序，只回帶時間戳的', async () => {
    const fetcher = vi.fn(async () => json([rec({ id: 7, duration: 300 }), rec({ id: 8, duration: 214 }), rec({ id: 9, syncedLyrics: '' })]));
    const list = await searchSyncedLyrics('周杰倫 告白氣球', 215, fetcher as any);
    expect(list.map(r => r.id)).toEqual([8, 7]);
  });
});

describe('選過／匯入的歌詞按曲目存本機', () => {
  it('存、讀、清掉', () => {
    expect(saveLyricsForTrack('yt:abc', { lrc: '[00:01.00]hi', source: 'manual' })).toBe(true);
    expect(loadSavedLyrics('yt:abc')).toMatchObject({ lrc: '[00:01.00]hi', source: 'manual' });
    forgetLyricsForTrack('yt:abc');
    expect(loadSavedLyrics('yt:abc')).toBeNull();
  });

  it('最多留 80 首，最舊的先丟；太長的不存', () => {
    const now = vi.spyOn(Date, 'now');
    for (let i = 0; i < 81; i++) { now.mockReturnValue(1000 + i); saveLyricsForTrack(`yt:${i}`, { lrc: 'x', source: 'manual' }); }
    expect(loadSavedLyrics('yt:0')).toBeNull();
    expect(loadSavedLyrics('yt:80')).not.toBeNull();
    expect(Object.keys(JSON.parse(localStorage.getItem(LS_SAVED_LYRICS_KEY)!))).toHaveLength(80);
    expect(saveLyricsForTrack('yt:big', { lrc: 'x'.repeat(60_001), source: 'manual' })).toBe(false);
  });
});
