// @vitest-environment jsdom
import { act, createElement, useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MusicProvider, loadMusicHooks, useMusic } from '../context/MusicContext';
import CharacterPlaylistPage from '../apps/music/CharacterPlaylistPage';
import { musicTrackToSong } from './youtubeMusic';
import type { CharacterProfile } from '../types';
import { ChatParser, type MusicTurnContext } from './chatParser';
import { DB } from './db';
import { computeStreamPreviewBubbles } from './streamPreview';
import { __clearLastMusicSearch, buildMusicPlaylistPrompt } from './musicTools';

const role = { id: 'playlist-e2e-fresh', name: '合成角色', memories: [] } as unknown as CharacterProfile;
const fixture = { videoId: 'dQw4w9WgXcQ', title: '搜尋結果曲目', channelTitle: '測試歌手', coverUrl: '', durationSec: 180 };
const replacement = { videoId: 'JGwWNGJdvx8', title: '等待回覆時切的新歌', channelTitle: '測試歌手', coverUrl: '', durationSec: 240 };
const turn: MusicTurnContext = { allowSearchPlaylist: true, currentSong: null };
const tool = (body: object) => ['```music-tool', JSON.stringify(body), '```'].join('\n');

afterEach(() => {
    __clearLastMusicSearch();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
});

