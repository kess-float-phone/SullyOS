import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB } from './db';
import { NotionManager } from './realtimeContext';
import { drainPendingDiaries, enqueuePendingDiary, isPendingDiaryQueued } from './pendingDiary';
import { applyLineNativeActions, readLineDiaryKind, type LineNativeAction } from './lineNativeActions';
import { __resetMusicActionMisses, peekMusicActionMiss } from './listenTogether';
import type { MusicActionHooks, MusicActionSnapshot } from './chatParser';
// applyLineNativeActions 用到才動態載入這兩個重模組；在收集階段先載好真模組，首次轉譯不算進第一條案例的逾時。
import './chatParser';
import './activeMsgRuntime';

const music = vi.hoisted(() => ({ hooks: null as unknown }));
vi.mock('../context/MusicContext', () => ({ loadMusicHooks: () => music.hooks }));

const NOTION = { notionEnabled: true, notionApiKey: 'fixture-key', notionDatabaseId: 'fixture-db' };
const at = 1_765_800_000_000;
const live: MusicActionSnapshot = { songId: 7, name: '晴天', artists: '周杰倫', album: '', albumPic: '', duration: 0, fee: 0, source: 'youtube', videoId: 'v7' };
let n = 0;
let charId = '';
const messages = () => DB.getMessagesByCharId(charId);
const queue = () => JSON.parse(localStorage.getItem('os_pending_diary_writes') || '[]') as Array<{ id: string }>;

beforeEach(async () => {
  charId = `line-native-${++n}`;
  await DB.saveCharacter({ id: charId, name: '夏以晝' } as never);
  localStorage.setItem('os_realtime_config', JSON.stringify(NOTION));
  localStorage.removeItem('os_pending_diary_writes');
  music.hooks = null;
  __resetMusicActionMisses();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('T-01-2 日記', () => {
  const diary: LineNativeAction = { type: 'diary', kind: 'notion', title: '海邊', mood: '開心', content: '她今天笑了很多次。' };

  it('排進原生待寫佇列寫進 Notion；寫失敗留著，重播不排第二份，寫成後不再寫', async () => {
    const write = vi.spyOn(NotionManager, 'createDiaryPage')
      .mockRejectedValueOnce(new Error('fixture: offline'))
      .mockResolvedValue({ success: true, message: 'ok' } as never);
    await applyLineNativeActions(charId, [diary], at, 'scope:1');
    await drainPendingDiaries(undefined); // 等前一輪排空跑完
    expect(queue()).toHaveLength(1);
    expect((await messages()).filter(m => m.role === 'system')).toEqual([]);
    // ACK 沒到、整批重播：佇列裡還是同一份，這次寫成。
    await applyLineNativeActions(charId, [diary], at, 'scope:1');
    await drainPendingDiaries(undefined);
    expect(queue()).toEqual([]);
    const notes = (await messages()).filter(m => m.role === 'system');
    expect(notes).toEqual([expect.objectContaining({ content: '📔 夏以晝写了一篇日记「海邊」' })]);
    expect(notes[0].metadata).toMatchObject({ source: 'line', lineAction: 'scope:1:0' });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][2]).toMatchObject({ title: '海邊', content: '她今天笑了很多次。', mood: '開心', characterName: '夏以晝' });
    // 寫成之後再重播：認得出做過了，不再排、不再寫。
    await applyLineNativeActions(charId, [diary], at, 'scope:1');
    await drainPendingDiaries(undefined);
    expect(queue()).toEqual([]);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('沒寫標題照原生補「角色名的日記 - 月/日」', async () => {
    const write = vi.spyOn(NotionManager, 'createDiaryPage').mockResolvedValue({ success: true, message: 'ok' } as never);
    await applyLineNativeActions(charId, [{ ...diary, title: '' }], at, 'scope:2');
    await drainPendingDiaries(undefined);
    const day = new Date(at);
    expect(write.mock.calls[0][2]).toMatchObject({ title: `夏以晝的日记 - ${day.getMonth() + 1}/${day.getDate()}` });
  });

  it('佇列寫不進去就丟錯（不確認收件），不會無聲丟掉', async () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('fixture: quota'); });
    await expect(applyLineNativeActions(charId, [diary], at, 'scope:3')).rejects.toThrow('待寫佇列');
  });

  it('兩路同時排空只寫一次', async () => {
    let release!: () => void;
    const write = vi.spyOn(NotionManager, 'createDiaryPage').mockImplementation(() => new Promise(resolve => {
      release = () => resolve({ success: true, message: 'ok' } as never);
    }));
    enqueuePendingDiary({ id: 'fixed', kind: 'notion', charId, charName: '夏以晝', title: 't', content: 'c' });
    enqueuePendingDiary({ id: 'fixed', kind: 'notion', charId, charName: '夏以晝', title: 't', content: 'c' });
    expect(queue()).toHaveLength(1);
    const a = drainPendingDiaries(NOTION as never);
    const b = drainPendingDiaries(NOTION as never);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    release();
    await Promise.all([a, b]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(isPendingDiaryQueued('fixed')).toBe(false);
  });

  it('快照帶的日記本種類：Notion 優先，都沒接不帶', async () => {
    expect(readLineDiaryKind()).toBe('notion');
    localStorage.setItem('os_realtime_config', JSON.stringify({ feishuEnabled: true, feishuAppId: 'a', feishuAppSecret: 'b', feishuBaseId: 'c', feishuTableId: 'd' }));
    expect(readLineDiaryKind()).toBe('feishu');
    localStorage.setItem('os_realtime_config', JSON.stringify({ notionEnabled: true }));
    expect(readLineDiaryKind()).toBeUndefined();
  });
});

