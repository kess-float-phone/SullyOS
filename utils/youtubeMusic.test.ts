/**
 * YouTube 音乐核心回归：曲目互转、搜索服务（参数/缓存/错误）、
 * 一起听会话的位置估算与重校准、IFrame 错误码映射。
 * IFrame 适配器本身依赖浏览器 DOM，不在 node 环境测。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  __clearYouTubeSearchCache,
  buildYouTubeSearchParams,
  createListeningSession,
  endListeningSession,
  estimatePosition,
  extractYouTubeVideoId,
  youtubeTrackFromWebpage,
  musicTrackToSong,
  parseYouTubeSearchResponse,
  recalibrateSession,
  searchYouTube,
  songToMusicTrack,
  youtubeIframeErrorMessage,
  youtubeSearchItemToTrack,
  youtubeSongNumericId,
  YOUTUBE_SEARCH_MAX_RESULTS,
  type MusicTrack,
} from './youtubeMusic';

describe('曲目互转', () => {
  it('YouTube 曲目 ↔ Song 往返一致', () => {
    const track: MusicTrack = {
      id: 'yt:dQw4w9WgXcQ',
      source: 'youtube',
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
      coverUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      duration: 213,
      videoId: 'dQw4w9WgXcQ',
      description: 'Official video for Never Gonna Give You Up.',
    };
    const song = musicTrackToSong(track);
    expect(song.source).toBe('youtube');
    expect(song.videoId).toBe('dQw4w9WgXcQ');
    expect(song.description).toBe('Official video for Never Gonna Give You Up.');
    expect(song.id).toBeLessThan(0); // 负数段，不和写歌 App 生成的正数 id 撞
    expect(songToMusicTrack(song)).toEqual(track);
  });

  it('同一 videoId 的数字 id 稳定', () => {
    expect(youtubeSongNumericId('abc123')).toBe(youtubeSongNumericId('abc123'));
    expect(youtubeSongNumericId('abc123')).not.toBe(youtubeSongNumericId('xyz789'));
  });

  it('本地 Song 转 MusicTrack', () => {
    const track = songToMusicTrack({
      id: 186016, name: '晴天', artists: '周杰伦', album: '叶惠美',
      albumPic: 'https://example.com/pic.jpg', duration: 269, fee: 0,
    });
    expect(track).toMatchObject({ id: '186016', source: 'local', title: '晴天', artist: '周杰伦' });
  });
});

describe('搜索参数', () => {
  it('固定走 snippet + video + 可嵌入 + 可分发，默认 15 条', () => {
    const p = buildYouTubeSearchParams('晴天');
    expect(p).toEqual({
      part: 'snippet',
      type: 'video',
      videoEmbeddable: 'true',
      videoSyndicated: 'true',
      maxResults: String(YOUTUBE_SEARCH_MAX_RESULTS),
      q: '晴天',
    });
  });

  it('maxResults 夹在 1..15', () => {
    expect(buildYouTubeSearchParams('x', 99).maxResults).toBe('15');
    expect(buildYouTubeSearchParams('x', 0).maxResults).toBe('1');
  });

  it('解析 Worker 返回并丢掉缺 videoId/标题的项；簡介跟著帶上', () => {
    const items = parseYouTubeSearchResponse({
      items: [
        { videoId: 'a1', title: 'Song A', channelTitle: 'Ch A', coverUrl: 'https://x/a.jpg', durationSec: 200, description: 'About Song A.' },
        { videoId: '', title: 'No id' },
        { videoId: 'b2', title: '', channelTitle: 'Ch B' },
        { videoId: 'c3', title: 'Song C', channelTitle: 'Ch C', coverUrl: '' },
      ],
    });
    expect(items).toEqual([
      { videoId: 'a1', title: 'Song A', channelTitle: 'Ch A', coverUrl: 'https://x/a.jpg', durationSec: 200, description: 'About Song A.' },
      { videoId: 'c3', title: 'Song C', channelTitle: 'Ch C', coverUrl: '' },
    ]);
    expect(youtubeSearchItemToTrack(items[0])).toMatchObject({
      id: 'yt:a1', source: 'youtube', title: 'Song A', artist: 'Ch A', videoId: 'a1', duration: 200,
      description: 'About Song A.',
    });
  });
});

describe('searchYouTube：主路径直调 YouTube Data API（BYOK）', () => {
  beforeEach(() => __clearYouTubeSearchCache());

  const googleSearchPayload = {
    items: [
      {
        id: { videoId: 'a1' },
        snippet: {
          title: 'Song A', channelTitle: 'Ch A',
          thumbnails: { high: { url: 'https://x/a-hq.jpg' } },
        },
      },
      { id: { videoId: '' }, snippet: { title: 'No id' } },
      { id: { videoId: 'b2' }, snippet: { title: '' } },
    ],
  };
  const googleVideosPayload = {
    items: [{ id: 'a1', contentDetails: { duration: 'PT3M20S' } }],
  };

  it('空查询不发请求', async () => {
    const fetchImpl = vi.fn();
    await expect(searchYouTube({ workerUrl: 'https://w.test', query: '  ', fetchImpl: fetchImpl as any }))
      .rejects.toThrow('请输入');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('填了 Key 就直调 googleapis.com：search + videos 补时长，Key 只在参数里，不走 Worker', async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      new Response(JSON.stringify(
        String(url).includes('/videos?') ? googleVideosPayload : googleSearchPayload,
      ), { status: 200 }));
    const opts = { workerUrl: 'https://w.test/', apiKey: 'AIza-secret', query: '晴天', fetchImpl: fetchImpl as any };
    const first = await searchYouTube(opts);
    const second = await searchYouTube(opts);
    expect(fetchImpl).toHaveBeenCalledTimes(2); // search + videos，第一轮；第二轮命中缓存
    expect(first).toEqual(second);
    expect(first).toEqual([
      { videoId: 'a1', title: 'Song A', channelTitle: 'Ch A', coverUrl: 'https://x/a-hq.jpg', durationSec: 200 },
    ]);
    const [searchUrl] = fetchImpl.mock.calls[0];
    expect(String(searchUrl)).toMatch(/^https:\/\/www\.googleapis\.com\/youtube\/v3\/search\?/);
    expect(String(searchUrl)).toContain('part=snippet');
    expect(String(searchUrl)).toContain('videoEmbeddable=true');
    expect(String(searchUrl)).toContain('key=AIza-secret');
    expect(String(searchUrl)).not.toContain('w.test');
    const [videosUrl] = fetchImpl.mock.calls[1];
    expect(String(videosUrl)).toMatch(/^https:\/\/www\.googleapis\.com\/youtube\/v3\/videos\?/);
    expect(String(videosUrl)).toContain('part=contentDetails');
  });

  it('Key 无效（400）提示检查 Key 与 API 启用状态', async () => {
    const fetchImpl = vi.fn(async () => new Response(
      JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }),
      { status: 400 },
    ));
    await expect(searchYouTube({ workerUrl: 'https://w.test', apiKey: 'bad', query: '晴天', fetchImpl: fetchImpl as any }))
      .rejects.toThrow('YouTube API Key 无效');
  });

  it('配额用完（403 quota）有专门提示', async () => {
    const fetchImpl = vi.fn(async () => new Response(
      JSON.stringify({ error: { message: 'The request cannot be completed because you have exceeded your quota.' } }),
      { status: 403 },
    ));
    await expect(searchYouTube({ workerUrl: 'https://w.test', apiKey: 'k', query: '晴天', fetchImpl: fetchImpl as any }))
      .rejects.toThrow('配额已用完');
  });
});

describe('searchYouTube：没 Key 时走 Worker 代理（可选项）', () => {
  beforeEach(() => __clearYouTubeSearchCache());

  const workerPayload = {
    items: [{ videoId: 'a1', title: 'Song A', channelTitle: 'Ch A', coverUrl: 'https://x/a.jpg', durationSec: 200 }],
  };

  it('不带 Key 调代理，URL 里不拼 key 参数', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(workerPayload), { status: 200 }));
    const items = await searchYouTube({ workerUrl: 'https://w.test', query: '晴天', fetchImpl: fetchImpl as any });
    expect(items).toEqual(workerPayload.items);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toContain('https://w.test/youtube/search?');
    expect(String(url)).not.toContain('key=');
    expect((init as any)?.headers?.['X-YouTube-Key']).toBeUndefined();
  });

  it('代理 401 提示去设置页粘贴 Key', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'missing key' }), { status: 401 }));
    await expect(searchYouTube({ workerUrl: 'https://w.test', query: '晴天', fetchImpl: fetchImpl as any }))
      .rejects.toThrow('YouTube API Key 还没配好');
  });

  it('代理上游失败透传错误信息', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'quota exceeded' }), { status: 403 }));
    await expect(searchYouTube({ workerUrl: 'https://w.test', query: '晴天', fetchImpl: fetchImpl as any }))
      .rejects.toThrow('quota exceeded');
  });
});

describe('ISO 8601 时长', () => {
  it('PT1H2M3S / PT4M5S / PT33S / 非法值', async () => {
    const { parseIso8601Duration, parseGoogleVideosDurations } = await import('./youtubeMusic');
    expect(parseIso8601Duration('PT1H2M3S')).toBe(3723);
    expect(parseIso8601Duration('PT4M5S')).toBe(245);
    expect(parseIso8601Duration('PT33S')).toBe(33);
    expect(parseIso8601Duration('PT0S')).toBe(0);
    expect(parseIso8601Duration('not-a-duration')).toBe(0);
    expect(parseIso8601Duration(undefined)).toBe(0);
    expect(parseGoogleVideosDurations({
      items: [
        { id: 'a1', contentDetails: { duration: 'PT1M30S' } },
        { id: 'b2', contentDetails: { duration: 'bogus' } },
      ],
    })).toEqual({ a1: 90 });
  });
});

describe('一起听会话：位置估算', () => {
  const track: MusicTrack = { id: 'yt:a1', source: 'youtube', title: 'Song A', artist: 'Ch A', duration: 200, videoId: 'a1' };

  it('playing 按速率往前走；paused/buffering/ended 停在锚点', () => {
    const s = createListeningSession({
      ownerId: 'user-1', characterId: 'char-1', track,
      status: 'playing', positionSec: 10, playbackRate: 1, nowMs: 1000,
    });
    expect(estimatePosition(s, 11000)).toBeCloseTo(20, 6);
    expect(estimatePosition({ ...s, status: 'paused' }, 11000)).toBe(10);
    expect(estimatePosition({ ...s, status: 'buffering' }, 11000)).toBe(10);
    expect(estimatePosition({ ...s, status: 'ended' }, 11000)).toBe(10);
  });

  it('倍速按 r 折算，且不超过总时长', () => {
    const s = createListeningSession({
      ownerId: 'user-1', characterId: 'char-1', track,
      status: 'playing', positionSec: 190, playbackRate: 2, nowMs: 1000,
    });
    expect(estimatePosition(s, 11000)).toBe(200);
  });

  it('recalibrate 重新打锚并 bump revision；end 会话停在当时位置', () => {
    const s = createListeningSession({
      ownerId: 'user-1', characterId: 'char-1', track,
      status: 'playing', positionSec: 10, nowMs: 1000,
    });
    const moved = recalibrateSession(s, { positionSec: 42, status: 'paused', nowMs: 5000 });
    expect(moved.positionSec).toBe(42);
    expect(moved.status).toBe('paused');
    expect(moved.updatedAt).toBe(5000);
    expect(moved.revision).toBe(2);
    const ended = endListeningSession(moved, 9000);
    expect(ended.status).toBe('ended');
    expect(estimatePosition(ended, 99000)).toBe(42);
  });

  it('recalibrate 不给 positionSec 时用估算值打锚', () => {
    const s = createListeningSession({
      ownerId: 'user-1', characterId: 'char-1', track,
      status: 'playing', positionSec: 10, nowMs: 1000,
    });
    const re = recalibrateSession(s, { status: 'paused', nowMs: 6000 });
    expect(re.positionSec).toBeCloseTo(15, 6);
  });
});

describe('IFrame 错误码', () => {
  it('100 / 101 / 150 / 153 / 5 / 2 都有可读提示，未知码带码号', () => {
    expect(youtubeIframeErrorMessage(100)).toContain('100');
    expect(youtubeIframeErrorMessage(101)).toContain('禁止');
    expect(youtubeIframeErrorMessage(150)).toContain('禁止');
    expect(youtubeIframeErrorMessage(153)).toContain('153');
    expect(youtubeIframeErrorMessage(5)).toContain('5');
    expect(youtubeIframeErrorMessage(2)).toContain('2');
    expect(youtubeIframeErrorMessage(999)).toContain('999');
  });
});

describe('聊天链接 → YouTube 视频 id', () => {
  it('watch / youtu.be / shorts / embed / live / music 都能取', () => {
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ?feature=share')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=x')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('来听这首 https://youtu.be/dQw4w9WgXcQ 很好听')).toBe('dQw4w9WgXcQ');
  });

  it('不是 YouTube 链接、id 不够 11 位、或更长的 token 都不取', () => {
    expect(extractYouTubeVideoId('https://www.bilibili.com/video/BV1xx411c7mD')).toBeNull();
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=short')).toBeNull();
    // 12 位 token 不能只截前 11 位
    expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ1')).toBeNull();
    expect(extractYouTubeVideoId('')).toBeNull();
  });

  it('网页卡片 → 可播放曲目：标题/作者/封面取卡片上的；非 YouTube → null', () => {
    const track = youtubeTrackFromWebpage({
      url: 'https://youtu.be/dQw4w9WgXcQ',
      title: 'Rick Astley - Never Gonna Give You Up',
      image: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      video: { authorName: 'Rick Astley' },
    });
    expect(track).toMatchObject({
      id: 'yt:dQw4w9WgXcQ',
      source: 'youtube',
      title: 'Rick Astley - Never Gonna Give You Up',
      artist: 'Rick Astley',
      videoId: 'dQw4w9WgXcQ',
    });
    // finalUrl 优先于 url；没标题用占位
    expect(youtubeTrackFromWebpage({
      url: 'https://example.com/x',
      finalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    })?.title).toBe('YouTube 视频');
    expect(youtubeTrackFromWebpage({ url: 'https://example.com/x', title: '不是视频' })).toBeNull();
    expect(youtubeTrackFromWebpage(null)).toBeNull();
  });
});
