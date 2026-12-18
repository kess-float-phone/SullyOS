// @vitest-environment jsdom
import React, { act } from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import FriendFeedThreadsPanel from '../apps/FriendFeedThreadsPanel';
import {fetchThreadsReplies, getLocalThreadsPosts, openLocalThreadsPosts, pullThreadsNow, refreshThreadsImage} from './threadsSync';
import type {ThreadsPost} from '../types';

vi.mock('./threadsSync', () => ({ fetchThreadsReplies: vi.fn(), getLocalThreadsPosts: vi.fn(), openLocalThreadsPosts: vi.fn(), pullThreadsNow: vi.fn(), refreshThreadsImage: vi.fn() }));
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
    vi.mocked(getLocalThreadsPosts).mockResolvedValue([first, second]);
    // Opening the tab reads this device only (after the scope check), so it returns the same local rows.
    vi.mocked(openLocalThreadsPosts).mockImplementation(url => getLocalThreadsPosts(url));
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
        expect(openLocalThreadsPosts).toHaveBeenCalledWith('https://worker.example', 'fixture');
        expect(onReply).not.toHaveBeenCalled();
        const buttons = [...host.querySelectorAll<HTMLButtonElement>('article button')].filter(b => b.textContent === '讓他回這篇');
        await act(async () => buttons[1].click());
        expect(onReply).toHaveBeenCalledTimes(1);
        expect(onReply).toHaveBeenCalledWith(second);
        expect(getLocalThreadsPosts).toHaveBeenCalledWith('https://worker.example');
        expect(buttons[1].disabled).toBe(true);
        expect(host.textContent).toContain('角色 B · 本機回覆');
        expect(host.textContent).toContain('一則回覆');
    });
    it('labels empty posts by media type and only prompts for the original when a link exists', async () => {
        const videoLink: ThreadsPost = {...first, id: 'videoLink', text: '', mediaType: 'VIDEO', mediaUrl: 'https://cdn.example/clip.mp4'};
        const videoNoLink: ThreadsPost = {...first, id: 'video', text: '', mediaType: 'VIDEO',
            mediaUrl: 'https://cdn.example/clip.mp4', permalink: ''};
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([videoLink, videoNoLink]);
        await render(true);
        const texts = [...host.querySelectorAll('article p')].map(p => p.textContent);
        expect(texts).toEqual(['這篇只有影片，點原文查看。', '這篇只有影片。']);
    });
    it('T-42: names reposts, audio and GIF/poll/link posts instead of calling them empty, and links the original', async () => {
        const repost: ThreadsPost = {...first, id: 'repost', text: '', mediaType: 'REPOST_FACADE'};
        const audio: ThreadsPost = {...first, id: 'audio', text: '', mediaType: 'AUDIO'};
        const gif: ThreadsPost = {...first, id: 'gif', text: '', mediaType: 'TEXT_POST'};
        const videoWithoutUrl: ThreadsPost = {...first, id: 'v', text: '', mediaType: 'VIDEO', mediaUrl: null, permalink: ''};
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([repost, audio, gif, videoWithoutUrl]);
        await render(true);
        const texts = [...host.querySelectorAll('article p')].map(p => p.textContent);
        expect(texts).toEqual(['這篇是轉發的貼文，點原文查看。', '這篇只有語音，點原文查看。',
            '這篇沒有文字，可能只有 GIF、投票或連結，點原文查看。', '這篇只有影片。']);
        expect(host.textContent).not.toContain('這篇沒有文字。');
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
        vi.mocked(openLocalThreadsPosts).mockRejectedValueOnce(new Error('offline'));
        onLoadReplies.mockResolvedValue({first: {characterName: '角色 C', text: '前次保留的回覆'}});
        await render(true);
        expect(host.textContent).toContain('前次保留的回覆');
        expect(host.querySelector<HTMLButtonElement>('article button')?.disabled).toBe(true);
        expect(onReply).not.toHaveBeenCalled();
    });
});