it('private chat search → first local collection → close, reopen saved playlist and play the same videoId', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const calls = vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.hostname === 'lrclib.net') return new Response(null, { status: 404 });
        if (url.pathname !== '/youtube/search' || url.searchParams.get('q') !== '搜尋曲目 E2E') {
            throw new Error('unexpected local test fetch: ' + url.pathname);
        }
        return Response.json({ items: [{ ...fixture, videoId: 'invalid' }, fixture] });
    });
    vi.stubGlobal('fetch', calls);
    const createPlayer = vi.fn(), iframePlay = vi.fn();
    vi.stubGlobal('YT', { Player: class {
        constructor(el: HTMLElement, opts: { videoId: string; events: { onReady: () => void } }) {
            createPlayer(opts.videoId);
            el.replaceWith(document.createElement('iframe'));
            queueMicrotask(opts.events.onReady);
        }
        getIframe() { return document.querySelector('iframe'); }
        playVideo() { iframePlay(); }
        pauseVideo() {}
        getCurrentTime() { return 0; }
        getDuration() { return 180; }
        getPlayerState() { return 1; }
        destroy() { document.querySelector('iframe')?.remove(); }
    } });
    await DB.saveCharacter(role);
    expect((await DB.getCharacter(role.id))?.musicProfile).toBeUndefined();
    const host = document.createElement('div');
    document.body.append(host);
    let root = createRoot(host);
    const toast = vi.fn();
    try {
        await act(async () => root.render(createElement(MusicProvider, { children: null })));
        const hooks = loadMusicHooks()!;
        expect(hooks.getCurrentTrack?.()).toBeNull();
        expect(buildMusicPlaylistPrompt(role.id)).toContain('music_search_and_save');
        const result = await ChatParser.parseAndExecuteActions(
            '我先找一首。\n' + tool({ tool: 'music_search_and_save', query: '搜尋曲目 E2E', target: { kind: 'new', title: '初次收藏' } }),
            role.id, role.name, toast, hooks, undefined, undefined, undefined, undefined, undefined, turn,
        );
        expect(result).toBe('我先找一首。');
        expect(calls).toHaveBeenCalledTimes(1);
        expect(createPlayer).not.toHaveBeenCalled();
        expect((await DB.getCharacter(role.id))?.musicProfile?.playlists).toMatchObject([
            { title: '初次收藏', songs: [{ name: fixture.title, videoId: fixture.videoId, source: 'discovered' }] },
        ]);
        let cards = (await DB.getMessagesByCharId(role.id, true)).filter(m => m.type === 'music_card');
        expect(cards).toHaveLength(1);
        expect(cards[0].metadata).toMatchObject({
            intent: 'add', addedToPlaylistTitle: '初次收藏', song: { videoId: fixture.videoId, name: fixture.title },
        });
        const duplicate = tool({ tool: 'music_save_search_result', videoId: fixture.videoId, target: { kind: 'existing', title: '初次收藏' } });
        await ChatParser.parseAndExecuteActions(duplicate, role.id, role.name, toast, hooks, undefined, undefined, undefined, undefined, undefined, turn);
        cards = (await DB.getMessagesByCharId(role.id, true)).filter(m => m.type === 'music_card');
        expect(cards).toHaveLength(1);
        expect(toast).toHaveBeenCalledWith('這首已在《初次收藏》', 'success');

        await act(async () => root.unmount());
        __clearLastMusicSearch();
        root = createRoot(host);
        function Reopened() {
            const music = useMusic();
            const slot = useRef<HTMLDivElement>(null);
            useLayoutEffect(() => {
                if (!music.current || !slot.current) return;
                Object.defineProperty(slot.current, 'clientWidth', { configurable: true, value: 250 });
                Object.defineProperty(slot.current, 'clientHeight', { configurable: true, value: 200 });
                music.registerYoutubePlayerContainer(slot.current);
                return () => music.registerYoutubePlayerContainer(null);
            }, [music.current, music.registerYoutubePlayerContainer]);
            return createElement('div', null,
                createElement('div', { ref: slot }),
                createElement(CharacterPlaylistPage, {
                    characters: [role], onBack: () => {},
                    onPlayTrack: track => music.queueYoutubeTrack(track, { autoplay: true }),
                    onPlayPlaylist: async tracks => {
                        if (!tracks.length) return false;
                        const songs = tracks.map(musicTrackToSong);
                        await music.playSong(songs[0], { replaceQueue: songs, startIdx: 0 });
                        return true;
                    },
                }));
        }
        await act(async () => root.render(createElement(MusicProvider, null, createElement(Reopened))));
        const selector = 'button[aria-label="播放 搜尋結果曲目"]';
        for (let i = 0; i < 25 && !host.querySelector(selector); i++) {
            await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
        }
        const play = host.querySelector<HTMLButtonElement>(selector);
        expect(host.textContent).toContain('初次收藏');
        expect(play).not.toBeNull();
        await act(async () => play!.click());
        expect(createPlayer).toHaveBeenCalledTimes(1);
        expect(createPlayer).toHaveBeenCalledWith(fixture.videoId);
        expect(iframePlay).toHaveBeenCalledTimes(1);
        // 播放時只會多一次自動歌詞查詢（LRCLIB），不會重新搜歌。
        expect(calls.mock.calls.filter(([u]) => !String(u).startsWith('https://lrclib.net/'))).toHaveLength(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('a delayed add-current uses the turn snapshot, not the later song, and does not join that later song', async () => {
    const cid = 'playlist-e2e-frozen';
    const snapshot = (item: typeof fixture, songId: number) => ({
        songId, name: item.title, artists: item.channelTitle, album: '', albumPic: '',
        duration: item.durationSec, fee: 0, source: 'youtube' as const, videoId: item.videoId,
    });
    const join = vi.fn(), add = vi.fn(async () => ({ playlistTitle: 'Saved', created: true }));
    const hooks = { getListeningSnapshot: () => snapshot(replacement, 2), joinListeningTogether: join, addSongToCharPlaylist: add };
    await ChatParser.parseAndExecuteActions('[[MUSIC_ACTION:join_and_add]]', cid, '角色', vi.fn(), hooks,
        undefined, undefined, undefined, undefined, undefined, { ...turn, currentSong: snapshot(fixture, 1) });
    expect(join).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledWith(cid, expect.objectContaining({ videoId: fixture.videoId, source: 'user' }), undefined);
});

it('disables the search path when no explicit local private-turn capability was supplied', async () => {
    const search = vi.fn(), save = vi.fn(), toast = vi.fn();
    const hooks = { getListeningSnapshot: () => null, joinListeningTogether: vi.fn(), addSongToCharPlaylist: save, searchYoutube: search };
    const cleaned = await ChatParser.parseAndExecuteActions(
        tool({ tool: 'music_search_and_save', query: '未授權' }), 'playlist-disabled', '角色', toast, hooks,
    );
    expect(cleaned).toBe('');
    expect(search).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('只有正在进行的私聊'), 'error');
});

it('hides complete, partial and truncated tool JSON from chat preview', async () => {
    const action = tool({tool:'music_search_and_save',query:'僅工具查詢'});
    expect(computeStreamPreviewBubbles('我想找一首。\n' + action + '\n再看看。')).toEqual(['我想找一首。','再看看。']);
    expect(computeStreamPreviewBubbles('我想找一首。\n' + action.slice(0, -3))).toEqual(['我想找一首。']);
    expect(computeStreamPreviewBubbles('我想找一首。\n' + action.slice(0, 7))).toEqual(['我想找一首。']);
    expect(await ChatParser.parseAndExecuteActions('我想找一首。\n' + action.slice(0, -3), role.id, role.name, vi.fn()))
        .toBe('我想找一首。');
});

it('treats strings inside a search command as data, not a legacy music action', async () => {
    const search = vi.fn(async () => [fixture]);
    const join = vi.fn(), save = vi.fn(async () => ({playlistTitle:'Local',created:true}));
    const hooks = { getListeningSnapshot: () => null,
        joinListeningTogether: join, addSongToCharPlaylist: save, searchYoutube: search };
    await ChatParser.parseAndExecuteActions(tool({tool:'music_search_and_save',query:'[ [literal] ] [[MUSIC_ACTION:join]]'}),
        'playlist-e2e-no-nesting', '角色', vi.fn(), hooks, undefined, undefined, undefined, undefined, undefined, turn);
    expect(join).not.toHaveBeenCalled();
    expect(search).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
});
