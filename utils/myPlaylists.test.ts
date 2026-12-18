import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FAVORITES_PLAYLIST_ID,
  addSongToMyPlaylist,
  createMyPlaylist,
  deleteMyPlaylist,
  isFavoriteSong,
  loadMyPlaylists,
  moveSongInMyPlaylist,
  myPlaylistPlayableQueue,
  myPlaylistQueueIndex,
  myPlaylistSongFromSong,
  myPlaylistSongFromYouTubeItem,
  myPlaylistSongKey,
  removeSongFromMyPlaylist,
  saveMyPlaylists,
  sortMyPlaylists,
  toggleFavoriteSong,
  toggleMyPlaylistFavorite,
  updateMyPlaylist,
  type MyPlaylistSong,
} from './myPlaylists';

const ytSong = (videoId: string, name = '歌'): MyPlaylistSong => ({
  id: -1, name, artists: '歌手', album: 'YouTube', albumPic: '', duration: 60, fee: 0,
  origin: 'youtube', videoId,
});
const localSong: MyPlaylistSong = {
  id: 7, name: '本機歌', artists: '', album: '', albumPic: '', duration: 0, fee: 0,
  origin: 'local', localFileId: 7, localMimeType: 'audio/mpeg',
};

describe('T-43 我的歌單 store', () => {
  it('建立／改名編輯／刪除；我的收藏系統清單不可改名刪除且永遠第一', () => {
    let lists = loadMyPlaylists(null);
    expect(lists).toHaveLength(1);
    expect(lists[0].id).toBe(FAVORITES_PLAYLIST_ID);

    const created = createMyPlaylist(lists, '  深夜歌單  ', 1000, 'my-a');
    lists = created.lists;
    expect(created.playlist.title).toBe('深夜歌單');
    expect(lists[0].id).toBe(FAVORITES_PLAYLIST_ID);
    expect(lists[1].id).toBe('my-a');

    lists = updateMyPlaylist(lists, 'my-a', { title: '改名後', description: '簡介' }, 2000);
    expect(lists[1]).toMatchObject({ title: '改名後', description: '簡介', updatedAt: 2000 });
    // 空白標題不改名
    lists = updateMyPlaylist(lists, 'my-a', { title: '   ' }, 3000);
    expect(lists[1].title).toBe('改名後');
    // 系統清單不可改名／刪除
    lists = updateMyPlaylist(lists, FAVORITES_PLAYLIST_ID, { title: '改掉' });
    expect(lists[0].title).toBe('我的收藏');
    lists = deleteMyPlaylist(lists, FAVORITES_PLAYLIST_ID);
    expect(lists[0].id).toBe(FAVORITES_PLAYLIST_ID);
    lists = deleteMyPlaylist(lists, 'my-a');
    expect(lists.map(l => l.id)).toEqual([FAVORITES_PLAYLIST_ID]);
  });

  it('加歌去重／移除歌曲／上下移排序（邊界不動）', () => {
    let { lists } = createMyPlaylist(loadMyPlaylists(null), '清單', 1000, 'my-a');
    const a = ytSong('A1234567890', '甲');
    const b = ytSong('B1234567890', '乙');
    let result = addSongToMyPlaylist(lists, 'my-a', a);
    lists = result.lists;
    expect(result.added).toBe(true);
    result = addSongToMyPlaylist(lists, 'my-a', a);
    expect(result.added).toBe(false);
    lists = addSongToMyPlaylist(result.lists, 'my-a', b).lists;
    expect(lists[1].songs.map(s => s.name)).toEqual(['甲', '乙']);

    lists = moveSongInMyPlaylist(lists, 'my-a', myPlaylistSongKey(b), -1);
    expect(lists[1].songs.map(s => s.name)).toEqual(['乙', '甲']);
    lists = moveSongInMyPlaylist(lists, 'my-a', myPlaylistSongKey(b), -1);
    expect(lists[1].songs.map(s => s.name)).toEqual(['乙', '甲']);

    lists = removeSongFromMyPlaylist(lists, 'my-a', myPlaylistSongKey(a));
    expect(lists[1].songs.map(s => s.name)).toEqual(['乙']);
  });

  it('收藏：歌曲進出我的收藏（YouTube 歌也可收藏）；歌單標星置頂', () => {
    let { lists } = createMyPlaylist(loadMyPlaylists(null), '清單', 1000, 'my-a');
    const song = ytSong('A1234567890');
    expect(isFavoriteSong(lists, song)).toBe(false);
    let toggled = toggleFavoriteSong(lists, song);
    lists = toggled.lists;
    expect(toggled.favorited).toBe(true);
    expect(isFavoriteSong(lists, song)).toBe(true);
    expect(lists[0].songs).toHaveLength(1);
    toggled = toggleFavoriteSong(lists, song);
    expect(toggled.favorited).toBe(false);
    expect(isFavoriteSong(toggled.lists, song)).toBe(false);

    lists = createMyPlaylist(toggled.lists, '第二份', 2000, 'my-b').lists;
    lists = toggleMyPlaylistFavorite(lists, 'my-b');
    expect(sortMyPlaylists(lists).map(l => l.id)).toEqual([FAVORITES_PLAYLIST_ID, 'my-b', 'my-a']);
    lists = toggleMyPlaylistFavorite(lists, 'my-b');
    expect(sortMyPlaylists(lists).map(l => l.id)).toEqual([FAVORITES_PLAYLIST_ID, 'my-a', 'my-b']);
  });

  it('整單播放佇列：照順序、略過播不了的、去重；單曲 startIdx 對齊佇列', () => {
    const broken: MyPlaylistSong = { ...ytSong('bad'), name: '舊版曲目', videoId: undefined };
    const songs = [ytSong('A1234567890', '甲'), broken, localSong, ytSong('A1234567890', '甲重複'), ytSong('B1234567890', '乙')];
    const queue = myPlaylistPlayableQueue(songs);
    expect(queue.map(s => s.name)).toEqual(['甲', '本機歌', '乙']);
    expect(queue[0]).toMatchObject({ source: 'youtube', videoId: 'A1234567890' });
    expect(queue[1]).toMatchObject({ local: true, localFileId: 7 });
    expect(myPlaylistQueueIndex(songs, myPlaylistSongKey(localSong))).toBe(1);
    expect(myPlaylistQueueIndex(songs, myPlaylistSongKey(broken))).toBe(-1);
  });

  it('快照轉換：正在播放的歌與搜尋結果都組得出可播快照', () => {
    const fromCurrent = myPlaylistSongFromSong({
      id: -5, name: '正在播', artists: '頻道', album: '', albumPic: 'pic', duration: 90, fee: 0,
      source: 'youtube', videoId: 'C1234567890',
    });
    expect(myPlaylistPlayableQueue([fromCurrent])[0]).toMatchObject({ source: 'youtube', videoId: 'C1234567890' });
    const fromSearch = myPlaylistSongFromYouTubeItem({
      videoId: 'D1234567890', title: '搜尋結果', channelTitle: '頻道', coverUrl: 'cover', durationSec: 42,
    });
    expect(fromSearch).toMatchObject({ name: '搜尋結果', artists: '頻道', videoId: 'D1234567890', duration: 42 });
  });

  it('持久化：localStorage 存讀往返；壞資料落回只有我的收藏', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    let { lists } = createMyPlaylist(loadMyPlaylists(storage), '持久清單', 1000, 'my-a');
    lists = addSongToMyPlaylist(lists, 'my-a', ytSong('A1234567890')).lists;
    saveMyPlaylists(lists, storage);
    const reloaded = loadMyPlaylists(storage);
    expect(reloaded.map(l => l.id)).toEqual([FAVORITES_PLAYLIST_ID, 'my-a']);
    expect(reloaded[1].songs[0].videoId).toBe('A1234567890');

    store.set('sully_my_playlists_v1', '{壞掉的 JSON');
    expect(loadMyPlaylists(storage).map(l => l.id)).toEqual([FAVORITES_PLAYLIST_ID]);
    store.set('sully_my_playlists_v1', JSON.stringify([{ id: 123 }, null, { id: 'my-x', title: '倖存', songs: [{ bad: true }] }]));
    const sanitized = loadMyPlaylists(storage);
    expect(sanitized.map(l => l.id)).toEqual([FAVORITES_PLAYLIST_ID, 'my-x']);
    expect(sanitized[1].songs).toEqual([]);
  });

  it('四分類入口並排＋我的歌單子視圖接線（原始碼契約）', () => {
    const app = readFileSync(new URL('../apps/MusicApp.tsx', import.meta.url), 'utf8');
    for (const label of ['我的歌單', '角色歌單', '本機音樂', 'YouTube 搜尋']) {
      expect(app).toContain(label);
    }
    expect(app).toContain('grid grid-cols-4');
    expect(app).toContain("'my-playlists'");
    expect(app).toContain('replaceQueue: queue, startIdx');
    const surface = readFileSync(new URL('./musicPlayerSurface.ts', import.meta.url), 'utf8');
    expect(surface).toContain("'my-playlists'");
  });
});
