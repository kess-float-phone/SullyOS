/**
 * T-58 補強：App 關著、快照的 weatherText 過期後，LINE Worker 自己取天氣。
 * 取數與成段沿用原生 utils/realtimeWorldCore（App 聊天、AMSG 到點生成用的同一份）；
 * 快取期限照 AMSG realtimeWorld：同城同源 30 分內重用，取不到時舊讀數最多再撐 3 小時，再舊就不提。
 * 只用免費源（不經手 OpenWeatherMap Key）；呼叫方只在她本人的 1 對 1 呼叫。
 */
import { fetchWeatherWithFallback, normalizeFreeWeatherSource, renderRealtimeWorldBlock } from '../../../utils/realtimeWorldCore';
import { refreshTaiwanAlerts, renderTaiwanAlerts, resolveTaiwanCounty, taiwanAlertLines, type TaiwanAlertSnapshot } from '../../../utils/taiwanAlerts';
import { cleanOwnWeather, cleanWeatherPlaceName, nameWeatherPlace, weatherPlaceNote } from '../../../utils/characterWeather';
import type { WeatherData } from '../../../utils/realtimeWorldCore';
import type { SqlExecutor } from './db';
import type { LineSnapshot } from './types';

type Weather = NonNullable<LineSnapshot['weatherText']>;

const TTL_MS = 30 * 60_000;
const FALLBACK_MAX_AGE_MS = 3 * 60 * 60_000;
/** LINE 回覆還要等模型，取數最多等這麼久，拉不到就這輪不帶。 */
const FETCH_BUDGET_MS = 5_000;

interface Reading { data: WeatherData; fetchedAt: number; maxAge: number }
/** 只放在這個 isolate 的記憶體，不寫 D1（正式結構不為快取加表）。isolate 換掉就重取一次。 */
const MAX_ENTRIES = 50;
const caches = new WeakMap<object, Map<string, Reading>>();
const alertCaches = new WeakMap<object, TaiwanAlertSnapshot>();

const withBudget = async <T>(job: Promise<T>, fallback: T): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([job.catch(() => fallback), new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), FETCH_BUDGET_MS); })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
};

/** 一個城市的讀數：記憶體快取或現取，取不到時舊讀數撐到期限。 */
async function readCity(db: SqlExecutor, city: string, freeSource: ReturnType<typeof normalizeFreeWeatherSource>, now: number): Promise<Reading | undefined> {
  if (!city) return undefined;
  const key = JSON.stringify([city, freeSource]);
  let cache = caches.get(db);
  if (!cache) caches.set(db, cache = new Map());
  const cached = cache.get(key);
  if (cached && now - cached.fetchedAt < TTL_MS && cached.fetchedAt <= now) return { ...cached, maxAge: TTL_MS };
  const data = await withBudget(fetchWeatherWithFallback(city, undefined, freeSource), null);
  if (data) {
    if (cache.size >= MAX_ENTRIES) cache.clear();
    const fresh = { data, fetchedAt: now, maxAge: TTL_MS };
    cache.set(key, fresh);
    return fresh;
  }
  return cached && cached.fetchedAt <= now && now - cached.fetchedAt <= FALLBACK_MAX_AGE_MS
    ? { ...cached, maxAge: FALLBACK_MAX_AGE_MS } : undefined;
}

/** 天氣加上她所在地生效中的台灣災害警報。警報另外抓：快照的天氣字最多兩小時舊，警報不能跟著舊。 */
export async function resolveLineWeather(db: SqlExecutor, snapshot: LineSnapshot, now: number): Promise<Weather | undefined> {
  const source = snapshot.weatherSource;
  const wanted = source?.alerts === true && typeof source.city === 'string' && !!resolveTaiwanCounty(source.city);
  const [weather, snap] = await Promise.all([
    resolveWeatherText(db, snapshot, now),
    wanted ? withBudget(refreshTaiwanAlerts(alertCaches.get(db), now), null) : null,
  ]);
  if (!snap) return weather;
  alertCaches.set(db, snap);
  const lines = taiwanAlertLines(snap.alerts, source?.city, cleanWeatherPlaceName(source?.name), now);
  const alertText = renderTaiwanAlerts(lines);
  if (!alertText) return weather;
  return weather ? { ...weather, text: `${weather.text}\n\n${alertText}` }
    : { text: alertText, fetchedAt: now, expiresAt: Math.min(...lines.map(line => line.expiresAt)) };
}

/** 快照的 weatherText 還有效就用它；否則看 weatherSource 取記憶體快取或現取。設定關掉（快照沒有 weatherSource）就不取。 */
async function resolveWeatherText(db: SqlExecutor, snapshot: LineSnapshot, now: number): Promise<Weather | undefined> {
  const fromApp = snapshot.weatherText;
  if (fromApp && Number(fromApp.expiresAt) > now && Number(fromApp.fetchedAt) <= now + 60_000) return fromApp;
  const source = snapshot.weatherSource;
  const city = typeof source?.city === 'string' ? source.city.trim().slice(0, 100) : '';
  const own = cleanOwnWeather(source?.own);
  const placeNote = weatherPlaceNote(source?.name, own?.name);
  if (!city && !own && !placeNote) return undefined;
  const freeSource = normalizeFreeWeatherSource(source?.freeSource);
  try {
    const [hers, his] = await Promise.all([readCity(db, city, freeSource, now), readCity(db, own?.city || '', freeSource, now)]);
    const used = [hers, his].flatMap(item => item ? [item] : []);
    // 沒查到天氣，稱呼照樣要交代，免得照舊對話說出真實城市。
    if (!used.length) return placeNote ? { text: placeNote, fetchedAt: now, expiresAt: now + 60_000 } : undefined;
    const text = renderRealtimeWorldBlock({
      weather: nameWeatherPlace(hers?.data ?? null, source?.name),
      ownWeather: nameWeatherPlace(his?.data ?? null, own?.name),
      placeNote: weatherPlaceNote(hers ? source?.name : '', his ? own?.name : ''),
    }).trim().slice(0, 1000);
    const fetchedAt = Math.min(...used.map(item => item.fetchedAt));
    if (text) return { text, fetchedAt, expiresAt: Math.min(...used.map(item => item.fetchedAt + item.maxAge)) };
  } catch (error) {
    console.warn('[sullyos-line] weather unavailable', String((error as Error)?.message || error).slice(0, 120));
  }
  return undefined;
}
