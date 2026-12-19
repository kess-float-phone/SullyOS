// Public RSS feeds used by both the App and the AMSG Worker.
export const TAIWAN_HOT_NEWS_SOURCES = {
    google_tw: {
        label: 'Google 新聞（台灣）',
        url: 'https://news.google.com/rss?hl=zh-TW&gl=TW&ceid=TW%3Azh-Hant',
    },
    yahoo_tw: {
        label: 'Yahoo 奇摩新聞',
        url: 'https://tw.news.yahoo.com/rss/',
    },
    // 以下都是允許瀏覽器直連的公開 RSS（2026-12 實測），不需要 Key 也不走代理。
    yahoo_tw_life: { label: 'Yahoo 奇摩・生活', url: 'https://tw.news.yahoo.com/rss/lifestyle' },
    yahoo_tw_ent: { label: 'Yahoo 奇摩・娛樂', url: 'https://tw.news.yahoo.com/rss/entertainment' },
    yahoo_tw_tech: { label: 'Yahoo 奇摩・科技', url: 'https://tw.news.yahoo.com/rss/technology' },
    yahoo_tw_finance: { label: 'Yahoo 奇摩・財經', url: 'https://tw.news.yahoo.com/rss/finance' },
    twreporter: { label: '報導者', url: 'https://public.twreporter.org/rss/twreporter-rss.xml' },
    dw_zh: { label: '德國之聲中文', url: 'https://rss.dw.com/xml/rss-chi-all' },
    nyt_world: { label: '紐約時報國際（英文）', url: 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml' },
} as const;

export type TaiwanNewsPlatform = keyof typeof TAIWAN_HOT_NEWS_SOURCES;
export const isTaiwanNewsPlatform = (id: string): id is TaiwanNewsPlatform =>
    Object.prototype.hasOwnProperty.call(TAIWAN_HOT_NEWS_SOURCES, id);

const LIMIT = 512 * 1024;
const TIMEOUT_MS = 6_000;
const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text: string): string => text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity: string) => {
    if (entity[0] !== '#') return named[entity] ?? `&${entity};`;
    const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return ((code >= 32 || [9, 10, 13].includes(code)) && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) ? String.fromCodePoint(code) : '';
});

const isSafeArticleUrl = (value: string): boolean => {
    try {
        if (value.length > 8192 || /[\x00-\x20\x7f\\]/.test(value)) return false;
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password;
    } catch { return false; }
};

/** Read only top-level item fields from RSS 2.0. Refuse DTDs, unknown markup and truncated documents.
 * Descriptions/media are never copied into application data or the model prompt.
 */
export function parseTaiwanNewsRss(xml: string, platform: TaiwanNewsPlatform, limit: number) {
    const items: { title: string; source: string; url: string; publisher?: string }[] = [];
    const stack: string[] = [];
    let item: Partial<Record<'title' | 'link' | 'source', string>> | undefined;
    let seenRoot = false;
    const tokenize = /<\?xml\s[^?]*\?>|<!--(?:[^-]|-(?!->))*-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[A-Za-z_][\w:.-]*(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>|[^<]+/gy;
    let pos = 0;
    while (pos < xml.length) {
        const match = tokenize.exec(xml);
        if (!match) return [];
        pos = tokenize.lastIndex;
        const token = match[0];
        if (token.startsWith('<!--') || token.startsWith('<?xml')) continue;
        if (!token.startsWith('<') || token.startsWith('<![CDATA[')) {
            if (!stack.length && token.trim()) return [];
            const field = stack[3];
            if (item && stack.length === 4 && (field === 'title' || field === 'link' || field === 'source')) {
                item[field] = (item[field] || '') + (token.startsWith('<![CDATA[') ? token.slice(9, -3) : decode(token));
            }
            continue;
        }
        const tag = token.match(/^<\/?([\w:.-]+)/)![1];
        const closing = token.startsWith('</');
        const selfClosing = token.endsWith('/>');
        if (closing) {
            if (stack.pop() !== tag || token.slice(2, -1).trim() !== tag) return [];
            if (item && tag === 'item' && stack.length === 2) {
                const title = item.title ?? '';
                const url = item.link?.trim() ?? '';
                const publisher = platform === 'google_tw' ? item.source?.trim().slice(0, 150) : undefined;
                if (items.length < limit && title.trim() && title.length <= 1000 && isSafeArticleUrl(url)) {
                    items.push({ title, source: TAIWAN_HOT_NEWS_SOURCES[platform].label, url, ...(publisher ? { publisher } : {}) });
                }
                item = undefined;
            }
        } else {
            if (!stack.length) {
                if (seenRoot || tag !== 'rss') return [];
                seenRoot = true;
            }
            if (item && stack.length === 4 && ['title', 'link', 'source'].includes(stack[3])) return [];
            if (!selfClosing) {
                if (stack.length === 2 && stack[1] === 'channel' && tag === 'item') item = {};
                stack.push(tag);
                if (stack.length > 32) return [];
            }
        }
    }
    return seenRoot && !stack.length ? items : [];
}

export async function fetchTaiwanNews(platform: TaiwanNewsPlatform, limit: number, browserProxy?: string) {
    const base = platform === 'google_tw' && browserProxy !== undefined ? new URL(browserProxy) : undefined;
    if (platform === 'google_tw' && base && (base.protocol !== 'https:' || base.username || base.password)) return [];
    const url = platform === 'google_tw' && base
        ? new URL(`${base.pathname.replace(/\/+$/, '')}/taiwan-news?platform=${platform}`, base).href
        : TAIWAN_HOT_NEWS_SOURCES[platform].url;
    const res = await fetch(url, {
        headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        credentials: 'omit',
        redirect: 'error',
        __sullyHandlesFailure: true,
    } as RequestInit);
    if (!res.ok || !/^(?:application\/(?:rss\+xml|xml)|text\/xml)(?:;|$)/i.test(res.headers.get('content-type') || '')
        || Number(res.headers.get('content-length')) > LIMIT) return [];
    const reader = res.body?.getReader();
    if (!reader) return [];
    try {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let xml = '', length = 0;
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > LIMIT) { await reader.cancel(); return []; }
            xml += decoder.decode(value, { stream: true });
        }
        return parseTaiwanNewsRss(xml + decoder.decode(), platform, limit);
    } finally { reader.releaseLock(); }
}
