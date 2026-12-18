import { describe, expect, it, vi } from 'vitest';
import {
  fetchYouTubeLibrary,
  mergeYouTubeLibrary,
  parsePlaylistItems,
  removeSyncedPlaylists,
  YT_LIKES_PLAYLIST_ID,
  YouTubeSyncError,
  type RemoteYouTubeList,
} from './youtubeLibrarySync';
import {
  addSongToMyPlaylist,
  createMyPlaylist,
  deleteMyPlaylist,
  ensureFavorites,
  FAVORITES_PLAYLIST_ID,
  loadMyPlaylists,
  saveMyPlaylists,
  updateMyPlaylist,
  type MyPlaylist,
} from './myPlaylists';

const jsonResponse = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const v = (id: string, title = id) => ({ videoId: id, title, channelTitle: 'ch', coverUrl: '' });

const remote = (overrides: Partial<RemoteYouTubeList> = {}): RemoteYouTubeList => ({
  kind: 'playlist', id: 'PL1', title: '通勤', description: 'desc', videos: [v('a'), v('b')], ...overrides,
});

describe('mergeYouTubeLibrary', () => {
  it('新同步歌單標來源、照 YouTube 順序、videoId 去重；自建歌單與我的收藏不碰', () => {
    const { lists: base } = createMyPlaylist(ensureFavorites([], 1), '我自己的', 1, 'my-own');
    const withSong = addSongToMyPlaylist(base, 'my-own', { id: 1, name: 'x', artists: '', album: '', albumPic: '', duration: 0, fee: 0, videoId: 'zzz' }, 1).lists;
    const result = mergeYouTubeLibrary(withSong, [
      remote({ videos: [v('a'), v('b'), v('a')] }),
      { kind: 'likes', id: 'likes', title: '喜歡的影片', description: '', videos: [v('c')] },
    ], 100);
    expect(result.added).toBe(2);
    expect(result.songs).toBe(3);
    const pl = result.lists.find(l => l.id === 'yt-pl-PL1')!;
    expect(pl.youtubeSource).toEqual({ kind: 'playlist', id: 'PL1', syncedAt: 100 });
    expect(pl.songs.map(s => s.videoId)).toEqual(['a', 'b']);
    expect(result.lists.find(l => l.id === YT_LIKES_PLAYLIST_ID)!.youtubeSource?.kind).toBe('likes');
    expect(result.lists.find(l => l.id === 'my-own')).toBe(withSong.find(l => l.id === 'my-own'));
    expect(result.lists[0].id).toBe(FAVORITES_PLAYLIST_ID);
  });

  it('再同步：鏡像 YouTube 內容，保留標星與歌曲首次加入時間', () => {
    const first = mergeYouTubeLibrary(ensureFavorites([], 1), [remote()], 100).lists
      .map(l => (l.id === 'yt-pl-PL1' ? { ...l, favorite: true } : l));
    const second = mergeYouTubeLibrary(first, [remote({ title: '通勤 2', videos: [v('b'), v('d')] })], 200);
    expect(second.updated).toBe(1);
    expect(second.added).toBe(0);
    const pl = second.lists.find(l => l.id === 'yt-pl-PL1')!;
    expect(pl.title).toBe('通勤 2');
    expect(pl.favorite).toBe(true);
    expect(pl.songs.map(s => [s.videoId, s.addedAt])).toEqual([['b', 100], ['d', 200]]);
    expect(pl.youtubeSource?.syncedAt).toBe(200);
  });

  it('YouTube 上刪掉的歌單本地也刪；自建歌單留著', () => {
    const { lists: own } = createMyPlaylist(ensureFavorites([], 1), '我自己的', 1, 'my-own');
    const synced = mergeYouTubeLibrary(own, [remote(), remote({ id: 'PL2', title: '睡前' })], 100).lists;
    const result = mergeYouTubeLibrary(synced, [remote()], 200);
    expect(result.removed).toBe(1);
    expect(result.lists.map(l => l.id)).toEqual([FAVORITES_PLAYLIST_ID, 'my-own', 'yt-pl-PL1']);
  });

  it('中斷時可一併移除同步歌單，只留自建的', () => {
    const { lists: own } = createMyPlaylist(ensureFavorites([], 1), '我自己的', 1, 'my-own');
    const synced = mergeYouTubeLibrary(own, [remote()], 100).lists;
    expect(removeSyncedPlaylists(synced).map(l => l.id)).toEqual([FAVORITES_PLAYLIST_ID, 'my-own']);
  });
});

