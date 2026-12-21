// @vitest-environment jsdom
// 沒在放歌時在聊天＋號按「一起聽」：選好歌才真的把角色加進一起聽，並記一筆讓角色知道被邀請。
// 角色請她挑歌、或角色自己放了一首：那首放起來才加入（不記成她邀請的）。
import { act, createElement, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MusicProvider, loadMusicHooks, useMusic } from '../context/MusicContext';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

async function withMusic(run: (music: () => ReturnType<typeof useMusic>) => Promise<void>) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => {});
    let music!: ReturnType<typeof useMusic>;
    const Probe = () => { const m = useMusic(); useLayoutEffect(() => { music = m; }); return null; };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(createElement(MusicProvider, { children: createElement(Probe) })));
        await run(() => music);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}
const localSong = (id: number) => ({ id, name: `歌${id}`, artists: '歌手', album: '', albumPic: '', duration: 180, fee: 0, url: `https://example.org/${id}.mp3` });
const play = (m: () => ReturnType<typeof useMusic>, id: number) => act(async () => { await m().playSong(localSong(id) as never).catch(() => {}); });

it('角色請她挑歌：她選好歌，角色加入一起聽，但不算成她邀請的', async () => {
    await withMusic(async m => {
        await act(async () => loadMusicHooks()!.offerListenPick!('char-b'));
        expect(m().listeningTogetherWith).toEqual([]);
        await play(m, 9201);
        expect(m().listeningTogetherWith).toEqual(['char-b']);
        expect(m().recentUserInvite).toBeFalsy();
    });
});

it('角色自己放一首：那首成為目前歌曲才加入；中間別的歌不算', async () => {
    await withMusic(async m => {
        await play(m, 9300);
        const track = { id: '9301', source: 'local' as const, title: '歌9301', artist: '歌手' };
        await act(async () => loadMusicHooks()!.listenTogetherOnTrack!('char-c', track));
        expect(m().listeningTogetherWith).toEqual([]);
        await play(m, 9302);
        expect(m().listeningTogetherWith).toEqual([]);
        await play(m, 9301);
        expect(m().listeningTogetherWith).toEqual(['char-c']);
    });
});

it('角色要放的就是正在放的這首：直接加入，不重播', async () => {
    await withMusic(async m => {
        await play(m, 9400);
        await act(async () => loadMusicHooks()!.listenTogetherOnTrack!('char-d', { id: '9400', source: 'local', title: '歌9400', artist: '歌手' }));
        expect(m().listeningTogetherWith).toEqual(['char-d']);
        expect(m().current?.id).toBe(9400);
    });
});

it('requestListenInviteAfterPick waits for a song, then invites once', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => {});
    let music!: ReturnType<typeof useMusic>;
    const Probe = () => { const m = useMusic(); useLayoutEffect(() => { music = m; }); return null; };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(createElement(MusicProvider, { children: createElement(Probe) })));
        expect(music.current).toBeFalsy();
        await act(async () => music.requestListenInviteAfterPick('char-a'));
        expect(music.listeningTogetherWith).toEqual([]);
        const song = { id: 9001, name: '她選的歌', artists: '歌手', album: '', albumPic: '', duration: 180, fee: 0, url: 'https://example.org/a.mp3' };
        await act(async () => { await music.playSong(song as never).catch(() => {}); });
        expect(music.current?.id).toBe(9001);
        expect(music.listeningTogetherWith).toEqual(['char-a']);
        expect(music.recentUserInvite).toMatchObject({ charId: 'char-a' });
        // 只邀一次：之後再換歌不會又把人拉回來
        await act(async () => music.endListeningSession());
        await act(async () => { await music.playSong({ ...song, id: 9002 } as never).catch(() => {}); });
        expect(music.listeningTogetherWith).toEqual([]);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('在聊天室卡片上自己換歌：一起聽的角色跟著進下一首，換歌的記錄照記（2026-12-21 實機回報）', async () => {
    await withMusic(async m => {
        await play(m, 9500);
        await act(async () => m().addListeningPartner('char-e'));
        await act(async () => m().keepListeningPartnerAcrossSwitch());
        await play(m, 9501);
        expect(m().current?.id).toBe(9501);
        expect(m().listeningTogetherWith).toEqual(['char-e']);
        expect(m().recentTrackChange?.previousSong.id).toBe(9500);
        expect(m().recentUserInvite).toBeFalsy();
    });
});

it('別處換歌照舊結束一起聽；沒人一起聽時按換歌不留任何邀請', async () => {
    await withMusic(async m => {
        await play(m, 9600);
        await act(async () => m().addListeningPartner('char-f'));
        await play(m, 9601);
        expect(m().listeningTogetherWith).toEqual([]);
        await act(async () => m().keepListeningPartnerAcrossSwitch());
        expect(m().pendingListenInvite).toBeNull();
    });
});
