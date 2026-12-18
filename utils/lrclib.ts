/**
 * LRCLIB 歌詞查找（https://lrclib.net，免費、免 Key、開 CORS）。
 *
 * 只收帶時間戳的歌詞（syncedLyrics），而且歌名、歌手都對得上、時長和正在放的版本差不到 2 秒
 * 才自動用：判不準（歌手不同、MV 前奏、現場版、翻唱）就只列候選，交給使用者選版本或匯入 LRC，
 * 不把錯詞塞給角色。
 * 使用者選過的版本和匯入的 LRC 按曲目存本機（localStorage `sully_music_lyrics_v1`），
 * 下次播同一首直接用。見 docs/youtube-music.md「自動歌詞」。
 */

export const LRCLIB_BASE = 'https://lrclib.net';
// 瀏覽器不能改 User-Agent，LRCLIB 文件要網頁端改用這個標頭表明身分。
const CLIENT_HEADER = { 'Lrclib-Client': 'SullyOS (https://github.com/kess-float-phone/SullyOS)' };
const TIMEOUT_MS = 8000;
/** 自動採用的時長容差（秒），和 LRCLIB /api/get 的比對規則一致。 */
export const LYRIC_DURATION_TOLERANCE_SEC = 2;

export interface LrclibRecord {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  /** 秒 */
  duration: number;
  instrumental: boolean;
  syncedLyrics: string;
}

export interface LyricLookupResult {
  /** 版本吻合、帶時間戳，可以直接滾動 */
  match: LrclibRecord | null;
  /** 對不上時給使用者挑的帶時間戳版本（時長最接近的在前） */
  candidates: LrclibRecord[];
}

export class LyricLookupError extends Error {
  constructor(public kind: 'rate_limited' | 'network', message: string) { super(message); }
}

const NOISE = /\b(official|music\s*video|m\/?v|lyrics?|audio|video|visuali[sz]er|hd|hq|4k|1080p|live|remaster(ed)?)\b|官方|完整版|高音質|高音质|動態歌詞|动态歌词|歌詞|歌词|字幕|中字|首播/i;
const BRACKETS = /[\[(（【《「『][^\])）】》」』]*[\])）】》」』]/g;
/** 書名號／方括號那一段（歌名或歌詞 hook），不含一般括號。 */
const QUOTED = /[【《「『][^】》」』]*[】》」』]/g;

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
/** 「告白氣球 Love Confession」這種中英並列只留中日韓那段，給第二輪搜尋用。 */
export const cjkPart = (s: string): string => {
  if (!CJK.test(s) || !/[A-Za-z]{2,}/.test(s)) return s;
  return s.split(/\s+/).filter(w => CJK.test(w)).join(' ') || s;
};

const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s\-–—|｜:：,，]+|[\s\-–—|｜:：,，]+$/g, '').trim();

/** YouTube 頻道名裡不是歌手的部分（"- Topic"、"VEVO"、"Official"、"官方頻道"）。 */
export const cleanYouTubeChannel = (channel: string): string =>
  tidy((channel || '').replace(/\s*-\s*topic$/i, '').replace(/vevo$/i, '').replace(/\b(official|music)\b/gi, '').replace(/官方(頻道|频道)?/g, ''));

/**
 * 從 YouTube 影片標題猜歌名與歌手。只做常見格式：
 * 「歌手 - 歌名 (Official MV)」、「歌手【歌名】Official MV」、「歌名 | 歌手」；有破折號時以破折號為準，
 * 後面的書名號當歌詞 hook 拿掉；
 * 括號裡是 Official／MV／Lyrics 這類字就整段拿掉。猜不到歌手就用頻道名。
 */
export const guessSongFromYouTube = (title: string, channel: string): { track: string; artist: string } => {
  const raw = title || '';
  const fallbackArtist = cleanYouTubeChannel(channel);
  const stripped = tidy(raw.replace(BRACKETS, m => (NOISE.test(m) ? ' ' : m)).replace(/\b(official\s+(music\s+)?video|official\s+mv|lyric\s+video|m\/v)\b/gi, ' '));
  // 已經是「歌手 - 歌名」就信破折號那組；後面書名號裡多半是歌詞 hook（「死磕到底『我們能走到…』」），拿掉。
  const dash = stripped.split(/\s[-–—]\s/);
  if (dash.length >= 2) {
    const track = tidy(dash.slice(1).join(' - ').replace(QUOTED, ' '));
    const artist = tidy(dash[0].replace(QUOTED, ' '));
    if (track && artist) return { track, artist };
  }
  // 書名號／方括號裡不是雜訊字的，多半就是歌名（「周杰倫【告白氣球】Official MV」）。
  const quoted = [...raw.matchAll(/[【《「『]([^】》」』]+)[】》」』]/g)].map(m => tidy(m[1])).find(s => s && !NOISE.test(s));
  if (quoted) {
    const before = tidy(raw.slice(0, raw.search(/[【《「『]/)).replace(BRACKETS, ''));
    return { track: quoted, artist: before && !NOISE.test(before) ? before : fallbackArtist };
  }
  const bar = stripped.split(/\s*[|｜]\s*/);
  if (bar.length >= 2) return { track: tidy(bar[0]), artist: tidy(bar[1]) || fallbackArtist };
  return { track: stripped || tidy(raw), artist: fallbackArtist };
};

