/** 天氣城市跟隨真實定位：只取城市名，座標、街道、店名都不離開定位查詢那一步。 */
export const WEATHER_CITY_LOCATED_EVENT = 'user-weather-city-located';
/** 開著 App 時多久重新確認一次城市。 */
export const WEATHER_CITY_REFRESH_MS = 30 * 60 * 1000;

const firstText = (...values: unknown[]): string => {
    const hit = values.find((value): value is string => typeof value === 'string' && !!value.trim());
    return hit ? hit.replace(/[\r\n<>]/g, ' ').trim().slice(0, 100) : '';
};

/** 三種定位服務各自的城市欄位；直轄市沒有 city 時用省級名稱。 */
export function locatedCityName(provider: 'basic' | 'amap' | 'geoapify', data: any): string {
    if (provider === 'amap') {
        const place = data?.regeocode?.addressComponent;
        return firstText(place?.city, place?.province);
    }
    if (provider === 'geoapify') {
        const place = Array.isArray(data?.results) ? data.results[0] : undefined;
        return firstText(place?.city, place?.town, place?.county, place?.state);
    }
    return firstText(data?.city, data?.principalSubdivision);
}

export function weatherFollowsLocation(): boolean {
    try {
        const config = JSON.parse(localStorage.getItem('os_realtime_config') || 'null');
        return config?.weatherEnabled === true && config.weatherFollowLocation === true;
    } catch { return false; }
}

export function announceCity(city: string): void {
    if (city && typeof window !== 'undefined' && weatherFollowsLocation()) window.dispatchEvent(new CustomEvent(WEATHER_CITY_LOCATED_EVENT, { detail: city }));
}

/** 只在地點查詢成功後呼叫：隱藏地點、精度不足或失敗都走不到這裡，城市沿用上次的。 */
export function announceLocatedCity(provider: 'basic' | 'amap' | 'geoapify', data: unknown): void {
    announceCity(locatedCityName(provider, data));
}
