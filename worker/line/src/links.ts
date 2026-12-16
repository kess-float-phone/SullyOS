// worker/line/src/links.ts
// LINE 文字訊息裡的連結直讀（移植自 float lib/tool-executor.ts 的連結閱讀，
// 2026-12-12 實測規則，Worker 版改成直接 fetch、不用瀏覽器代理與 canvas）。
//
// 覆蓋（與 float 相同）：
// - 小紅書公開筆記／主頁：手機 UA 直抓 SSR（noteData 標題＋正文＋作者），
// 桌面版 explore 頁會跳登入牆、無 xsec_token 的筆記頁回「暫時無法瀏覽」——
// 抓不到就誠實回報，不繞登入牆。
// - Threads／IG／Facebook 公開貼文／主頁：crawler UA（facebookexternalhit）
// 抓 og:title／og:description；FB 改手機 UA 優先。私人帳號讀不到就回 null。
// - 抖音（大陸版）公開影片：Googlebot UA，文案＋封面；影片本體看不到，
// 只能依文案與封面回答。國際版 TikTok 不在此列。
// - 其他公開網頁：Jina Reader（https://r.jina.ai/<url>）備援；429 或失敗回 null。
// 圖片／影片畫面一律看不到（抖音封面例外：封面圖下載後當 image_url 餵模型）；
// 讀不到就回 null，呼叫方必須明說打不開、絕不編造內容。

export interface LinkSummary {
  /** 餵給模型的連結內容文字（已註明只能看到文字／封面）。 */
  text: string;
  /** 抖音封面圖（data URL），有才附；其餘平台不附封面（與 float 同口徑）。 */
  coverDataUrl?: string;
}

export type LinkKind = 'xiaohongshu' | 'douyin' | 'social' | 'generic';

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const CRAWLER_UA =
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const GOOGLEBOT_UA =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

const FETCH_TIMEOUT_MS = 15_000;
const JINA_TIMEOUT_MS = 20_000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_COVER_BYTES = 2 * 1024 * 1024;

/** 從文字裡抓連結：最多 2 條、去重；結尾的中英文標點不算連結的一部分。 */
export const extractUrls = (text: string): string[] => {
  const found =
    text.match(/https?:\/\/[^\s<>\"，。！？；：、，）)）】」』]+/g) || [];
  const out: string[] = [];
  for (const raw of found) {
    const url = raw.replace(/[.,;:!?)\]}>]+$/, '');
    if (!url || out.includes(url)) continue;
    out.push(url);
    if (out.length >= 2) break;
  }
  return out;
};

export const detectLinkKind = (url: string): LinkKind | null => {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (/(^|\.)(xhslink\.com|xiaohongshu\.com|rednote\.com)$/.test(host))
    return 'xiaohongshu';
  if (/(^|\.)(douyin\.com|iesdouyin\.com)$/.test(host)) return 'douyin';
  if (
    /(^|\.)threads\.(com|net)$/.test(host) ||
    /(^|\.)instagram\.com$/.test(host) ||
    /(^|\.)(facebook\.com|fb\.watch|fb\.com)$/.test(host)
  )
    return 'social';
  return 'generic';
};

export const decodeHtmlEntities = (text: string): string =>
  text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');

const extractMetaContent = (html: string, key: string): string => {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`,
      'i',
    ),
    new RegExp(
      `<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`,
      'i',
    ),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match)
      return decodeHtmlEntities(match[1])
        .replace(/\u00a0/g, ' ')
        .trim();
  }
  return '';
};

const extractJsonStringField = (html: string, field: string): string => {
  const match = new RegExp(`"${field}":"((?:\\\\.|[^"\\\\])*)"`).exec(html);
  if (!match) return '';
  try {
    return String(JSON.parse(`"${match[1]}"`)).trim();
  } catch {
    return match[1]
      .replace(/\\n/g, '\n')
      .replace(/\\u002F/gi, '/')
      .trim();
  }
};

