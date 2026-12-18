/**
 * 音乐工具命令回归：校验（未知工具 / 缺字段 / 类型不对一律拒绝）、
 * fenced 代码块提取、执行器七个工具的状态流转。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  __clearLastMusicSearch,
  __clearMusicToolLog,
  buildMusicPlaylistPrompt,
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
  searchYouTube: vi.fn(async () => [{ videoId: 'dQw4w9WgXcQ', title: 'Song A', channelTitle: 'Ch A', coverUrl: '' }]),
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
    const result = await executeMusicToolCommand({ tool: 'music_search', query: '晴天' }, runtime, 'c1');
    expect(result).toEqual({ tool: 'music_search', status: 'executed', data: { count: 1 } });
    expect(runtime.searchYouTube).toHaveBeenCalledWith('晴天');
    expect(loadLastMusicSearch('c1')?.query).toBe('晴天');
    expect(loadLastMusicSearch('c1')?.items).toHaveLength(1);
    const log = getMusicToolLog();
    expect(log.map(e => e.status)).toEqual(['accepted', 'executed']);
  });

  it('music_search 失败：状态 failed，带原因', async () => {
    const runtime = makeRuntime({ searchYouTube: vi.fn(async () => { throw new Error('Key 无效'); }) });
    const result = await executeMusicToolCommand({ tool: 'music_search', query: '晴天' }, runtime, 'c1');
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

  it('saves the first valid search result in one turn without starting playback', async () => {
    const saveSearchTrack = vi.fn(async () => ({ playlistTitle: 'Night', created: true }));
    const runtime = makeRuntime({ saveSearchTrack });
    const command = parseMusicToolCommand({
      tool: 'music_search_and_save', query: 'Song A Ch A', target: { kind: 'new', title: 'Night' },
    });
    if (!command.ok) throw new Error(command.error);
    expect(await executeMusicToolCommand(command.command, runtime, 'c1')).toMatchObject({
      status: 'executed', savedTrack: { playlistTitle: 'Night', created: true, item: {videoId:'dQw4w9WgXcQ'} },
    });
    expect(saveSearchTrack).toHaveBeenCalledWith(expect.objectContaining({ title: 'Song A', channelTitle: 'Ch A' }), {kind:'new',title:'Night'});
    expect(runtime.queueTrack).not.toHaveBeenCalled();
    expect(buildMusicPlaylistPrompt('c1')).toContain('"videoId":"dQw4w9WgXcQ"');
    expect(buildMusicPlaylistPrompt('c2')).not.toContain('dQw4w9WgXcQ');
  });

  it('rejects unauthorized actors, guessed/expired results and commands aimed at another character', async () => {
    expect(parseMusicToolCommand({tool:'music_save_search_result',videoId:'bad'}).ok).toBe(false);
    expect(parseMusicToolCommand({tool:'music_search_and_save',query:'song',charId:'c2'}).ok).toBe(false);
    const saveSearchTrack = vi.fn(async () => ({playlistTitle:'Night',created:false}));
    const runtime = makeRuntime({ saveSearchTrack });
    const search = {tool:'music_search',query:'Song A'} as const;
    const add = {tool:'music_save_search_result',videoId:'dQw4w9WgXcQ'} as const;
    expect((await executeMusicToolCommand(search, runtime)).status).toBe('failed');
    expect(runtime.searchYouTube).not.toHaveBeenCalled();
    await executeMusicToolCommand(search, runtime, 'c1');
    expect((await executeMusicToolCommand(add, runtime, 'c2')).status).toBe('failed');
    expect((await executeMusicToolCommand({...add,videoId:'AbcDefGhI_1'}, runtime, 'c1')).status).toBe('failed');
    expect(saveSearchTrack).not.toHaveBeenCalled();
    expect((await executeMusicToolCommand(add, runtime, 'c1')).status).toBe('executed');
    const now = vi.spyOn(Date,'now').mockReturnValue(Date.now() + 10 * 60_000);
    try { expect((await executeMusicToolCommand(add, runtime, 'c1')).status).toBe('failed'); }
    finally { now.mockRestore(); }
    expect(saveSearchTrack).toHaveBeenCalledTimes(1);
  });

  it('does not announce a save if no search result exists or the storage rejects it', async () => {
    const saveSearchTrack = vi.fn(async () => null);
    const noHits = makeRuntime({ searchYouTube: vi.fn(async () => []), saveSearchTrack });
    const command = {tool:'music_search_and_save',query:'none'} as const;
    expect(await executeMusicToolCommand(command,noHits,'c1')).not.toHaveProperty('savedTrack');
    expect(saveSearchTrack).not.toHaveBeenCalled();
    expect(await executeMusicToolCommand(command,makeRuntime({saveSearchTrack}),'c1')).toMatchObject({status:'failed'});
    expect(saveSearchTrack).toHaveBeenCalledTimes(1);
  });

  it('prefers the newer search even if an older request finishes late', async () => {
    let release: (() => void) | undefined;
    const older = makeRuntime({searchYouTube: vi.fn(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      return [{videoId:'AbcDefGhI_1',title:'Old',channelTitle:'Old',coverUrl:''}];
    })});
    const oldTask = executeMusicToolCommand({tool:'music_search',query:'older'},older,'c1');
    await executeMusicToolCommand({tool:'music_search',query:'newest'},makeRuntime(),'c1');
    release!();
    expect((await oldTask).status).toBe('failed');
    expect(loadLastMusicSearch('c1')?.query).toBe('newest');
  });

  it('music_pause / music_end_session 调对应 runtime', async () => {
    const runtime = makeRuntime();
    await executeMusicToolCommand({ tool: 'music_pause' }, runtime);
    await executeMusicToolCommand({ tool: 'music_end_session' }, runtime);
    expect(runtime.pausePlayback).toHaveBeenCalledTimes(1);
    expect(runtime.endListeningSession).toHaveBeenCalledTimes(1);
  });
});

describe('T-34 擴充：角色自己挑歌放、請她挑', () => {
  beforeEach(() => { __clearMusicToolLog(); __clearLastMusicSearch(); });

  it('三個新工具的命令驗證：缺欄位、亂填 videoId、帶 charId 一律拒絕', () => {
    expect(parseMusicToolCommand({ tool: 'music_search_and_play', query: '下雨天的歌' })).toEqual({ ok: true, command: { tool: 'music_search_and_play', query: '下雨天的歌' } });
    expect(parseMusicToolCommand({ tool: 'music_play', videoId: 'dQw4w9WgXcQ' })).toEqual({ ok: true, command: { tool: 'music_play', videoId: 'dQw4w9WgXcQ' } });
    expect(parseMusicToolCommand({ tool: 'music_offer_pick' })).toEqual({ ok: true, command: { tool: 'music_offer_pick' } });
    expect(parseMusicToolCommand({ tool: 'music_search_and_play' }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_play', videoId: 'short' }).ok).toBe(false);
    expect(parseMusicToolCommand({ tool: 'music_offer_pick', charId: 'other' }).ok).toBe(false);
  });

  it('搜尋後直接放：放搜到的第一首，並把角色加進一起聽', async () => {
    const runtime = makeRuntime({ listenTogetherOnTrack: vi.fn() });
    const result = await executeMusicToolCommand({ tool: 'music_search_and_play', query: '晴天' }, runtime, 'c1');
    expect(result.status).toBe('executed');
    expect(result.playedTrack).toMatchObject({ videoId: 'dQw4w9WgXcQ', title: 'Song A' });
    expect(runtime.queueTrack).toHaveBeenCalledWith(expect.objectContaining({ videoId: 'dQw4w9WgXcQ' }), { autoplay: true });
    expect(runtime.listenTogetherOnTrack).toHaveBeenCalledWith('c1', expect.objectContaining({ videoId: 'dQw4w9WgXcQ' }));
  });

  it('搜尋後直接放：搜不到或放不起來就失敗，不加入一起聽', async () => {
    const empty = makeRuntime({ searchYouTube: vi.fn(async () => []), listenTogetherOnTrack: vi.fn() });
    expect((await executeMusicToolCommand({ tool: 'music_search_and_play', query: 'x' }, empty, 'c1')).status).toBe('failed');
    const broken = makeRuntime({ queueTrack: vi.fn(async () => false), listenTogetherOnTrack: vi.fn() });
    expect((await executeMusicToolCommand({ tool: 'music_search_and_play', query: 'x' }, broken, 'c1')).status).toBe('failed');
    expect(empty.listenTogetherOnTrack).not.toHaveBeenCalled();
    expect(broken.listenTogetherOnTrack).not.toHaveBeenCalled();
  });

  it('music_play：可以放上一輪搜到的、或自己歌單裡的；猜的 videoId 不放', async () => {
    const runtime = makeRuntime({
      listenTogetherOnTrack: vi.fn(),
      findPlaylistTrack: vi.fn(async (_c: string, id: string) => id === 'PLAYLISTaaa'
        ? { id: 'yt:PLAYLISTaaa', source: 'youtube' as const, title: '歌單裡的歌', artist: '某人', videoId: 'PLAYLISTaaa' } : null),
    });
    await executeMusicToolCommand({ tool: 'music_search', query: '晴天' }, runtime, 'c1');
    expect((await executeMusicToolCommand({ tool: 'music_play', videoId: 'dQw4w9WgXcQ' }, runtime, 'c1')).playedTrack?.title).toBe('Song A');
    expect((await executeMusicToolCommand({ tool: 'music_play', videoId: 'PLAYLISTaaa' }, runtime, 'c1')).playedTrack?.title).toBe('歌單裡的歌');
    const guessed = await executeMusicToolCommand({ tool: 'music_play', videoId: 'GUESSEDzzzz' }, runtime, 'c1');
    expect(guessed.status).toBe('failed');
    expect(guessed.detail).toContain('不能猜');
    expect(runtime.queueTrack).toHaveBeenCalledTimes(2);
  });

  it('請她挑：記下等她選歌；沒有私聊角色時失敗', async () => {
    const runtime = makeRuntime({ offerPick: vi.fn() });
    expect((await executeMusicToolCommand({ tool: 'music_offer_pick' }, runtime, 'c1')).status).toBe('executed');
    expect(runtime.offerPick).toHaveBeenCalledWith('c1');
    expect((await executeMusicToolCommand({ tool: 'music_offer_pick' }, runtime)).status).toBe('failed');
  });

  it('Apple Music：角色不能替她放歌，只能請她挑', async () => {
    const runtime = makeRuntime({ onlineProvider: () => 'apple-music', listenTogetherOnTrack: vi.fn(), offerPick: vi.fn() });
    expect((await executeMusicToolCommand({ tool: 'music_search_and_play', query: '晴天' }, runtime, 'c1')).status).toBe('failed');
    expect(runtime.queueTrack).not.toHaveBeenCalled();
    expect((await executeMusicToolCommand({ tool: 'music_offer_pick' }, runtime, 'c1')).status).toBe('executed');
  });
});
