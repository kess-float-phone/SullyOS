/**
 * 台灣災害警報：地震、颱風、大雨／豪雨（含大雷雨即時訊息），取自國家災害防救科技中心的公開示警平台，
 * 內容由中央氣象署發布，不用金鑰。平台不給網頁跨網域讀，所以只在使用者自己的 Worker 上抓。
 * 這裡不 import 任何瀏覽器依賴：worker/amsg 與 worker/line 都會打包它。
 */
const FEED_URL = 'https://alerts.ncdr.nat.gov.tw/JSONAtomFeeds.ashx';
const CAP_PREFIX = 'https://alerts.ncdr.nat.gov.tw/Capstorage/';
const MAX_CAPS = 8;

export type TaiwanAlertKind = 'earthquake' | 'typhoon' | 'rain';
export interface TaiwanAlert {
    kind: TaiwanAlertKind;
    /** 官方標題，如「大雨特報」。 */
    title: string;
    /** 受影響的縣市；颱風只發海上警報時是空的。 */
    counties: string[];
    /** 地震各縣市的最大震度，如 { 臺北市: '2級' }。 */
    intensity?: Record<string, string>;
    summary: string;
    expiresAt: number;
}
/** 已經按她的地區挑好、可以直接進提示詞的一句。 */
export interface TaiwanAlertLine { text: string; expiresAt: number }

const COUNTIES: Record<string, string> = {
    臺北市: 'taipei', 新北市: 'newtaipei', 桃園市: 'taoyuan', 臺中市: 'taichung', 臺南市: 'tainan', 高雄市: 'kaohsiung',
    基隆市: 'keelung', 新竹市: 'hsinchu', 嘉義市: 'chiayi', 新竹縣: 'hsinchucounty', 苗栗縣: 'miaoli', 彰化縣: 'changhua',
    南投縣: 'nantou', 雲林縣: 'yunlin', 嘉義縣: 'chiayicounty', 屏東縣: 'pingtung', 宜蘭縣: 'yilan', 花蓮縣: 'hualien',
    臺東縣: 'taitung', 澎湖縣: 'penghu', 金門縣: 'kinmen', 連江縣: 'lienchiang',
};

/** 天氣城市 → 台灣縣市；不在台灣（或認不出）回 null，就不帶警報。 */
export function resolveTaiwanCounty(city: string | undefined): string | null {
    const text = (city || '').normalize('NFKC').replace(/台/g, '臺').replace(/[\s,，、]+/g, '');
    if (!text) return null;
    if (/馬祖/.test(text)) return '連江縣';
    const names = Object.keys(COUNTIES);
    const full = names.find(name => text.includes(name));
    if (full) return full;
    const short = names.find(name => text === name.slice(0, 2) || text === `臺灣${name.slice(0, 2)}`);
    if (short) return short;
    const latin = text.toLowerCase().replace(/[^a-z]/g, '').replace(/taiwan$/, '').replace(/city$/, '');
    return names.find(name => COUNTIES[name] === latin) ?? null;
}

const kindOf = (title: string): TaiwanAlertKind | null =>
    title === '地震' ? 'earthquake' : title === '颱風' ? 'typhoon' : title === '降雨' || title === '雷雨' ? 'rain' : null;