/** 被擋下的頁面（驗證／登入牆／不存在）：回原因字串，沒被擋回 null。 */
const detectBlockedPage = (url: string, text: string): string | null => {
  const trimmed = text.trim();
  if (trimmed.length < 120) return '抓到的內容太少，頁面可能需要登入或被擋下';
  const head = trimmed.slice(0, 4000);
  const strongPatterns: Array<[RegExp, string]> = [
    [
      /just a moment|attention required|cloudflare|verify you are human|captcha|安全驗證|安全验证|人機驗證|人机验证/i,
      '頁面要求人機驗證',
    ],
    [
      /access denied|403 forbidden|request blocked|訪問被拒|访问被拒绝/i,
      '頁面拒絕存取',
    ],
    [
      /page not found|頁面不存在|页面不存在|內容不存在|内容不存在|該頁面無法顯示|该页面无法显示/i,
      '頁面不存在',
    ],
    [
      /this account is private|此帳號不公開|此账号不公开|帳號不公開|账号不公开|content isn't available|內容目前無法顯示|内容目前无法显示/i,
      '帳號不公開或內容無法顯示',
    ],
  ];
  for (const [pattern, reason] of strongPatterns) {
    if (pattern.test(head)) return reason;
  }
  const isXiaohongshu = /xiaohongshu\.com/i.test(url);
  const loginWall =
    /登入後查看|登录后查看|請先登入|请先登录|登入查看更多|登录查看更多|掃碼登入|扫码登录|login to view|sign in to continue/i.test(
      head,
    );
  if (loginWall && (isXiaohongshu || trimmed.length < 1500)) {
    return '頁面被登入牆擋下（小紅書等平台常要求登入才能看）';
  }
  return null;
};

const fetchHtml = async (
  url: string,
  userAgent: string,
  fetchFn: typeof fetch,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<string | null> => {
  try {
    const response = await fetchFn(url, {
      headers: {
        'User-Agent': userAgent,
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const length = Number(response.headers.get('Content-Length') || '0');
    if (length > MAX_HTML_BYTES) return null;
    const text = await response.text();
    if (text.length > MAX_HTML_BYTES) return null;
    return text;
  } catch {
    return null;
  }
};

// ── 小紅書 ────────────────────────────────────────────────

const parseXiaohongshuHtml = (url: string, html: string): string | null => {
  if (!html || html.length < 500) return null;
  const lines: string[] = [];
  const noteTitle = extractJsonStringField(html, 'title');
  const noteDesc = extractJsonStringField(html, 'desc');
  const nickName = extractJsonStringField(html, 'nickName');
  if (noteDesc && noteTitle && !/^(小红书|小紅書|rednote)$/i.test(noteTitle)) {
    lines.push('');
    if (nickName) lines.push(`作者：${nickName}`);
    lines.push(`標題：${noteTitle}`);
    lines.push(`正文：\n${noteDesc.slice(0, 4000)}`);
    const liked = extractJsonStringField(html, 'likedCount');
    const comments = extractJsonStringField(html, 'commentCount');
    if (liked) lines.push(`按讚數：${liked}`);
    if (comments) lines.push(`留言數：${comments}`);
    const durationMatch = /"duration":(\d{2,6})/.exec(html);
    if (durationMatch)
      lines.push(
        `影片長度：約 ${durationMatch[1]} 秒（只能看到文字資訊，看不到影片畫面）`,
      );
    const imageCount = (html.match(/"imageScene":"H5_DTL"/g) || []).length;
    if (imageCount > 0)
      lines.push(`附圖：${imageCount} 張（只能看到文字資訊，看不到圖片內容）`);
    return lines.join('\n');
  }
  const nickname = extractJsonStringField(html, 'nickname');
  const redId = extractJsonStringField(html, 'redId');
  if (nickname || redId) {
    lines.push('');
    if (nickname) lines.push(`暱稱：${nickname}`);
    if (redId) lines.push(`小紅書號：${redId}`);
    const metaDesc = /<meta name="description" content="([^"]+)"/i.exec(html);
    if (metaDesc) lines.push(decodeHtmlEntities(metaDesc[1]));
    const titles: string[] = [];
    const titlePattern = /class="reds-note-title"[^>]*>(?:<!--\[-->)?([^<]+)/gi;
    let titleMatch: RegExpExecArray | null;
    while (
      (titleMatch = titlePattern.exec(html)) !== null &&
      titles.length < 20
    ) {
      const title = decodeHtmlEntities(titleMatch[1]).trim();
      if (
        title &&
        title.length <= 100 &&
        !/[{};]/.test(title) &&
        !titles.includes(title)
      )
        titles.push(title);
    }
    const jsonTitlePattern = /"title":"((?:\\.|[^"\\])*)"/g;
    let jsonTitleMatch: RegExpExecArray | null;
    while (
      (jsonTitleMatch = jsonTitlePattern.exec(html)) !== null &&
      titles.length < 20
    ) {
      let title = jsonTitleMatch[1];
      try {
        title = String(JSON.parse(`"${jsonTitleMatch[1]}"`));
      } catch {
        /* keep raw */
      }
      title = title.trim();
      if (title && title.length <= 100 && !titles.includes(title))
        titles.push(title);
    }
    if (titles.length > 0) {
      lines.push(
        `主頁上看得到的公開筆記標題（共 ${titles.length} 篇，只看得到標題，看不到內文）：`,
      );
      titles.forEach((title, index) => lines.push(`${index + 1}. ${title}`));
      lines.push(
        '想看某篇內文，請使用者貼該篇的分享連結（xhslink）再用檢視網頁打開。',
      );
    }
    return lines.join('\n');
  }
  return null;
};

