// @vitest-environment jsdom
import React, { act } from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import FriendFeedThreadsPanel from '../apps/FriendFeedThreadsPanel';
import {getLocalThreadsPosts, pullThreadsNow} from './threadsSync';
import type {ThreadsPost} from '../types';

vi.mock('./threadsSync', () => ({ getLocalThreadsPosts: vi.fn(), pullThreadsNow: vi.fn() }));
const first: ThreadsPost = {id: 'first', account: 'her', username: 'one', text: '第一篇', mediaType: 'TEXT', mediaUrl: null,
    permalink: 'https://threads.com/@one/post/first', postedAt: 1000};
const second: ThreadsPost = {...first, id: 'second', username: 'two', text: '第二篇', permalink: 'javascript:bad()'};
let host: HTMLDivElement;
let root: Root;
const onDiscuss = vi.fn();

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(getLocalThreadsPosts).mockResolvedValue([first, second]);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});
async function render(characterName: string | undefined) {
    await act(async () => {
        root.render(React.createElement(FriendFeedThreadsPanel, {workerUrl: 'https://worker.example', workerToken: 'fixture',
            characterName, onDiscuss}));
    });
}

describe('Threads independent read-only panel', () => {
    it('loads local posts without refreshing, sharing, or rendering unsafe links', async () => {
        await render('角色 A');
        expect(host.querySelectorAll('article')).toHaveLength(2);
        expect([...host.querySelectorAll('a')].map(a => a.href)).toEqual([first.permalink]);
        expect(host.querySelector('textarea')).toBeNull();
        expect(pullThreadsNow).not.toHaveBeenCalled();
        expect(onDiscuss).not.toHaveBeenCalled();
        const buttons = host.querySelectorAll<HTMLButtonElement>('article button');
        act(() => buttons[1].click());
        expect(onDiscuss).toHaveBeenCalledTimes(1);
        expect(onDiscuss).toHaveBeenCalledWith(second);
    });
    it('disables private handoff without a recipient and refreshes only on tap', async () => {
        vi.mocked(pullThreadsNow).mockResolvedValue({pulled:1, inserted:1, fetched:1, saved:1, serverTime:3000});
        await render(undefined);
        expect(host.querySelector<HTMLButtonElement>('article button')?.disabled).toBe(true);
        await act(async () => host.querySelector<HTMLButtonElement>('header button')?.click());
        expect(pullThreadsNow).toHaveBeenCalledTimes(1);
        expect(pullThreadsNow).toHaveBeenCalledWith('https://worker.example', 'fixture');
        expect(onDiscuss).not.toHaveBeenCalled();
    });
});
