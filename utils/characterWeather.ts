/** Manual weather cities are independent of device location and character timezones. */
export function cleanCharacterWeatherCities(value: unknown): Record<string, string> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([id, city]) => id && typeof city === 'string' && city.trim())
        .map(([id, city]) => [id, (city as string).trim().slice(0, 100)]));
}

/** 角色自己所在地的天氣：city 是實際查天氣的城市，name 是（可選）虛擬地名，提示詞只用它稱呼。 */
export interface OwnWeather { city: string; name?: string }
const placeText = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/[\r\n<>【】]/g, ' ').trim().slice(0, max) : '';
export const cleanWeatherPlaceName = (value: unknown) => placeText(value, 40);
export function cleanOwnWeather(value: unknown): OwnWeather | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const city = placeText((value as OwnWeather).city, 100), name = cleanWeatherPlaceName((value as OwnWeather).name);
    return city ? { city, ...(name ? { name } : {}) } : undefined;
}
/** 讀數照實，只換稱呼；沒填虛擬地名就原樣。 */
export function nameWeatherPlace<T extends { city: string }>(weather: T | null, name?: string): T | null {
    const label = cleanWeatherPlaceName(name);
    return weather && label ? { ...weather, city: label } : weather;
}

/** 逐角色另設城市時，預設城市的虛擬地名不套上去。 */
export function weatherForCharacter<T extends {weatherCity?: string; weatherCities?: Record<string, string>; weatherPlaceName?: string}>(config: T, charId?: string): T {
    const city = charId && Object.prototype.hasOwnProperty.call(config.weatherCities || {}, charId) ? config.weatherCities?.[charId] : undefined;
    return typeof city === 'string' && city.trim() ? {...config, weatherCity: city.trim().slice(0, 100), ...(config.weatherPlaceName ? {weatherPlaceName: undefined} : {})} : config;
}