const fetchXiaohongshu = async (
  url: string,
  fetchFn: typeof fetch,
): Promise<string | null> => {
  // xhslink 用 http 會回 404，必須 https。
  const target = url.replace(/^http:\/\/(?=xhslink\.com)/i, 'https://');
  const html = await fetchHtml(target, MOBILE_UA, fetchFn);
  if (!html) return null;
  if (detectBlockedPage(target, html)) return null;
  return parseXiaohongshuHtml(target, html);
};

// ── Threads／IG／Facebook ──────────────────────────────────

type SocialPlatform = 'threads' | 'instagram' | 'facebook';

const detectSocialPlatform = (url: string): SocialPlatform | null => {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (/(^|\.)threads\.(com|net)$/.test(host)) return 'threads';
  if (/(^|\.)instagram\.com$/.test(host)) return 'instagram';
  if (/(^|\.)(facebook\.com|fb\.watch|fb\.com)$/.test(host)) return 'facebook';
  return null;
};

const parseSocialHtml = (
  platform: SocialPlatform,
  url: string,
  html: string,
): string | null => {
  if (!html || html.length < 300) return null;
  const ogTitle = extractMetaContent(html, 'og:title');
  const ogDesc = extractMetaContent(html, 'og:description');
  const metaDesc = extractMetaContent(html, 'description');
  const twitterTitle = extractMetaContent(html, 'twitter:title');
  const label =
    platform === 'threads'
      ? 'Threads'
      : platform === 'instagram'
        ? 'Instagram'
        : 'Facebook';
  const genericTitles = /^(threads|instagram|facebook|log in|登入|登录)$/i;
  const isPrivate =
    /this account is private|此帳號不公開|此账号不公开|帳號不公開|账号不公开|content isn't available|內容目前無法顯示|内容目前无法显示/i.test(
      `${ogTitle} ${ogDesc} ${metaDesc}`,
    );
  if (isPrivate) return null;
  if (!ogDesc && !metaDesc && (!ogTitle || genericTitles.test(ogTitle)))
    return null;
  if (genericTitles.test(ogTitle) && !ogDesc) return null;
  let pathname = '/';
  try {
    pathname = new URL(url).pathname;
  } catch {
    /* keep '/' */
  }
  const isProfile =
    platform === 'threads'
      ? /\/@[^/]+\/?$/.test(pathname)
      : platform === 'instagram'
        ? /^\/[A-Za-z0-9_.]+\/?$/.test(pathname) &&
          !/^\/(p|reel|reels|stories|explore)\//.test(pathname)
        : !/\/(posts|reel|videos|photo|watch|share)\b/.test(pathname);
  const lines: string[] = [``];
  const desc = ogDesc || metaDesc;
  if (platform === 'instagram' && !isProfile) {
    const captionMatch = /:\s*"([\s\S]+)"\s*$/.exec(ogTitle);
    const authorMatch =
      /^(.+?)\s+在 Instagram/.exec(ogTitle) ||
      /^(.+?)\s*\(@/.exec(twitterTitle);
    if (authorMatch) lines.push(`作者：${authorMatch[1].trim()}`);
    if (desc) lines.push(`互動/日期資訊：${desc.slice(0, 300)}`);
    const caption = captionMatch ? captionMatch[1].trim() : '';
    if (caption) lines.push(`貼文文字：\n${caption.slice(0, 4000)}`);
    else if (desc) lines.push(`貼文文字（可能截斷）：\n${desc.slice(0, 2000)}`);
  } else if (platform === 'facebook' && !isProfile) {
    const titleIsBody = ogTitle.length > 80;
    if (!titleIsBody && ogTitle) lines.push(`作者/專頁：${ogTitle}`);
    const body = titleIsBody && ogTitle.length >= desc.length ? ogTitle : desc;
    if (body)
      lines.push(
        `貼文文字${/\.\.\.$|…$/.test(body.trim()) ? '（平台只給摘要，後面截斷）' : ''}：\n${body.slice(0, 4000)}`,
      );
    if (
      titleIsBody &&
      desc &&
      desc !== body &&
      !body.startsWith(desc.slice(0, 60))
    ) {
      lines.push(`摘要：${desc.slice(0, 500)}`);
    }
  } else {
    if (ogTitle && !genericTitles.test(ogTitle))
      lines.push(isProfile ? `帳號：${ogTitle}` : `作者：${ogTitle}`);
    const profileDesc =
      platform === 'instagram' && metaDesc.length > desc.length
        ? metaDesc
        : desc;
    if (profileDesc)
      lines.push(
        `${isProfile ? '簡介/概況' : '貼文文字'}：\n${profileDesc.slice(0, 4000)}`,
      );
  }
  if (lines.length < 2) return null;
  lines.push(
    '（只能看到上面的文字資訊，看不到圖片與影片畫面；留言區內容也看不到。）',
  );
  if (isProfile)
    lines.push('想看某篇貼文內文，請使用者貼該篇貼文連結再用檢視網頁打開。');
  return lines.join('\n');
};

