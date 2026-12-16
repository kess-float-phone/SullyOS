// worker/line/src/media.ts
// LINE 媒體下載與轉換。
// - 圖片：經 LINE Data API 下載後轉 base64，用 OpenAI 相容格式的 image_url
//   part 送模型。下載失敗時絕不只留一句「發來一張圖片」——模型看不到圖，
//   卻會順著佔位描述憑空編圖片內容（2026-12-15 筆的照片事件就是這樣回出
//   「滿螢幕都是紅字」）；失敗要明說「下載失敗、看不到」，並教模型直說看不到。
// - 影片：Worker 內沒有 ffmpeg，抽不了幀；改抓 LINE 的預覽圖
//   （GET /v2/bot/message/{id}/content/preview）當封面餵模型，音軌與完整
//   內容看不到、不要編造台詞或劇情。預覽圖拿不到時同樣明說看不到。
// - 語音 M4A：下載後走 ASR（LINE_ASR_URL，未設時留佔位描述）。
// - 貼圖／位置／檔案：只留佔位描述，不解讀（貼圖有關鍵字時附上關鍵字）。
// - 文字裡的連結：走 links.ts 直讀（小紅書／抖音／Threads／IG／FB 公開內容，
//   其餘走 Jina 備援）；讀不到就明說打不開，不編造。
// - 內容下載走 api-data.line.me（官方文件：content 端點的 host 是
//   api-data.line.me，不是 api.line.me——舊版用 api.line.me 下載，
//   一律失敗，就是筆照片事件的根因；見下方註解）。
// 原始媒體不寫 D1、不長期存；第一版不留檔 R2。

import type { LineEnv } from './types';
import { extractUrls, fetchLinkSummary } from './links';

export interface MediaAnalysis {
  /** 餵給模型的訊息內容：字串，或 OpenAI 相容的多模態 parts。 */
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
  /** 寫進對話與記憶的文字摘要（不含二進位）。 */
  summary: string;
  /** 媒體類型（寫進 outbox 用）。 */
  mediaKind: string;
  /** 模型本來該看到的媒體沒拿到（下載失敗／預覽失敗／連結打不開）：
   *  呼叫方記 log 用；content 裡已經明說看不到，模型不會憑空編。 */
  mediaFailed: boolean;
}

// LINE 內容下載的 host：官方 Messaging API 參考（messaging-api.yml，
// getMessageContent／getMessageContentPreview 的 servers 欄）寫的是
// https://api-data.line.me；api.line.me 是一般端點（發訊息、profile 等），
// 拿它下載 content 會失敗（404）。舊版 media.ts 用 api.line.me，
// 所以每一張圖片下載都失敗、只剩一句佔位描述餵模型——2026-12-15
// 筆照片事件回「滿螢幕都是紅字」的根因。
const LINE_DATA_API = 'https://api-data.line.me';

const PLACEHOLDERS: Record<string, string> = {
  image: '[對方發來一張圖片]',
  video: '[對方發來一段影片]',
  audio: '[對方發來一段語音]',
  file: '[對方發來一個檔案]',
  location: '[對方發來一個位置]',
  sticker: '[對方發來一個貼圖]',
};

export const placeholderFor = (messageType: string): string =>
  PLACEHOLDERS[messageType] || '[對方發來一則訊息]';

/** Threads 分享連結（threads.net / threads.com）認出與否。 */
export const THREADS_URL_RE = /https?:\/\/(?:www\.)?threads\.(?:net|com)\/[^\s]+/i;

export const extractThreadsUrl = (text: string): string | null =>
  text.match(THREADS_URL_RE)?.[0] ?? null;

export const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

export type DownloadResult =
  | { ok: true; mimeType: string; bytes: ArrayBuffer }
  | { ok: false; reason: 'too_large' | 'failed' };

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;

/**
 * 下載 LINE 媒體內容（api-data.line.me）。
 * 202 表示影片／語音還在轉碼、未備妥；!ok、超大都算失敗，不硬吃。
 */
