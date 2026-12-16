// worker/line/src/links.test.ts
// 連結直讀單元測試（移植 float 2026-12-12 實測規則）：解析用 fixture HTML，
// 不碰真服務。讀不到一律回 null，絕不編造。
import { describe, expect, it } from 'vitest';
import { detectLinkKind, extractUrls, fetchLinkSummary } from './links';

type Route = { match: (url: string) => boolean; response: () => Response };
const stubFetch = (routes: Route[]): typeof fetch => {
  const fn = (async (url: string | URL | Request): Promise<Response> => {
    const urlStr = String(url);
    for (const route of routes) {
      if (route.match(urlStr)) return route.response();
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return fn;
};

const html = (body: string): Response =>
  new Response(
    `<html><head><title>t</title></head><body>${body}</body></html>`,
    { status: 200, headers: { 'Content-Type': 'text/html' } },
  );

describe('extractUrls', () => {
  it('抓出連結、去掉結尾標點、去重、最多 2 條', () => {
    expect(
      extractUrls(
        '看這個 https://www.xiaohongshu.com/explore/abc。還有這個 https://x.com/i/status/123！',
      ),
    ).toEqual([
      'https://www.xiaohongshu.com/explore/abc',
      'https://x.com/i/status/123',
    ]);
    expect(extractUrls('https://a.com/x https://a.com/x')).toEqual([
      'https://a.com/x',
    ]);
    expect(
      extractUrls('https://a.com/1 https://b.com/2 https://c.com/3'),
    ).toHaveLength(2);
    expect(extractUrls('今天好累，沒有連結')).toEqual([]);
    expect(
      extractUrls('連結在括號裡（https://example.com/page）看一下'),
    ).toEqual(['https://example.com/page']);
  });
});

describe('detectLinkKind', () => {
  it('分得出小紅書／抖音／社群／通用', () => {
    expect(detectLinkKind('https://xhslink.com/a/abc')).toBe('xiaohongshu');
    expect(detectLinkKind('https://www.xiaohongshu.com/explore/abc')).toBe(
      'xiaohongshu',
    );
    expect(detectLinkKind('https://v.douyin.com/abc/')).toBe('douyin');
    expect(detectLinkKind('https://www.douyin.com/video/123')).toBe('douyin');
    expect(detectLinkKind('https://www.threads.com/@x/post/123')).toBe(
      'social',
    );
    expect(detectLinkKind('https://www.instagram.com/reel/abc/')).toBe(
      'social',
    );
    expect(detectLinkKind('https://www.facebook.com/watch/?v=1')).toBe(
      'social',
    );
    expect(detectLinkKind('https://example.com/article')).toBe('generic');
    expect(detectLinkKind('not a url')).toBe(null);
  });
});

describe('fetchLinkSummary — 小紅書', () => {
  const noteHtml =
    `<html><body>${'x'.repeat(600)}` +
    `"title":"一支很好寫的筆","desc":"這支筆寫起來很滑順，筆尖很穩。","nickName":"文具控",` +
    `"likedCount":"123","commentCount":"4"</body></html>`;

  it('公開筆記：標題＋正文＋作者＋按讚數', async () => {
    const fetchFn = stubFetch([
      {
        match: (url) => url.includes('xiaohongshu.com'),
        response: () =>
          new Response(noteHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
    ]);
    const result = await fetchLinkSummary(
      'https://www.xiaohongshu.com/explore/abc123',
      fetchFn,
    );
    expect(result?.text).toContain('');
    expect(result?.text).toContain('作者：文具控');
    expect(result?.text).toContain('標題：一支很好寫的筆');
    expect(result?.text).toContain('寫起來很滑順');
    expect(result?.text).toContain('按讚數：123');
  });

  it('登入牆：回 null（不繞登入牆）', async () => {
    const wallHtml = `<html><body>${'x'.repeat(600)}請先登入查看更多內容，掃碼登入後繼續瀏覽。</body></html>`;
    const fetchFn = stubFetch([
      {
        match: () => true,
        response: () =>
          new Response(wallHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
    ]);
    expect(
      await fetchLinkSummary(
        'https://www.xiaohongshu.com/explore/abc123',
        fetchFn,
      ),
    ).toBe(null);
  });
});

describe('fetchLinkSummary — Threads／IG／FB', () => {
  it('Threads 公開貼文：og:title=作者、og:description=全文', async () => {
    const threadsHtml =
      `<html><head>` +
      `<meta property="og:title" content="pai_miao">` +
      `<meta property="og:description" content="今天去延南洞喝了一杯，好喜歡這裡的氛圍。">` +
      `</head><body>${'x'.repeat(400)}</body></html>`;
    const fetchFn = stubFetch([
      {
        match: (url) => url.includes('threads.com'),
        response: () =>
          new Response(threadsHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
    ]);
    const result = await fetchLinkSummary(
      'https://www.threads.com/@pai_miao/post/123',
      fetchFn,
    );
    expect(result?.text).toContain('');
    expect(result?.text).toContain('作者：pai_miao');
    expect(result?.text).toContain('今天去延南洞喝了一杯');
    expect(result?.text).toContain('看不到圖片與影片畫面');
  });

  it('IG 私人帳號：og 只有「此帳號不公開」→ 回 null', async () => {
    const privateHtml =
      `<html><head>` +
      `<meta property="og:title" content="Instagram">` +
      `<meta property="og:description" content="此帳號不公開">` +
      `</head><body>${'x'.repeat(400)}</body></html>`;
    const fetchFn = stubFetch([
      {
        match: () => true,
        response: () =>
          new Response(privateHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
    ]);
    expect(
      await fetchLinkSummary('https://www.instagram.com/someone/', fetchFn),
    ).toBe(null);
  });

  it('FB Reel：og:title 是全文時取較長者當正文', async () => {
    const fbHtml =
      `<html><head>` +
      `<meta property="og:title" content="這支影片真的太好笑了，貓咪一直追著自己的尾巴轉圈圈，轉了快一分鐘才停下來，旁邊的人都笑翻了，連狗都跑過來看熱鬧，最後貓咪自己也累了，直接躺在地上睡著了">` +
      `<meta property="og:description" content="貓咪追尾巴">` +
      `</head><body>${'x'.repeat(400)}</body></html>`;
    const fetchFn = stubFetch([
      {
        match: () => true,
        response: () =>
          new Response(fbHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
    ]);
    const result = await fetchLinkSummary(
      'https://www.facebook.com/reel/123',
      fetchFn,
    );
    expect(result?.text).toContain('貓咪一直追著自己的尾巴轉圈圈');
  });
});

describe('fetchLinkSummary — 抖音', () => {
  it('公開影片：文案＋標題＋封面圖 data URL', async () => {
    const douyinHtml =
      `<html><head>` +
      `<meta name="description" content="一隻貓在彈鋼琴，太療癒了 - 作者於20261210發布在抖音，收穫 1234 個喜歡">` +
      `<meta property="lark:url:video_title" content="彈鋼琴的貓 - 抖音">` +
      `<meta property="lark:url:video_cover_image_url" content="https://example.com/cover.jpg">` +
      `</head><body>${'x'.repeat(600)}</body></html>`;
    const coverBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer;
    const fetchFn = stubFetch([
      {
        match: (url) => url.includes('douyin.com'),
        response: () =>
          new Response(douyinHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
      {
        match: (url) => url.includes('example.com/cover.jpg'),
        response: () =>
          new Response(coverBytes as unknown as BodyInit, {
            status: 200,
            headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '4' },
          }),
      },
    ]);
    const result = await fetchLinkSummary(
      'https://www.douyin.com/video/123456',
      fetchFn,
    );
    expect(result?.text).toContain('彈鋼琴的貓');
    expect(result?.text).toContain('一隻貓在彈鋼琴');
    expect(result?.text).toContain('不要編造影片內容');
    expect(result?.coverDataUrl?.startsWith('data:image/jpeg;base64,')).toBe(
      true,
    );
  });
});

describe('fetchLinkSummary — 通用／Jina 備援', () => {
  it('通用網頁走 Jina：回純文字（截到 4000 字）', async () => {
    const fetchFn = stubFetch([
      {
        match: (url) => url.startsWith('https://r.jina.ai/'),
        response: () =>
          new Response(
            `# 文章標題\n\n${'這是一篇公開文章的內容。'.repeat(50)}`,
            {
              status: 200,
              headers: { 'Content-Type': 'text/plain' },
            },
          ),
      },
    ]);
    const result = await fetchLinkSummary(
      'https://example.com/article/1',
      fetchFn,
    );
    expect(result?.text).toContain('');
    expect(result?.text).toContain('文章標題');
  });

  it('Jina 429：回 null', async () => {
    const fetchFn = stubFetch([
      {
        match: () => true,
        response: () => new Response('rate limited', { status: 429 }),
      },
    ]);
    expect(
      await fetchLinkSummary('https://example.com/article/1', fetchFn),
    ).toBe(null);
  });

  it('什麼都抓不到：回 null', async () => {
    const fetchFn = stubFetch([]);
    expect(
      await fetchLinkSummary('https://example.com/article/1', fetchFn),
    ).toBe(null);
  });
});
