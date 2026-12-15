/**
 * 音乐工具命令回归：校验（未知工具 / 缺字段 / 类型不对一律拒绝）、
 * fenced 代码块提取、执行器七个工具的状态流转。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  __clearLastMusicSearch,
  __clearMusicToolLog,
  executeMusicToolCommand,
  extractMusicToolBlocks,
  getMusicToolLog,
  loadLastMusicSearch,
  parseMusicToolCommand,
  type MusicToolRuntime,
} from './musicTools';

describe('parseMusicToolCommand', () => {
  it('七个工具的合法命令都通过', () => {
    expect(parseMusicToolCommand({ tool: 'music_search', query: '晴天' })).toEqual({
      ok: true, command: { tool: 'music_search', query: '晴天' },
    });
    expect(parseMusicToolCommand({ tool: 'music_get_current_track' }).ok).toBe(true);
    expect(parseMusicToolCommand({ tool: 'music_invite_listening', charId: 'c1' }).ok).toBe(true);
    expect(parseMusicToolCommand({ tool: 'music_pause' }).ok).toBe(true);
    expect(parseMusicToolCommand({ tool: 'music_end_session' }).ok).toBe(true);
    const queued = parseMusicToolCommand({
      tool: 'music_queue_track',
      track: { videoId: 'a1', title: 'Song A', artist: 'Ch A', coverUrl: 'https://x/a.jpg', duration: 200 },
    });
    expect(queued).toEqual({
      ok: true,
      command: {
        tool: 'music_queue_track',
        track: { id: 'yt:a1', source: 'youtube', title: 'Song A', artist: 'Ch A', coverUrl: 'https://x/a.jpg', duration: 200, videoId: 'a1' },
      },
    });
    expect(parseMusicToolCommand({
      tool: 'music_suggest_track',
      track: { videoId: 'a1', title: 'Song A' },
    }).ok).toBe(true);
  });

  it('未知工具、缺字段、类型不对一律拒绝', () => {
    expect(parseMusicToolCommand({ tool: 'music_delete_everything' }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_search' }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_search', query: '   ' }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_search', query: 123 }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_invite_listening', charId: 123 }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_queue_track', track: { title: '没 videoId' } }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_queue_track', track: { videoId: 'a1' } }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_queue_track' }).ok).toBe(false);
    expect(parseMusicToolCommand('music_pause').ok).toBe(false);
    expect(parseMusicToolCommand(null).ok).toBe(false);
    expect(parseMusicToolCommand({}).ok).toBe(false);
  });

  it('query 超长拒绝', () => {
    expect(parseMusicToolCommand({ tool: 'music_search', query: 'x'.repeat(201) }).ok).toBe(false);
  });
});

describe('extractMusicToolBlocks', () => {
  it('抽出第一个块并从正文删掉；第二个块直接删不执行', () => {
    const content = '嗨\n```music-tool\n{"tool": "music_pause"}\n```\n再见\n```music-tool\n{"tool": "music_search", "query": "x"}\n```';
    const { cleaned, raws } = extractMusicToolBlocks(content);
    expect(raws).toEqual([{ tool: 'music_pause' }]);
    expect(cleaned).toBe('嗨\n\n再见');
    expect(cleaned).not.toContain('music-tool');
  });

  it('JSON 写坏了也只记一条解析失败，不抛错', () => {
    const { cleaned, raws } = extractMusicToolBlocks('x\n```music-tool\n{bad json\n```\ny');
    expect(raws).toHaveLength(1);
    expect((raws[0] as any).__parseError).toBe(true);
    expect(cleaned).toBe('x\n\ny');
  });

  it('没有块时原文不动', () => {
    const { cleaned, raws } = extractMusicToolBlocks('普通回复，没有工具');
    expect(cleaned).toBe('普通回复，没有工具');
    expect(raws).toEqual([]);
  });
});

const makeRuntime = (overrides: Partial<MusicToolRuntime> = {}): MusicToolRuntime => ({
  getCurrentTrack: () => ({ id: 'yt:a1', source: 'youtube', title: 'Song A', artist: 'Ch A', videoId: 'a1' }),
  getListeningSession: () => null,
  searchYouTube: vi.fn(async () => [{ videoId: 'a1', title: 'Song A', channelTitle: 'Ch A', coverUrl: '' }]),
  queueTrack: vi.fn(async () => true),
  inviteListening: vi.fn(),
  pausePlayback: vi.fn(),
  endListeningSession: vi.fn(),
  notify: vi.fn(),
  ...overrides,
});

describe('executeMusicToolCommand', () => {
  beforeEach(() => {
    __clearMusicToolLog();
    __clearLastMusicSearch();
  });

  it('music_search：搜完把结果存进 last search，状态 accepted → executed', async () => {
    const runtime = makeRuntime();
    const result = await executeMusicToolCommand({ tool: 'music_search', query: '晴天' }, runtime);
    expect(result).toEqual({ tool: 'music_search', status: 'executed', data: { count: 1 } });
    expect(runtime.searchYouTube).toHaveBeenCalledWith('晴天');
    expect(loadLastMusicSearch()?.query).toBe('晴天');
    expect(loadLastMusicSearch()?.items).toHaveLength(1);
    const log = getMusicToolLog();
    expect(log.map(e => e.status)).toEqual(['accepted', 'executed']);
  });

  it('music_search 失败：状态 failed，带原因', async () => {
    const runtime = makeRuntime({ searchYouTube: vi.fn(async () => { throw new Error('Key 无效'); }) });
    const result = await executeMusicToolCommand({ tool: 'music_search', query: '晴天' }, runtime);
    expect(result.status).toBe('failed');
    expect(result.detail).toBe('Key 无效');
    expect(getMusicToolLog().map(e => e.status)).toEqual(['accepted', 'failed']);
  });

  it('music_get_current_track：返回元数据，不含音频本身', async () => {
    const runtime = makeRuntime();
    const result = await executeMusicToolCommand({ tool: 'music_get_current_track' }, runtime);
    expect(result.status).toBe('executed');
    expect(result.data).toMatchObject({ title: 'Song A', source: 'youtube', videoId: 'a1' });
    expect(JSON.stringify(result.data)).not.toContain('audio');
  });

  it('music_invite_listening：charId 可省（调用方填），执行时没给就失败', async () => {
    expect(parseMusicToolCommand({ tool: 'music_invite_listening' })).toEqual({
      ok: true, command: { tool: 'music_invite_listening' },
    });
    const runtime = makeRuntime();
    const result = await executeMusicToolCommand({ tool: 'music_invite_listening' }, runtime);
    expect(result.status).toBe('failed');
    expect(runtime.inviteListening).not.toHaveBeenCalled();
  });

  it('music_invite_listening：没在放歌时失败，不调 runtime', async () => {
    const runtime = makeRuntime({ getCurrentTrack: () => null });
    const result = await executeMusicToolCommand({ tool: 'music_invite_listening', charId: 'c1' }, runtime);
    expect(result.status).toBe('failed');
    expect(runtime.inviteListening).not.toHaveBeenCalled();
  });

  it('music_queue_track：autoplay=true；music_suggest_track：autoplay=false', async () => {
    const runtime = makeRuntime();
    const track = { id: 'yt:b2', source: 'youtube' as const, title: 'Song B', artist: 'Ch B', videoId: 'b2' };
    await executeMusicToolCommand({ tool: 'music_queue_track', track }, runtime);
    expect(runtime.queueTrack).toHaveBeenCalledWith(track, { autoplay: true });
    await executeMusicToolCommand({ tool: 'music_suggest_track', track }, runtime);
    expect(runtime.queueTrack).toHaveBeenCalledWith(track, { autoplay: false });
  });

  it('music_pause / music_end_session 调对应 runtime', async () => {
    const runtime = makeRuntime();
    await executeMusicToolCommand({ tool: 'music_pause' }, runtime);
    await executeMusicToolCommand({ tool: 'music_end_session' }, runtime);
    expect(runtime.pausePlayback).toHaveBeenCalledTimes(1);
    expect(runtime.endListeningSession).toHaveBeenCalledTimes(1);
  });
});
