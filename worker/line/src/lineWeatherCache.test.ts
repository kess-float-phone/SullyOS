import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqlExecutor } from './db';
import type { LineSnapshot } from './types';

const fetchWeather = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/realtimeWorldCore', async importOriginal => ({
  ...await importOriginal<typeof import('../../../utils/realtimeWorldCore')>(),
  fetchWeatherWithFallback: fetchWeather,
}));
import { resolveLineWeather } from './lineWeatherCache';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const now = Date.parse('2026-12-19T08:00:00+08:00');
const min = 60_000;
const reading = { temp: 18, feelsLike: 17, humidity: 70, description: '多雲', icon: '', city: '台北' };

function memoryDb(): SqlExecutor {
  const sqlite = new DatabaseSync(':memory:');
  return { prepare(sql) { const p = sqlite.prepare(sql); return { bind(...args: unknown[]) { return {
    async run() { return { success: true, meta: { changes: Number(p.run(...args as never[]).changes) } }; },
    async all<T>() { return { results: p.all(...args as never[]) as T[] }; },
    async first<T>() { return (p.get(...args as never[]) as T | undefined) ?? null; },
  }; } }; } };
}
const snap = (extra: Partial<LineSnapshot>): LineSnapshot => ({
  version: 1, characterId: 'c', snapshotVersion: 1, uploadedAt: now - 5 * 60 * min,
  char: { id: 'c', name: '角色' }, user: { name: 'O' }, recentMessages: [], ...extra,
});

describe('T-58 LINE weather after the App closes', () => {
  beforeEach(() => fetchWeather.mockReset());

  it('uses the App reading while it is valid and never fetches', async () => {
    const weatherText = { text: 'APP-WEATHER', fetchedAt: now - 10 * min, expiresAt: now + 60 * min };
    expect(await resolveLineWeather(memoryDb(), snap({ weatherText, weatherSource: { city: '台北', freeSource: 'wttr' } }), now)).toBe(weatherText);
    expect(fetchWeather).not.toHaveBeenCalled();
  });

  it('after the App reading expires, fetches with the native core once per 30 minutes per city and source', async () => {
    const db = memoryDb();
    const s = snap({ weatherText: { text: 'OLD', fetchedAt: now - 3 * 60 * min, expiresAt: now - 60 * min }, weatherSource: { city: '台北', freeSource: 'wttr' } });
    fetchWeather.mockResolvedValue(reading);
    const first = await resolveLineWeather(db, s, now);
    expect(fetchWeather).toHaveBeenCalledWith('台北', undefined, 'wttr');
    expect(first?.text).toContain('台北');
    expect(first?.text).toContain('多雲');
    expect(first).toMatchObject({ fetchedAt: now, expiresAt: now + 30 * min });
    expect((await resolveLineWeather(db, s, now + 20 * min))?.text).toBe(first?.text);
    expect(fetchWeather).toHaveBeenCalledTimes(1);
    await resolveLineWeather(db, snap({ weatherSource: { city: '台北', freeSource: 'open-meteo' } }), now + 20 * min);
    expect(fetchWeather).toHaveBeenCalledTimes(2);
  });

  it('fetches her city and his own city, names both by display name, and survives one side failing', async () => {
    fetchWeather.mockImplementation(async (city: string) => ({ ...reading, city }));
    const source = { city: '台北', freeSource: 'wttr' as const, name: '臨空', own: { city: '東京', name: '天行' } };
    const text = (await resolveLineWeather(memoryDb(), snap({ weatherSource: source }), now))?.text ?? '';
    expect(text).toContain('【对方所在地 · 臨空实时天气】');
    expect(text).toContain('【你自己所在地 · 天行实时天气】');
    expect(text).not.toMatch(/台北|東京/);
    fetchWeather.mockImplementation(async (city: string) => city === '東京' ? { ...reading, city } : null);
    const one = (await resolveLineWeather(memoryDb(), snap({ weatherSource: source }), now))?.text ?? '';
    expect(one).toContain('天行');
    expect(one).not.toContain('臨空');
  });

  it('a failed fetch keeps the last reading up to 3 hours, then says nothing', async () => {
    const db = memoryDb();
    const s = snap({ weatherSource: { city: '台北', freeSource: 'wttr' } });
    fetchWeather.mockResolvedValueOnce(reading);
    await resolveLineWeather(db, s, now);
    fetchWeather.mockResolvedValue(null);
    expect((await resolveLineWeather(db, s, now + 2 * 60 * min))?.fetchedAt).toBe(now);
    expect(await resolveLineWeather(db, s, now + 3 * 60 * min + 1)).toBeUndefined();
  });

  it('nothing when weather is off (no source in the latest snapshot) or the city is junk', async () => {
    expect(await resolveLineWeather(memoryDb(), snap({}), now)).toBeUndefined();
    expect(await resolveLineWeather(memoryDb(), snap({ weatherSource: { city: '  ', freeSource: 'wttr' } }), now)).toBeUndefined();
    expect(fetchWeather).not.toHaveBeenCalled();
  });
});

describe('LINE 的台灣災害警報', () => {
  it('開了就附在天氣後面，十分鐘內不重抓；沒開不抓', async () => {
    const cap = '<alert><status>Actual</status><msgType>Alert</msgType><expires>2026-12-19T12:00:00+08:00</expires><headline>大雨特報</headline><areaDesc>臺北市信義區</areaDesc></alert>';
    const fetchMock = vi.fn(async (url: string) => url.endsWith('.ashx')
      ? Response.json({ id: 'x', entry: { title: '降雨', author: { name: '中央氣象署' }, link: { '@href': 'https://alerts.ncdr.nat.gov.tw/Capstorage/a.cap' } } }) : new Response(cap));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const db = memoryDb();
      const weatherText = { text: 'APP-WEATHER', fetchedAt: now - 10 * min, expiresAt: now + 60 * min };
      const source = { city: '台北', freeSource: 'wttr' as const };
      await resolveLineWeather(db, snap({ weatherText, weatherSource: source }), now);
      expect(fetchMock).not.toHaveBeenCalled();
      const s = snap({ weatherText, weatherSource: { ...source, alerts: true } });
      const text = (await resolveLineWeather(db, s, now))?.text ?? '';
      expect(text).toMatch(/^APP-WEATHER[\s\S]*大雨特報/);
      await resolveLineWeather(db, s, now + 5 * min);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });
});
