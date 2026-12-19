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

export function cleanWeatherPlaceNames(value: unknown): Record<string, string> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).map(([id, name]) => [id, cleanWeatherPlaceName(name)]).filter(([id, name]) => id && name));
}

/** 填了虛擬地名就說死怎麼稱呼，跟這一輪有沒有查到天氣無關；真實城市名不寫進提示詞。 */
export function weatherPlaceNote(userName?: string, ownName?: string): string {
    const hers = cleanWeatherPlaceName(userName), his = cleanWeatherPlaceName(ownName);
    if (!hers && !his) return '';
    return `📍 【地名】${[his && `你現在在「${his}」`, hers && `對方現在在「${hers}」`].filter(Boolean).join('，')}。`
        + `提到${his && hers ? '這兩個地方' : '這個地方'}時只用這個名字。先前的對話、記憶或資料裡如果叫它別的城市名，那是舊稱呼，不要再說出口。`;
}

/** 每個角色可以各自設定「用戶在哪」：城市、虛擬地名都能只填一個，空白沿用預設。
 *  另設了城市卻沒另取名時，預設城市的虛擬地名不套上去。 */
export function weatherForCharacter<T extends {weatherCity?: string; weatherCities?: Record<string, string>; weatherPlaceName?: string; weatherPlaceNames?: Record<string, string>}>(config: T, charId?: string): T {
    const own = (map?: Record<string, string>) => charId && Object.prototype.hasOwnProperty.call(map || {}, charId) ? map?.[charId] : undefined;
    const rawCity = own(config.weatherCities), city = typeof rawCity === 'string' ? rawCity.trim().slice(0, 100) : '';
    const name = cleanWeatherPlaceName(own(config.weatherPlaceNames));
    if (!city && !name) return config;
    return {...config, ...(city ? {weatherCity: city} : {}), ...(name ? {weatherPlaceName: name} : city && config.weatherPlaceName ? {weatherPlaceName: undefined} : {})};
}
