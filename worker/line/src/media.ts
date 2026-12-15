// worker/line/src/media.ts
// LINE 媒體下載與轉換（計畫 §1.6）。
// - 圖片：下載後轉 base64，用 OpenAI 相容格式的 image_url part 送模型
//   （L9 驗過才正式用；若相容層不透傳，改走 visionApiConfig 槽位先轉文字描述——
//   第一版先送 image_url，失敗時在日誌留痕、降級為佔位描述，不瞎編內容）。
// - 影片：第一版降級「預覽圖＋音軌逐字稿」。Worker 內沒有 ffmpeg，
//   只取 LINE 提供的預覽圖；音軌轉文字需另外的 HTTP ASR 端點
//   （LINE_ASR_URL，未設時留佔位描述）。
// - 語音 M4A：同上，走 ASR；失敗留佔位描述。
// - 貼圖／位置／檔案：只留佔位描述，不解讀。
// - Threads 連結：先認出，現階段沒有 Threads token 可抓內容，
//   抓不到就請她截圖（不瞎編）。
// 原始媒體不寫 D1、不長期存；第一版不留檔 R2。

import type { LineEnv } from './types';

export interface MediaAnalysis {
  /** 餵給模型的訊息內容：字串，或 OpenAI 相容的多模態 parts。 */
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
  /** 寫進對話與記憶的文字摘要（不含二進位）。 */
  summary: string;
  /** 媒體類型（寫進 outbox 用）。 */
  mediaKind: string;
}

const LINE_API = 'https://api.line.me';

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

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

/**
 * 下載 LINE 媒體內容。LINE content 下載有大小限制；
 * 超過 10 MB 直接拒收（留佔位描述，不硬吃）。
 */
export const downloadLineContent = async (
  env: Pick<LineEnv, 'LINE_CHANNEL_ACCESS_TOKEN'>,
  messageId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ mimeType: string; bytes: ArrayBuffer } | null> => {
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token || !messageId) return null;
  const response = await fetchFn(`${LINE_API}/v2/bot/message/${encodeURIComponent(messageId)}/content`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  const contentLength = Number(response.headers.get('Content-Length') || '0');
  if (contentLength > 10 * 1024 * 1024) return null;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 10 * 1024 * 1024) return null;
  return { mimeType: response.headers.get('Content-Type') || 'application/octet-stream', bytes };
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
  /** LINE 影片事件帶的預覽圖 URL（若有）。 */
  previewImageUrl?: string;
}

/**
 * 把一則 LINE 訊息轉成餵給模型的內容。
 * 純文字直接回傳；圖片下載轉 image_url；語音／影片走 ASR（無 ASR 時佔位）。
 */
export const analyseIncomingMedia = async (
  env: LineEnv,
  input: IncomingMediaInput,
  fetchFn: typeof fetch = fetch,
): Promise<MediaAnalysis> => {
  const { messageType, messageId, text } = input;
  if (messageType === 'text') {
    const threadsUrl = extractThreadsUrl(text);
    if (threadsUrl) {
      // 第一版沒有 Threads token 可抓內容：不瞎編，提示她截圖或貼文字。
      return {
        content: `${text}\n（附帶的 Threads 連結目前打不開，請她截圖或把貼文文字貼過來，不要憑空猜測連結內容。）`,
        summary: `分享了一則 Threads 連結：${threadsUrl}（連結內容未能讀取）`,
        mediaKind: 'threads_share',
      };
    }
    return { content: text, summary: text, mediaKind: 'text' };
  }

  if (messageType === 'image' && messageId) {
    const downloaded = await downloadLineContent(env, messageId, fetchFn).catch(() => null);
    if (downloaded) {
      const dataUrl = `data:${downloaded.mimeType};base64,${arrayBufferToBase64(downloaded.bytes)}`;
      return {
        content: [
          { type: 'text', text: text || '對方發來一張圖片，請看圖回覆。' },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
        summary: '[對方發來一張圖片]',
        mediaKind: 'image',
      };
    }
    return { content: placeholderFor('image'), summary: placeholderFor('image'), mediaKind: 'image' };
  }

  if (messageType === 'audio' && messageId) {
    const downloaded = await downloadLineContent(env, messageId, fetchFn).catch(() => null);
    if (downloaded) {
      const transcript = await transcribeAudio(env, arrayBufferToBase64(downloaded.bytes), downloaded.mimeType, fetchFn);
      if (transcript) {
        return {
          content: `（對方發來一段語音，逐字稿如下）${transcript}`,
          summary: `語音逐字稿：${transcript}`,
          mediaKind: 'audio',
        };
      }
    }
    return { content: placeholderFor('audio'), summary: placeholderFor('audio'), mediaKind: 'audio' };
  }

  if (messageType === 'video') {
    // 第一版降級：預覽圖＋音軌逐字稿。無預覽圖、無 ASR 時留佔位描述。
    const parts: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = [
      { type: 'text', text: '對方發來一段影片。' },
    ];
    if (input.previewImageUrl) {
      parts.push({ type: 'image_url', image_url: { url: input.previewImageUrl } });
    }
    let transcript: string | null = null;
    if (messageId) {
      const downloaded = await downloadLineContent(env, messageId, fetchFn).catch(() => null);
      if (downloaded) {
        transcript = await transcribeAudio(env, arrayBufferToBase64(downloaded.bytes), downloaded.mimeType, fetchFn);
      }
    }
    if (transcript) parts.push({ type: 'text', text: `影片音軌逐字稿：${transcript}` });
    return {
      content: parts,
      summary: transcript ? `[對方發來一段影片] 音軌逐字稿：${transcript}` : '[對方發來一段影片]',
      mediaKind: 'video',
    };
  }

  const placeholder = placeholderFor(messageType);
  return { content: placeholder, summary: placeholder, mediaKind: messageType };
};
