import { afterEach, describe, expect, it, vi } from 'vitest';
import { DB } from './db';
import { syncThreadsFromWorker, getLocalThreadsPosts, normalizeWorkerUrl } from './threadsSync';

afterEach(async () => {
    vi.unstubAllGlobals();
    await DB.clearThreadsPosts();
});

describe('normalizeWorkerUrl', () => {
    it('去空白與結尾斜線', () => {
        expect(normalizeWorkerUrl('https://worker.test/// ')).toBe('https://worker.test');
    });
});

describe('syncThreadsFromWorker', () => {
    it('把 Worker 的貼文寫進本機 threads_posts，第二次只拉新的（since 取本機最大 postedAt）', async () => {
        const seenUrls: string[] = [];
        let firstAuth = '';
        const fetchMock = vi.fn(async (url: string, init: any = {}) => {
            seenUrls.push(url);
            if (!firstAuth) firstAuth = init.headers?.Authorization ?? '';
            const since = Number(new URL(url).searchParams.get('since') ?? 0);
            const all = [
                { id: 't-post-1', account: 'her', username: 'her_name', text: '第一則', mediaType: 'TEXT', mediaUrl: null, permalink: 'https://www.threads.com/t/1', postedAt: 1000 },
                { id: 't-post-2', account: 'him', username: 'caleb613_xyz', text: '他發的', mediaType: 'TEXT', mediaUrl: null, permalink: 'https://www.threads.com/t/2', postedAt: 2000 },
            ];
            const posts = all.filter((p) => p.postedAt > since);
            return new Response(JSON.stringify({ ok: true, posts, serverTime: 3000 }));
        });
        vi.stubGlobal('fetch', fetchMock);

        const first = await syncThreadsFromWorker('https://worker.test/', 'worker-token');
        expect(first.fetched).toBe(2);
        expect(first.saved).toBe(2);
        expect(firstAuth).toBe('Bearer worker-token');
        expect(seenUrls[0]).toContain('/threads-sync?since=0');

        const local = await getLocalThreadsPosts();
        expect(local).toHaveLength(2);
        expect(local[0].id).toBe('t-post-2'); // postedAt 倒序
        expect(local[1].account).toBe('her');

        const second = await syncThreadsFromWorker('https://worker.test', 'worker-token');
        expect(second.fetched).toBe(0);
        expect(seenUrls[1]).toContain('since=2000');
        expect(await DB.getThreadsPosts()).toHaveLength(2); // 沒重複寫入
    });

    it('Worker 回錯誤時拋出訊息，不寫庫', async () => {
        vi.stubGlobal('fetch', vi.fn(async () =>
            new Response(JSON.stringify({ ok: false, error: { code: 'unauthorized', message: '需要 LINE_WORKER_TOKEN' } }), { status: 401 })));
        await expect(syncThreadsFromWorker('https://worker.test', 'wrong-token')).rejects.toThrow('需要 LINE_WORKER_TOKEN');
        expect(await DB.getThreadsPosts()).toHaveLength(0);
    });
});
