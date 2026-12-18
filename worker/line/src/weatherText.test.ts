// T-58：App 算好的天氣段落；Worker 只看新鮮度與期限，原樣拼進她本人的 1 對 1。
import { describe, expect, it } from 'vitest';
import { buildLineCharacterRequest, weatherTextBlock } from './context';
import type { LineCharacter, LineSnapshot } from './types';

const NOW = new Date('2026-12-18T21:00:00+08:00').getTime();
const weather = { text: '🌤️ 【台北实时天气】\n现在外面: 小雨，气温 18°C', fetchedAt: NOW - 20 * 60_000, expiresAt: NOW + 100 * 60_000 };
const snapshot: LineSnapshot = {
  version: 1, characterId: 'c1', snapshotVersion: 1, uploadedAt: NOW,
  char: { id: 'c1', name: '夏以晝', description: '' } as unknown as LineCharacter,
  user: { name: 'Kess' }, recentMessages: [], deviceTimeZone: 'Asia/Taipei', weatherText: weather,
};
const system = (options: Parameters<typeof buildLineCharacterRequest>[2]) =>
  String(buildLineCharacterRequest(snapshot, [{ role: 'user', content: '在嗎' }], { nowTs: NOW, ...options })[0].content);

describe('weatherTextBlock', () => {
  it('原樣帶 App 的段落，加上讀數多久前取得', () => {
    const block = weatherTextBlock(weather, NOW);
    expect(block.startsWith(weather.text)).toBe(true);
    expect(block).toContain('约 20 分钟前取得的天气读数');
  });
  it('到期就不提', () => {
    expect(weatherTextBlock(weather, weather.expiresAt)).not.toBe('');
    expect(weatherTextBlock(weather, weather.expiresAt + 1)).toBe('');
  });
  it('App 給的期限再長，讀數超過 6 小時也不提', () => {
    const long = { ...weather, expiresAt: weather.fetchedAt + 48 * 3_600_000 };
    expect(weatherTextBlock(long, weather.fetchedAt + 6 * 3_600_000)).not.toBe('');
    expect(weatherTextBlock(long, weather.fetchedAt + 6 * 3_600_000 + 1)).toBe('');
  });
  it('沒有、空字串、時間壞掉或在未來：不提', () => {
    expect(weatherTextBlock(undefined, NOW)).toBe('');
    expect(weatherTextBlock({ ...weather, text: '  ' }, NOW)).toBe('');
    expect(weatherTextBlock({ ...weather, fetchedAt: Number.NaN }, NOW)).toBe('');
    expect(weatherTextBlock({ ...weather, expiresAt: weather.fetchedAt }, NOW)).toBe('');
    expect(weatherTextBlock({ ...weather, fetchedAt: NOW + 5 * 60_000, expiresAt: NOW + 60 * 60_000 }, NOW)).toBe('');
  });
});

describe('buildLineCharacterRequest 的天氣', () => {
  it('呼叫方明確傳入才拼進私訊提示詞', () => {
    expect(system({ weather })).toContain('【台北实时天气】');
    expect(system({})).not.toContain('实时天气');
  });
  it('群組即使傳了也不帶', () => {
    expect(system({ group: true, weather })).not.toContain('实时天气');
  });
});
