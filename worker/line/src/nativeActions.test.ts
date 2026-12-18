import { describe, expect, it } from 'vitest';
import {
  formatLineNativeActions, LINE_NATIVE_ACTIONS_MAX, readLineNativeActions,
  splitLineNativeActions, withLineNativeActions,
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
    expect(r.actions.map(a => a.title)).toEqual(['A', 'B', 'C']);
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
    expect(stored).toBe(`愛你\n${formatLineNativeActions(actions)}`);
    expect(splitLineNativeActions(stored, true)).toEqual({ text: '愛你', actions });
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
