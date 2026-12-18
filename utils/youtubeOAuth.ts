/**
 * YouTube 帳號授權（T-47）：Google Identity Services 的 Token Model。
 *
 *   - 使用者只在音樂「連線設定」填自己的 OAuth Client ID（BYOK，同 youtubeApiKey，絕不進 VITE_）；
 *     不用 client secret、不拿 refresh token。
 *   - 每次按「立即同步」才向 Google 要一把短效 access token（彈出視窗；同意過的帳號通常一閃即過），
 *     只放在這次同步的記憶體裡，用完就丟，不寫 localStorage、不進備份。
 *   - 範圍只要 youtube.readonly：只讀，不寫回 YouTube。不加 Worker、沒有背景排程；
 *     離線／背景同步之後另定後端方案。
 *
 * GIS 腳本（accounts.google.com/gsi/client）只在 YouTube 同步區出現、已填 Client ID 時才載入，
 * 見 docs/data-flows.md。
 */
import { Capacitor } from '@capacitor/core';
import { IS_IOS_PACKAGE } from './iosPackage';

export const YT_OAUTH_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
export const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

export interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}
interface GisTokenClient { requestAccessToken(override?: { prompt?: string }): void }
export interface GisOauth2 {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    prompt?: string;
    include_granted_scopes?: boolean;
    callback: (resp: GisTokenResponse) => void;
    error_callback?: (err: { type?: string }) => void;
  }): GisTokenClient;
}

export type YouTubeOAuthErrorCode = 'unsupported' | 'not_configured' | 'denied' | 'popup' | 'load' | 'token';

export class YouTubeOAuthError extends Error {
  code: YouTubeOAuthErrorCode;
  constructor(code: YouTubeOAuthErrorCode, message: string) {
    super(message);
    this.name = 'YouTubeOAuthError';
    this.code = code;
  }
}

/** 安裝包（Capacitor 原生殼／iOS 包）不是一般網站來源，Google 彈窗授權不支援，先不開放。 */
export function youtubeOAuthSupported(): boolean {
  try {
    if (IS_IOS_PACKAGE || Capacitor.isNativePlatform()) return false;
  } catch { /* 讀不到原生橋就當網頁版 */ }
  return typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol);
}

/** 要在 Google 用戶端「已授權的 JavaScript 來源」登記的網址（只到網域，不含路徑）。 */
export const youtubeOAuthOrigin = (loc: Pick<Location, 'origin'> = window.location): string => loc.origin;

const currentGis = (): GisOauth2 | null =>
  (typeof window !== 'undefined' && (window as any).google?.accounts?.oauth2) || null;

let gisLoading: Promise<GisOauth2> | null = null;

/** 載入 GIS 腳本（只載一次）。進同步區就先載，按鈕按下時才能同步開彈窗、不被瀏覽器擋。 */
export function loadGoogleIdentity(doc: Document = document): Promise<GisOauth2> {
  const ready = currentGis();
  if (ready) return Promise.resolve(ready);
  if (gisLoading) return gisLoading;
  gisLoading = new Promise<GisOauth2>((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      const gis = currentGis();
      if (gis) resolve(gis);
      else reject(new YouTubeOAuthError('load', 'Google 登入元件載入了但無法使用，請重新整理再試'));
    };
    script.onerror = () => reject(new YouTubeOAuthError('load', '載入 Google 登入元件失敗，請確認網路或關掉擋廣告外掛再試'));
    doc.head.appendChild(script);
  }).catch(e => { gisLoading = null; throw e; });
  return gisLoading;
}

export const isGoogleIdentityReady = (): boolean => !!currentGis();

/**
 * 向 Google 要一把 access token（只回傳，不存）。必須在使用者按按鈕的同一個事件裡呼叫，
 * GIS 已載入時會同步開出彈窗；還沒載入就先等載入（瀏覽器可能擋彈窗，會請使用者再按一次）。
 */
export function requestYouTubeAccessToken(opts: { clientId: string; gis?: GisOauth2 | null }): Promise<string> {
  const clientId = opts.clientId.trim();
  if (!clientId) return Promise.reject(new YouTubeOAuthError('not_configured', '請先在連線設定填 YouTube OAuth Client ID'));
  if (!youtubeOAuthSupported()) return Promise.reject(new YouTubeOAuthError('unsupported', '安裝包版本還不能連結 YouTube 帳號，請用網頁版'));
  const run = (gis: GisOauth2) => new Promise<string>((resolve, reject) => {
    let client: GisTokenClient;
    try {
      client = gis.initTokenClient({
        client_id: clientId,
        scope: YT_OAUTH_SCOPE,
        include_granted_scopes: false,
        callback: resp => {
          if (resp.error || !resp.access_token) {
            reject(new YouTubeOAuthError(resp.error === 'access_denied' ? 'denied' : 'token',
              resp.error === 'access_denied' ? '你在 Google 取消了授權，沒有同步'
                : resp.error === 'invalid_client' ? 'Client ID 不對：請對照 Google Cloud 的 OAuth 用戶端重新貼上'
                  : `Google 回報授權錯誤：${resp.error_description || resp.error || '沒有發 token'}`));
            return;
          }
          if (resp.scope && !resp.scope.split(/\s+/).includes(YT_OAUTH_SCOPE)) {
            reject(new YouTubeOAuthError('denied', '沒有勾選允許讀取 YouTube，請再按一次並勾選「查看你的 YouTube 帳戶」'));
            return;
          }
          resolve(resp.access_token);
        },
        error_callback: err => {
          reject(new YouTubeOAuthError('popup', err?.type === 'popup_failed_to_open'
            ? '瀏覽器擋下了 Google 授權視窗，請允許彈出視窗後再按一次'
            : err?.type === 'popup_closed' ? 'Google 授權視窗被關掉了，沒有同步' : 'Google 授權沒有完成，請再按一次'));
        },
      });
    } catch (e: any) {
      reject(new YouTubeOAuthError('token', e?.message || 'Google 登入元件初始化失敗'));
      return;
    }
    client.requestAccessToken();
  });
  const gis = opts.gis === undefined ? currentGis() : opts.gis;
  if (gis) return run(gis);
  return loadGoogleIdentity().then(run);
}
