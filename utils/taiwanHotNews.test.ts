import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchTaiwanNews, parseTaiwanNewsRss, TAIWAN_HOT_NEWS_SOURCES as SOURCES } from './taiwanHotNews';
import { fetchHotNews, resolveHotNewsPlatforms } from './realtimeWorldCore';

const feed = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="urn:test"><channel>${body}</channel></rss>`;
const item = (title: string, link = 'https://example.test/news') => `<item><title>${title}</title><link>${link}</link><source url="https://example.test/">台灣舊報</source><description><![CDATA[<p>文章全文，不應取用</p>]]></description><media:content url="https://example.test/p.jpg"/></item>`;
const response = (xml: string) => new Response(xml, { headers: { 'Content-Type': 'text/xml; charset=UTF-8' } });
afterEach(() => vi.unstubAllGlobals());

describe('Taiwan RSS', () => {
    it('decodes XML entities and retains the verbatim headline, source/attribution, and link only', () => {
        expect(parseTaiwanNewsRss(feed(item('  台灣活動 &amp; &#x751F;活 － 鉅亨網', 'https://example.test/n?a=1&amp;b=2')), 'google_tw', 12)).toEqual([
            { title: '  台灣活動 & 生活 － 鉅亨網', url: 'https://example.test/n?a=1&b=2', source: SOURCES.google_tw.label, publisher: '台灣舊報' },
        ]);
        expect(parseTaiwanNewsRss(feed(item('<![CDATA[關鍵字 <精選>]]>')), 'yahoo_tw', 1)).toEqual([
            { title: '關鍵字 <精選>', url: 'https://example.test/news', source: SOURCES.yahoo_tw.label },
        ]);
    });

    it('rejects non-HTTPS or credential-bearing links and malformed/non-RSS markup', () => {
        const invalid = ['javascript:alert(1)', 'http://example.test', 'https://user:pass@example.test', 'https:\\example.test'];
        expect(parseTaiwanNewsRss(feed(invalid.map(url => item('不安全', url)).join('') + item('安全')), 'google_tw', 9).map(x => x.title)).toEqual(['安全']);
        for (const xml of ['<!DOCTYPE rss SYSTEM "https://other.test/x">' + feed(item('標題')), '<html><body>oops</body></html>', feed(item('殘缺')).slice(0, -5), feed(item('<b>意外標記</b>'))]) {
            expect(parseTaiwanNewsRss(xml, 'yahoo_tw', 12)).toEqual([]);
        }
    });

    it('bounds the streamed body and rejects the wrong media type', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(new Response('wrong', { headers: { 'content-type': 'text/html' } }))
            .mockResolvedValueOnce(response('x'.repeat(512 * 1024 + 1)));
        vi.stubGlobal('fetch', fetch);
        await expect(fetchTaiwanNews('yahoo_tw', 1)).resolves.toEqual([]);
        await expect(fetchTaiwanNews('yahoo_tw', 1)).resolves.toEqual([]);
    });

    it('a saved Google choice no longer calls the proxy route that answers 404; Yahoo still loads directly', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(response(feed(item('台灣頭條'))));
        vi.stubGlobal('fetch', fetch);
        await expect(fetchHotNews(['google_tw', 'yahoo_tw'], 12, 60, { browserProxy: 'https://proxy.test/self-hosted/worker/', explicitPlatforms: true })).resolves.toEqual([
            { title: '台灣頭條', url: 'https://example.test/news', source: SOURCES.yahoo_tw.label },
        ]);
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([SOURCES.yahoo_tw.url]);
        expect(fetch.mock.calls.every(([, options]) => options.credentials === 'omit' && options.redirect === 'error')).toBe(true);
    });

    it('uses the same feeds directly in AMSG, with no App proxy needed', async () => {
        const fetch = vi.fn().mockImplementation(async () => response(feed(item('台灣頭條'))));
        vi.stubGlobal('fetch', fetch);
        expect((await fetchHotNews(['yahoo_tw', 'twreporter', 'dw_zh', 'nyt_world'])).map(item => item.source))
            .toEqual([SOURCES.yahoo_tw.label, SOURCES.twreporter.label, SOURCES.dw_zh.label, SOURCES.nyt_world.label]);
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([SOURCES.yahoo_tw.url, SOURCES.twreporter.url, SOURCES.dw_zh.url, SOURCES.nyt_world.url]);
    });

    it('resolves the exact old implicit order without touching custom or marked explicit choices', () => {
        const old = ['weibo', 'zhihu', 'baidu', 'bilibili', 'douyin'];
        expect(resolveHotNewsPlatforms()).toEqual(['yahoo_tw']);
        expect(resolveHotNewsPlatforms([])).toEqual(['yahoo_tw']);
        expect(resolveHotNewsPlatforms(old)).toEqual(['yahoo_tw']);
        expect(resolveHotNewsPlatforms(old, true)).toEqual(old);
        expect(resolveHotNewsPlatforms([...old].reverse())).toEqual([...old].reverse());
        expect(resolveHotNewsPlatforms(['weibo', 'yahoo_tw'])).toEqual(['weibo', 'yahoo_tw']);
        expect(resolveHotNewsPlatforms(['google_tw', 'weibo'], true)).toEqual(['weibo']);
        expect(resolveHotNewsPlatforms(['google_tw'], true)).toEqual(['yahoo_tw']);
        expect(old).toEqual(['weibo', 'zhihu', 'baidu', 'bilibili', 'douyin']);
    });
});
