import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error Standalone JavaScript worker; TypeScript does not include JS source.
import worker from './index.js';
import { TAIWAN_HOT_NEWS_SOURCES } from '../utils/taiwanHotNews';

afterEach(() => vi.unstubAllGlobals());
const call = (query: string, method = 'GET') => worker.fetch(new Request(`https://cloud.test/taiwan-news${query}`, {
    method, headers: { Authorization: 'do-not-forward', Cookie: 'do-not-forward' },
}), {}, {});

describe('standalone Taiwan News feed proxy', () => {
    it('relays only a fixed public RSS URL, without passing request secrets or following redirects', async () => {
        const xml = '<?xml version="1.0"?><rss version="2.0"><channel/></rss>';
        const fetch = vi.fn().mockResolvedValue(new Response(xml, { headers: { 'content-type': 'application/xml' } }));
        vi.stubGlobal('fetch', fetch);
        const res = await call('?platform=google_tw');
        expect(res.status).toBe(200);
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(res.headers.get('cache-control')).toBe('public, max-age=300');
        expect(await res.text()).toBe(xml);
        expect(fetch).toHaveBeenCalledOnce();
        expect(fetch).toHaveBeenCalledWith(TAIWAN_HOT_NEWS_SOURCES.google_tw.url, expect.objectContaining({
            headers: { Accept: 'application/rss+xml, application/xml, text/xml' }, redirect: 'error',
        }));
    });

    it('refuses unsupported platforms, caller URLs and unsupported methods before fetch', async () => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        for (const suffix of ['', '?platform=yahoo_tw', '?platform=google_tw&url=https://example.test', '?platform=google_tw&platform=yahoo_tw']) {
            expect((await call(suffix)).status).toBe(400);
        }
        expect((await call('?platform=google_tw', 'POST')).status).toBe(405);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('refuses excessive responses and HTML error pages', async () => {
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce(new Response('not RSS', { headers: { 'content-type': 'text/html' } }))
            .mockResolvedValueOnce(new Response('large', { headers: { 'content-type': 'application/xml', 'content-length': '524289' } }))
            .mockResolvedValueOnce(new Response('x'.repeat(524289), { headers: { 'content-type': 'application/xml' } })));
        for (let i = 0; i < 3; i++) expect((await call('?platform=google_tw')).status).toBe(502);
    });
});
