// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import CharacterPlaylistPage, { coverGradient, playlistPlayableTracks, savedYouTubeTrack } from '../apps/music/CharacterPlaylistPage';

const { getCharacter } = vi.hoisted(() => ({ getCharacter: vi.fn() }));
vi.mock('./db', () => ({ DB: { getCharacter } }));
vi.mock('../apps/music/MusicUI', () => ({
  C: {}, BokehBg: () => null,
  TinyAvatar: ({ avatar, name }: {avatar?: string; name: string}) =>
    React.createElement('span', { 'data-avatar': avatar ?? '', 'data-avatar-name': name }),
  CoverArt: ({ value, className, style }: {value: string; className: string; style?: React.CSSProperties}) =>
    value
      ? React.createElement('img', { src: value, alt: '', className, style })
      : React.createElement('div', { 'data-cover-fallback': true, className, style }),
  MizuHeader: ({ title, onBack }: {title: string; onBack: () => void}) =>
    React.createElement('header', null, React.createElement('h1', null, title),
      React.createElement('button', { type: 'button', onClick: onBack }, '返回')),
}));

const roles = [{ id: 'a', name: '角色 A', avatar: 'https://example.com/a.png' }, { id: 'b', name: '角色 B', avatar: '🐱' }];
const playable = { id: 1, name: '已儲存曲目', artists: '歌手', album: '', albumPic: '', fee: 0, duration: 55, videoId: 'A1234567890' };
const songWithoutVideo = { ...playable, id: 2, name: '舊歌曲', videoId: undefined };
const corruptSong = { ...playable, id: 3, name: '無效歌曲', videoId: 'https://youtu.be/AbCdEfGhI_1' };
const localList = (songs: typeof playable[] | object[]) => ({ id: 'custom', title: '歌單', description: '簡介', coverStyle: 'gradient-03', songs });
const saved = (songs: object[]) => ({ musicProfile: { playlists: [localList(songs)] } });

let el: HTMLDivElement;
let root: Root;
const play = vi.fn(async () => true);
const playPlaylist = vi.fn(async () => true);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  getCharacter.mockReset();
  play.mockReset().mockResolvedValue(true);
  playPlaylist.mockReset().mockResolvedValue(true);
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
});
async function render(list: typeof roles = roles) {
  await act(async () => root.render(React.createElement(CharacterPlaylistPage, { characters: list, onBack: () => undefined, onPlayTrack: play, onPlayPlaylist: playPlaylist })));
}
function button(label: string): HTMLButtonElement {
  const candidate = [...el.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label || b.textContent === label);
  if (!candidate) throw Error('Missing button: ' + label);
  return candidate;
}

