import {afterEach, describe, expect, it, vi} from 'vitest';
import {DB} from './db';
import type {ThreadsPost} from '../types';
import {disconnectThreads, fetchThreadsAuthorizeUrl, fetchThreadsReplies, OUTDATED_WORKER_MESSAGE, getLocalThreadsPosts, normalizeWorkerUrl, openLocalThreadsPosts, refreshThreadsImage, saveThreadsSettings, syncThreadsFromWorker} from './threadsSync';

afterEach(async () => {
    vi.unstubAllGlobals();
    await DB.clearThreadsPosts();
});
const own: ThreadsPost = {id:'own', account:'her', username:'reader', text:'本人文章', mediaType:'TEXT', mediaUrl:null, permalink:'', postedAt:3000};
const older: ThreadsPost = {...own, id:'older', account:'public', username:'writer', text:'公開文章', postedAt:1000};
const stale: ThreadsPost = {...older, id:'unverified', account:'him', username:'old.test'};
const res = (body: object, status=200) => new Response(JSON.stringify(body),{status});

describe('Threads browser read scope', () => {
    it('normalizes Worker base URL', () => expect(normalizeWorkerUrl('https://worker.test/// ')).toBe('https://worker.test'));

    it('imports older posts of a selected public profile, hides old publisher rows, and scopes by Worker', async () => {
        await DB.saveThreadsPosts([own, stale]);
        const fetchMock = vi.fn(async () => res({posts:[own,older,stale], herUsername:'reader', publicUsername:'writer', serverTime:5000}));
        vi.stubGlobal('fetch',fetchMock);
        expect(await getLocalThreadsPosts('https://one.test')).toEqual([]);
        expect(await syncThreadsFromWorker('https://one.test/', 'front-password')).toMatchObject({fetched:2,saved:2});
        expect(fetchMock).toHaveBeenCalledWith('https://one.test/threads-sync?since=0&limit=200', expect.objectContaining({headers:{Authorization:'Bearer front-password'}}));
        expect(await getLocalThreadsPosts('https://one.test')).toEqual([own,older]);
        expect(await getLocalThreadsPosts('https://different.test')).toEqual([]);
        expect(await DB.getThreadsPosts()).toHaveLength(3);
        fetchMock.mockImplementation(async () => res({posts:[own],herUsername:'reader',publicUsername:null}));
        await syncThreadsFromWorker('https://one.test','front-password');
        expect(await getLocalThreadsPosts('https://one.test')).toEqual([own]);
        expect(await DB.getThreadsPosts()).toHaveLength(3);
    });

    it('replaces an old IndexedDB image URL without a duplicate row', async () => {
        const old = {...own, text: '', mediaType: 'IMAGE', mediaUrl: null};
        const fresh = {...old, mediaUrl: 'https://scontent.cdninstagram.com/fixture.jpg'};
        await DB.saveThreadsPosts([old]);
        vi.stubGlobal('fetch', vi.fn(async () => res({posts:[fresh],herUsername:'reader',publicUsername:null})));
        await syncThreadsFromWorker('https://images.test','fixture');
        expect(await DB.getThreadsPosts()).toEqual([fresh]);
        expect(await getLocalThreadsPosts('https://images.test')).toEqual([fresh]);
    });

    it('updates a previously cached old owned image on an explicit tap', async () => {
        const old = {...own, id:'179000000000005', text:'', mediaType:'IMAGE', mediaUrl:null, postedAt:1000};
        const image = { ...old, mediaUrl:'https://scontent.cdninstagram.com/backfill.jpg' };
        await DB.saveThreadsPosts([old]);
        const fetchMock = vi.fn(async (url: string) => url.endsWith('/threads-refresh-image')
            ? res({ok:true,image}) : res({posts:[own,old],herUsername:'reader',publicUsername:null}));
        vi.stubGlobal('fetch',fetchMock);
        await syncThreadsFromWorker('https://manual-image.test', 'fixture');
        await expect(refreshThreadsImage('https://manual-image.test','fixture',old.id)).resolves.toEqual([own,{...image, mediaUrls:[image.mediaUrl]}]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock).toHaveBeenLastCalledWith('https://manual-image.test/threads-refresh-image', expect.objectContaining({method:'POST'}));
    });

    it('does not restore an image response that races with disconnect', async () => {
        const old = {...own, id:'179000000000005', mediaType:'IMAGE', mediaUrl:null};
        const image = {...old, mediaUrl:'https://scontent.cdninstagram.com/stale.jpg'};
        let resolve!: (response: Response) => void;
        let requestStarted!: () => void;
        const started = new Promise<void>(done => { requestStarted = done; });
        vi.stubGlobal('fetch', vi.fn((url: string) => {
            if (url.endsWith('/threads-refresh-image')) return new Promise<Response>(done => { resolve = done; requestStarted(); });
            if (url.endsWith('/threads-disconnect')) return Promise.resolve(res({ok:true}));
            return Promise.resolve(res({posts:[old],herUsername:'reader',publicUsername:null}));
        }));
        await syncThreadsFromWorker('https://race-image.test','fixture');
        const refreshed = refreshThreadsImage('https://race-image.test','fixture',old.id);
        await started;
        await disconnectThreads('https://race-image.test','fixture','her');
        resolve(res({ok:true,image}));
        await expect(refreshed).rejects.toThrow('讀取帳號已變更');
        expect(await DB.getThreadsPosts()).toEqual([old]);
    });

    it('once disconnected cannot restore prior posts with a racing read', async () => {
        let resolve!: (response: Response) => void;
        vi.stubGlobal('fetch',vi.fn((url: string) => url.endsWith('/threads-disconnect')
            ? Promise.resolve(res({ok:true}))
            : new Promise<Response>(r => { resolve = r; })));
        const read = syncThreadsFromWorker('https://race.test','fixture');
        await disconnectThreads('https://race.test','fixture','her');
        resolve(res({posts:[own,older],herUsername:'reader',publicUsername:'writer'}));
        await expect(read).resolves.toMatchObject({fetched:0});
        expect(await getLocalThreadsPosts('https://race.test')).toEqual([]);
    });

    it('handles an old Worker by verifying its owner and omitting any publisher rows', async () => {
        vi.stubGlobal('fetch',vi.fn(async (url: string) => url.endsWith('/threads-status')
            ? res({herUsername:'reader',tokens:{her:{configured:true,status:'valid'}}})
            : res({posts:[own,stale]})));
        await syncThreadsFromWorker('https://old.test','fixture');
        expect(await getLocalThreadsPosts('https://old.test')).toEqual([own]);
    });

    it('hides previously validated cache if the Worker rejects the connection', async () => {
        const fetchMock = vi.fn(async () => res({posts:[own],herUsername:'reader',publicUsername:null}));
        vi.stubGlobal('fetch',fetchMock);
        await syncThreadsFromWorker('https://expired.test','fixture');
        expect(await getLocalThreadsPosts('https://expired.test')).toEqual([own]);
        fetchMock.mockImplementation(async () => res({ok:false,error:{message:'連線已失效'}},401));
        await expect(syncThreadsFromWorker('https://expired.test','fixture')).rejects.toThrow('連線已失效');
        expect(await getLocalThreadsPosts('https://expired.test')).toEqual([]);
        expect(await DB.getThreadsPosts()).toEqual([own]);
    });

    it('does not change the data on a Worker error', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => res({ok:false,error:{message:'需要連線口令'}},401)));
        await expect(syncThreadsFromWorker('https://worker.test','wrong-token')).rejects.toThrow('需要連線口令');
        expect(await DB.getThreadsPosts()).toHaveLength(0);
    });

    it('limits OAuth navigation to the official Threads HTTPS authorize endpoint', async () => {
        const fetchMock = vi.fn(async () => res({authorizeUrl:'https://www.threads.com/oauth/authorize?state=fixture'}));
        vi.stubGlobal('fetch',fetchMock);
        await expect(fetchThreadsAuthorizeUrl('https://test','fixture','her',true)).resolves.toMatchObject({authorizeUrl:'https://www.threads.com/oauth/authorize?state=fixture'});
        expect(fetchMock.mock.calls.flat()).toContain('https://test/threads-oauth-url?account=her&public=1');
        fetchMock.mockImplementation(async () => res({authorizeUrl:'https://threads.com.example/oauth/authorize'}));
        await expect(fetchThreadsAuthorizeUrl('https://test','fixture','her')).rejects.toThrow('授權連結無效');
    });

    it('sends only intended settings and removes the previous public scope immediately', async () => {
        const fetchMock = vi.fn(async (url: string) => url.endsWith('/threads-settings')
            ? res({autoSyncEnabled:true, publicProfile:{username:'new.writer',status:'pending'}})
            : res({posts:[own,older],herUsername:'reader',publicUsername:'writer'}));
        vi.stubGlobal('fetch',fetchMock);
        await syncThreadsFromWorker('https://settings.test','fixture');
        await saveThreadsSettings('https://settings.test','fixture',{publicUsername:'new.writer'});
        expect(fetchMock).toHaveBeenLastCalledWith('https://settings.test/threads-settings',expect.objectContaining({method:'POST',body:'{"publicUsername":"new.writer"}'}));
        expect(await getLocalThreadsPosts('https://settings.test')).toEqual([own]);
    });
});