describe('Threads pictures', () => {
    const mediaUrl = 'https://scontent.cdninstagram.com/fixture.jpg?sig=test-only';
    const imagePost: ThreadsPost = {...first, text: '', mediaType: 'IMAGE', mediaUrl, postedAt: Date.parse('2026-11-05T07:00:00Z')};

    it('shows and enlarges a captionless image through the shared feed viewer without replying', async () => {
        const modal = HTMLDialogElement.prototype;
        const previous = Object.getOwnPropertyDescriptors(modal);
        Object.defineProperties(modal, {
            showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } },
            close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open'); } },
        });
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([imagePost]);
        try {
            await render(true);
            expect(host.querySelector('article img')?.getAttribute('src')).toBe(mediaUrl);
            expect(host.querySelector('article img')?.getAttribute('referrerpolicy')).toBe('no-referrer');
            expect(host.textContent).not.toContain('這篇沒有文字。');
            await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="檢視配圖"]')!.click());
            const dialog = host.querySelector('dialog[open]')!;
            expect(dialog.querySelector('img')?.getAttribute('src')).toBe(mediaUrl);
            await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="放大配圖"]')!.click());
            expect(dialog.querySelector('.ff-photo-stage.is-zoomed')).not.toBeNull();
            await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="關閉配圖預覽"]')!.click());
            expect(host.querySelector('dialog')).toBeNull();
            expect(onReply).not.toHaveBeenCalled();
        } finally {
            for (const name of ['showModal', 'close'] as const) {
                if (previous[name]) Object.defineProperty(modal, name, previous[name]);
                else Reflect.deleteProperty(modal, name);
            }
        }
    });

    it('recovers an already-synced old photo only on an explicit tap', async () => {
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([{...imagePost, mediaUrl: null}]);
        vi.mocked(refreshThreadsImage).mockResolvedValue([imagePost]);
        await render(true);
        expect(refreshThreadsImage).not.toHaveBeenCalled();
        const reload = [...host.querySelectorAll<HTMLButtonElement>('article button')].find(button => button.textContent === '重新載入圖片')!;
        await act(async () => reload.click());
        expect(refreshThreadsImage).toHaveBeenCalledTimes(1);
        expect(refreshThreadsImage).toHaveBeenCalledWith('https://worker.example', 'fixture', imagePost.id);
        expect(host.querySelector('article img')?.getAttribute('src')).toBe(mediaUrl);
        expect(onReply).not.toHaveBeenCalled();
    });

    it('does not request invalid URLs or retry missing CDN images through the Weibo proxy', async () => {
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([
            imagePost,
            {...imagePost, id: 'spoof', mediaUrl:'https://cdninstagram.com.bad.test/file.jpg'},
            {...imagePost, id: 'rejected', mediaUrl:'javascript:bad()'},
            {...imagePost, id: 'missing', mediaUrl: null},
        ]);
        await render(true);
        expect(host.querySelectorAll('article img')).toHaveLength(1);
        const img = host.querySelector('article img')!;
        await act(async () => { img.dispatchEvent(new Event('error')); });
        expect(host.querySelectorAll('article img')).toHaveLength(0);
        expect(host.textContent?.match(/圖片暫時無法載入/g)).toHaveLength(4);
    });
});

