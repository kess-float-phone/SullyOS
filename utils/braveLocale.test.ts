import { afterEach, expect, it, vi } from 'vitest';
import { performSearch } from './realtimeFetchCore';
import { searchBackground } from '../worker/line/src/engines';
// @ts-expect-error Worker is a JavaScript module.
import proxy from '../worker/index.js';

afterEach(() => vi.restoreAllMocks());

function verifyLocale(url: string, query: string, count: string) {
  const parsed = new URL(url);
  expect(parsed.searchParams.get('q')).toBe(query);
  expect(parsed.searchParams.get('count')).toBe(count);
  expect(parsed.searchParams.get('country')).toBe('TW');
  expect(parsed.searchParams.get('search_lang')).toBe('zh-hant');
  expect(parsed.searchParams.get('ui_lang')).toBe('zh-TW');
}

it('sends the Taiwan locale from the App search entry', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({web:{results:[]}}));
  await performSearch('台北 天氣', 'fixture-key');
  verifyLocale(String(fetcher.mock.calls[0][0]), '台北 天氣', '5');
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('X-Brave-API-Key')).toBe('fixture-key');
});

it('sends the Taiwan locale from the LINE background search entry', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({web:{results:[]}}));
  await searchBackground({BRAVE_API_KEY:'fixture-key'} as never, ' 台北 天氣 ', fetcher);
  verifyLocale(String(fetcher.mock.calls[0][0]), '台北 天氣', '5');
  expect(new Headers(fetcher.mock.calls[0][1].headers).get('X-Subscription-Token')).toBe('fixture-key');
});

it('forwards the two locale controls and existing allowlisted parameters, but drops unknown fields', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({web:{results:[]}}));
  const query = new URLSearchParams({q:'台北 天氣',count:'5',country:'TW',search_lang:'zh-hant',
    ui_lang:'zh-TW',offset:'2',safesearch:'strict',spellcheck:'false',unknown:'discard'});
  const response = await proxy.fetch(new Request('https://proxy.invalid/search?'+query, {
    headers:{'X-Brave-API-Key':'fixture-key'},
  }), {}, {waitUntil(){}});
  expect(response.status).toBe(200);
  const url = String(fetcher.mock.calls[0][0]);
  verifyLocale(url, '台北 天氣', '5');
  const params = new URL(url).searchParams;
  expect(params.get('offset')).toBe('2');
  expect(params.get('safesearch')).toBe('strict');
  expect(params.get('spellcheck')).toBe('false');
  expect(params.has('unknown')).toBe(false);
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('X-Subscription-Token')).toBe('fixture-key');
});

it('keeps the existing non-web proxy allowlist unchanged', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({results: []}));
  await proxy.fetch(new Request('https://proxy.invalid/news?q=weather&country=TW&search_lang=zh-hant&ui_lang=zh-TW', {
    headers: {'X-Brave-API-Key':'fixture-key'},
  }), {}, {waitUntil(){}});
  const url = new URL(String(fetcher.mock.calls[0][0]));
  expect(url.pathname).toBe('/res/v1/news/search');
  expect(url.searchParams.get('country')).toBe('TW');
  expect(url.searchParams.has('search_lang')).toBe(false);
  expect(url.searchParams.has('ui_lang')).toBe(false);
});
