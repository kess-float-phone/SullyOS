// worker/line/src/media.test.ts
// 媒體分析單元測試：全部用 stub fetch，不碰真服務。
// 核心契約：媒體拿不到時，餵給模型的內容必須明說「看不到」，絕不能只留
// 一句「發來一張圖片／一段影片」讓模型憑空編（2026-12-15 筆照片事件）。
import { describe, expect, it } from 'vitest';
import {
  analyseIncomingMedia,
  downloadLineContent,
  downloadLinePreview,
  placeholderFor,
} from './media';
import type { LineEnv } from './types';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]).buffer;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;

const env = { LINE_CHANNEL_ACCESS_TOKEN: 'test-token' } as LineEnv;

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

const imageBytes = (bytes: ArrayBuffer = JPEG, contentType = 'image/jpeg'): Route => ({
  match: (url) => url.includes('/v2/bot/message/') && url.endsWith('/content'),
  response: () => new Response(bytes as unknown as BodyInit, {
    status: 200,
    headers: { 'Content-Type': contentType, 'Content-Length': String(bytes.byteLength) },
  }),
});

const previewBytes = (bytes: ArrayBuffer = JPEG): Route => ({
  match: (url) => url.includes('/v2/bot/message/') && url.endsWith('/content/preview'),
  response: () => new Response(bytes as unknown as BodyInit, {
    status: 200,
    headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.byteLength) },
  }),
});

describe('downloadLineContent', () => {
  it('內容下載走 api-data.line.me（官方 host），不是 api.line.me', async () => {
    const seen: string[] = [];
    const fetchFn = stubFetch([{
      match: () => true,
      response: () => new Response(JPEG as unknown as BodyInit, {
        status: 200, headers: { 'Content-Type': 'image/jpeg' },
      }),
    }]);
    const recording = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(String(url));
      return fetchFn(url, init);
    }) as typeof fetch;
    const result = await downloadLineContent(env, 'm1', recording);
    expect(result.ok).toBe(true);
    expect(seen).toEqual(['https://api-data.line.me/v2/bot/message/m1/content']);
    // 舊版 host 絕對不能再出現（api.line.me 下載一律失敗，就是筆照片事件的根因）。
    expect(seen.some(u => u.startsWith('https://api.line.me/v2/bot/message/'))).toBe(false);
  });

  it('404／202 回失敗，不拋例外', async () => {
    const fetch404 = stubFetch([{ match: () => true, response: () => new Response('x', { status: 404 }) }]);
    expect(await downloadLineContent(env, 'm1', fetch404)).toEqual({ ok: false, reason: 'failed' });
    const fetch202 = stubFetch([{ match: () => true, response: () => new Response('', { status: 202 }) }]);
    expect(await downloadLineContent(env, 'm1', fetch202)).toEqual({ ok: false, reason: 'failed' });
  });

  it('超過上限回 too_large（不硬吃大圖）', async () => {
    const big = new ArrayBuffer(6 * 1024 * 1024);
    const fetchFn = stubFetch([imageBytes(big)]);
    expect(await downloadLineContent(env, 'm1', fetchFn, 5 * 1024 * 1024)).toEqual({ ok: false, reason: 'too_large' });
  });
});

describe('analyseIncomingMedia — 圖片', () => {
  it('圖片下載成功：模型拿到 image_url part（base64 data URL）', async () => {
    const fetchFn = stubFetch([imageBytes()]);
    const result = await analyseIncomingMedia(env, {
      messageType: 'image', messageId: 'm1', text: placeholderFor('image'),
    }, fetchFn);
    expect(result.mediaKind).toBe('image');
    expect(result.mediaFailed).toBe(false);
    expect(Array.isArray(result.content)).toBe(true);
    const parts = result.content as Array<{ type: string; image_url?: { url: string } }>;
    const imagePart = parts.find(p => p.type === 'image_url');
    expect(imagePart?.image_url?.url.startsWith('data:image/jpeg;base64,')).toBe(true);
    // 文字 part 教模型「看不到就直說」——中繼萬一丟圖也不會編。
    expect(JSON.stringify(parts)).toContain('看不到');
  });

  it('圖片下載失敗：明說下載失敗、看不到，mediaFailed=true，絕不是空文字', async () => {
    const fetchFn = stubFetch([{ match: () => true, response: () => new Response('x', { status: 404 }) }]);
    const result = await analyseIncomingMedia(env, {
      messageType: 'image', messageId: 'm1', text: placeholderFor('image'),
    }, fetchFn);
    expect(result.mediaFailed).toBe(true);
    expect(typeof result.content).toBe('string');
    expect(result.content).toContain('下載失敗');
    expect(result.content).toContain('看不到');
    expect(result.content).toContain('不要憑空猜');
    expect(result.content).not.toBe(placeholderFor('image'));
  });

  it('圖片太大：明說太大、請重傳小一點的', async () => {
    const big = new ArrayBuffer(6 * 1024 * 1024);
    const fetchFn = stubFetch([imageBytes(big)]);
    const result = await analyseIncomingMedia(env, {
      messageType: 'image', messageId: 'm1', text: placeholderFor('image'),
    }, fetchFn);
    expect(result.mediaFailed).toBe(true);
    expect(result.content).toContain('太大');
  });

  it('外站轉傳圖片（contentProvider external）：改抓 originalContentUrl', async () => {
    const seen: string[] = [];
    const fetchFn = stubFetch([{
      match: (url) => url.startsWith('https://example.com/pic.jpg'),
      response: () => new Response(PNG as unknown as BodyInit, {
        status: 200, headers: { 'Content-Type': 'image/png' },
      }),
    }]);
    const recording = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(String(url));
      return fetchFn(url, init);
    }) as typeof fetch;
    const result = await analyseIncomingMedia(env, {
      messageType: 'image', messageId: 'm1', text: placeholderFor('image'),
      contentProvider: { type: 'external', originalContentUrl: 'https://example.com/pic.jpg' },
    }, recording);
    expect(result.mediaFailed).toBe(false);
    expect(seen).toEqual(['https://example.com/pic.jpg']);
    const parts = result.content as Array<{ type: string; image_url?: { url: string } }>;
    expect(parts.find(p => p.type === 'image_url')?.image_url?.url.startsWith('data:image/png;base64,')).toBe(true);
  });
});