const fetchSocial = async (
  platform: SocialPlatform,
  url: string,
  fetchFn: typeof fetch,
): Promise<string | null> => {
  // FB 手機 UA 回精簡頁最穩；Threads／IG crawler UA 的 og 最完整。
  const uas =
    platform === 'facebook' ? [MOBILE_UA, CRAWLER_UA] : [CRAWLER_UA, MOBILE_UA];
  for (const ua of uas) {
    const html = await fetchHtml(url, ua, fetchFn);
    if (!html) continue;
    if (detectBlockedPage(url, html)) continue;
    const parsed = parseSocialHtml(platform, url, html);
    if (parsed) return parsed;
  }
  return null;
};

// ── 抖音（大陸版） ──────────────────────────────────────────

const parseDouyinHtml = (
  html: string,
): { text: string; coverUrl?: string } | null => {
  if (!html || html.length < 500) return null;
  const desc = extractMetaContent(html, 'description');
  const title = extractMetaContent(html, 'lark:url:video_title');
  const coverUrl = extractMetaContent(html, 'lark:url:video_cover_image_url');
  if (!desc || /^于\d{8}发布在抖音/.test(desc)) return null;
  const lines: string[] = [''];
  if (title) lines.push(`標題/文案：${title.replace(/\s*-\s*抖音$/, '')}`);
  lines.push(`資訊：${desc}`);
  const durationMatch = /"duration":"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/.exec(
    html,
  );
  if (durationMatch) {
    const secs =
      Number(durationMatch[1] || 0) * 3600 +
      Number(durationMatch[2] || 0) * 60 +
      Number(durationMatch[3] || 0);
    if (secs > 0) lines.push(`影片長度：約 ${secs} 秒`);
  }
  lines.push(
    '（這是抖音影片，下面會附上封面圖供你看畫面；影片本體看不到，只能依文案與封面回答，不要編造影片內容、笑點或台詞。）',
  );
  return { text: lines.join('\n'), coverUrl: coverUrl || undefined };
};

