// @vitest-environment jsdom
// T-38 跨 App 持續播放＋T-51 重修：離開音樂 App 自動精簡控制列（slim）、
// 手動展開浮動窗／收合回精簡列不中斷、可拖曳；暫停可再收合成細條、
// 點播放先展開；通話中非一起聽 hidden、一起聽不套 hidden。
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YoutubeMiniPlayer from '../components/os/YoutubeMiniPlayer';
import { AppID } from '../types';

const osStub = { activeApp: AppID.Chat as AppID };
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
vi.mock('../utils/analytics', () => ({ trackEvent: vi.fn() }));

let el: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  osStub.activeApp = AppID.Chat;
  musicStub = baseMusic();
  localStorage.clear();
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

function surface(): HTMLElement {
  const node = el.querySelector('[data-youtube-player-surface]') as HTMLElement | null;
  if (!node) throw new Error('Missing player surface');
  return node;
}

function button(label: string): HTMLButtonElement {
  const btn = el.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
  if (!btn) throw new Error(`Missing button ${label}`);
  return btn;
}

describe('T-38 跨 App YouTube 浮動播放器', () => {
  it('其他 App（含桌面）播中自動縮成 200 的角落小窗靠右，不隱藏', async () => {
    for (const app of [AppID.Launcher, AppID.Journal, AppID.Bank]) {
      osStub.activeApp = app;
      await renderPlayer();
      expect(surface().dataset.youtubePlayerMode).toBe('slim');
      expect(surface().style.width).toContain('200px');
      expect(surface().className).toContain('right-3');
    }
  });

  it('T-51 重修：播中可展開浮動窗再收合回精簡列，不觸發播放/暫停', async () => {
    osStub.activeApp = AppID.Chat;
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('slim');
    await act(async () => { button('展開浮動播放器').click(); });
    expect(surface().dataset.youtubePlayerMode).toBe('floating');
    expect(surface().style.width).toContain('384px');
    await act(async () => { button('收合成精簡控制列').click(); });
    expect(surface().dataset.youtubePlayerMode).toBe('slim');
    expect(musicStub.togglePlay).not.toHaveBeenCalled();
    expect(musicStub.stopCurrentTrack).not.toHaveBeenCalled();
  });

  it('T-51 重修：離開音樂 App 自動切精簡列（重置手動展開），回音樂恢復', async () => {
    const { setMusicSubview } = await import('./musicPlayerSurface');
    await act(async () => { setMusicSubview('player'); });
    osStub.activeApp = AppID.Music;
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('full');
    osStub.activeApp = AppID.Chat;
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('slim');
    await act(async () => { button('展開浮動播放器').click(); });
    expect(surface().dataset.youtubePlayerMode).toBe('floating');
    osStub.activeApp = AppID.Music;
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('full');
    osStub.activeApp = AppID.Journal;
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('slim');
    await act(async () => { setMusicSubview('search'); });
  });

  it('T-51 重修：標題把手可拖曳移動並記住位置，按鈕不啟動拖曳', async () => {
    osStub.activeApp = AppID.Chat;
    await renderPlayer();
    const wrap = surface();
    const parent = wrap.parentElement as HTMLElement;
    parent.getBoundingClientRect = () => ({ left: 0, top: 0, right: 375, bottom: 667, width: 375, height: 667, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    wrap.getBoundingClientRect = () => ({ left: 103, top: 104, right: 363, bottom: 304, width: 260, height: 200, x: 103, y: 104, toJSON: () => ({}) }) as DOMRect;
    const handle = el.querySelector('[data-youtube-drag-handle]') as HTMLElement;
    const fire = async (type: string, x: number, y: number, target: HTMLElement = handle) => {
      await act(async () => {
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }));
      });
    };
    await fire('pointerdown', 200, 110);
    await fire('pointermove', 120, 300);
    await fire('pointerup', 120, 300);
    expect(surface().style.left).toBe('23px');
    expect(surface().style.top).toBe('294px');
    expect(JSON.parse(localStorage.getItem('youtubeMiniPlayer.pos.v1')!)).toEqual({ x: 23, y: 294 });
    expect(musicStub.togglePlay).not.toHaveBeenCalled();
    // 拖曳中攔下原生手勢，放開後不攔（否則快速拖曳後的點擊會被瀏覽器吃掉）。
    const touchMove = () => { const e = new Event('touchmove', { bubbles: true, cancelable: true }); handle.dispatchEvent(e); return e.defaultPrevented; };
    expect(touchMove()).toBe(false);
    await fire('pointerdown', 120, 300);
    expect(touchMove()).toBe(true);
    await fire('pointerup', 120, 300);
    const play = button('暫停 YouTube');
    await fire('pointerdown', 120, 300, play);
    await fire('pointermove', 300, 500, play);
    await fire('pointerup', 300, 500, play);
    expect(surface().style.left).toBe('23px');
  });

  it('小窗和展開版上方都有拖曳條；展開再收回，小窗回到原本的位置', async () => {
    osStub.activeApp = AppID.Chat;
    localStorage.setItem('youtubeMiniPlayer.pos.v1', JSON.stringify({ x: 160, y: 300 }));
    await renderPlayer();
    const wrap = surface();
    const size = () => (wrap.dataset.youtubePlayerMode === 'floating' ? 351 : 200);
    const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    (wrap.parentElement as HTMLElement).getBoundingClientRect = () => rect(0, 0, 375, 667);
    wrap.getBoundingClientRect = () => rect(parseFloat(wrap.style.left) || 0, parseFloat(wrap.style.top) || 0, size(), 260);
    const strip = () => el.querySelector('[data-youtube-host]')!.previousElementSibling as HTMLElement;
    expect(strip().hasAttribute('data-youtube-drag-handle')).toBe(true);
    await act(async () => { button('展開浮動播放器').click(); });
    expect(wrap.style.left).toBe('16px');
    const fire = async (type: string, x: number, y: number) => { await act(async () => { strip().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y })); }); };
    await fire('pointerdown', 100, 310); await fire('pointermove', 100, 210); await fire('pointerup', 100, 210);
    expect(wrap.style.top).toBe('200px');
    await act(async () => { button('收合成精簡控制列').click(); });
    expect([wrap.style.left, wrap.style.top]).toEqual(['160px', '200px']);
  });

  it('通話中非一起聽 hidden；一起聽期間 compact 不套 hidden', async () => {
    osStub.activeApp = AppID.Call;
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('hidden');
    expect(surface().style.visibility).toBe('hidden');

    musicStub.listeningTogetherWith = ['char-1'];
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('slim');
  });

  it('其他 App 暫停可收合成細條，細條點播放先展開精簡列', async () => {
    osStub.activeApp = AppID.Journal;
    musicStub.playing = false;
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('slim');

    await act(async () => { button('收合成細條').click(); });
    expect(surface().dataset.youtubePlayerMode).toBe('bar');
    expect(surface().style.visibility).toBe('visible');
    const host = el.querySelector('[data-youtube-host]') as HTMLElement;
    expect(host.style.height).toBe('0px');
    // 細條保留標題與關閉鈕。
    expect(el.textContent).toContain('沒有如果');
    expect(button('停止播放並關閉')).toBeTruthy();

    await act(async () => { button('播放或重試 YouTube').click(); });
    // 先展開回精簡列；jsdom 量不到尺寸（fits=false），續播等容器註冊後才觸發，
    // 此刻不得直接 togglePlay（adapter 尚無容器會落空）。
    expect(surface().dataset.youtubePlayerMode).toBe('slim');
    expect(musicStub.togglePlay).not.toHaveBeenCalled();
  });

  it('播中不提供細條鈕（細條只用於暫停），但可展開浮動窗', async () => {
    osStub.activeApp = AppID.Journal;
    musicStub.playing = true;
    await renderPlayer();
    expect(el.querySelector('button[aria-label="收合成細條"]')).toBeNull();
    expect(button('展開浮動播放器')).toBeTruthy();
  });

  it('聊天室暫停維持精簡列，可展開浮動窗或收合成細條', async () => {
    osStub.activeApp = AppID.Chat;
    musicStub.playing = false;
    await renderPlayer();
    expect(surface().dataset.youtubePlayerMode).toBe('slim');
    expect(button('展開浮動播放器')).toBeTruthy();
    expect(button('收合成細條')).toBeTruthy();
  });

  it('T-51：聊天室播放器下移避開頂欄；控制列在影片槽下方、不疊在播放器上（YouTube 規範）', async () => {
    osStub.activeApp = AppID.Chat;
    await renderPlayer();
    // 上緣 chrome-top+104（頂欄 96 之下），不再壓 token／右上按鈕。
    expect(surface().style.top).toContain('104px');
    // 影片槽仍 200 高（下限不縮）；控制列是槽後面的兄弟元素，不是疊在槽上的 absolute 層。
    const host = el.querySelector('[data-youtube-host]') as HTMLElement;
    expect(host.style.height).toBe('200px');
    const controls = button('暫停 YouTube').parentElement as HTMLElement;
    expect(controls.className).not.toContain('absolute');
    expect(host.nextElementSibling).toBe(controls);
    expect(el.querySelectorAll('[data-youtube-player-surface] section .absolute')).toHaveLength(0);
    // 底部按鈕皆圖示（aria-label 保留），控制列也是拖曳把手。
    expect(button('暫停 YouTube').textContent?.trim()).toBe('');
    expect(button('停止播放並關閉').textContent?.trim()).toBe('');
    expect(controls.hasAttribute('data-youtube-drag-handle')).toBe(true);
    expect(el.textContent).toContain('沒有如果');
  });

  it('T-51：其他 App 精簡列上緣維持 chrome-top+52', async () => {
    osStub.activeApp = AppID.Journal;
    await renderPlayer();
    expect(surface().style.top).toContain('52px');
  });
});
