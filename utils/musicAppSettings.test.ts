// @vitest-environment jsdom
// 音樂 App：右上角頁籤不可被壓成直排；齒輪點進去必須看到設定頁。
// Kess 2026-12-16 手機實測：兩個頁籤被壓成一字一行；設定頁點進去是空的。
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MusicApp from '../apps/MusicApp';
import { MizuHeader } from '../apps/music/MusicUI';
import { YOUTUBE_PLAYER_BOTTOM } from '../components/os/YoutubeMiniPlayer';

const osStub = {
  closeApp: vi.fn(),
  addToast: vi.fn(),
  characters: [{ id: 'c1', name: '夏以晝', avatar: '' }],
  userProfile: { name: 'Kess' },
};
let musicStub: Record<string, unknown>;
const baseMusic = (): Record<string, unknown> => ({
  cfg: { youtubeApiKey: '' },
  setCfg: vi.fn(),
  current: null,
  playing: false,
  progress: 0,
  duration: 0,
  loadingSong: false,
  lyric: [],
  tlyric: [],
  activeLyricIdx: -1,
  playSong: vi.fn(),
  togglePlay: vi.fn(),
  nextSong: vi.fn(),
  prevSong: vi.fn(),
  seek: vi.fn(),
  liked: false,
  toggleLike: vi.fn(),
  setToastHandler: vi.fn(),
  listeningTogetherWith: [],
  inviteListeningPartner: vi.fn(),
  removeListeningPartner: vi.fn(),
  endListeningSession: vi.fn(),
  addLocalSong: vi.fn(),
  playMode: 'loop',
  setPlayMode: vi.fn(),
  regeneratingId: null,
  regeneratingStatus: '',
  searchYouTubeTracks: vi.fn(async () => []),
  queueYoutubeTrack: vi.fn(async () => true),
});

vi.mock('../context/OSContext', () => ({ useOS: () => osStub }));
vi.mock('../context/MusicContext', () => ({ useMusic: () => musicStub }));
vi.mock('../utils/db', () => ({ DB: { getAssetRaw: vi.fn(async () => null) } }));
vi.mock('../utils/analytics', () => ({ trackEvent: vi.fn() }));
vi.mock('../utils/shareExport', () => ({ shareOrDownloadBlob: vi.fn(async () => 'cancelled') }));
vi.mock('../utils/youtubeMusic', () => ({
  youtubeSearchItemToTrack: (item: unknown) => item,
}));
vi.mock('../apps/music/CharacterPlaylistPage', () => ({ default: () => null }));
vi.mock('../apps/music/LocalLibraryPage', () => ({ default: () => null }));
vi.mock('../apps/music/YouTubeConnectPanel', () => ({ default: () => null }));

let el: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  musicStub = baseMusic();
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
});

async function renderApp() {
  await act(async () => root.render(React.createElement(MusicApp)));
}

function buttonByText(text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find(b => b.textContent?.trim() === text);
  if (!found) throw new Error('Missing button: ' + text);
  return found as HTMLButtonElement;
}

describe('音樂 App 頁籤與連線設定頁', () => {
  it('頁籤按鈕不換行（whitespace-nowrap），齒輪有 aria-label', async () => {
    await renderApp();
    for (const label of ['角色歌單', '本機音樂']) {
      const btn = buttonByText(label);
      expect(btn.className).toContain('whitespace-nowrap');
    }
    const gear = el.querySelector('button[aria-label="連線設定"]');
    expect(gear).not.toBeNull();
  });

  it('點齒輪進連線設定頁：看到標題、YouTube Key 欄位與儲存按鈕', async () => {
    await renderApp();
    await act(async () => {
      (el.querySelector('button[aria-label="連線設定"]') as HTMLButtonElement).click();
    });
    expect(el.textContent).toContain('連線設定');
    expect(el.textContent).toContain('YouTube API Key');
    expect(el.textContent).toContain('儲存');
    expect(el.querySelector('input[placeholder*="YouTube Data API Key"]')).not.toBeNull();
  });

  it('正在播 YouTube 時：從播放頁回搜尋、點齒輪進連線設定頁，換歌後仍留在連線設定頁', async () => {
    const songA = {
      id: 1, name: '沒有如果', artists: '梁靜茹', album: '', albumPic: '',
      duration: 245, fee: 0, source: 'youtube', videoId: 'dQw4w9WgXcQ',
    };
    const songB = { ...songA, id: 2, name: '勇氣', videoId: 'dQw4w9WgXcR' };
    musicStub.current = songA;
    await renderApp();
    // YouTube 播著時開 App 會先到播放頁。
    expect(el.textContent).toContain('正在播放');
    // 回搜尋頁。
    await act(async () => {
      const back = [...el.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '返回');
      (back as HTMLButtonElement | undefined)?.click();
    });
    expect(el.textContent).toContain('角色歌單');
    // 點齒輪進連線設定頁。
    await act(async () => {
      (el.querySelector('button[aria-label="連線設定"]') as HTMLButtonElement).click();
    });
    expect(el.textContent).toContain('YouTube API Key');
    // 換歌（current.id 變了）：連線設定頁不能被搶回播放頁。
    musicStub.current = songB;
    await act(async () => root.render(React.createElement(MusicApp)));
    expect(el.textContent).toContain('YouTube API Key');
    expect(el.textContent).not.toContain('正在播放');
  });

  it('播放頁上停掉目前這首（YouTube 播放器的 X）後回到可操作的搜尋頁，不是空白頁', async () => {
    // Kess 2026-12-18 真機：正在播放頁點 X，整個 App 全白、什麼都按不了。
    musicStub.current = {
      id: 1, name: '此刻', artists: '陸沉', album: '', albumPic: '',
      duration: 245, fee: 0, source: 'youtube', videoId: 'dQw4w9WgXcQ',
    };
    await renderApp();
    expect(el.textContent).toContain('正在播放');
    musicStub.current = null;
    await act(async () => root.render(React.createElement(MusicApp)));
    expect(el.textContent).not.toContain('正在播放');
    expect(buttonByText('角色歌單')).toBeTruthy();
    expect(el.querySelector('button[aria-label="連線設定"]')).not.toBeNull();
  });
});