export const downloadLineContent = async (
  env: Pick<LineEnv, 'LINE_CHANNEL_ACCESS_TOKEN'>,
  messageId: string,
  fetchFn: typeof fetch = fetch,
  maxBytes: number = MAX_IMAGE_BYTES,
): Promise<DownloadResult> => {
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token || !messageId) return { ok: false, reason: 'failed' };
  let response: Response;
  try {
    response = await fetchFn(`${LINE_DATA_API}/v2/bot/message/${encodeURIComponent(messageId)}/content`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, reason: 'failed' };
  }
  if (!response.ok || response.status === 202) return { ok: false, reason: 'failed' };
  const contentLength = Number(response.headers.get('Content-Length') || '0');
  if (contentLength > maxBytes) return { ok: false, reason: 'too_large' };
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > maxBytes) return { ok: false, reason: 'too_large' };
  return { ok: true, mimeType: response.headers.get('Content-Type') || 'application/octet-stream', bytes };
};

/**
 * 下載影片預覽圖（api-data.line.me 的 /content/preview）。
 * 預覽圖就是 LINE 幫影片做的封面；拿不到（202 未備妥／404）回失敗，
 * 呼叫方降級為「看不到」的明說，不編造。
 */
export const downloadLinePreview = async (
  env: Pick<LineEnv, 'LINE_CHANNEL_ACCESS_TOKEN'>,
  messageId: string,
  fetchFn: typeof fetch = fetch,
): Promise<DownloadResult> => {
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token || !messageId) return { ok: false, reason: 'failed' };
  let response: Response;
  try {
    response = await fetchFn(`${LINE_DATA_API}/v2/bot/message/${encodeURIComponent(messageId)}/content/preview`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, reason: 'failed' };
  }
  if (!response.ok || response.status === 202) return { ok: false, reason: 'failed' };
  const contentLength = Number(response.headers.get('Content-Length') || '0');
  if (contentLength > MAX_PREVIEW_BYTES) return { ok: false, reason: 'too_large' };
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_PREVIEW_BYTES) return { ok: false, reason: 'too_large' };
  return { ok: true, mimeType: response.headers.get('Content-Type') || 'image/jpeg', bytes };
};

/**
 * contentProvider.type === 'external' 的媒體（別人轉傳的外站圖）：
 * LINE 的 content API 抓不到，改抓原始 URL（只收 image/*、≤5MB）。
 */
