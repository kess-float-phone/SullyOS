/**
 * T-58 補強：App 關著、快照的 weatherText 過期後，LINE Worker 自己取天氣。
 * 取數與成段沿用原生 utils/realtimeWorldCore（App 聊天、AMSG 到點生成用的同一份）；
 * 快取期限照 AMSG realtimeWorld：同城同源 30 分內重用，取不到時舊讀數最多再撐 3 小時，再舊就不提。
 * 只用免費源（不經手 OpenWeatherMap Key）；呼叫方只在她本人的 1 對 1 呼叫。
 */
import { fetchWeatherWithFallback, normalizeFreeWeatherSource, renderRealtimeWorldBlock } from '../../../utils/realtimeWorldCore';
import type { SqlExecutor } from './db';
import type { LineSnapshot } from './types';

type Weather = NonNullable<LineSnapshot['weatherText']>;

const TTL_MS = 30 * 60_000;
const FALLBACK_MAX_AGE_MS = 3 * 60 * 60_000;
/** LINE 回覆還要等模型，取數最多等這麼久，拉不到就這輪不帶。 */
const FETCH_BUDGET_MS = 5_000;

const ready = new WeakMap<object, Promise<void>>();
const ensureTable = (db: SqlExecutor) => {
  let p = ready.get(db);
  if (!p) {
    p = db.prepare(`CREATE TABLE IF NOT EXISTS line_weather_cache_v1 (
      key TEXT PRIMARY KEY, text TEXT NOT NULL, fetched_at INTEGER NOT NULL)`).bind().run().then(() => undefined);
    ready.set(db, p);
    void p.catch(() => ready.delete(db));
  }
  return p;
};

const withBudget = async <T>(job: Promise<T>, fallback: T): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([job.catch(() => fallback), new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), FETCH_BUDGET_MS); })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
};

const asWeather = (text: string, fetchedAt: number, maxAge: number): Weather => ({ text, fetchedAt, expiresAt: fetchedAt + maxAge });

/** 快照的 weatherText 還有效就用它；否則看 weatherSource 取 D1 快取或現取。設定關掉（快照沒有 weatherSource）就不取。 */
export async function resolveLineWeather(db: SqlExecutor, snapshot: LineSnapshot, now: number): Promise<Weather | undefined> {
  const fromApp = snapshot.weatherText;
  if (fromApp && Number(fromApp.expiresAt) > now && Number(fromApp.fetchedAt) <= now + 60_000) return fromApp;
  const source = snapshot.weatherSource;
  const city = typeof source?.city === 'string' ? source.city.trim().slice(0, 100) : '';
  if (!city) return undefined;
  const freeSource = normalizeFreeWeatherSource(source?.freeSource);
  const key = JSON.stringify([city, freeSource]);
  try {
    await ensureTable(db);
    const cached = await db.prepare('SELECT text, fetched_at FROM line_weather_cache_v1 WHERE key = ?').bind(key)
      .first<{ text: string; fetched_at: number }>();
    if (cached && now - cached.fetched_at < TTL_MS && cached.fetched_at <= now) return asWeather(cached.text, cached.fetched_at, TTL_MS);
    const fresh = await withBudget(fetchWeatherWithFallback(city, undefined, freeSource), null);
    const text = fresh ? renderRealtimeWorldBlock({ weather: fresh }).trim().slice(0, 1000) : '';
    if (text) {
      await db.prepare(`INSERT INTO line_weather_cache_v1 (key, text, fetched_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET text = excluded.text, fetched_at = excluded.fetched_at`).bind(key, text, now).run();
      return asWeather(text, now, TTL_MS);
    }
    if (cached && cached.fetched_at <= now && now - cached.fetched_at <= FALLBACK_MAX_AGE_MS) {
      return asWeather(cached.text, cached.fetched_at, FALLBACK_MAX_AGE_MS);
    }
  } catch (error) {
    console.warn('[sullyos-line] weather unavailable', String((error as Error)?.message || error).slice(0, 120));
  }
  return undefined;
}