describe('Threads manual sync and comments (2026-12-17)', () => {
    it('opening the tab checks the account scope once and downloads no posts', async () => {
        await DB.saveThreadsPosts([own, older]);
        const fetchMock = vi.fn(async () => res({posts:[{...own, text:'不該寫進本機'}], herUsername:'reader', publicUsername:null}));
        vi.stubGlobal('fetch', fetchMock);
        expect(await openLocalThreadsPosts('https://open.test', 'fixture')).toEqual([own]);
        expect(await openLocalThreadsPosts('https://open.test', 'fixture')).toEqual([own]);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith('https://open.test/threads-sync?since=0&limit=1', expect.anything());
        expect((await DB.getThreadsPosts()).find(post => post.id === 'own')?.text).toBe('本人文章');
    });

    it('removes local rows that the Worker no longer lists, only inside the returned window', async () => {
        const gone = {...own, id:'gone', postedAt:2000};
        const outside = {...own, id:'outside', postedAt:1};
        const many = Array.from({length: 200}, (_, i) => ({...own, id:`n${i}`, postedAt: 1000 + i}));
        await DB.saveThreadsPosts([gone, outside]);
        vi.stubGlobal('fetch', vi.fn(async () => res({posts: many, herUsername:'reader', publicUsername:null})));
        await syncThreadsFromWorker('https://window.test', 'fixture');
        const ids = new Set((await DB.getThreadsPosts()).map(post => post.id));
        expect(ids.has('gone')).toBe(false);
        expect(ids.has('outside')).toBe(true);
        vi.stubGlobal('fetch', vi.fn(async () => res({posts: [own], herUsername:'reader', publicUsername:null})));
        await syncThreadsFromWorker('https://window.test', 'fixture');
        expect(await getLocalThreadsPosts('https://window.test')).toEqual([own]);
    });

    it('reads comments live with a validated post id and keeps only Threads CDN pictures', async () => {
        const fetchMock = vi.fn(async () => res({ok:true, more:false, replies:[
            {id:'r1', username:'@Friend', text:'留言', postedAt:5000, mediaUrls:['https://scontent.cdninstagram.com/r.jpg', 'javascript:bad()']},
            {text:'沒有 id 的資料'},
        ]}));
        vi.stubGlobal('fetch', fetchMock);
        await expect(fetchThreadsReplies('https://c.test', 'fixture', '../x')).rejects.toThrow('貼文識別碼無效');
        expect(fetchMock).not.toHaveBeenCalled();
        const result = await fetchThreadsReplies('https://c.test', 'fixture', '1790');
        expect(fetchMock).toHaveBeenCalledWith('https://c.test/threads-replies?postId=1790', expect.anything());
        expect(result.replies).toHaveLength(1);
        expect(result.replies[0]).toMatchObject({id:'r1', text:'留言', postedAt:5000, mediaUrls:['https://scontent.cdninstagram.com/r.jpg']});
        expect(await DB.getThreadsPosts()).toEqual([]);
    });

    it('T-29: names an old Worker that has no comment route, and keeps Meta reasons with their code', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => res({ok:false, error:{code:'unknown_threads_route', message:'未知的 Threads 路由：GET /threads-replies'}}, 404)));
        await expect(fetchThreadsReplies('https://old.test', 'fixture', '1790')).rejects.toMatchObject({message: OUTDATED_WORKER_MESSAGE, code: 'unknown_threads_route', status: 404});
        vi.stubGlobal('fetch', vi.fn(async () => res({ok:false, error:{code:'replies_failed', message:'無法讀取留言（HTTP 400）'}}, 502)));
        await expect(fetchThreadsReplies('https://new.test', 'fixture', '1790')).rejects.toMatchObject({message: '無法讀取留言（HTTP 400）', code: 'replies_failed'});
    });
});