describe('analyseIncomingMedia — 影片／語音／貼圖', () => {
  it('影片：預覽圖當封面餵模型，並註明聲音與完整內容看不到', async () => {
    const fetchFn = stubFetch([previewBytes()]);
    const result = await analyseIncomingMedia(env, {
      messageType: 'video', messageId: 'm1', text: placeholderFor('video'),
    }, fetchFn);
    expect(result.mediaKind).toBe('video');
    expect(result.mediaFailed).toBe(false);
    const parts = result.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(parts.find(p => p.type === 'image_url')).toBeDefined();
    expect(JSON.stringify(parts)).toContain('不要編造台詞');
  });

  it('影片預覽圖拿不到：明說看不到畫面與聲音，不下載整段影片', async () => {
    const seen: string[] = [];
    const fetchFn = stubFetch([{ match: () => true, response: () => new Response('x', { status: 404 }) }]);
    const recording = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(String(url));
      return fetchFn(url, init);
    }) as typeof fetch;
    const result = await analyseIncomingMedia(env, {
      messageType: 'video', messageId: 'm1', text: placeholderFor('video'),
    }, recording);
    expect(result.mediaFailed).toBe(true);
    expect(result.content).toContain('看不到影片畫面');
    expect(result.content).toContain('不要編造影片內容');
    // 只打 preview，不下載整段影片。
    expect(seen).toEqual(['https://api-data.line.me/v2/bot/message/m1/content/preview']);
  });

  it('語音：無 ASR 時明說聽不到（不猜她說了什麼）', async () => {
    const fetchFn = stubFetch([{
      match: (url) => url.includes('/v2/bot/message/') && url.endsWith('/content'),
      response: () => new Response(new ArrayBuffer(100) as unknown as BodyInit, {
        status: 200, headers: { 'Content-Type': 'audio/x-m4a' },
      }),
    }]);
    const result = await analyseIncomingMedia(env, {
      messageType: 'audio', messageId: 'm1', text: placeholderFor('audio'),
    }, fetchFn);
    expect(result.mediaFailed).toBe(true);
    expect(result.content).toContain('聽不到');
    expect(result.content).toContain('不要猜');
  });

  it('貼圖有關鍵字：關鍵字餵給模型當線索', async () => {
    const result = await analyseIncomingMedia(env, {
      messageType: 'sticker', text: placeholderFor('sticker'),
      stickerKeywords: ['開心', '撒嬌'],
    }, stubFetch([]));
    expect(result.content).toContain('開心');
    expect(result.content).toContain('撒嬌');
  });

  it('downloadLinePreview 走 api-data host 的 /content/preview', async () => {
    const seen: string[] = [];
    const fetchFn = stubFetch([previewBytes()]);
    const recording = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(String(url));
      return fetchFn(url, init);
    }) as typeof fetch;
    expect((await downloadLinePreview(env, 'm9', recording)).ok).toBe(true);
    expect(seen).toEqual(['https://api-data.line.me/v2/bot/message/m9/content/preview']);
  });
});

describe('analyseIncomingMedia — 文字連結', () => {
  const xhsHtml = `<html><head><title>note</title></head><body>${'x'.repeat(600)}`
    + `"title":"一支很好寫的筆","desc":"這支筆寫起來很滑順，筆尖很穩。","nickName":"文具控",`
    + `"likedCount":"123","commentCount":"4"</body></html>`;

  it('文字沒有連結：原樣回傳，不動', async () => {
    const result = await analyseIncomingMedia(env, {
      messageType: 'text', text: '今天好累',
    }, stubFetch([]));
    expect(result).toEqual({ content: '今天好累', summary: '今天好累', mediaKind: 'text', mediaFailed: false });
  });

  it('小紅書連結：讀到標題＋正文＋作者，餵給模型', async () => {
    const fetchFn = stubFetch([{
      match: (url) => url.includes('xiaohongshu.com'),
      response: () => new Response(xhsHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    }]);
    const result = await analyseIncomingMedia(env, {
      messageType: 'text', text: '你看這個 https://www.xiaohongshu.com/explore/abc123',
    }, fetchFn);
    expect(result.mediaKind).toBe('link');
    expect(result.mediaFailed).toBe(false);
    const text = JSON.stringify(result.content);
    expect(text).toContain('一支很好寫的筆');
    expect(text).toContain('寫起來很滑順');
    expect(text).toContain('文具控');
    expect(result.summary).toContain('已讀到');
  });

  it('連結打不開：明說打不開、不要猜，mediaFailed=true', async () => {
    const fetchFn = stubFetch([{ match: () => true, response: () => new Response('x', { status: 404 }) }]);
    const result = await analyseIncomingMedia(env, {
      messageType: 'text', text: '你看這個 https://www.xiaohongshu.com/explore/abc123',
    }, fetchFn);
    expect(result.mediaFailed).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain('打不開');
    expect(text).toContain('不要猜連結裡有什麼');
  });
});