describe('character playlist local UI', () => {
  it('reads storage on open, and on reopen reflects newly persisted data', async () => {
    getCharacter.mockResolvedValue(saved([playable]));
    await render();
    expect(getCharacter).toHaveBeenCalledWith('a');
    expect(el.textContent).toContain('已儲存曲目');
    await act(async () => root.render(null));
    getCharacter.mockResolvedValue(saved([{ ...playable, name: '重新開啟看得到的新曲目' }]));
    await render();
    expect(el.textContent).toContain('重新開啟看得到的新曲目');
    expect(el.textContent).not.toContain('已儲存曲目');
  });

  it('loads the selected role and never displays the last role’s tracks under it', async () => {
    let resolveA: (value: object) => void = () => undefined;
    getCharacter.mockImplementation((id: string) => id === 'a' ? new Promise(resolve => { resolveA = resolve; })
      : Promise.resolve(saved([{ ...playable, name: 'B 的歌' }])));
    await render();
    await act(async () => { button('選擇角色 角色 B').click(); });
    await act(async () => { resolveA(saved([playable])); });
    expect(getCharacter).toHaveBeenCalledWith('b');
    expect(el.textContent).toContain('B 的歌');
    expect(el.textContent).not.toContain('已儲存曲目');
  });

  it('only valid videoIds route through the existing player callback, even next to legacy rows', async () => {
    getCharacter.mockResolvedValue(saved([playable, songWithoutVideo, corruptSong]));
    await render();
    expect(savedYouTubeTrack(songWithoutVideo)).toBeNull();
    expect(savedYouTubeTrack(corruptSong)).toBeNull();
    expect(el.querySelectorAll('li button')).toHaveLength(1);
    expect(el.textContent).toContain('舊版曲目，無法播放');
    await act(async () => { button('播放 已儲存曲目').click(); });
    expect(play).toHaveBeenCalledWith(expect.objectContaining({ videoId: 'A1234567890', source: 'youtube', title: playable.name }));
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('shows sensible empty/no-role states, and refreshes after persisted music updates', async () => {
    await render([]);
    expect(el.textContent).toContain('沒有可以檢視的角色');
    expect(getCharacter).not.toHaveBeenCalled();
    getCharacter.mockResolvedValue({});
    await render();
    expect(el.textContent).toContain('還沒有歌單');
    getCharacter.mockResolvedValue(saved([]));
    await act(async () => window.dispatchEvent(new CustomEvent('char-music-profile-updated', { detail: { charId: 'a' } })));
    expect(el.textContent).toContain('還沒有曲目');
  });

  it('exposes the Music App entrypoint and connects it to the single provider queue', () => {
    const source = readFileSync('apps/MusicApp.tsx', 'utf8');
    expect(source).toMatch(/onClick=\{\(\) => setView\('playlists'\)\}[\s\S]*?角色歌單/);
    expect(source).toMatch(/<CharacterPlaylistPage[\s\S]*?queueYoutubeTrack\(track, \{ autoplay: true \}\)[\s\S]*?setView\('player'\)/);
    expect(source).toMatch(/onPlayPlaylist=[\s\S]*?playSong\(songs\[0\], \{ replaceQueue: songs, startIdx: 0 \}\)/);
    const page = readFileSync('apps/music/CharacterPlaylistPage.tsx', 'utf8');
    expect(page).not.toMatch(/new (?:YouTubePlayerAdapter|YT\.Player)|fetch\(/);
  });

  it('shows avatar chips, counts and cover gradient fallback, and plays the whole list deduped', async () => {
    const dup = { ...playable, id: 4, name: '重複曲目' };
    getCharacter.mockResolvedValue(saved([playable, songWithoutVideo, dup, corruptSong]));
    await render();
    // 頭像 chips：兩位角色、選中狀態、頭像值有傳給 TinyAvatar
    expect(el.querySelectorAll('[data-avatar]')).toHaveLength(2);
    expect(el.querySelector('[data-avatar="https://example.com/a.png"]')).not.toBeNull();
    expect(button('選擇角色 角色 A').getAttribute('aria-pressed')).toBe('true');
    expect(button('選擇角色 角色 B').getAttribute('aria-pressed')).toBe('false');
    // 數量：份數、總首數、可播放數（去重後 1 首）
    expect(el.textContent).toContain('共 1 份歌單');
    expect(el.textContent).toContain('4 首 · 1 首可播放');
    // 首曲無 albumPic → 封面兜底用 coverStyle gradient-03 漸層；曲目縮圖也走兜底
    const fallbacks = [...el.querySelectorAll<HTMLElement>('[data-cover-fallback]')];
    expect(fallbacks.length).toBeGreaterThanOrEqual(5);
    expect(fallbacks[0].style.background).toContain('rgb(181, 227, 208)');
    // 整單播放：略過舊版/無效、去重，只送可播放佇列
    await act(async () => { button('整單播放 歌單').click(); });
    expect(playPlaylist).toHaveBeenCalledTimes(1);
    expect(playPlaylist.mock.calls[0][0].map((t: {videoId?: string}) => t.videoId)).toEqual(['A1234567890']);
    expect(playlistPlayableTracks([playable, dup, songWithoutVideo] as never)).toHaveLength(1);
  });

  it('uses the first track cover when present and disables play-all with no playable tracks', async () => {
    getCharacter.mockResolvedValue(saved([{ ...playable, albumPic: 'https://example.com/cover.jpg' }]));
    await render();
    expect(el.querySelector('img[src="https://example.com/cover.jpg"]')).not.toBeNull();
    expect(button('整單播放 歌單').disabled).toBe(false);
    getCharacter.mockResolvedValue(saved([songWithoutVideo, corruptSong]));
    await act(async () => window.dispatchEvent(new CustomEvent('char-music-profile-updated', { detail: { charId: 'a' } })));
    expect(el.textContent).toContain('2 首 · 0 首可播放');
    const playAll = button('整單播放 歌單');
    expect(playAll.disabled).toBe(true);
    expect(playAll.textContent).toContain('沒有可播放的曲目');
    expect(coverGradient('gradient-06')).toContain('#807c9d');
    expect(coverGradient('unknown')).toBe(coverGradient('gradient-01'));
    expect(coverGradient(undefined)).toBe(coverGradient('gradient-01'));
  });
});
