/**
 * 共听上下文推导（Dot 的设计：聊天里要带歌名 + 位置 + 暂停状态）：
 * 位置 = 一起听会话估算优先，没有会话用快照实时进度；暂停时上下文还在，
 * playing=false、位置停在最后那一点；一起听不要求正在播放。
 */
import { describe, expect, it } from 'vitest';
import { deriveListeningFromSnapshot } from './chatRequestPayload';
import { createListeningSession, type MusicTrack } from './youtubeMusic';

const TRACK: MusicTrack = {
  id: 'yt:abc12345678', source: 'youtube', title: '沒有如果',
  artist: '梁靜茹', duration: 272, videoId: 'abc12345678',
};

const snap = (over: Record<string, unknown> = {}) => ({
  current: {
    id: -123, name: '沒有如果', artists: '梁靜茹', album: '', albumPic: '',
    duration: 272, fee: 0, source: 'youtube', videoId: 'abc12345678',
  },
  playing: true,
  lyric: [],
  activeLyricIdx: -1,
  listeningTogetherWith: [] as string[],
  cfg: { youtubeApiKey: '' },
  progress: 83,
  duration: 272,
  listeningSession: null,
  ...over,
} as any);

describe('deriveListeningFromSnapshot：歌名 + 位置 + 暂停状态', () => {
  it('正在播、没有会话：位置取快照实时进度，总时长取快照实时时长', () => {
    const { userListeningContext, isListeningTogether } = deriveListeningFromSnapshot(snap(), 'char-1');
    expect(userListeningContext).toMatchObject({
      songName: '沒有如果', artists: '梁靜茹',
      positionSec: 83, durationSec: 272, playing: true,
    });
    expect(isListeningTogether).toBe(false);
  });

  it('暂停时上下文还在：playing=false、位置停在最后那一点；一起听仍成立', () => {
    const { userListeningContext, isListeningTogether } = deriveListeningFromSnapshot(
      snap({ playing: false, listeningTogetherWith: ['char-1'] }), 'char-1',
    );
    expect(userListeningContext).toMatchObject({ positionSec: 83, playing: false });
    expect(isListeningTogether).toBe(true);
  });

  it('有一起听会话：位置用会话估算（暂停会话停在锚点）', () => {
    const session = createListeningSession({
      ownerId: 'user-1', characterId: 'char-1', track: TRACK,
      status: 'paused', positionSec: 100, nowMs: 1000,
    });
    const { userListeningContext } = deriveListeningFromSnapshot(
      snap({ listeningSession: session, progress: 83 }), 'char-1',
    );
    expect(userListeningContext?.positionSec).toBe(100);
  });

  it('快照没有实时时长：总时长回退到歌曲元数据（秒）', () => {
    const { userListeningContext } = deriveListeningFromSnapshot(snap({ duration: 0 }), 'char-1');
    expect(userListeningContext?.durationSec).toBe(272);
  });

  it('有歌词时窗口是前后各 2 行、activeIdx 对齐', () => {
    const lyric = ['a', 'b', 'c', 'd', 'e'].map((text, i) => ({ time: i * 5, text }));
    const { userListeningContext } = deriveListeningFromSnapshot(
      snap({ lyric, activeLyricIdx: 2 }), 'char-1',
    );
    expect(userListeningContext?.lyricWindow).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(userListeningContext?.activeIdx).toBe(2);
  });

  it('没有当前曲目：上下文为 null、一起听 false', () => {
    const { userListeningContext, isListeningTogether } = deriveListeningFromSnapshot(
      snap({ current: null }), 'char-1',
    );
    expect(userListeningContext).toBeNull();
    expect(isListeningTogether).toBe(false);
  });

  it('没快照：上下文为 null', () => {
    expect(deriveListeningFromSnapshot(null, 'char-1')).toEqual({
      userListeningContext: null, isListeningTogether: false,
    });
  });
});

describe('deriveListeningFromSnapshot：影片簡介進上下文', () => {
  it('YouTube 影片的簡介跟著進上下文，讓角色知道影片在講什麼', () => {
    const { userListeningContext } = deriveListeningFromSnapshot(
      snap({ current: { ...snap().current, description: '這支 MV 講一對戀人錯過之後的遺憾。' } }),
      'char-1',
    );
    expect(userListeningContext?.description).toBe('這支 MV 講一對戀人錯過之後的遺憾。');
  });

  it('超長簡介截到 500 字，免得撐爆 prompt', () => {
    const long = '啊'.repeat(800);
    const { userListeningContext } = deriveListeningFromSnapshot(
      snap({ current: { ...snap().current, description: long } }),
      'char-1',
    );
    expect(userListeningContext?.description).toHaveLength(500);
  });

  it('沒簡介時不帶 description 欄位', () => {
    const { userListeningContext } = deriveListeningFromSnapshot(snap(), 'char-1');
    expect(userListeningContext?.description).toBeUndefined();
  });
});
