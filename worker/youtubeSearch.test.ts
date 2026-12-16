/**
 * 中心 Worker 的 /youtube/search 代理回归守卫（worker/index.js，可选路径）。
 *
 * 主路径是浏览器拿 App 设置里的 youtubeApiKey 直调 YouTube Data API，
 * 这里只钉住代理这一路：
 *   1. 没 q → 400；没 Key（Worker Secret 和请求头都没有）→ 401，不打上游。
 *   2. Key 只进发往 googleapis.com 的请求参数，不进缓存键、日志或返回体。
 *   3. 搜索参数固定 part=snippet、type=video、videoEmbeddable=true、
 *      videoSyndicated=true、maxResults 夹在 1..15。
 *   4. 返回归一化 { items: [{ videoId, title, channelTitle, coverUrl, durationSec }] }，
 *      时长从 videos 的 contentDetails（ISO 8601）换算。
 *   5. 相同查询 5 分钟内命中边缘缓存，不再打上游。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error 中心 worker 是纯 JS 单文件，仓库没开 allowJs
import worker from './index.js';

const createFakeEdgeCache = () => {
  const store = new Map<string, Response>();
  const match = vi.fn(async (req: Request | string) => {
    const key = typeof req === 'string' ? req : req.url;
    const hit = store.get(key);
    return hit ? hit.clone() : undefined;
  });
  const put = vi.fn(async (req: Request | string, res: Response) => {
    const key = typeof req === 'string' ? req : req.url;
    store.set(key, res.clone());
  });
  vi.stubGlobal('caches', { default: { match, put } });
  return { store, match, put };
};

const callYoutubeSearch = async (
  query: string,
  env: Record<string, string> = {},
  headers: Record<string, string> = {},
) => {
  const pending: Promise<unknown>[] = [];
  const res = await worker.fetch(
    new Request(`https://proxy.test/youtube/search${query}`, { headers }),
    env,
    { waitUntil: (p: Promise<unknown>) => { pending.push(p); } },
  );
  await Promise.all(pending);
  return res;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('/youtube/search 参数与 Key', () => {
  it('没 q 返回 400，不打上游', async () => {
    createFakeEdgeCache();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const res = await callYoutubeSearch('', { YOUTUBE_API_KEY: 'env-key' });
    expect(res.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('Worker Secret 和请求头都没 Key → 401，不打上游', async () => {
    createFakeEdgeCache();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const res = await callYoutubeSearch('?q=晴天');
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(String(body.hint || '')).toContain('YouTube API Key');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('只接受 GET', async () => {
    createFakeEdgeCache();
    const res = await worker.fetch(
      new Request('https://proxy.test/youtube/search?q=晴天', { method: 'POST' }),
      { YOUTUBE_API_KEY: 'env-key' },
      { waitUntil: () => {} },
    );
    expect(res.status).toBe(405);
  });
});

describe('/youtube/search 上游转发与归一化', () => {
  const searchPayload = {
    items: [
      {
        id: { videoId: 'a1' },
        snippet: {
          title: 'Song A', channelTitle: 'Ch A', description:'合成 MV 簡介',
          thumbnails: { high: { url: 'https://x/a-hq.jpg' } },
        },
      },
      { id: { videoId: 'b2' }, snippet: { title: 'Song B', channelTitle: 'Ch B', thumbnails: {} } },
    ],
  };
  const videosPayload = {
    items: [
      { id: 'a1', contentDetails: { duration: 'PT3M20S' } },
      { id: 'b2', contentDetails: { duration: 'PT1H2M3S' } },
    ],
  };

  it('优先用 Worker Secret；搜索参数固定；时长从 videos 补；返回归一化结果', async () => {
    createFakeEdgeCache();
    const fetcher = vi.fn(async (url: string) =>
      new Response(JSON.stringify(String(url).includes('/videos?') ? videosPayload : searchPayload), { status: 200 }));
    vi.stubGlobal('fetch', fetcher);

    const res = await callYoutubeSearch('?q=晴天&maxResults=15', { YOUTUBE_API_KEY: 'env-key' }, { 'X-YouTube-Key': 'header-key' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      items: [
        { videoId: 'a1', title: 'Song A', channelTitle: 'Ch A', coverUrl: 'https://x/a-hq.jpg', durationSec: 200, description:'合成 MV 簡介' },
        { videoId: 'b2', title: 'Song B', channelTitle: 'Ch B', coverUrl: '', durationSec: 3723 },
      ],
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    const searchUrl = String(fetcher.mock.calls[0][0]);
    expect(searchUrl).toMatch(/^https:\/\/www\.googleapis\.com\/youtube\/v3\/search\?/);
    expect(searchUrl).toContain('part=snippet');
    expect(searchUrl).toContain('type=video');
    expect(searchUrl).toContain('videoEmbeddable=true');
    expect(searchUrl).toContain('videoSyndicated=true');
    expect(searchUrl).toContain('maxResults=15');
    expect(searchUrl).toContain('key=env-key'); // Secret 优先于请求头
    expect(searchUrl).not.toContain('header-key');
    const videosUrl = String(fetcher.mock.calls[1][0]);
    expect(videosUrl).toContain('part=contentDetails');
    expect(videosUrl).toContain('id=a1%2Cb2');
  });

  it('maxResults 超过 15 会被夹到 15', async () => {
    createFakeEdgeCache();
    const fetcher = vi.fn(async (url: string) =>
      new Response(JSON.stringify(String(url).includes('/videos?') ? videosPayload : searchPayload), { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    await callYoutubeSearch('?q=x&maxResults=99', { YOUTUBE_API_KEY: 'k' });
    expect(String(fetcher.mock.calls[0][0])).toContain('maxResults=15');
  });

  it('没 Secret 时用请求头的 Key', async () => {
    createFakeEdgeCache();
    const fetcher = vi.fn(async (url: string) =>
      new Response(JSON.stringify(String(url).includes('/videos?') ? videosPayload : searchPayload), { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    const res = await callYoutubeSearch('?q=x', {}, { 'X-YouTube-Key': 'header-key' });
    expect(res.status).toBe(200);
    expect(String(fetcher.mock.calls[0][0])).toContain('key=header-key');
  });

  it('上游失败返回 502，不把 Key 写进返回体', async () => {
    createFakeEdgeCache();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 403 },
    )));
    const res = await callYoutubeSearch('?q=x', { YOUTUBE_API_KEY: 'env-key-123' });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).toContain('quota exceeded');
    expect(text).not.toContain('env-key-123');
  });
});

describe('/youtube/search 边缘缓存', () => {
  it('同一查询第二命中缓存，不再打上游；缓存键里没有 Key', async () => {
    const cache = createFakeEdgeCache();
    const searchPayload = { items: [{ id: { videoId: 'a1' }, snippet: { title: 'Song A', channelTitle: 'Ch A', thumbnails: {} } }] };
    const fetcher = vi.fn(async (url: string) =>
      new Response(JSON.stringify(String(url).includes('/videos?') ? { items: [] } : searchPayload), { status: 200 }));
    vi.stubGlobal('fetch', fetcher);

    const first = await callYoutubeSearch('?q=晴天', { YOUTUBE_API_KEY: 'env-key' });
    expect(first.status).toBe(200);
    expect(first.headers.get('X-Sully-Cache')).toBe('MISS');
    const second = await callYoutubeSearch('?q=晴天', { YOUTUBE_API_KEY: 'env-key' });
    expect(second.status).toBe(200);
    expect(second.headers.get('X-Sully-Cache')).toBe('HIT');
    expect(fetcher).toHaveBeenCalledTimes(2); // search + videos，只一轮
    for (const key of cache.store.keys()) expect(key).not.toContain('env-key');
  });
});


describe('/youtube/video-details', () => {
  const endpoint = 'https://proxy.test/youtube/video-details';
  const context = {waitUntil: () => {}};
  const videoId = 'abc12345678';
  it('looks up only the exact video and returns the description without returning the Worker key', async () => {
    const fetcher = vi.fn(async (url: string) => Response.json({items:[
      {id:'different01',snippet:{description:'不相符'}},
      {id:videoId,snippet:{title:'此刻',channelTitle:'官方頻道',description:'合成資料：用雨聲象徵回憶'}},
    ]}));
    vi.stubGlobal('fetch', fetcher);
    const res = await worker.fetch(new Request(endpoint+'?id='+videoId),{YOUTUBE_API_KEY:'fixture-key'},context);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({videoId,title:'此刻',channelTitle:'官方頻道',description:'合成資料：用雨聲象徵回憶'});
    const request = new URL(fetcher.mock.calls[0][0]);
    expect(request.hostname).toBe('www.googleapis.com');
    expect(request.pathname).toBe('/youtube/v3/videos');
    expect(request.searchParams.get('id')).toBe(videoId);
    expect(request.searchParams.get('part')).toBe('snippet');
    expect(request.searchParams.get('key')).toBe('fixture-key');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects missing configuration and invalid IDs without making upstream requests', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect((await worker.fetch(new Request(endpoint+'?id=foreign.invalid'),{YOUTUBE_API_KEY:'fixture-key'},context)).status).toBe(400);
    expect((await worker.fetch(new Request(endpoint+'?id='+videoId),{},context)).status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
