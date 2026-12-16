// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MusicProvider, loadMusicHooks } from '../context/MusicContext';
import type { CharacterProfile, CharPlaylistSong, CharMusicProfile } from '../types';
import { DB } from './db';
import { youtubeSongNumericId } from './youtubeMusic';

const cid = 'playlist-db-test';
const first: CharPlaylistSong = {
  id: 123, videoId: 'JGwWNGJdvx8', name: 'Track from search', artists: 'Artist', album: '',
  albumPic: '', duration: 123000, fee: 0, source: 'discovered', addedAt: 99,
};
const second: CharPlaylistSong = {
  ...first, videoId: 'dQw4w9WgXcQ', name: 'Another video', source: 'user',
};
const createCharacter = (musicProfile?: CharMusicProfile) => DB.saveCharacter({
  id: cid, name: 'Test character', description: 'Keep this', memories: [], musicProfile,
} as unknown as CharacterProfile);
const save = (...args: Parameters<NonNullable<ReturnType<typeof loadMusicHooks>>['addSongToCharPlaylist']>) =>
  loadMusicHooks()!.addSongToCharPlaylist(...args);

describe('character playlist persistence through MusicProvider → IndexedDB', () => {
  let root: Root;
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    root = createRoot(document.createElement('div'));
    await createCharacter();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const mount = () => act(async () => root.render(createElement(MusicProvider, { children: null })));

  it('lazily creates a profile, commits actual video metadata, then broadcasts', async () => {
    await mount();
    expect((await DB.getCharacter(cid))?.musicProfile).toBeUndefined();
    const persistedOnBroadcast: Array<ReturnType<typeof DB.getCharacter>> = [];
    const listener = () => persistedOnBroadcast.push(DB.getCharacter(cid));
    window.addEventListener('char-music-profile-updated', listener);
    try {
      expect(await save(cid, first)).toEqual({ playlistTitle: '我喜欢的音乐', created: true });
      expect(persistedOnBroadcast).toHaveLength(1);
      expect(await persistedOnBroadcast[0]).toMatchObject({
        description: 'Keep this',
        musicProfile: { playlists: [{ songs: [expect.objectContaining({
          videoId: first.videoId, name: first.name, artists: first.artists, source: 'discovered',
        })] }], bio: '', genreTags: [], signatureArtists: [], likedSongIds: [], recentPlays: [] },
      });
      expect((await DB.getCharacter(cid))?.musicProfile?.initializedAt).toBeUndefined();
    } finally {
      window.removeEventListener('char-music-profile-updated', listener);
    }
  });

  it('serializes simultaneous additions and dedupes exact videoId, not conflicting numeric ids', async () => {
    await mount();
    // These two synthetic, well-formed IDs collide under the real legacy numeric hash.
    const a = { ...first, videoId: 'YTAUDiot6pv' };
    const b = { ...second, videoId: 'YTAUDeh53kj' };
    expect(youtubeSongNumericId(a.videoId)).toBe(youtubeSongNumericId(b.videoId));
    const results = await Promise.all([save(cid, a), save(cid, b), save(cid, { ...a, id: 456 })]);
    expect(results).toEqual([
      { playlistTitle: '我喜欢的音乐', created: true },
      { playlistTitle: '我喜欢的音乐', created: false },
      { playlistTitle: '我喜欢的音乐', created: false, alreadySaved: true },
    ]);
    expect((await DB.getCharacter(cid))?.musicProfile?.playlists[0].songs.map(s => [s.videoId, s.source]))
      .toEqual([[a.videoId, 'discovered'], [b.videoId, 'user']]);
  });

  it('chooses a named existing playlist or creates a new one, preserving the prior music persona', async () => {
    const profile: CharMusicProfile = {
      bio: 'Keep', genreTags: ['jazz'], signatureArtists: [{ name: 'Keep' }], likedSongIds: [33],
      recentPlays: [{ song: first, at: 19 }], canReadUserMusic: false, fmSeed: 'keep', initializedAt: 13,
      playlists: ['First', 'Second'].map((title, i) => ({
        id: 'id-' + i, title, description: '', coverStyle: 'gradient-01', songs: [], createdAt: 1, updatedAt: 1,
      })),
      updatedAt: 1,
    };
    await createCharacter(profile);
    await mount();
    expect(await save(cid, first, { kind: 'existing', title: 'second' }))
      .toEqual({ playlistTitle: 'Second', created: false });
    expect(await save(cid, second, { kind: 'new', title: 'New mix', description: 'Description' }))
      .toEqual({ playlistTitle: 'New mix', created: true });
    expect(await save(cid, first, { kind: 'new', title: '  NEW MIX  ' }))
      .toEqual({ playlistTitle: 'New mix', created: false });
    expect((await DB.getCharacter(cid))?.musicProfile).toMatchObject({
      ...profile, updatedAt: expect.any(Number), playlists: [
        profile.playlists[0],
        { ...profile.playlists[1], updatedAt: expect.any(Number), songs: [expect.objectContaining({ videoId: first.videoId })] },
        { title: 'New mix', description: 'Description', songs: [
          expect.objectContaining({ videoId: second.videoId }), expect.objectContaining({ videoId: first.videoId }),
        ] },
      ],
    });
  });

  it('rejects missing/invalid ids, refuses a playing local file and never initializes a missing character', async () => {
    localStorage.setItem('sully_music_state_v1', JSON.stringify({
      queue: [{ ...first, source: undefined, videoId: undefined, local: true, localFileId: 7 }], idx: 0,
    }));
    await mount();
    expect(await save(cid, { ...first, videoId: undefined })).toEqual({ refused: 'local-file' });
    expect(await save(cid, { ...second, videoId: 'not-a-url!' })).toBeNull();
    expect(await save(cid, { ...second, id: 888, videoId: undefined })).toBeNull();
    expect(await save('nonexistent', first)).toBeNull();
    expect(await DB.getCharacter('nonexistent')).toBeFalsy();
    expect((await DB.getCharacter(cid))?.musicProfile).toBeUndefined();
  });

  it('round trips a playable favorite through the normal full-data export and import', async () => {
    await mount();
    expect(await save(cid, first)).toEqual({ playlistTitle: '我喜欢的音乐', created: true });
    const backup = JSON.parse(JSON.stringify(await DB.exportFullData()));
    await DB.deleteCharacter(cid);
    await DB.importFullData(backup, {});
    expect((await DB.getCharacter(cid))?.musicProfile?.playlists[0].songs).toEqual([
      { ...first, id: youtubeSongNumericId(first.videoId!) },
    ]);
  });

  it('returns null without announcing a save when the character transaction aborts', async () => {
    await mount();
    const put = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key);
      if (this.name === 'characters') request.addEventListener('success', () => this.transaction.abort());
      return request;
    });
    const listener = vi.fn();
    window.addEventListener('char-music-profile-updated', listener);
    try {
      expect(await save(cid, first)).toBeNull();
      expect(listener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('char-music-profile-updated', listener);
      spy.mockRestore();
    }
    expect((await DB.getCharacter(cid))?.musicProfile).toBeUndefined();
  });
});
