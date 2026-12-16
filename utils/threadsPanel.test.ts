// @vitest-environment jsdom
import React, { act } from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import FriendFeedThreadsPanel from '../apps/FriendFeedThreadsPanel';
import {getLocalThreadsPosts, pullThreadsNow, syncThreadsFromWorker} from './threadsSync';
import type {ThreadsPost} from '../types';

vi.mock('./threadsSync', () => ({ getLocalThreadsPosts: vi.fn(), pullThreadsNow: vi.fn(), syncThreadsFromWorker: vi.fn() }));
const first: ThreadsPost = {id: 'first', account: 'her', username: 'one', text: '第一篇', mediaType: 'TEXT', mediaUrl: null,
    permalink: 'https://threads.com/@one/post/first', postedAt: 1000};
const second: ThreadsPost = {...first, id: 'second', username: 'two', text: '', mediaType: 'VIDEO', permalink: 'javascript:bad()'};
let host: HTMLDivElement;
let root: Root;
const onReply = vi.fn();
const onLoadReplies = vi.fn();

beforeEach(() => {
    vi.clearAllMocks();
    onReply.mockResolvedValue({characterName: '角色 B', text: '一則回覆'});
    onLoadReplies.mockResolvedValue({});
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(syncThreadsFromWorker).mockResolvedValue({fetched: 0, saved: 0, serverTime: 11});
    vi.mocked(getLocalThreadsPosts).mockResolvedValue([first, second]);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});
async function render(canReply: boolean) {
    await act(async () => {
        root.render(React.createElement(FriendFeedThreadsPanel, {workerUrl: 'https://worker.example', workerToken: 'fixture',
            canReply, onReply, onLoadReplies}));
    });
}

describe('Threads local replies without publishing', () => {
    it('validates the D1 scope without pulling or replying, and hides unsafe links', async () => {
        await render(true);
        expect(host.querySelectorAll('article')).toHaveLength(2);
        expect([...host.querySelectorAll('a')].map(a => a.href)).toEqual([first.permalink]);
        expect(host.querySelector('textarea')).toBeNull();
        expect(pullThreadsNow).not.toHaveBeenCalled();
        expect(syncThreadsFromWorker).toHaveBeenCalledWith('https://worker.example', 'fixture');
        expect(vi.mocked(syncThreadsFromWorker).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(getLocalThreadsPosts).mock.invocationCallOrder[0]);
        expect(onReply).not.toHaveBeenCalled();
        const buttons = host.querySelectorAll<HTMLButtonElement>('article button');
        await act(async () => buttons[1].click());
        expect(onReply).toHaveBeenCalledTimes(1);
        expect(onReply).toHaveBeenCalledWith(second);
        expect(getLocalThreadsPosts).toHaveBeenCalledWith('https://worker.example');
        expect(buttons[1].disabled).toBe(true);
        expect(host.textContent).toContain('角色 B · 本機回覆');
        expect(host.textContent).toContain('一則回覆');
    });
    it('disables replies without a recipient and refreshes only on tap', async () => {
        vi.mocked(pullThreadsNow).mockResolvedValue({pulled:1, inserted:1, fetched:1, saved:1, serverTime:3000});
        await render(false);
        expect(host.querySelector<HTMLButtonElement>('article button')?.disabled).toBe(true);
        await act(async () => host.querySelector<HTMLButtonElement>('header button')?.click());
        expect(pullThreadsNow).toHaveBeenCalledTimes(1);
        expect(pullThreadsNow).toHaveBeenCalledWith('https://worker.example', 'fixture');
        expect(onReply).not.toHaveBeenCalled();
    });
    it('blocks rapid double clicks, shows failures and retries only on another click', async () => {
        let reject!: () => void;
        onReply.mockReturnValueOnce(new Promise((_, fail) => { reject = () => fail(new Error('fixture secret')); }));
        await render(true);
        const button = host.querySelector<HTMLButtonElement>('article button')!;
        await act(async () => { button.click(); button.click(); });
        expect(onReply).toHaveBeenCalledTimes(1);
        expect(button.disabled).toBe(true);
        await act(async () => reject());
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('沒有完成回覆');
        expect(host.textContent).not.toContain('fixture secret');
        expect(button.disabled).toBe(false);
        await act(async () => button.click());
        expect(onReply).toHaveBeenCalledTimes(2);
        expect(button.disabled).toBe(true);
    });
    it('keeps validated local rows and replies when D1 is offline without calling the model', async () => {
        vi.mocked(syncThreadsFromWorker).mockRejectedValueOnce(new Error('offline'));
        onLoadReplies.mockResolvedValue({first: {characterName: '角色 C', text: '前次保留的回覆'}});
        await render(true);
        expect(host.textContent).toContain('前次保留的回覆');
        expect(host.querySelector<HTMLButtonElement>('article button')?.disabled).toBe(true);
        expect(onReply).not.toHaveBeenCalled();
    });
});
