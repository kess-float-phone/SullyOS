// @vitest-environment jsdom
// 聊天室裡播放器停靠在頂欄下方的固定位置，歌詞跟著捲動；離開聊天室才變回懸浮窗。
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import YoutubeMiniPlayer from '../components/os/YoutubeMiniPlayer';
import { YoutubeChatDockSlot } from '../components/os/YoutubeChatDock';
import { AppID } from '../types';
import { isPlayerLiked, loadMyPlaylists, myPlaylistSongFromSong } from './myPlaylists';
import { clearMusicReturnToChat, peekMusicReturnToChat } from './musicPlayerSurface';

const os = { activeApp: AppID.Chat as AppID, addToast: vi.fn(), openApp: vi.fn() };
const song = { id: -1, name: '沒有如果', artists: '梁靜茹', album: '', albumPic: '', duration: 245, fee: 0, source: 'youtube', videoId: 'dQw4w9WgXcQ' };
let music: Record<string, unknown>;
vi.mock('../context/OSContext', () => ({ useOS: () => os }));
vi.mock('../context/MusicContext', async original => ({ ...await original<object>(), useMusic: () => music }));
vi.mock('../utils/analytics', () => ({ trackEvent: vi.fn() }));

let el: HTMLDivElement, root: Root;
const render = () => act(async () => root.render(React.createElement(React.Fragment, null,
    os.activeApp === AppID.Chat ? React.createElement(YoutubeChatDockSlot, { key: 'slot' }) : null, React.createElement(YoutubeMiniPlayer, { key: 'player' }))));
const surface = () => el.querySelector('[data-youtube-player-surface]') as HTMLElement;
const button = (label: string) => el.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); clearMusicReturnToChat(); vi.clearAllMocks();
    os.activeApp = AppID.Chat;
    music = { current: song, playing: true, togglePlay: vi.fn(), stopCurrentTrack: vi.fn(), listeningTogetherWith: ['c'], registerYoutubePlayerContainer: vi.fn(),
        youtubePlaybackIssue: null, lyricStatus: 'found', activeLyricIdx: 1, lyric: [{ t: 0, text: '第一句' }, { t: 4, text: '第二句' }, { t: 8, text: '第三句' }] };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return (this.hasAttribute('data-youtube-chat-slot') ? { left: 12, top: 104, right: 381, bottom: 304, width: 369, height: 200 } : { left: 0, top: 0, right: 393, bottom: 852, width: 393, height: 852 }) as DOMRect;
    });
    el = document.createElement('div'); document.body.append(el); root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('停靠在空位上、不能拖，影片槽不小於 200，歌詞只突出正在唱的那句', async () => {
    await render();
    expect((el.querySelector('[data-youtube-chat-slot]') as HTMLElement).style.height).toBe('200px');
    expect(surface().style).toMatchObject({ left: '12px', top: '104px', width: '369px' });
    expect(el.querySelector('[data-youtube-drag-handle]')).toBeNull();
    expect((el.querySelector('[data-youtube-host]') as HTMLElement).className).toContain('w-[200px]');
    expect([...el.querySelectorAll('[data-lyric-idx]')].map(n => n.textContent)).toEqual(['第一句', '第二句', '第三句']);
    expect([...el.querySelectorAll('[data-lyric-idx][data-active]')].map(n => n.textContent)).toEqual(['第二句']);
});
it('換句時歌詞框捲到新的那句；沒歌詞或播不了就顯示說明', async () => {
    const scrollTo = vi.fn(); Object.defineProperty(HTMLElement.prototype, 'scrollTo', { value: scrollTo, configurable: true });
    await render(); scrollTo.mockClear();
    music = { ...music, activeLyricIdx: 2 }; await render();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[data-active]')!.textContent).toBe('第三句');
    music = { ...music, lyric: [], lyricStatus: 'missing' }; await render();
    expect(el.querySelector('[data-chat-dock-lyric]')!.textContent).toBe('這首沒有歌詞');
    music = { ...music, youtubePlaybackIssue: '這支影片不能播' }; await render();
    expect(el.querySelector('[data-chat-dock-lyric]')!.textContent).toBe('這支影片不能播');
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
});
it('離開聊天室變回可拖的小窗，影片槽是同一個節點', async () => {
    await render();
    const host = el.querySelector('[data-youtube-host]');
    os.activeApp = AppID.Launcher; await render();
    expect(el.querySelector('[data-youtube-drag-handle]')).toBeTruthy();
    expect(surface().style.width).toContain('200px');
    expect(el.querySelector('[data-youtube-host]')).toBe(host);
});
it('收藏寫進「我的收藏」；看歌詞會開音樂 App 並記得回聊天室', async () => {
    await render();
    await act(async () => button('收藏這首歌')!.click());
    expect(isPlayerLiked(loadMyPlaylists(), myPlaylistSongFromSong(song as never))).toBe(true);
    expect(button('取消收藏')).toBeTruthy(); expect(button('加入歌單')).toBeTruthy();
    await act(async () => button('到音樂 App 看歌詞')!.click());
    expect(os.openApp).toHaveBeenCalledWith(AppID.Music); expect(peekMusicReturnToChat()).toBe(true);
    expect(music.togglePlay).not.toHaveBeenCalled();
});
it('播放中不能收合；暫停才收成細條，空位跟著變矮', async () => {
    await render(); expect(button('收合成細條')).toBeNull();
    music = { ...music, playing: false }; await render();
    await act(async () => button('收合成細條')!.click());
    expect(surface().dataset.youtubePlayerMode).toBe('bar');
    expect((el.querySelector('[data-youtube-chat-slot]') as HTMLElement).style.height).toBe('44px');
});
