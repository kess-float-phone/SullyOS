// @vitest-environment jsdom
// 聊天頁 YouTube 小播放器要有真正的關閉鈕：點了就停掉並清掉目前這首，
// 不是只藏起來（Kess 2026-12-16 手機實測：只有播放／暫停＋原影片，沒有關閉鈕）。
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YoutubeMiniPlayer from '../components/os/YoutubeMiniPlayer';
import { AppID } from '../types';

const trackEvent = vi.fn();
const osStub = { activeApp: AppID.Chat };
let musicStub: Record<string, unknown>;
const baseMusic = (): Record<string, unknown> => ({
  current: {
    id: -1, name: '沒有如果', artists: '梁靜茹', album: '', albumPic: '',
    duration: 245, fee: 0, source: 'youtube', videoId: 'dQw4w9WgXcQ',
  },
  playing: true,
  togglePlay: vi.fn(),
  stopCurrentTrack: vi.fn(),
  listeningTogetherWith: [],
  registerYoutubePlayerContainer: vi.fn(),
  youtubePlaybackIssue: null,
});

vi.mock('../context/OSContext', () => ({ useOS: () => osStub }));
vi.mock('../context/MusicContext', () => ({ useMusic: () => musicStub }));
vi.mock('../utils/analytics', () => ({ trackEvent: (...args: unknown[]) => trackEvent(...args) }));

let el: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  musicStub = baseMusic();
  trackEvent.mockClear();
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
});

async function renderPlayer() {
  await act(async () => root.render(React.createElement(YoutubeMiniPlayer)));
}

function closeButton(): HTMLButtonElement {
  const btn = el.querySelector('button[aria-label="停止播放並關閉"]') as HTMLButtonElement | null;
  if (!btn) throw new Error('Missing close button');
  return btn;
}

describe('聊天頁 YouTube 小播放器關閉鈕', () => {
  it('有關閉鈕，點了呼叫 stopCurrentTrack（真的清掉目前這首）', async () => {
    await renderPlayer();
    await act(async () => { closeButton().click(); });
    expect(musicStub.stopCurrentTrack).toHaveBeenCalledTimes(1);
    expect(trackEvent).not.toHaveBeenCalledWith('結束和角色的一起聽');
  });

  it('一起聽時關掉，沿用既有事件計一次「結束和角色的一起聽」', async () => {
    musicStub.listeningTogetherWith = ['char-1'];
    await renderPlayer();
    await act(async () => { closeButton().click(); });
    expect(musicStub.stopCurrentTrack).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('結束和角色的一起聽');
  });

  it('沒有目前歌曲時播放器隱藏（visibility hidden，關閉鈕不在畫面上）', async () => {
    musicStub.current = null;
    await renderPlayer();
    const surface = el.querySelector('[data-youtube-player-surface]') as HTMLElement | null;
    expect(surface).not.toBeNull();
    expect(surface!.style.visibility).toBe('hidden');
  });
});
