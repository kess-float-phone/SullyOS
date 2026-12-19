/**
 * T-58：LINE 快照的 weatherText——App 用原生天氣感知（設定、逐角色城市、天氣源、快取）
 * 算好的天氣段落，Worker 原樣拼進她本人的 1 對 1 提示詞，自己不查天氣。
 * 天氣感知關著、沒填城市或取不到就不帶；Worker 過了 expiresAt 就不提
 * （App 進背景後快照不一定來得及更新，設定關掉後的重傳也可能失敗）。
 */
import { weatherForCharacter } from './characterWeather';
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

export const LINE_WEATHER_PLACE_NOTE = '（这是她所在地的天气，不是你那边的；别把它说成你自己身边的天气。）';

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
): Promise<LineWeather | undefined> {
  const cfg = weatherForCharacter(config, characterId);
  if (!cfg.weatherEnabled || !cfg.weatherCity?.trim()) return undefined;
  const reading = await RealtimeContextManager.fetchWeatherReading(cfg).catch(() => null);
  if (!reading) return undefined;
  const block = renderRealtimeWorldBlock({ weather: reading.data }).trim().slice(0, 900);
  if (!block) return undefined;
  // 預設城市是她填的所在地；替這個角色另外指定的城市不一定，照原樣只寫城市名。
  const text = cfg.weatherCity === config.weatherCity ? `${block}\n${LINE_WEATHER_PLACE_NOTE}` : block;
  return { text, fetchedAt: reading.fetchedAt, expiresAt: reading.fetchedAt + LINE_WEATHER_TTL_MS };
}

/** T-58 補強：讓 Worker 在 App 關著、weatherText 過期後自己取天氣。只帶城市與免費源，不帶 OpenWeatherMap Key。 */
export interface LineWeatherSource {
  city: string;
  freeSource: FreeWeatherSource;
}

export function buildLineWeatherSource(
  characterId: string,
  config: RealtimeConfig = readStoredRealtimeConfig(),
): LineWeatherSource | undefined {
  const cfg = weatherForCharacter(config, characterId);
  const city = cfg.weatherCity?.trim().slice(0, 100);
  if (!cfg.weatherEnabled || !city) return undefined;
  return { city, freeSource: normalizeFreeWeatherSource(cfg.weatherFreeSource) };
}

