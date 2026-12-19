// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentPositionSmart } from './geo';
import { refreshUserLocation, saveUserLocationConfig } from './userLocation';
import { locatedCityName, WEATHER_CITY_LOCATED_EVENT } from './weatherFollowLocation';

vi.mock('./geo', async original => ({ ...await original<typeof import('./geo')>(), getCurrentPositionSmart: vi.fn() }));
const fix = { latitude: 25.0339, longitude: 121.5645, accuracy: 10 };
const cities: unknown[] = [];
const onCity = (event: Event) => { cities.push((event as CustomEvent).detail); };
const follow = (on: boolean) => localStorage.setItem('os_realtime_config', JSON.stringify({ weatherEnabled: true, weatherFollowLocation: on, weatherCity: '高雄市' }));

beforeEach(() => {
    localStorage.clear(); cities.length = 0;
    window.addEventListener(WEATHER_CITY_LOCATED_EVENT, onCity);
    vi.mocked(getCurrentPositionSmart).mockResolvedValue(fix as any);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ lookupSource: 'coordinates', countryName: '中華民國', principalSubdivision: '臺北市', city: '臺北市', locality: '信義區' }))));
});
afterEach(() => { window.removeEventListener(WEATHER_CITY_LOCATED_EVENT, onCity); vi.unstubAllGlobals(); });

describe('天氣城市跟隨真實定位', () => {
    it('開了才通知，而且只有城市名，沒有座標或行政區', async () => {
        saveUserLocationConfig({ enabled: true, regions: [] });
        follow(false); await refreshUserLocation(); expect(cities).toEqual([]);
        saveUserLocationConfig({ enabled: true, regions: [] });
        follow(true); await refreshUserLocation(); expect(cities).toEqual(['臺北市']);
    });
    it('在隱藏地點或定位關著：不查地圖、不更新城市', async () => {
        follow(true);
        saveUserLocationConfig({ enabled: true, regions: [{ id: 'home', name: '家', latitude: fix.latitude, longitude: fix.longitude, radiusKm: 3 }] });
        await refreshUserLocation();
        saveUserLocationConfig({ enabled: false, regions: [] });
        await refreshUserLocation();
        expect(cities).toEqual([]); expect(fetch).not.toHaveBeenCalled();
    });
    it('查不到：沿用上次的城市', async () => {
        follow(true); saveUserLocationConfig({ enabled: true, regions: [] });
        vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 500 })));
        await refreshUserLocation(); expect(cities).toEqual([]);
    });
    it('各服務的城市欄位；直轄市用省級名稱', () => {
        expect(locatedCityName('amap', { regeocode: { addressComponent: { province: '上海市', city: [] } } })).toBe('上海市');
        expect(locatedCityName('geoapify', { results: [{ town: '礁溪鄉', state: '宜蘭縣' }] })).toBe('礁溪鄉');
        expect(locatedCityName('basic', {})).toBe('');
    });
});