describe('T-01-2 音樂', () => {
  const add: LineNativeAction = { type: 'music', verb: 'add_new', args: ['下雨天'], song: { title: '晴天', artists: '周杰倫' } };
  const makeHooks = (snapshot: MusicActionSnapshot | null) => {
    const addSong = vi.fn(async () => ({ playlistTitle: '下雨天', created: true }));
    const hooks: MusicActionHooks = {
      getListeningSnapshot: () => snapshot,
      joinListeningTogether: vi.fn(),
      addSongToCharPlaylist: addSong as never,
    };
    music.hooks = hooks;
    return { addSong, hooks };
  };
  const cards = async () => (await messages()).filter(m => m.type === 'music_card');

  it('她還在放同一首：照原生收進角色歌單、私聊留音樂卡；重播不重收', async () => {
    const { addSong } = makeHooks(live);
    await applyLineNativeActions(charId, [add], at, 'scope:4');
    expect(addSong).toHaveBeenCalledTimes(1);
    expect(addSong.mock.calls[0]).toEqual([charId, expect.objectContaining({ name: '晴天', videoId: 'v7' }), { kind: 'new', title: '下雨天', description: undefined }]);
    const [card] = await cards();
    expect(card.metadata).toMatchObject({ source: 'line', lineAction: 'scope:4:0', intent: 'add', addedToPlaylistTitle: '下雨天' });
    await applyLineNativeActions(charId, [add], at, 'scope:4');
    expect(addSong).toHaveBeenCalledTimes(1);
    expect(await cards()).toHaveLength(1);
  });

  it('她已經換歌：不收別首，記下沒做成讓角色下一輪更正', async () => {
    const { addSong } = makeHooks({ ...live, songId: 8, name: '七里香', videoId: 'v8' });
    await applyLineNativeActions(charId, [add], at, 'scope:5');
    expect(addSong).not.toHaveBeenCalled();
    expect(await cards()).toEqual([]);
    expect(peekMusicActionMiss(charId)?.reason).toContain('已經沒在放那首');
  });

  it('播放器不在（App 剛開還沒掛上）：不丟錯、不擋收件，記下沒做成', async () => {
    await expect(applyLineNativeActions(charId, [add], at, 'scope:6')).resolves.toBeUndefined();
    expect(await cards()).toEqual([]);
    expect(peekMusicActionMiss(charId)?.reason).toContain('播放器');
  });
});