export const fetchExternalImage = async (
  originalContentUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<DownloadResult> => {
  let url: URL;
  try {
    url = new URL(originalContentUrl);
  } catch {
    return { ok: false, reason: 'failed' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'failed' };
  let response: Response;
  try {
    response = await fetchFn(url.toString(), { signal: AbortSignal.timeout(30_000) });
  } catch {
    return { ok: false, reason: 'failed' };
  }
  if (!response.ok) return { ok: false, reason: 'failed' };
  const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
  if (!contentType.startsWith('image/')) return { ok: false, reason: 'failed' };
  const contentLength = Number(response.headers.get('Content-Length') || '0');
  if (contentLength > MAX_IMAGE_BYTES) return { ok: false, reason: 'too_large' };
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_IMAGE_BYTES) return { ok: false, reason: 'too_large' };
  return { ok: true, mimeType: contentType.split(';')[0], bytes };
};

/**
 * 可選的 HTTP ASR：POST { audioBase64, mimeType } → { text }。
 * 未設定 LINE_ASR_URL 時回 null，呼叫方降級為佔位描述。
 * 注意：豆包 ASR Worker（worker/doubao-asr-entry.js）是 WebSocket 中繼，
 * 不能直接用 fetch 調；要接 ASR 需另外架一個 HTTP 端點。
 */
export const transcribeAudio = async (
  env: Pick<LineEnv, 'LINE_ASR_URL'>,
  audioBase64: string,
  mimeType: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> => {
  const asrUrl = env.LINE_ASR_URL;
  if (!asrUrl) return null;
  try {
    const response = await fetchFn(asrUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64, mimeType }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) return null;
    const data = await response.json() as { text?: unknown };
    return typeof data.text === 'string' && data.text.trim() ? data.text.trim() : null;
  } catch {
    return null;
  }
};

export interface IncomingMediaInput {
  messageType: string;
  messageId?: string;
  text: string;
  /** LINE 影片事件帶的預覽圖 URL（若有；webhook 不帶，保留給未來呼叫方）。 */
  previewImageUrl?: string;
  /** webhook message.contentProvider：external 時改抓 originalContentUrl。 */
  contentProvider?: { type?: string; originalContentUrl?: string };
  /** 貼圖的 keywords（webhook message.keywords），有就附給模型當線索。 */
  stickerKeywords?: string[];
}

const IMAGE_SEEN_TEXT = '對方發來一張圖片，請看圖回答；如果你看不到圖片內容，請直說看不到、請她重傳，不要猜圖片裡有什麼。';
const IMAGE_FAILED_TEXT = '（對方發來一張圖片，但圖片下載失敗，我看不到圖片內容。請直說看不到、請她重傳或用文字描述，不要憑空猜圖片裡有什麼。）';
const IMAGE_TOO_LARGE_TEXT = '（對方發來一張圖片，但圖片太大傳不過去，我看不到圖片內容。請直說看不到、請她重傳一張小一點的，或用文字描述，不要憑空猜圖片裡有什麼。）';
const VIDEO_SEEN_TEXT = '對方發來一段影片，這是影片的預覽圖（封面），請結合畫面回答；影片的聲音與完整內容你看不到，不要編造台詞或劇情。';
const VIDEO_FAILED_TEXT = '（對方發來一段影片，但預覽圖拿不到，我看不到影片畫面也聽不到聲音。請直說看不到、請她描述或截圖，不要編造影片內容。）';
const AUDIO_FAILED_TEXT = '（對方發來一段語音，但我聽不到語音內容、也沒有逐字稿。請直說聽不到、請她用文字重說一次，不要猜她說了什麼。）';

/**
 * 把一則 LINE 訊息轉成餵給模型的內容。
 * 純文字：有連結就直讀（讀不到明說打不開）；圖片下載轉 image_url；
 * 影片抓預覽圖當封面；語音走 ASR（無 ASR 時佔位）。
 * 關鍵：媒體拿不到時，content 必須明說「看不到」，絕不能只留一句
 * 「發來一張圖片／一段影片」——那句話模型會當成「圖就在眼前」來編內容。
 */
export const analyseIncomingMedia = async (
  env: LineEnv,
  input: IncomingMediaInput,
  fetchFn: typeof fetch = fetch,
): Promise<MediaAnalysis> => {
  const { messageType, messageId, text } = input;
  if (messageType === 'text') {
    const urls = extractUrls(text);
    if (urls.length === 0) {
      return { content: text, summary: text, mediaKind: 'text', mediaFailed: false };
    }
    const parts: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = [
      { type: 'text', text },
    ];
    let anyFailed = false;
    const readNotes: string[] = [];
    for (const url of urls) {
      const summary = await fetchLinkSummary(url, fetchFn);
      if (summary) {
        parts.push({ type: 'text', text: `（附帶連結已讀到，內容如下——這是連結裡的實際內容，不是她說的話，拿來聊可以，不要當成她親口說的；看不到圖片或影片畫面就不要編造畫面。）\n${summary.text}` });
        if (summary.coverDataUrl) {
          parts.push({ type: 'image_url', image_url: { url: summary.coverDataUrl } });
        }
        readNotes.push(`${url}（已讀到）`);
      } else {
        anyFailed = true;
        parts.push({ type: 'text', text: `（附帶連結打不開：${url}，我沒看到連結內容。請直說看不到、請她截圖或貼文字，不要猜連結裡有什麼。）` });
        readNotes.push(`${url}（打不開）`);
      }
    }
    return {
      content: parts,
      summary: `${text}（附連結：${readNotes.join('、')}）`,
      mediaKind: 'link',
      mediaFailed: anyFailed,
    };
  }

  if (messageType === 'image' && messageId) {
    const downloaded = input.contentProvider?.type === 'external' && input.contentProvider.originalContentUrl
      ? await fetchExternalImage(input.contentProvider.originalContentUrl, fetchFn).catch(() => ({ ok: false, reason: 'failed' as const }))
      : await downloadLineContent(env, messageId, fetchFn, MAX_IMAGE_BYTES);
    if (downloaded.ok) {
      const dataUrl = `data:${downloaded.mimeType};base64,${arrayBufferToBase64(downloaded.bytes)}`;
      return {
        content: [
          { type: 'text', text: IMAGE_SEEN_TEXT },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
        summary: '[對方發來一張圖片]',
        mediaKind: 'image',
        mediaFailed: false,
      };
    }
    const failedText = downloaded.reason === 'too_large' ? IMAGE_TOO_LARGE_TEXT : IMAGE_FAILED_TEXT;
    return {
      content: failedText,
      summary: '[對方發來一張圖片（下載失敗，未看到）]',
      mediaKind: 'image',
      mediaFailed: true,
    };
  }

  if (messageType === 'audio' && messageId) {
    const downloaded = await downloadLineContent(env, messageId, fetchFn, MAX_AUDIO_BYTES);
    if (downloaded.ok) {
      const transcript = await transcribeAudio(env, arrayBufferToBase64(downloaded.bytes), downloaded.mimeType, fetchFn);
      if (transcript) {
        return {
          content: `（對方發來一段語音，逐字稿如下）${transcript}`,
          summary: `語音逐字稿：${transcript}`,
          mediaKind: 'audio',
          mediaFailed: false,
        };
      }
    }
    return { content: AUDIO_FAILED_TEXT, summary: '[對方發來一段語音（未聽到）]', mediaKind: 'audio', mediaFailed: true };
  }

  if (messageType === 'video') {
    // 預覽圖（封面）是唯一能在 Worker 內拿到的畫面；沒有 ffmpeg 抽不了幀，
    // 也不下載整段影片（大、且沒有 ASR 也轉不出逐字稿）。
    if (messageId) {
      const preview = await downloadLinePreview(env, messageId, fetchFn);
      if (preview.ok) {
        const dataUrl = `data:${preview.mimeType};base64,${arrayBufferToBase64(preview.bytes)}`;
        return {
          content: [
            { type: 'text', text: VIDEO_SEEN_TEXT },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
          summary: '[對方發來一段影片（已看預覽圖）]',
          mediaKind: 'video',
          mediaFailed: false,
        };
      }
    }
    return {
      content: VIDEO_FAILED_TEXT,
      summary: '[對方發來一段影片（預覽圖未拿到，未看到）]',
      mediaKind: 'video',
      mediaFailed: true,
    };
  }

  if (messageType === 'sticker') {
    const keywords = (input.stickerKeywords ?? []).filter(Boolean);
    if (keywords.length > 0) {
      return {
        content: `（對方發來一個貼圖，貼圖關鍵字：${keywords.join('、')}。請照著這個感覺回，不要編造貼圖畫面。）`,
        summary: `[對方發來一個貼圖（${keywords.join('、')}）]`,
        mediaKind: 'sticker',
        mediaFailed: false,
      };
    }
    const placeholder = placeholderFor('sticker');
    return { content: placeholder, summary: placeholder, mediaKind: 'sticker', mediaFailed: false };
  }

  const placeholder = placeholderFor(messageType);
  return { content: placeholder, summary: placeholder, mediaKind: messageType, mediaFailed: false };
};