describe('同步歌單在本地是唯讀鏡像', () => {
  const synced = (): MyPlaylist[] => mergeYouTubeLibrary(ensureFavorites([], 1), [remote()], 100).lists;
  it('不能加歌、改名、刪除', () => {
    const lists = synced();
    expect(addSongToMyPlaylist(lists, 'yt-pl-PL1', { id: 9, name: 'n', artists: '', album: '', albumPic: '', duration: 0, fee: 0, videoId: 'q' }).added).toBe(false);
    expect(updateMyPlaylist(lists, 'yt-pl-PL1', { title: '改' }).find(l => l.id === 'yt-pl-PL1')!.title).toBe('通勤');
    expect(deleteMyPlaylist(lists, 'yt-pl-PL1').some(l => l.id === 'yt-pl-PL1')).toBe(true);
  });

  it('存讀後保留來源標記', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, val: string) => { data.set(k, val); } };
    expect(saveMyPlaylists(synced(), storage)).toBe(true);
    expect(loadMyPlaylists(storage).find(l => l.id === 'yt-pl-PL1')!.youtubeSource).toEqual({ kind: 'playlist', id: 'PL1', syncedAt: 100 });
  });

  it('本機空間不足時回報沒存成', () => {
    const storage = { getItem: () => null, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    expect(saveMyPlaylists(synced(), storage)).toBe(false);
  });
});

describe('fetchYouTubeLibrary', () => {
  it('playlistItems 跳過已刪除／私人影片', () => {
    expect(parsePlaylistItems([
      { contentDetails: { videoId: 'ok1' }, snippet: { title: 'Song', videoOwnerChannelTitle: 'Artist - Topic' } },
      { contentDetails: { videoId: 'gone' }, snippet: { title: 'Deleted video' } },
    ])).toEqual([{ videoId: 'ok1', title: 'Song', channelTitle: 'Artist', coverUrl: '' }]);
  });

  it('抓歌單（mine=true、翻頁）、補時長、另抓喜歡的影片（myRating=like），全程帶 Bearer token', async () => {
    const calls: string[] = [];
    const doFetch = vi.fn(async (input: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
      const url = new URL(input);
      calls.push(`${url.pathname.split('/').pop()}:${url.searchParams.get('pageToken') || ''}`);
      const p = url.pathname.split('/').pop();
      if (p === 'playlists') {
        expect(url.searchParams.get('mine')).toBe('true');
        return jsonResponse(200, { items: [{ id: 'PL1', snippet: { title: '通勤', description: '' } }] });
      }
      if (p === 'playlistItems') {
        if (!url.searchParams.get('pageToken')) {
          return jsonResponse(200, { nextPageToken: 'n2', items: [{ contentDetails: { videoId: 'a' }, snippet: { title: 'A', videoOwnerChannelTitle: 'x' } }] });
        }
        return jsonResponse(200, { items: [{ contentDetails: { videoId: 'b' }, snippet: { title: 'B', videoOwnerChannelTitle: 'y' } }] });
      }
      if (p === 'videos' && url.searchParams.get('myRating') === 'like') {
        return jsonResponse(200, { items: [{ id: 'c', snippet: { title: 'C', channelTitle: 'z' }, contentDetails: { duration: 'PT3M' } }] });
      }
      if (p === 'videos') {
        expect(url.searchParams.get('id')).toBe('a,b');
        return jsonResponse(200, { items: [{ id: 'a', contentDetails: { duration: 'PT1M5S' } }] });
      }
      throw new Error(`unexpected ${input}`);
    });
    const lists = await fetchYouTubeLibrary({ accessToken: 'tok', doFetch: doFetch as unknown as typeof fetch });
    expect(lists).toEqual([
      { kind: 'playlist', id: 'PL1', title: '通勤', description: '', videos: [
        { videoId: 'a', title: 'A', channelTitle: 'x', coverUrl: '', durationSec: 65 },
        { videoId: 'b', title: 'B', channelTitle: 'y', coverUrl: '' },
      ] },
      { kind: 'likes', id: 'likes', title: '喜歡的影片', description: expect.any(String), videos: [
        { videoId: 'c', title: 'C', channelTitle: 'z', coverUrl: '', durationSec: 180 },
      ] },
    ]);
    expect(calls).toEqual(['playlists:', 'playlistItems:', 'playlistItems:n2', 'videos:', 'videos:']);
  });

  it('超過上限就截斷並標記', async () => {
    const doFetch = vi.fn(async (input: string) => {
      const p = new URL(input).pathname.split('/').pop();
      if (p === 'playlists') return jsonResponse(200, { items: [] });
      return jsonResponse(200, { nextPageToken: 'more', items: [{ id: 'x1', snippet: {} }, { id: 'x2', snippet: {} }] });
    });
    const lists = await fetchYouTubeLibrary({ accessToken: 't', doFetch: doFetch as unknown as typeof fetch, maxItemsPerList: 2 });
    expect(lists[0]).toMatchObject({ kind: 'likes', truncated: true });
    expect(lists[0].videos).toHaveLength(2);
  });

  it('配額用完、授權失效回報對應原因', async () => {
    const quota = vi.fn(async () => jsonResponse(403, { error: { message: 'quota', errors: [{ reason: 'quotaExceeded' }] } }));
    await expect(fetchYouTubeLibrary({ accessToken: 't', doFetch: quota as unknown as typeof fetch }))
      .rejects.toMatchObject({ reason: 'quota' });
    const auth = vi.fn(async () => jsonResponse(401, {}));
    const err = await fetchYouTubeLibrary({ accessToken: 't', doFetch: auth as unknown as typeof fetch }).catch(e => e);
    expect(err).toBeInstanceOf(YouTubeSyncError);
    expect(err.reason).toBe('auth');
  });
});
