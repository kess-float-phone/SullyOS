// @vitest-environment jsdom
// T-58：LINE 快照的天氣沿用原生天氣感知的開關、逐角色城市與快取。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchWeatherWithFallback = vi.hoisted(() => vi.fn());
vi.mock('./realtimeWorldCore', async importOriginal => {
  const actual = await importOriginal<typeof import('./realtimeWorldCore')>();
  return { ...actual, fetchWeatherWithFallback };
});

const reading = (city: string) => ({ city, temp: 18, feelsLike: 16, humidity: 80, description: '小雨', icon: '10d' });
const saveConfig = (config: Record<string, unknown>) => localStorage.setItem('os_realtime_config', JSON.stringify(config));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  fetchWeatherWithFallback.mockImplementation(async (city: string) => reading(city));
});
afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

describe('buildLineWeather', () => {
  it('天氣感知關著或沒存設定：不帶、也不查', async () => {
    const { buildLineWeather } = await import('./lineWeather');
    expect(await buildLineWeather('c1')).toBeUndefined();
    saveConfig({ weatherEnabled: false, weatherCity: '台北' });
    expect(await buildLineWeather('c1')).toBeUndefined();
    expect(fetchWeatherWithFallback).not.toHaveBeenCalled();
  });

  it('用這個角色的天氣城市，段落和原生聊天同一套措辞，期限是讀數後 2 小時', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    saveConfig({ weatherEnabled: true, weatherCity: '台北', weatherCities: { c2: '東京' } });
    const { buildLineWeather, LINE_WEATHER_TTL_MS } = await import('./lineWeather');
    const { renderRealtimeWorldBlock } = await import('./realtimeWorldCore');
    const tokyo = await buildLineWeather('c2');
    expect(fetchWeatherWithFallback.mock.calls[0][0]).toBe('東京');
    expect(tokyo).toEqual({ text: renderRealtimeWorldBlock({ weather: reading('東京') }), fetchedAt: 1_000_000, expiresAt: 1_000_000 + LINE_WEATHER_TTL_MS });
    expect((await buildLineWeather('c1'))?.text).toContain('【台北实时天气】');
  });

  it('她與角色各有所在地：分開標明，只用虛擬地名稱呼；Worker 拿到實際城市自己查', async () => {
    saveConfig({ weatherEnabled: true, weatherCity: '台北', weatherPlaceName: '臨空', weatherFreeSource: 'wttr' });
    const { buildLineWeather, buildLineWeatherSource } = await import('./lineWeather');
    const own = { city: '東京', name: '天行' };
    const text = (await buildLineWeather('c1', undefined, own))?.text ?? '';
    expect(text).toContain('【对方所在地 · 臨空实时天气】');
    expect(text).toContain('【你自己所在地 · 天行实时天气】');
    expect(text).not.toMatch(/台北|東京/);
    expect(fetchWeatherWithFallback.mock.calls.map(call => call[0]).sort()).toEqual(['台北', '東京'].sort());
    expect(buildLineWeatherSource('c1', undefined, own)).toEqual({ city: '台北', freeSource: 'wttr', name: '臨空', own });
    expect((await buildLineWeather('c1', undefined, { city: ' ' }))?.text).toContain('【臨空实时天气】');
  });

  it('快取內再取：同一份讀數、同一個取得時間，不重查', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    saveConfig({ weatherEnabled: true, weatherCity: '台北', cacheMinutes: 30 });
    const { buildLineWeather } = await import('./lineWeather');
    const first = await buildLineWeather('c1');
    vi.setSystemTime(1_000_000 + 10 * 60_000);
    expect(await buildLineWeather('c1')).toEqual(first);
    expect(fetchWeatherWithFallback).toHaveBeenCalledTimes(1);
  });

  it('取不到天氣：不帶', async () => {
    fetchWeatherWithFallback.mockResolvedValue(null);
    saveConfig({ weatherEnabled: true, weatherCity: '台北' });
    const { buildLineWeather } = await import('./lineWeather');
    expect(await buildLineWeather('c1')).toBeUndefined();
  });
});

describe('buildLineWeatherSource（T-58 補強）', () => {
  it('開著才帶逐角色城市與免費源，不帶 OpenWeatherMap Key', async () => {
    const { buildLineWeatherSource } = await import('./lineWeather');
    expect(buildLineWeatherSource('c1')).toBeUndefined();
    saveConfig({ weatherEnabled: true, weatherCity: '台北', weatherCities: { c1: '高雄' }, weatherApiKey: 'OWM-SECRET', weatherFreeSource: 'open-meteo' });
    expect(buildLineWeatherSource('c1')).toEqual({ city: '高雄', freeSource: 'open-meteo' });
    expect(buildLineWeatherSource('c2')).toEqual({ city: '台北', freeSource: 'open-meteo' });
    expect(JSON.stringify(buildLineWeatherSource('c1'))).not.toContain('OWM-SECRET');
    saveConfig({ weatherEnabled: false, weatherCity: '台北' });
    expect(buildLineWeatherSource('c1')).toBeUndefined();
  });
});
