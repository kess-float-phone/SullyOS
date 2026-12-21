// @vitest-environment jsdom
// 聊天室裡播放器停靠在頂欄下方的固定位置，歌詞跟著捲動；離開聊天室才變回懸浮窗。
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import YoutubeMiniPlayer from '../components/os/YoutubeMiniPlayer';
import { YoutubeChatDockSlot } from '../components/os/YoutubeChatDock';
import { AppID } from '../types';
import { addSongToMyPlaylist, createMyPlaylist, isPlayerLiked, loadMyPlaylists, myPlaylistSongFromSong, saveMyPlaylists } from './myPlaylists';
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
    expect(button('取消收藏')).toBeTruthy(); expect(button('歌單')).toBeTruthy();
    await act(async () => button('到音樂 App 看完整歌詞')!.click());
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
it('卡片上能切上下首：走音樂 App 的佇列，一起聽的角色跟著進下一首（2026-12-21 實機回報）', async () => {
    music = { ...music, queue: [song, { ...song, id: -2 }], playMode: 'loop', prevSong: vi.fn(), nextSong: vi.fn(), keepListeningPartnerAcrossSwitch: vi.fn() };
    await render();
    await act(async () => button('下一首')!.click());
    expect(music.nextSong).toHaveBeenCalledTimes(1);
    expect(music.keepListeningPartnerAcrossSwitch).toHaveBeenCalledTimes(1);
    await act(async () => button('上一首')!.click());
    expect(music.prevSong).toHaveBeenCalledTimes(1);
    // 單曲循環按下一首還是同一首，不留一筆會誤觸發的「跟著進下一首」
    music = { ...music, playMode: 'single', keepListeningPartnerAcrossSwitch: vi.fn() }; await render();
    await act(async () => button('下一首')!.click());
    expect(music.keepListeningPartnerAcrossSwitch).not.toHaveBeenCalled();
});
it('卡片上能換歌單：整份換成那份歌單從第一首放，也能把這首加入歌單', async () => {
    const created = createMyPlaylist(loadMyPlaylists(), '下雨天');
    saveMyPlaylists(addSongToMyPlaylist(created.lists, created.playlist.id, myPlaylistSongFromSong({ ...song, id: -3, name: '晴天', artists: '周杰倫', videoId: 'aaaaaaaaaaa' } as never)).lists);
    music = { ...music, playSong: vi.fn(async () => {}), keepListeningPartnerAcrossSwitch: vi.fn() };
    await render();
    await act(async () => button('歌單')!.click());
    await act(async () => (document.querySelector('[aria-label="播放歌單 下雨天"]') as HTMLButtonElement).click());
    const [first, opts] = (music.playSong as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(first).toMatchObject({ name: '晴天', videoId: 'aaaaaaaaaaa' });
    expect(opts).toMatchObject({ startIdx: 0 });
    expect(opts.replaceQueue).toHaveLength(1);
    expect(music.keepListeningPartnerAcrossSwitch).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[aria-label="播放歌單 下雨天"]')).toBeNull();
    await act(async () => button('歌單')!.click());
    await act(async () => (document.querySelector('[role="dialog"][aria-label="歌單"] button.mt-3') as HTMLButtonElement).click());
    expect(document.querySelector('[role="dialog"][aria-label="加入我的歌單"]')).toBeTruthy();
});
it('歌詞用音樂 App 的字體與目前句強調', async () => {
    await render();
    const active = el.querySelector('[data-lyric-idx][data-active] > span') as HTMLElement;
    const other = el.querySelector('[data-lyric-idx]:not([data-active]) > span') as HTMLElement;
    expect(active.style.fontFamily).toContain('Noto Serif');
    expect(active.style.backgroundImage || active.style.background).toContain('linear-gradient');
    expect(other.style.background).toBe('');
    expect((el.querySelector('[data-lyric-idx][data-active]') as HTMLElement).style.transform).toBe('scale(1.05)');
});
