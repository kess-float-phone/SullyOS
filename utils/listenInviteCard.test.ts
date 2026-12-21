// @vitest-environment jsdom
// ＋ 號選單發邀請卡、聊天室內挑歌：選完留在聊天室，角色自己決定要不要加入。
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const music = vi.hoisted(() => ({ value: {} as any }));
vi.mock('../context/MusicContext', () => ({ useMusic: () => music.value, useOptionalMusic: () => music.value }));
vi.mock('./analytics', () => ({ trackEvent: vi.fn() }));
import ListenPickCard from '../components/chat/ListenPickCard';
import { asksToListenTogether, listenInviteCardMessage } from './listenTogether';
import { normalizeMessageContent } from './messageFormat';

const song = (id: number, name: string) => ({ id, name, artists: '歌手', album: '', albumPic: '', duration: 200, fee: 0, source: 'youtube', videoId: 'abcdefghijk' });
let host: HTMLElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  music.value = {
    cfg: { onlineSource: 'youtube' }, current: null, playing: false, queue: [song(7, '舊歌')], listeningTogetherWith: [],
    pendingListenInvite: { charId: 'c', at: Date.now(), fromSongId: null, by: 'character' },
    playSong: vi.fn(async () => {}), togglePlay: vi.fn(), addListeningPartner: vi.fn(), inviteListeningPartner: vi.fn(),
    requestListenInviteAfterPick: vi.fn(),
    searchYouTubeTracks: vi.fn(async () => [{ videoId: 'lmnopqrstuv', title: '新歌', channelTitle: '頻道', durationSec: 100 }]),
  };
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
const open = (inviteAt: number) => {
  act(() => root.render(React.createElement(ListenPickCard, { charId: 'c', charName: '角色', inviteAt })));
  act(() => host.querySelector('button')!.click());
};

it('挑歌卡在聊天室裡打開面板，搜尋並選歌就播放、面板關掉，不經過音樂 App', async () => {
  open(music.value.pendingListenInvite.at);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  const input = document.querySelector('input')!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '新歌'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { button('搜尋').click(); });
  act(() => button('新歌').click());
  expect(music.value.playSong).toHaveBeenCalledWith(expect.objectContaining({ name: '新歌', videoId: 'lmnopqrstuv' }));
  expect(music.value.requestListenInviteAfterPick).not.toHaveBeenCalled(); // 卡片那筆邀請還在，他會自己加入
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('邀請已結束的舊卡：選歌等於重新邀他；選的就是正在放的那首則直接邀', () => {
  open(1);
  act(() => button('舊歌').click());
  expect(music.value.requestListenInviteAfterPick).toHaveBeenCalledWith('c');
  music.value = { ...music.value, current: song(7, '舊歌'), playSong: vi.fn() };
  open(1);
  act(() => button('舊歌').click());
  expect(music.value.inviteListeningPartner).toHaveBeenCalledWith('c');
  expect(music.value.playSong).not.toHaveBeenCalled();
});

it('邀請卡是她發的音樂卡，角色讀得到誰邀誰聽哪首，也認得出這一輪在邀', () => {
  const card = listenInviteCardMessage('c', song(7, '死磕到底') as never);
  expect(card).toMatchObject({ role: 'user', type: 'music_card', metadata: { intent: 'invite', song: { name: '死磕到底' } } });
  expect(asksToListenTogether(card.content)).toBe(true);
  expect(normalizeMessageContent(card as never, '角色', '她')).toBe('[音乐卡片] 她在糯米里邀角色线上一起听：《死磕到底》— 歌手');
});
