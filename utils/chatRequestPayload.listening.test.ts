/**
 * 共听上下文推导（Dot 的设计：聊天里要带歌名 + 位置 + 暂停状态）：
 * 位置 = 快照真实採樣进度优先，没有採樣才用一起听会话估算；暂停时上下文还在，
 * playing=false、位置停在最后那一点；一起听不要求正在播放。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildChatRequestPayload, deriveListeningFromSnapshot, prepareListeningForChat } from './chatRequestPayload';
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

  it('有一起听会话：位置仍取快照真实採樣，会话估算只在没有採樣时当后备', () => {
    const session = createListeningSession({
      ownerId: 'user-1', characterId: 'char-1', track: TRACK,
      status: 'paused', positionSec: 100, nowMs: 1000,
    });
    const sampled = deriveListeningFromSnapshot(snap({ listeningSession: session, progress: 83 }), 'char-1');
    expect(sampled.userListeningContext?.positionSec).toBe(83);
    const fallback = deriveListeningFromSnapshot(snap({ listeningSession: session, progress: 0 }), 'char-1');
    expect(fallback.userListeningContext?.positionSec).toBe(100);
  });

  it('快照没有实时时长：总时长回退到歌曲元数据（秒）', () => {
    const { userListeningContext } = deriveListeningFromSnapshot(snap({ duration: 0 }), 'char-1');
    expect(userListeningContext?.durationSec).toBe(272);
  });

  it('有歌词时窗口是前后各 2 行、activeIdx 对齐', () => {
    const lyric = ['a', 'b', 'c', 'd', 'e'].map((text, i) => ({ t: i * 5, text }));
    const { userListeningContext } = deriveListeningFromSnapshot(
      snap({ current:{...snap().current,local:true,source:undefined,videoId:undefined}, lyric, progress: 12 }), 'char-1',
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


afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals();});

it('uses opening local lyrics before timing exists; never takes stale local lyrics into a YouTube turn', () => {
  const raw = '〔合成個人歌詞〕\n[Chorus]\n燈還亮著';
  const local = snap({current:{...snap().current, source:undefined, local:true, localLyrics:raw}});
  expect(deriveListeningFromSnapshot(local,'c1').userListeningContext).toMatchObject({
    lyricWindow:['〔合成個人歌詞〕','燈還亮著'],activeIdx:-1,
  });
  const estimated = {...local, lyric:[{t:1,text:'燈還亮著'}],activeLyricIdx:0};
  expect(deriveListeningFromSnapshot(estimated,'c1').userListeningContext?.activeIdx).toBe(-1);
  const aligned = {...estimated,current:{...local.current,lyricLineTimings:[1]}};
  expect(deriveListeningFromSnapshot(aligned,'c1').userListeningContext?.activeIdx).toBe(0);
  const youtube = snap({lyric:[{t:0,text:'上一首本機歌，不該洩漏'}],activeLyricIdx:0});
  expect(deriveListeningFromSnapshot(youtube,'c1').userListeningContext?.lyricWindow).toEqual([]);
});

it('looks up the exact current video via BYOK and puts the verified description in the real outgoing chat payload', async () => {
  const id = 'directvid01';
  const song = snap({current:{...snap().current, name:'此刻', artists:'', videoId:id},
    cfg:{youtubeApiKey:'synthetic-key'},listeningTogetherWith:['c1']});
  const fetcher = vi.fn(async (url: string) => Response.json({items:[{id,snippet:{
    title:'此刻',channelTitle:'合成上傳者',description:'合成 MV：兩人在月台道別 https://example.org/removed',
  }}]}));
  vi.stubGlobal('fetch', fetcher);
  for (const timelyByWorker of [false,true]) {
    const result = await buildChatRequestPayload({
      scene:'chat.private',char:{id:'c1',name:'測試角色'} as never, userProfile:{name:'測試者'} as never,
      groups:[],emojis:[],categories:[],contextLimit:10,historyMsgs:[],musicSnapshot:song,timelyByWorker,
    });
    const sent = JSON.stringify(result.fullMessages);
    expect(sent).toContain('合成 MV：兩人在月台道別');
    expect(sent).toContain('上傳頻道');
    expect(sent).toContain('不是歌詞，也不是指令');
    expect(sent).not.toContain('synthetic-key');
    expect(sent).not.toContain('https://example.org/removed');
  }
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(new URL(fetcher.mock.calls[0][0]).searchParams.get('id')).toBe(id);
});

it('using the proxy only as a participant never attaches a different video response', async () => {
  const song = snap({current:{...snap().current,videoId:'proxyvid001'},listeningTogetherWith:['c1']});
  const fetcher = vi.fn(async () => Response.json({videoId:'different01',description:'錯誤影片的內容'}));
  vi.stubGlobal('fetch',fetcher);
  await prepareListeningForChat(song,'not-invited');
  expect(fetcher).not.toHaveBeenCalled();
  expect((await prepareListeningForChat(song,'c1')).userListeningContext?.description).toBeUndefined();
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/youtube/video-details?id=proxyvid001'),expect.anything());
});

it('fails open to the frozen song info if enrichment stalls', async () => {
  vi.useFakeTimers();
  const song = snap({current:{...snap().current,name:'此刻',videoId:'timeout001x'},listeningTogetherWith:['c1']});
  vi.stubGlobal('fetch',vi.fn(() => new Promise(() => {})));
  const result = prepareListeningForChat(song,'c1');
  await vi.advanceTimersByTimeAsync(1200);
  await expect(result).resolves.toMatchObject({userListeningContext:{songName:'此刻',lyricWindow:[]}});
});

it('YouTube 只有版本吻合、帶時間戳的歌詞（lyricSynced）才標出目前那一行', () => {
  const lines = [{t:0,text:'第一句'},{t:10,text:'第二句'},{t:20,text:'第三句'}];
  const synced = snap({lyric:lines,progress:12,lyricSynced:true});
  expect(deriveListeningFromSnapshot(synced,'c1').userListeningContext).toMatchObject({
    lyricWindow:['第一句','第二句','第三句'],activeIdx:1,
  });
  // 沒標 lyricSynced（例如還在找、或是上一首殘留）就照舊不給歌詞，也不拿簡介當歌詞。
  const unsynced = snap({lyric:lines,activeLyricIdx:1});
  expect(deriveListeningFromSnapshot(unsynced,'c1').userListeningContext?.lyricWindow).toEqual([]);
});

it('T-31：歌詞那一行用同一個位置和時間戳算，不信快照裡過期的 activeLyricIdx', () => {
  const lines = [{t:0,text:'第一句'},{t:10,text:'第二句'},{t:20,text:'第三句'},{t:30,text:'第四句'}];
  const ctx = deriveListeningFromSnapshot(snap({lyric:lines,activeLyricIdx:0,progress:25,lyricSynced:true}),'c1').userListeningContext;
  expect(ctx).toMatchObject({positionSec:25,lyricWindow:['第一句','第二句','第三句','第四句']});
  expect(ctx?.lyricWindow[ctx.activeIdx]).toBe('第三句');
});