describe('Threads multi-image posts and comments (2026-12-17)', () => {
    const cdn = (name: string) => `https://scontent.cdninstagram.com/${name}.jpg?sig=test-only`;

    it('shows every carousel picture and never a no-text placeholder on picture-only posts', async () => {
        const carousel: ThreadsPost = {...first, id: '11', text: '', mediaType: 'CAROUSEL_ALBUM', mediaUrl: null,
            mediaUrls: [cdn('a'), cdn('b'), 'javascript:bad()', cdn('c')]};
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([carousel]);
        await render(true);
        expect([...host.querySelectorAll('article img')].map(img => img.getAttribute('src'))).toEqual([cdn('a'), cdn('b'), cdn('c')]);
        expect(host.textContent).not.toContain('這篇沒有文字');
    });

    it('loads comments only on tap, shows them and collapses without asking again', async () => {
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([{...first, id: '12'}]);
        vi.mocked(fetchThreadsReplies).mockResolvedValue({more: true, replies: [
            {id: 'r1', username: 'friend', text: '好看', postedAt: 2000, mediaUrls: [cdn('reply')]},
        ]});
        await render(true);
        expect(fetchThreadsReplies).not.toHaveBeenCalled();
        const toggle = () => [...host.querySelectorAll<HTMLButtonElement>('article button')].find(b => /留言/.test(b.textContent ?? ''))!;
        await act(async () => toggle().click());
        expect(fetchThreadsReplies).toHaveBeenCalledWith('https://worker.example', 'fixture', '12');
        const list = host.querySelector('[aria-label="留言"]')!;
        expect(list.textContent).toContain('@friend');
        expect(list.textContent).toContain('好看');
        expect(list.querySelector('img')?.getAttribute('src')).toBe(cdn('reply'));
        expect(list.textContent).toContain('只顯示前 50 則');
        await act(async () => toggle().click());
        expect(host.querySelector('[aria-label="留言"]')).toBeNull();
        await act(async () => toggle().click());
        expect(fetchThreadsReplies).toHaveBeenCalledTimes(1);
        expect(onReply).not.toHaveBeenCalled();
    });

    it('shows a retryable message when comments cannot be read', async () => {
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([{...first, id: '13'}]);
        vi.mocked(fetchThreadsReplies).mockRejectedValueOnce(new Error('fixture secret'));
        await render(true);
        const toggle = () => [...host.querySelectorAll<HTMLButtonElement>('article button')].find(b => /留言/.test(b.textContent ?? ''))!;
        await act(async () => toggle().click());
        expect(host.textContent).toContain('沒有讀到留言');
        expect(host.textContent).not.toContain('fixture secret');
        vi.mocked(fetchThreadsReplies).mockResolvedValueOnce({more: false, replies: []});
        await act(async () => toggle().click());
        expect(host.textContent).toContain('還沒有留言。');
    });

    const workerError = (code: string, message: string) => Object.assign(new Error(message), {code});

    it('T-29: shows the Worker reason when comments fail, such as an old Worker', async () => {
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([{...first, id: '14'}]);
        vi.mocked(fetchThreadsReplies).mockRejectedValueOnce(workerError('unknown_threads_route', 'Worker 還是舊版，沒有這個功能。'));
        await render(true);
        const toggle = [...host.querySelectorAll<HTMLButtonElement>('article button')].find(b => /留言/.test(b.textContent ?? ''))!;
        await act(async () => toggle.click());
        expect(host.querySelector('[role="alert"]')?.textContent).toBe('沒有讀到留言：Worker 還是舊版，沒有這個功能。');
    });

    it('T-29: a carousel synced without picture links offers a reload and explains a failed one', async () => {
        const carousel: ThreadsPost = {...first, id: '15', text: '', mediaType: 'CAROUSEL_ALBUM', mediaUrl: null};
        vi.mocked(getLocalThreadsPosts).mockResolvedValue([carousel]);
        vi.mocked(refreshThreadsImage).mockRejectedValueOnce(workerError('no_image', '目前沒有可重新載入的圖片。'));
        await render(true);
        expect(host.textContent).toContain('圖片暫時無法載入');
        const reload = [...host.querySelectorAll<HTMLButtonElement>('article button')].find(b => b.textContent === '重新載入圖片')!;
        await act(async () => reload.click());
        expect(refreshThreadsImage).toHaveBeenCalledWith('https://worker.example', 'fixture', '15');
        expect(host.textContent).toContain('圖片沒有重新載入：目前沒有可重新載入的圖片。');
        expect(host.textContent).toContain('這篇是多圖貼文');
        vi.mocked(refreshThreadsImage).mockResolvedValueOnce([{...carousel, mediaUrls: [cdn('a'), cdn('b')]}]);
        await act(async () => [...host.querySelectorAll<HTMLButtonElement>('article button')].find(b => b.textContent === '重新載入圖片')!.click());
        expect([...host.querySelectorAll('article img')].map(img => img.getAttribute('src'))).toEqual([cdn('a'), cdn('b')]);
    });
});