const fetchDouyin = async (
  url: string,
  fetchFn: typeof fetch,
): Promise<{ text: string; coverUrl?: string } | null> => {
  const uas = [GOOGLEBOT_UA, CRAWLER_UA];
  for (const ua of uas) {
    const html = await fetchHtml(url, ua, fetchFn);
    if (!html) continue;
    if (detectBlockedPage(url, html)) continue;
    const parsed = parseDouyinHtml(html);
    if (parsed) return parsed;
  }
  return null;
};

// ── 封面圖／通用備援 ────────────────────────────────────────

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

/** 下載封面圖轉 data URL（只收 image/*、≤2MB；失敗回 null，不擋主流程）。 */
const fetchCoverDataUrl = async (
  coverUrl: string,
  fetchFn: typeof fetch,
): Promise<string | null> => {
  try {
    const response = await fetchFn(coverUrl, {
      headers: { 'User-Agent': MOBILE_UA },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const contentType = (
      response.headers.get('Content-Type') || 'image/jpeg'
    ).toLowerCase();
    if (!contentType.startsWith('image/')) return null;
    const length = Number(response.headers.get('Content-Length') || '0');
    if (length > MAX_COVER_BYTES) return null;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > MAX_COVER_BYTES) return null;
    return `data:${contentType.split(';')[0]};base64,${arrayBufferToBase64(bytes)}`;
  } catch {
    return null;
  }
};

/** 通用網頁備援：Jina Reader 回純文字；429／失敗回 null。 */
const fetchViaJina = async (
  url: string,
  fetchFn: typeof fetch,
): Promise<string | null> => {
  try {
    const response = await fetchFn(`https://r.jina.ai/${url}`, {
      headers: {
        'User-Agent': MOBILE_UA,
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
        Accept: 'text/plain',
      },
      signal: AbortSignal.timeout(JINA_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const text = await response.text();
    const trimmed = text.trim();
    if (trimmed.length < 120) return null;
    if (detectBlockedPage(url, trimmed)) return null;
    return trimmed.slice(0, 4000);
  } catch {
    return null;
  }
};

/**
 * 讀一條連結：先走平台直抓（小紅書／抖音／Threads／IG／FB），直抓失敗再走
 * Jina 備援；都失敗回 null（呼叫方必須明說打不開、絕不編造）。
 * 抖音有封面時一併回 coverDataUrl，餵模型看畫面。
 */
export const fetchLinkSummary = async (
  url: string,
  fetchFn: typeof fetch = fetch,
): Promise<LinkSummary | null> => {
  const kind = detectLinkKind(url);
  if (!kind) return null;
  let text: string | null = null;
  let coverUrl: string | undefined;
  if (kind === 'xiaohongshu') {
    text = await fetchXiaohongshu(url, fetchFn);
  } else if (kind === 'douyin') {
    const parsed = await fetchDouyin(url, fetchFn);
    if (parsed) {
      text = parsed.text;
      coverUrl = parsed.coverUrl;
    }
  } else if (kind === 'social') {
    const platform = detectSocialPlatform(url);
    if (platform) text = await fetchSocial(platform, url, fetchFn);
  }
  if (!text) {
    text = await fetchViaJina(url, fetchFn);
    if (!text) return null;
    return { text: `\n${text}` };
  }
  let coverDataUrl: string | undefined;
  if (coverUrl)
    coverDataUrl = (await fetchCoverDataUrl(coverUrl, fetchFn)) ?? undefined;
  return { text, ...(coverDataUrl ? { coverDataUrl } : {}) };
};
