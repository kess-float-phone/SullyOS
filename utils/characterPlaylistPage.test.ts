// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import CharacterPlaylistPage, { savedYouTubeTrack } from '../apps/music/CharacterPlaylistPage';

const { getCharacter } = vi.hoisted(() => ({ getCharacter: vi.fn() }));
vi.mock('./db', () => ({ DB: { getCharacter } }));
vi.mock('../apps/music/MusicUI', () => ({
  C: {}, BokehBg: () => null,
  MizuHeader: ({ title, onBack }: {title: string; onBack: () => void}) =>
    React.createElement('header', null, React.createElement('h1', null, title),
      React.createElement('button', { type: 'button', onClick: onBack }, '返回')),
}));

const roles = [{ id: 'a', name: '角色 A' }, { id: 'b', name: '角色 B' }];
const playable = { id: 1, name: '已儲存曲目', artists: '歌手', album: '', albumPic: '', fee: 0, duration: 55, videoId: 'A1234567890' };
const songWithoutVideo = { ...playable, id: 2, name: '舊歌曲', videoId: undefined };
const corruptSong = { ...playable, id: 3, name: '無效歌曲', videoId: 'https://youtu.be/AbCdEfGhI_1' };
const localList = (songs: typeof playable[] | object[]) => ({ id: 'custom', title: '歌單', songs });
const saved = (songs: object[]) => ({ musicProfile: { playlists: [localList(songs)] } });

let el: HTMLDivElement;
let root: Root;
const play = vi.fn(async () => true);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  getCharacter.mockReset();
  play.mockReset().mockResolvedValue(true);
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
  await act(async () => root.render(React.createElement(CharacterPlaylistPage, { characters: list, onBack: () => undefined, onPlayTrack: play })));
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
    const select = el.querySelector('select')!;
    await act(async () => {
      select.value = 'b';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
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
    const page = readFileSync('apps/music/CharacterPlaylistPage.tsx', 'utf8');
    expect(page).not.toMatch(/new (?:YouTubePlayerAdapter|YT\.Player)|fetch\(/);
  });
});
