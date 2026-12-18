import { describe, expect, it, vi } from 'vitest';
import type { LineChannelConfig } from './lineChannel';
import { previewLineSocialSuggest } from './lineSocialSuggest';

const config: LineChannelConfig = {
  workerUrl: 'https://sullyos-line.example.workers.dev/',
  token: 'tok',
  characterId: 'char-1',
  enabled: true,
};

const reply = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

describe('previewLineSocialSuggest', () => {
  it('只打 POST /social-suggest，帶 Token，回貼文與草稿', async () => {
    const fetchFn = reply(200, { ok: true, postId: 'p1', postText: '今天的貓', draft: '這隻貓好像妳', reason: '很可愛', dryRun: true });
    const result = await previewLineSocialSuggest(config, fetchFn as unknown as typeof fetch);
    expect(result).toEqual({ postText: '今天的貓', draft: '這隻貓好像妳', reason: '很可愛' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://sullyos-line.example.workers.dev/social-suggest');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('他沒挑貼文時回空草稿，不算失敗', async () => {
    const fetchFn = reply(200, { ok: true, postId: null, postText: null, draft: null, reason: '最近都很普通', dryRun: true });
    await expect(previewLineSocialSuggest(config, fetchFn as unknown as typeof fetch))
      .resolves.toEqual({ postText: null, draft: null, reason: '最近都很普通' });
  });

  it('Worker 回 ok:false 時把原因翻成繁中', async () => {
    const fetchFn = reply(502, { ok: false, postId: null, postText: null, draft: null, reason: 'no_her_posts', dryRun: true });
    await expect(previewLineSocialSuggest(config, fetchFn as unknown as typeof fetch)).rejects.toThrow('還沒有你的 Threads 貼文');
  });

  it('舊版 Worker（404）提示先更新', async () => {
    const fetchFn = reply(404, { error: 'not found' });
    await expect(previewLineSocialSuggest(config, fetchFn as unknown as typeof fetch)).rejects.toThrow('Worker 還是舊版');
  });

  it('沒填 Token 不發請求', async () => {
    const fetchFn = vi.fn();
    await expect(previewLineSocialSuggest({ ...config, token: ' ' }, fetchFn as unknown as typeof fetch)).rejects.toThrow('LINE_WORKER_TOKEN');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
