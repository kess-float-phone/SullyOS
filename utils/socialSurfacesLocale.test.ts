// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import SocialApp from '../apps/SocialApp';
import FriendFeedPostDetail from '../apps/FriendFeedPostDetail';
import { SocialProfile } from '../apps/FriendFeedSocialUI';
import type { FriendCircle, FriendPost } from './friendFeed';
import type { UserProfile } from '../types';

const mock = vi.hoisted(() => ({
  os: { closeApp: vi.fn(), characters: [], updateCharacter: vi.fn(), apiConfig: {}, addToast: vi.fn(), userProfile: { name: '账号原名' }, groups: [], characterGroups: [] },
  readPosts: vi.fn().mockResolvedValue([]), readAsset: vi.fn().mockResolvedValue(''),
}));
vi.mock('../context/OSContext', () => ({ useOS: () => mock.os }));
vi.mock('./appShortcutLaunch', () => ({ useAppShortcut: () => {} }));
vi.mock('./db', async importOriginal => {
  const actual = await importOriginal<typeof import('./db')>();
  return { ...actual, DB: { ...actual.DB, getSocialPosts: mock.readPosts, getAsset: mock.readAsset } };
});
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('opens the Spark profile with Taiwan labels and preserves the user name', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(React.createElement(SocialApp)));
    expect(host.textContent).toContain('探索');
    const mine = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.trim() === '我的')!;
    await act(async () => mine.click());
    expect(host.textContent).toContain('账号原名');
    expect(host.textContent).toContain('獲得的讚與收藏');
    expect(mock.readPosts).toHaveBeenCalled();
    const manage = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.trim() === '管理')!;
    await act(async () => manage.click());
    expect(host.textContent).toContain('清空所有貼文');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('labels the FriendFeed profile and reply action without changing names, text, or the reply target', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onReply = vi.fn(), noop = () => {};
  const user = {name:'账号原名'} as UserProfile;
  const post = { id: 'p', authorId: 'user', text: '贴文原样', createdAt: 1, comments: [
    { id: 'reply-stable', authorId: 'npc:test', authorName: '评论原名', text: '外部评论原样', createdAt: 1 },
  ] } as FriendPost;
  try {
    await act(async () => root.render(React.createElement(React.Fragment, null,
      React.createElement(SocialProfile, { theme: 'twitter', name: user.name, posts: [post], circle: { name: '圈子原名' } as FriendCircle, canManage: false }),
      React.createElement(FriendFeedPostDetail, { post, characters: [], user, onComment: noop, onProfile: noop,
        onRefresh: noop, onReply, busy: false, status: '', replying: false, expanded: new Set<string>(), onExpand: noop }),
    )));
    expect(host.querySelector('.ff-profile-stats')?.textContent).toContain('1 動態');
    for (const value of ['圈子原名', '贴文原样', '外部评论原样']) expect(host.textContent).toContain(value);
    const button = host.querySelector<HTMLButtonElement>('[aria-label="回覆评论原名的評論"]')!;
    await act(async () => button.click());
    expect(onReply).toHaveBeenCalledWith({ kind: 'local', id: 'reply-stable' });
  } finally { await act(async () => root.unmount()); }
});

it('探索的管理篩選及主帳號備註只改顯示，不改分組與既有自訂備註', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const oldHandles = localStorage.getItem('spark_char_handles');
  const oldCharacters = mock.os.characters, oldGroups = mock.os.characterGroups;
  const stored = {
    orphan: [{ id: 'default', handle: '原主帳名', note: '主账号' }, { id: 'alt', handle: '分身', note: '自订备注' }],
    grouped: [{ id: 'default', handle: '分組帳號', note: '自订主号备注' }],
  };
  localStorage.setItem('spark_char_handles', JSON.stringify(stored));
  Object.assign(mock.os, {
    characters: [{ id: 'orphan', name: '未分組角色', avatar: '' }, { id: 'grouped', name: '群組角色', groupId: 'team', avatar: '' }],
    characterGroups: [{ id: 'team', name: '組名' }],
  });
  const click = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label || b.textContent?.trim() === label + '1');
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  const values = () => [...host.querySelectorAll('input')].map(input => input.value);
  try {
    await act(async () => root.render(React.createElement(SocialApp)));
    await click('我的');
    await click('管理');
    expect(values()).toEqual(expect.arrayContaining(['主帳號', '自订备注', '自订主号备注']));
    await click('未分組');
    expect(values()).toEqual(expect.arrayContaining(['原主帳名', '主帳號', '自订备注']));
    expect(values()).not.toContain('分組帳號');
    expect(JSON.parse(localStorage.getItem('spark_char_handles')!)).toEqual(stored);
  } finally {
    await act(async () => root.unmount()); host.remove();
    Object.assign(mock.os, { characters: oldCharacters, characterGroups: oldGroups });
    if (oldHandles === null) localStorage.removeItem('spark_char_handles');
    else localStorage.setItem('spark_char_handles', oldHandles);
  }
});