const clean = (text: string, max: number) => text.replace(/&amp;/g, '&').replace(/&(lt|gt|quot|apos|#\d+);/g, ' ')
    .replace(/[<>【】[\]\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const tags = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map(match => match[1].trim());

export function parseTaiwanCap(xml: string, kind: TaiwanAlertKind): TaiwanAlert | null {
    if (tags(xml, 'status')[0] !== 'Actual' || tags(xml, 'msgType')[0] === 'Cancel') return null;
    const expiresAt = Math.max(...tags(xml, 'expires').map(value => Date.parse(value)).filter(Number.isFinite));
    const title = clean(tags(xml, 'headline')[0] || '', 40);
    if (!Number.isFinite(expiresAt) || !title || /解除/.test(title)) return null;
    const names = Object.keys(COUNTIES);
    const intensity: Record<string, string> = {};
    if (kind === 'earthquake') {
        for (const value of tags(xml, 'value')) {
            const match = /^([0-7][強弱]?級);"?([^";]+)"?;/.exec(value.replace(/&quot;/g, '"').replace(/台/g, '臺'));
            const county = match && names.find(name => match[2].startsWith(name));
            // 官方由大到小列，同一縣市保留第一個。
            if (match && county && !intensity[county]) intensity[county] = match[1];
        }
    }
    const areas = tags(xml, 'areaDesc').map(value => value.replace(/台/g, '臺'));
    const counties = kind === 'earthquake' ? Object.keys(intensity) : names.filter(name => areas.some(area => area.startsWith(name)));
    // 颱風的描述是一長串座標，只有地震和雨的描述適合直接給。
    const summary = kind === 'typhoon' ? '' : clean(tags(xml, 'description')[0] || '', 140);
    return { kind, title, counties, summary, expiresAt, ...(kind === 'earthquake' ? { intensity } : {}) };
}

/** 目前生效中的警報。抓不到清單就丟錯，讓呼叫端沿用快取。 */
export async function fetchTaiwanAlerts(fetchFn: typeof fetch = (input, init) => fetch(input, init), nowMs = Date.now()): Promise<TaiwanAlert[]> {
    const response = await fetchFn(FEED_URL, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Taiwan alerts HTTP ${response.status}`);
    const feed = JSON.parse((await response.text()).replace(/^\uFEFF/, '')) as { entry?: unknown; id?: unknown };
    if (!feed || typeof feed.id !== 'string') throw new Error('Taiwan alerts feed changed');
    const entries = (Array.isArray(feed.entry) ? feed.entry : feed.entry ? [feed.entry] : []) as Array<{
        title?: string; author?: { name?: string }; link?: { '@href'?: string };
    }>;
    const wanted = entries.flatMap(entry => {
        const kind = kindOf(entry.title || ''), href = entry.link?.['@href'] || '';
        return kind && entry.author?.name === '中央氣象署' && href.startsWith(CAP_PREFIX) ? [{ kind, href }] : [];
    }).slice(-MAX_CAPS);
    const alerts = await Promise.all(wanted.map(async ({ kind, href }) => {
        try {
            const cap = await fetchFn(href);
            return cap.ok ? parseTaiwanCap(await cap.text(), kind) : null;
        } catch { return null; }
    }));
    return alerts.filter((alert): alert is TaiwanAlert => !!alert && alert.expiresAt > nowMs);
}

const until = (ms: number) => new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(ms);

/** 挑出跟她所在縣市有關的。有虛擬地名時不帶官方描述，免得真實地名露出來。 */
export function taiwanAlertLines(alerts: readonly TaiwanAlert[], city: string | undefined, placeName?: string, nowMs = Date.now()): TaiwanAlertLine[] {
    const county = resolveTaiwanCounty(city);
    if (!county) return [];
    // 颱風警報每三小時更新一版，只留最新的；1 級地震幾乎無感，不提。
    const latestTyphoon = Math.max(0, ...alerts.filter(alert => alert.kind === 'typhoon').map(alert => alert.expiresAt));
    const seen = new Set<string>();
    return alerts.flatMap(alert => {
        const here = alert.counties.includes(county);
        if (alert.expiresAt <= nowMs || (!here && alert.kind !== 'typhoon')
            || (alert.kind === 'typhoon' && alert.expiresAt < latestTyphoon) || alert.intensity?.[county] === '1級') return [];
        const note = alert.kind === 'earthquake' ? `對方那裡震度 ${alert.intensity?.[county]}`
            : alert.kind === 'typhoon' ? (here ? '對方那裡在陸上警戒範圍' : '對方那裡目前不在陸上警戒範圍') : '';
        const text = [alert.title, note, placeName ? '' : alert.summary, `有效到 ${until(alert.expiresAt)}`].filter(Boolean).join('；');
        if (seen.has(text)) return [];
        seen.add(text);
        return [{ text, expiresAt: alert.expiresAt }];
    }).slice(0, 4);
}

export function renderTaiwanAlerts(lines: readonly TaiwanAlertLine[] | undefined): string {
    if (!lines?.length) return '';
    return ['⚠️ 【對方所在地 · 生效中的官方災害警報】', ...lines.map(line => `- ${line.text}`),
        '這是中央氣象署的真實警報。還沒提過的話，先用自己的口吻關心對方安不安全、需不需要準備；提過了就不要每次重複，也不要誇大或自己編災情。'].join('\n');
}

/** 記憶體或狀態庫裡的一份清單：十分鐘內重用；抓失敗時最多沿用一小時，過期的警報一律不出。 */
export const TAIWAN_ALERTS_TTL_MS = 10 * 60_000;
export const TAIWAN_ALERTS_FALLBACK_MS = 60 * 60_000;
export interface TaiwanAlertSnapshot { alerts: TaiwanAlert[]; fetchedAt: number }
export async function refreshTaiwanAlerts(previous: TaiwanAlertSnapshot | null | undefined, nowMs: number, fetchFn?: typeof fetch): Promise<TaiwanAlertSnapshot | null> {
    const age = previous ? nowMs - previous.fetchedAt : Infinity;
    if (previous && age >= 0 && age < TAIWAN_ALERTS_TTL_MS) return previous;
    try { return { alerts: await fetchTaiwanAlerts(fetchFn, nowMs), fetchedAt: nowMs }; }
    catch { return previous && age >= 0 && age <= TAIWAN_ALERTS_FALLBACK_MS ? previous : null; }
}
