// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../context/OSContext', () => ({
  useOS: () => ({closeApp:vi.fn(),addToast:vi.fn(),apiConfig:{apiKey:'fixture-main',baseUrl:'https://model.invalid/v1',model:'test'}}),
}));
import BrowserApp from '../apps/BrowserApp';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

it('BrowserApp sends the locale on its real search fetch', async () => {
  localStorage.setItem('browser_brave_key','fixture-brave');
  localStorage.setItem('browser_use_real_search','true');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({web:{results:[]}}));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(React.createElement(BrowserApp)));
    const input = host.querySelector<HTMLInputElement>('input[placeholder="搜尋或輸入網址"]')!;
    await act(async () => Simulate.change(input, {target:{value:'台北 & 新北 + 天氣'}} as never));
    await act(async () => Simulate.submit(input.closest('form')!));
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    const parsed = new URL(String(url));
    expect(parsed.searchParams.get('q')).toBe('台北 & 新北 + 天氣');
    expect(parsed.searchParams.get('count')).toBe('10');
    expect(parsed.searchParams.get('country')).toBe('TW');
    expect(parsed.searchParams.get('search_lang')).toBe('zh-hant');
    expect(parsed.searchParams.get('ui_lang')).toBe('zh-TW');
    expect(new Headers(init?.headers).get('X-Subscription-Token')).toBe('fixture-brave');
  } finally { await act(async () => root.unmount()); host.remove(); }
});


it('defaults simulated Chinese pages to Taiwan Traditional without changing real search or card grammar', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({choices:[{message:{content:'測試頁面'}}]}));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(React.createElement(BrowserApp)));
    const input = host.querySelector<HTMLInputElement>('input[placeholder="搜尋或輸入網址"]')!;
    await act(async () => Simulate.change(input, {target:{value:'https://www.xiaohongshu.com'}} as never));
    await act(async () => Simulate.submit(input.closest('form')!));
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    const body = JSON.parse(String(init?.body));
    expect(url).toBe('https://model.invalid/v1/chat/completions');
    expect(body.messages[0].content).toContain('臺灣通用繁體中文');
    expect(body.messages[0].content).toContain('Follow an explicitly requested language');
    expect(body.messages[0].content).toContain('[NOTE_CARD|Title|Author Name|Likes Count]');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