const toRecord = (value: any): LrclibRecord | null => {
  if (!value || typeof value.id !== 'number') return null;
  const synced = typeof value.syncedLyrics === 'string' ? value.syncedLyrics.trim() : '';
  if (!synced || value.instrumental === true) return null;
  return {
    id: value.id,
    trackName: String(value.trackName || value.name || ''),
    artistName: String(value.artistName || ''),
    albumName: String(value.albumName || ''),
    duration: Number(value.duration) || 0,
    instrumental: false,
    syncedLyrics: synced,
  };
};

async function lrclibGet(path: string, params: Record<string, string>, doFetch: typeof fetch): Promise<any> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await doFetch(`${LRCLIB_BASE}${path}?${new URLSearchParams(params)}`, { headers: CLIENT_HEADER, signal: abort.signal });
    if (res.status === 404) return null;
    if (res.status === 429) throw new LyricLookupError('rate_limited', '歌詞查得太頻繁，請稍後再試');
    if (!res.ok) throw new LyricLookupError('network', `歌詞服務回應 ${res.status}`);
    return await res.json();
  } catch (e) {
    if (e instanceof LyricLookupError) throw e;
    throw new LyricLookupError('network', '連不上歌詞服務');
  } finally {
    clearTimeout(timer);
  }
}

const closeEnough = (rec: LrclibRecord, durationSec: number) =>
  durationSec > 0 && Math.abs(rec.duration - durationSec) <= LYRIC_DURATION_TOLERANCE_SEC;

/** 比對用：全半形統一、去掉括號附註、標點和空白，英文轉小寫。 */
const nameKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(BRACKETS, ' ').replace(/[^\p{L}\p{N}]+/gu, '');
/** 「周杰倫 Jay Chou」這種中英並列只留英文那段（和 cjkPart 相對）。 */
const latinPart = (s: string): string => {
  if (!CJK.test(s) || !/[A-Za-z]{2,}/.test(s)) return s;
  return s.split(/\s+/).filter(w => !CJK.test(w)).join(' ') || s;
};
/**
 * 正規化後完整相等才算同名；部分相同（Daylight Again 對 Daylight、Band Alpha 對 Band A）或繁簡寫法不同都不算，
 * 交給使用者從候選挑。中英並列的查詢詞，整串、中日韓那段或英文那段任一段完整相等即可。
 */
const sameName = (recName: string, query: string) => {
  const target = nameKey(recName);
  if (!target) return false;
  return [query, cjkPart(query), latinPart(query)].some(q => nameKey(q) === target);
};
/** 歌名＋歌手＋時長都對上才算吻合；猜不到歌手就不自動用。 */
const isVerifiedMatch = (rec: LrclibRecord, track: string, artist: string, durationSec: number) =>
  closeEnough(rec, durationSec) && !!artist && sameName(rec.trackName, track) && sameName(rec.artistName, artist);

const lookupCache = new Map<string, LyricLookupResult>();
export const __clearLyricLookupCache = () => lookupCache.clear();

/**
 * 依歌名＋歌手＋時長找帶時間戳的歌詞：先 /api/get，沒有就 /api/search。
 * 不管哪條路，都要歌名、歌手、時長（±2 秒）全部對上才算 match；其餘帶時間戳的當候選。
 * 沒有時長（還沒讀到）或猜不到歌手就不自動採用，只回候選。
 */
