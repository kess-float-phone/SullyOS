// T-36：LINE 快照的 listeningNow 只帶歌名、歌手、是否一起聽與時間。
import { describe, expect, it } from 'vitest';
import { buildLineListeningNow } from './lineListeningNow';

const status = { songId: 7, title: ' 晴天\n(Live) ', artists: '周杰倫', playing: true, positionSec: 60, durationSec: 269, listeningWith: ['c1'], at: 1_000_000 };

describe('buildLineListeningNow', () => {
  it('在放：歌名壓成一行，推算開始與預計結束時間', () => {
    expect(buildLineListeningNow('c1', status)).toEqual({ title: '晴天 (Live)', artists: '周杰倫', together: true, startedAt: 940_000, endsAt: 1_209_000 });
  });
  it('沒和這個角色一起聽：together 為 false', () => {
    expect(buildLineListeningNow('c2', status)?.together).toBe(false);
  });
  it('暫停、沒歌或沒歌名：不帶', () => {
    expect(buildLineListeningNow('c1', { ...status, playing: false })).toBeUndefined();
    expect(buildLineListeningNow('c1', null)).toBeUndefined();
    expect(buildLineListeningNow('c1', { ...status, title: ' ' })).toBeUndefined();
  });
  it('不知道長度：不帶 endsAt；沒歌手：不帶 artists', () => {
    expect(buildLineListeningNow('c1', { ...status, durationSec: 0, artists: '' })).toEqual({ title: '晴天 (Live)', together: true, startedAt: 940_000 });
  });
});
