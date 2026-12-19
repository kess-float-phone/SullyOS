/**
 * T-58：LINE 快照的 weatherText——App 用原生天氣感知（設定、逐角色城市、天氣源、快取）
 * 算好的天氣段落，Worker 原樣拼進她本人的 1 對 1 提示詞，自己不查天氣。
 * 天氣感知關著、沒填城市或取不到就不帶；Worker 過了 expiresAt 就不提
 * （App 進背景後快照不一定來得及更新，設定關掉後的重傳也可能失敗）。
 */
import { cleanOwnWeather, cleanWeatherPlaceName, nameWeatherPlace, weatherForCharacter, weatherPlaceNote, type OwnWeather } from './characterWeather';
import { defaultRealtimeConfig, RealtimeContextManager, type RealtimeConfig } from './realtimeContext';
import { normalizeFreeWeatherSource, renderRealtimeWorldBlock, type FreeWeatherSource } from './realtimeWorldCore';

export interface LineWeather {
  /** 原生 renderRealtimeWorldBlock 只給天氣時的那一段。 */
  text: string;
  /** 這份讀數實際取得的時間（原生快取的時間，不是上傳時間），ms epoch。 */
  fetchedAt: number;
  /** 過了就不再拼進提示詞。 */
  expiresAt: number;
}

/** 讀數取得後多久還算數。 */
export const LINE_WEATHER_TTL_MS = 2 * 60 * 60 * 1000;

/** 同步服務沒有 OSContext 的 state，跟日記種類一樣讀已存的實時感知設定。 */
export function readStoredRealtimeConfig(): RealtimeConfig {
  try {
    const stored = JSON.parse(localStorage.getItem('os_realtime_config') || 'null');
    return stored && typeof stored === 'object' ? { ...defaultRealtimeConfig, ...stored } : defaultRealtimeConfig;
  } catch {
    return defaultRealtimeConfig;
  }
}

export async function buildLineWeather(
  characterId: string,
  config: RealtimeConfig = readStoredRealtimeConfig(),
  own?: OwnWeather,
): Promise<LineWeather | undefined> {
  const cfg = weatherForCharacter(config, characterId);
  if (!cfg.weatherEnabled) return undefined;
  const place = cleanOwnWeather(own);
  const [reading, ownReading] = await Promise.all([
    cfg.weatherCity?.trim() ? RealtimeContextManager.fetchWeatherReading(cfg).catch(() => null) : null,
    place ? RealtimeContextManager.fetchWeatherReading({ ...cfg, weatherCity: place.city }).catch(() => null) : null,
  ]);
  const times = [reading, ownReading].flatMap(item => item ? [item.fetchedAt] : []);
  if (!times.length) return undefined;
  const text = renderRealtimeWorldBlock({
    weather: nameWeatherPlace(reading?.data ?? null, cfg.weatherPlaceName),
    ownWeather: nameWeatherPlace(ownReading?.data ?? null, place?.name),
    placeNote: weatherPlaceNote(cfg.weatherPlaceName, place?.name),
  }).trim().slice(0, 1000);
  if (!text) return undefined;
  const fetchedAt = Math.min(...times);
  return { text, fetchedAt, expiresAt: fetchedAt + LINE_WEATHER_TTL_MS };
}

/** T-58 補強：讓 Worker 在 App 關著、weatherText 過期後自己取天氣。只帶城市與免費源，不帶 OpenWeatherMap Key。 */
export interface LineWeatherSource {
  city: string;
  freeSource: FreeWeatherSource;
  /** 帶上台灣災害警報（Worker 自己抓）。 */
  alerts?: boolean;
  /** 她所在地的虛擬地名。 */
  name?: string;
  /** 角色自己所在地（實際城市＋虛擬地名）。 */
  own?: OwnWeather;
}

export function buildLineWeatherSource(
  characterId: string,
  config: RealtimeConfig = readStoredRealtimeConfig(),
  ownIn?: OwnWeather,
): LineWeatherSource | undefined {
  const cfg = weatherForCharacter(config, characterId);
  const city = cfg.weatherCity?.trim().slice(0, 100) || '';
  const own = cleanOwnWeather(ownIn), name = cleanWeatherPlaceName(cfg.weatherPlaceName);
  if (!cfg.weatherEnabled || (!city && !own && !name)) return undefined;
  return { city, freeSource: normalizeFreeWeatherSource(cfg.weatherFreeSource), ...(cfg.weatherAlerts ? { alerts: true } : {}), ...(name ? { name } : {}), ...(own ? { own } : {}) };
}

