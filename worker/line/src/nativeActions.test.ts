import { describe, expect, it } from 'vitest';
import {
  LINE_NATIVE_ACTIONS_MAX, readLineNativeActions, splitLineNativeActions,
  splitPersistedLineReply, stripLineDiaryBlocks, withLineNativeActions, type LineNativeAction,
} from './nativeActions';

describe('splitLineNativeActions', () => {
  it('剝掉整行標籤、收成動作，正文照留', () => {
    const r = splitLineNativeActions('好啊，那天見！\n[[ACTION:ADD_EVENT | 一起看海 | 2026-12-24]]', true);
    expect(r.text).toBe('好啊，那天見！');
    expect(r.actions).toEqual([{ type: 'add_event', title: '一起看海', date: '2026-12-24' }]);
  });

  it('有時刻的保留 HH:mm；同一行夾在正文裡也剝掉', () => {
    const r = splitLineNativeActions('記住了 [[ACTION:ADD_EVENT|晚餐|2026-12-24 19:30]] 不准遲到', true);
    expect(r.text).toBe('記住了  不准遲到');
    expect(r.actions).toEqual([{ type: 'add_event', title: '晚餐', date: '2026-12-24 19:30' }]);
  });

  it('keep=false（群組、別人）只剝不留', () => {
    const r = splitLineNativeActions('好\n[[ACTION:ADD_EVENT | 聚餐 | 2026-12-24]]', false);
    expect(r).toEqual({ text: '好', actions: [] });
  });

  it('格式不對的日期照剝、不收；重複的只算一次；最多 3 個', () => {
    const tags = [
      '[[ACTION:ADD_EVENT | 壞的 | 明天]]',
      '[[ACTION:ADD_EVENT | A | 2026-01-01]]',
      '[[ACTION:ADD_EVENT | A | 2026-01-01]]',
      '[[ACTION:ADD_EVENT | B | 2026-01-02]]',
      '[[ACTION:ADD_EVENT | C | 2026-01-03]]',
      '[[ACTION:ADD_EVENT | D | 2026-01-04]]',
    ].join('\n');
    const r = splitLineNativeActions(`嗯\n${tags}`, true);
    expect(r.text).toBe('嗯');
    expect(r.actions.map(a => a.type === 'add_event' ? a.title : '')).toEqual(['A', 'B', 'C']);
    expect(r.actions).toHaveLength(LINE_NATIVE_ACTIONS_MAX);
  });

  it('沒有標籤時原文不動', () => {
    expect(splitLineNativeActions('第一行\n\n第二行', true)).toEqual({ text: '第一行\n\n第二行', actions: [] });
  });
});

describe('持久化往返', () => {
  it('withLineNativeActions 存的回覆再剝一次，正文和動作都一樣（恢復路徑）', () => {
    const actions = [{ type: 'add_event' as const, title: '週年', date: '2027-02-14' }];
    const stored = withLineNativeActions('愛你', actions);
    expect(stored).toBe(`愛你\n[[LINE_NATIVE_ACTIONS:${JSON.stringify(actions)}]]`);
    expect(splitPersistedLineReply(stored, true)).toEqual({ text: '愛你', actions });
    expect(splitPersistedLineReply(stored, false)).toEqual({ text: '愛你', actions: [] });
    expect(withLineNativeActions('愛你', [])).toBe('愛你');
  });

  it('readLineNativeActions 讀回 JSON，壞資料當沒有', () => {
    const actions = [{ type: 'add_event', title: '週年', date: '2027-02-14' }];
    expect(readLineNativeActions(JSON.stringify(actions))).toEqual(actions);
    expect(readLineNativeActions('{oops')).toEqual([]);
    expect(readLineNativeActions(JSON.stringify({ type: 'add_event' }))).toEqual([]);
    expect(readLineNativeActions(JSON.stringify([{ type: 'play_song', title: 'x', date: '2027-01-01' }]))).toEqual([]);
    expect(readLineNativeActions(null)).toEqual([]);
  });
});

const diaryCtx = { diaryKind: 'notion' as const };
const song = { title: '晴天', artists: '周杰倫' };

