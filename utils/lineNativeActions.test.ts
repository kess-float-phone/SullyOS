import { describe, expect, it } from 'vitest';
import { parseLineNativeActions } from './lineNativeActions';

describe('parseLineNativeActions', () => {
  it('收日期或日期＋時刻；壞的單筆丟掉，全壞或不是陣列當沒有', () => {
    expect(parseLineNativeActions([
      { type: 'add_event', title: ' 看海 ', date: '2027-01-09' },
      { type: 'add_event', title: '晚餐', date: '2027-01-09 19:30' },
      { type: 'add_event', title: '偷塞|標籤', date: '2027-01-09' },
      { type: 'add_event', title: '日期壞了', date: '明天' },
      { type: 'play_song', title: 'x', date: '2027-01-09' },
    ])).toEqual([
      { type: 'add_event', title: '看海', date: '2027-01-09' },
      { type: 'add_event', title: '晚餐', date: '2027-01-09 19:30' },
    ]);
    expect(parseLineNativeActions([{ type: 'add_event', title: '', date: '2027-01-09' }])).toBeUndefined();
    expect(parseLineNativeActions({ type: 'add_event' })).toBeUndefined();
    expect(parseLineNativeActions(undefined)).toBeUndefined();
  });

  it('最多 3 個', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ type: 'add_event', title: `第${i}`, date: '2027-01-09' }));
    expect(parseLineNativeActions(many)).toHaveLength(3);
  });
});
