// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MyPlaylistsPage from '../apps/music/MyPlaylistsPage';
import { MY_PLAYLISTS_LS_KEY } from './myPlaylists';

vi.mock('../apps/music/MusicUI', () => ({
  C: {
    bg: '#fff', bgTint: '#eee', primary: '#807c9d', accent: '#b3a8ce', text: '#333',
    muted: '#888', faint: '#bbb', vip: '#c9a86a',
  },
  BokehBg: () => null,
  CoverArt: () => null,
  MizuHeader: ({ title, onBack }: { title: string; onBack: () => void }) =>
    React.createElement('header', null,
      React.createElement('h1', null, title),
      React.createElement('button', { type: 'button', onClick: onBack }, '返回')),
}));
vi.mock('../apps/music/CharacterPlaylistPage', () => ({
  coverGradient: () => 'linear-gradient(135deg, #f4c2cf, #cfc3e8)',
}));

let el: HTMLDivElement;
let root: Root;
const onPlayQueue = vi.fn();
const currentSong = {
  id: -5, name: '正在播的歌', artists: '頻道', album: '', albumPic: '', duration: 90, fee: 0,
  source: 'youtube' as const, videoId: 'C1234567890',
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  onPlayQueue.mockReset();
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(React.createElement(MyPlaylistsPage, {
    onBack: () => undefined,
    currentSong,
    onPlayQueue,
  })));
}
function button(label: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')]
    .find(b => b.getAttribute('aria-label') === label || b.textContent?.trim() === label);
  if (!found) throw Error(`Missing button: ${label} in ${el.textContent}`);
  return found;
}
function input(label: string): HTMLInputElement {
  const found = el.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!found) throw Error(`Missing input: ${label}`);
  return found;
}
async function type(label: string, value: string) {
  const node = input(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function click(label: string) {
  await act(async () => { button(label).click(); });
}

describe('T-43 我的歌單頁', () => {
  it('列表有我的收藏；建立歌單進詳情、改名、加入正在播放、整單播放、收藏、移除', async () => {
    await render();
    expect(el.textContent).toContain('我的收藏');
    expect(el.textContent).toContain('共 1 份歌單');

    await type('新歌單名稱', '深夜歌單');
    await click('建立歌單');
    // 建立後直接進詳情
    expect(input('歌單名稱').value).toBe('深夜歌單');
    expect(el.textContent).toContain('還沒有曲目');

    await type('歌單名稱', '改名後的歌單');
    await click('儲存');
    expect(localStorage.getItem(MY_PLAYLISTS_LS_KEY)).toContain('改名後的歌單');

    await click('＋ 加入正在播放：正在播的歌');
    expect(el.textContent).toContain('1 首 · 1 首可播放');

    await click('整單播放 改名後的歌單');
    expect(onPlayQueue).toHaveBeenCalledTimes(1);
    const [queue, startIdx] = onPlayQueue.mock.calls[0];
    expect(startIdx).toBe(0);
    expect(queue[0]).toMatchObject({ source: 'youtube', videoId: 'C1234567890' });

    await click('收藏 正在播的歌');
    expect(button('取消收藏 正在播的歌')).toBeTruthy();

    await click('從歌單移除 正在播的歌');
    expect(el.textContent).toContain('還沒有曲目');
    // 收藏清單裡還留著這首
    await click('返回');
    expect(el.textContent).toContain('共 2 份歌單');
    await click('開啟歌單 我的收藏');
    expect(el.textContent).toContain('正在播的歌');
    // 系統清單沒有改名／刪除
    expect(el.querySelector('input[aria-label="歌單名稱"]')).toBeNull();
  });

  it('刪除歌單要二次確認；標星收藏歌單', async () => {
    await render();
    await type('新歌單名稱', '要刪的');
    await click('建立歌單');
    await click('☆ 收藏歌單');
    expect(button('★ 已收藏')).toBeTruthy();
    await click('刪除歌單');
    expect(el.textContent).toContain('確定刪除');
    await click('確定刪除');
    expect(el.textContent).toContain('共 1 份歌單');
    expect(el.textContent).not.toContain('要刪的');
  });
});