describe('選歌詞版本', () => {
  it('「歌手 - 歌名『hook』」用破折號那組查，搜尋框排在 YouTube 影片下面，空狀態寫明查了什麼', async () => {
    musicStub.current = {
      id: 3, name: '張齊山DanieL - 死磕到底『我們能走到…』', artists: '張齊山DanieL', album: '', albumPic: '',
      duration: 230, fee: 0, source: 'youtube', videoId: 'dQw4w9WgXcS',
    };
    musicStub.lyricStatus = 'missing';
    musicStub.lyricCandidates = [];
    musicStub.searchLyricVersions = vi.fn(async () => []);
    await renderApp();
    await act(async () => buttonByText('選版本或匯入 LRC').click());
    const input = el.querySelector('input[placeholder="歌名 歌手"]') as HTMLInputElement;
    expect(input.value).toBe('張齊山DanieL 死磕到底');
    expect(el.textContent).toContain('查了歌名「死磕到底」、歌手「張齊山DanieL」，沒有找到帶時間軸的版本。');
    const spacer = input.parentElement!.previousElementSibling as HTMLElement;
    expect(spacer.style.height).toBe(`${YOUTUBE_PLAYER_BOTTOM - 48}px`);

    await act(async () => buttonByText('搜尋').click());
    expect(musicStub.searchLyricVersions).toHaveBeenCalledWith('張齊山DanieL 死磕到底');
    expect(el.textContent).toContain('查了「張齊山DanieL 死磕到底」，沒有找到帶時間軸的版本。');
  });
});


describe('連線設定草稿儲存（T-45）', () => {
  async function openSettings() {
    await renderApp();
    await act(async () => {
      (el.querySelector('button[aria-label="連線設定"]') as HTMLButtonElement).click();
    });
  }
  function typeKey(value: string) {
    const input = el.querySelector('input[placeholder*="YouTube Data API Key"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }

  it('編輯只改草稿：未按儲存前不呼叫 setCfg，按儲存才真的存並返回', async () => {
    await openSettings();
    expect(el.textContent).toContain('修改後按「儲存」才生效；直接返回不會套用。');
    await act(async () => typeKey('AIza-test-key'));
    expect(musicStub.setCfg).not.toHaveBeenCalled();
    await act(async () => buttonByText('儲存').click());
    expect(musicStub.setCfg).toHaveBeenCalledTimes(1);
    expect(musicStub.setCfg).toHaveBeenCalledWith(
      expect.objectContaining({ youtubeApiKey: 'AIza-test-key' }));
    expect(osStub.addToast).toHaveBeenCalledWith('已儲存', 'success');
    // 已返回搜尋頁（分類入口回來了）。
    expect(el.textContent).toContain('角色歌單');
  });

  it('直接返回不套用：草稿丟棄、不呼叫 setCfg', async () => {
    await openSettings();
    await act(async () => typeKey('AIza-discard-me'));
    const back = [...el.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '返回');
    await act(async () => (back as HTMLButtonElement).click());
    expect(musicStub.setCfg).not.toHaveBeenCalled();
    expect(el.textContent).toContain('角色歌單');
  });
});

describe('MizuHeader 右側不壓縮內容', () => {
  it('右側容器不是固定 w-8，寬內容有地方放', async () => {
    const right = React.createElement('div', { className: 'flex items-center gap-1' },
      React.createElement('button', { type: 'button' }, '角色歌單'),
      React.createElement('button', { type: 'button' }, '本機音樂'));
    await act(async () => root.render(
      React.createElement(MizuHeader, { title: '未來音楽', onClose: () => undefined, right })));
    const header = el.querySelector('.grid');
    expect(header).not.toBeNull();
    // 標題置中靠三欄 grid，右側不再是 w-8 死寬度。
    expect(header!.className).toContain('grid-cols-[minmax(2rem,1fr)_auto_minmax(2rem,1fr)]');
    expect(el.textContent).toContain('角色歌單');
    expect(el.textContent).toContain('本機音樂');
  });
});