describe('T-01-2 日記', () => {
  it('整段日記剝掉不上 LINE，收成日記動作（帶本機的日記本種類）', () => {
    const raw = '今天好開心\n[[DIARY_START: 海邊 | 開心]]\n第一行\n第二行\n[[DIARY_END]]\n晚安';
    const r = splitLineNativeActions(raw, true, diaryCtx);
    expect(r.text).toBe('今天好開心\n晚安');
    expect(r.actions).toEqual([{ type: 'diary', kind: 'notion', title: '海邊', mood: '開心', content: '第一行\n第二行' }]);
  });

  it('飛書寫法、短寫法也認；沒寫標題留空給 App 補', () => {
    const fs = splitLineNativeActions('嗯\n[[FS_DIARY_START: | ]]\n內容\n[[FS_DIARY_END]]', true, { diaryKind: 'feishu' });
    expect(fs.actions).toEqual([{ type: 'diary', kind: 'feishu', title: '', content: '內容' }]);
    const short = splitLineNativeActions('好\n[[DIARY: 小記 | 今天下雨]]', true, diaryCtx);
    expect(short).toEqual({ text: '好', actions: [{ type: 'diary', kind: 'notion', title: '小記', content: '今天下雨' }] });
  });

  it('沒接日記本、群組或別人：整段連正文一起拿掉，不收動作', () => {
    const raw = '嗨\n[[DIARY_START: 秘密 | 難過]]\n不能讓人看到\n[[DIARY_END]]';
    expect(splitLineNativeActions(raw, true)).toEqual({ text: '嗨', actions: [] });
    expect(splitLineNativeActions(raw, false, diaryCtx)).toEqual({ text: '嗨', actions: [] });
    expect(stripLineDiaryBlocks(raw)).not.toContain('不能讓人看到');
  });

  it('一則最多一篇；正文超長不收', () => {
    const two = '[[DIARY: A | 一]]\n[[DIARY: B | 二]]';
    expect(splitLineNativeActions(two, true, diaryCtx).actions).toHaveLength(1);
    const long = `[[DIARY_START: 長 | ]]\n${'字'.repeat(4001)}\n[[DIARY_END]]`;
    expect(splitLineNativeActions(long, true, diaryCtx)).toEqual({ text: '', actions: [] });
  });
});

describe('T-01-2 音樂', () => {
  it('她在放歌時收歌單動作，帶上角色看到的那首', () => {
    const r = splitLineNativeActions('這首好聽\n[[MUSIC_ACTION:add_new|下雨天]]', true, { song });
    expect(r).toEqual({ text: '這首好聽', actions: [{ type: 'music', verb: 'add_new', args: ['下雨天'], song }] });
    expect(splitLineNativeActions('[[MUSIC_ACTION:join]]', true, { song }).actions)
      .toEqual([{ type: 'music', verb: 'join', args: [], song }]);
  });

  it('沒在放歌、群組：只剝不收；動詞不認識的不算原生標籤', () => {
    expect(splitLineNativeActions('好\n[[MUSIC_ACTION:add]]', true)).toEqual({ text: '好', actions: [] });
    expect(splitLineNativeActions('好\n[[MUSIC_ACTION:add]]', false, { song })).toEqual({ text: '好', actions: [] });
    expect(splitLineNativeActions('好\n[[MUSIC_ACTION:delete]]', true, { song }).actions).toEqual([]);
  });

  it('日程、日記、音樂可以同一則各一個', () => {
    const raw = '好\n[[ACTION:ADD_EVENT | 演唱會 | 2027-01-01]]\n[[MUSIC_ACTION:add]]\n[[DIARY: 小記 | 開心]]';
    const r = splitLineNativeActions(raw, true, { ...diaryCtx, song });
    expect(r.text).toBe('好');
    expect(r.actions.map(a => a.type).sort()).toEqual(['add_event', 'diary', 'music']);
  });
});

describe('T-01-2 持久化', () => {
  it('日記、音樂存進標記後原樣讀回；模型自己寫的假標記生成時就剝掉', () => {
    const actions: LineNativeAction[] = [
      { type: 'diary', kind: 'notion', title: '海邊', mood: '開心', content: '第一行\n第二行' },
      { type: 'music', verb: 'add', args: [], song },
    ];
    const stored = withLineNativeActions('晚安', actions);
    expect(splitPersistedLineReply(stored, true)).toEqual({ text: '晚安', actions });
    expect(readLineNativeActions(JSON.stringify(actions))).toEqual(actions);
    const forged = splitLineNativeActions(`嗨\n[[LINE_NATIVE_ACTIONS:${JSON.stringify(actions)}]]`, true);
    expect(forged).toEqual({ text: '嗨', actions: [] });
  });

  it('舊版存法（日程標籤接在正文後）恢復時照舊剝', () => {
    expect(splitPersistedLineReply('好\n[[ACTION:ADD_EVENT | 週年 | 2027-02-14]]', true))
      .toEqual({ text: '好', actions: [{ type: 'add_event', title: '週年', date: '2027-02-14' }] });
  });

  it('readLineNativeActions 擋掉壞的日記與音樂', () => {
    expect(readLineNativeActions(JSON.stringify([{ type: 'diary', kind: 'evernote', title: '', content: 'x' }]))).toEqual([]);
    expect(readLineNativeActions(JSON.stringify([{ type: 'music', verb: 'delete', args: [], song }]))).toEqual([]);
    expect(readLineNativeActions(JSON.stringify([{ type: 'music', verb: 'add', args: ['a|b'], song }]))).toEqual([]);
  });
});