export async function findSyncedLyrics(
  query: { track: string; artist: string; durationSec: number },
  doFetch: typeof fetch = fetch,
): Promise<LyricLookupResult> {
  const track = query.track.trim();
  const artist = query.artist.trim();
  const durationSec = Math.round(query.durationSec || 0);
  if (!track) return { match: null, candidates: [] };
  // 同一首重載（暫停後重播、切頁）不重查；出錯不記，下次再試。
  const cacheKey = `${track}\n${artist}\n${durationSec}`;
  const cached = lookupCache.get(cacheKey);
  if (cached) return cached;
  const result = await lookupUncached(track, artist, durationSec, doFetch);
  if (lookupCache.size >= 100) lookupCache.delete(lookupCache.keys().next().value!);
  lookupCache.set(cacheKey, result);
  return result;
}

async function lookupUncached(track: string, artist: string, durationSec: number, doFetch: typeof fetch): Promise<LyricLookupResult> {
  if (artist && durationSec >= 1 && durationSec <= 3600) {
    const exact = toRecord(await lrclibGet('/api/get', { track_name: track, artist_name: artist, duration: String(durationSec) }, doFetch));
    if (exact && isVerifiedMatch(exact, track, artist, durationSec)) return { match: exact, candidates: [exact] };
  }
  const found = new Map<number, LrclibRecord>();
  const add = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list) { const rec = toRecord(item); if (rec && !found.has(rec.id)) found.set(rec.id, rec); }
  };
  add(await lrclibGet('/api/search', artist ? { track_name: track, artist_name: artist } : { track_name: track }, doFetch));
  const anyMatch = () => [...found.values()].some(r => isVerifiedMatch(r, track, artist, durationSec));
  if (!anyMatch()) add(await lrclibGet('/api/search', { q: artist ? `${artist} ${track}` : track }, doFetch));
  const shortTrack = cjkPart(track);
  const shortArtist = cjkPart(artist);
  if (!anyMatch() && (shortTrack !== track || shortArtist !== artist)) {
    add(await lrclibGet('/api/search', shortArtist ? { track_name: shortTrack, artist_name: shortArtist } : { track_name: shortTrack }, doFetch));
  }
  const sorted = [...found.values()]
    .sort((a, b) => Math.abs(a.duration - durationSec) - Math.abs(b.duration - durationSec));
  // 只有完全吻合的能自動用；時長更接近但名字只部分相同的不能搶在它前面。
  const match = sorted.find(r => isVerifiedMatch(r, track, artist, durationSec)) ?? null;
  return { match, candidates: sorted.slice(0, 10) };
}

/** 給「換版本」用：自由關鍵字搜，只回帶時間戳的。 */
export async function searchSyncedLyrics(q: string, durationSec = 0, doFetch: typeof fetch = fetch): Promise<LrclibRecord[]> {
  const term = q.trim();
  if (!term) return [];
  const list = await lrclibGet('/api/search', { q: term }, doFetch);
  return (Array.isArray(list) ? list : []).map(toRecord).filter((r): r is LrclibRecord => !!r)
    .sort((a, b) => (durationSec > 0 ? Math.abs(a.duration - durationSec) - Math.abs(b.duration - durationSec) : 0))
    .slice(0, 10);
}

/* ───────────── 使用者選過／匯入的歌詞（按曲目存本機） ───────────── */

export const LS_SAVED_LYRICS_KEY = 'sully_music_lyrics_v1';
const MAX_SAVED = 80;
const MAX_LRC_CHARS = 60_000;

export interface SavedLyrics { lrc: string; source: 'lrclib' | 'manual'; lrclibId?: number; at: number }

const readAll = (): Record<string, SavedLyrics> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(LS_SAVED_LYRICS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
};

export const loadSavedLyrics = (trackKey: string): SavedLyrics | null => {
  const entry = readAll()[trackKey];
  return entry && typeof entry.lrc === 'string' && entry.lrc ? entry : null;
};

/** 存一首歌的歌詞；最多留 80 首（最舊的先丟），單首超過 6 萬字不存。回傳是否存成功。 */
export const saveLyricsForTrack = (trackKey: string, entry: Omit<SavedLyrics, 'at'>): boolean => {
  if (!trackKey || !entry.lrc || entry.lrc.length > MAX_LRC_CHARS) return false;
  const all = readAll();
  all[trackKey] = { ...entry, at: Date.now() };
  const keys = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0));
  for (const k of keys.slice(MAX_SAVED)) delete all[k];
  try { localStorage.setItem(LS_SAVED_LYRICS_KEY, JSON.stringify(all)); return true; } catch { return false; }
};

export const forgetLyricsForTrack = (trackKey: string) => {
  const all = readAll();
  if (!(trackKey in all)) return;
  delete all[trackKey];
  try { localStorage.setItem(LS_SAVED_LYRICS_KEY, JSON.stringify(all)); } catch {}
};
