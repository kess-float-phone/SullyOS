import type { APIConfig, CharacterProfile, CompanionSttConfig, CompanionVideoApiConfig, VisionApiConfig } from '../../types';
import { dialogueMaxTokens, resolveDialogueApi } from '../characterApi';
import { safeFetchJson, extractContent } from '../safeApi';
import { blobDataUrl } from './capture';
import { isOfficialCompanionMiniMax, companionVideoEndpoint, videoRequestParameters } from './videoProviders';
import { companionTestImage, companionTestVideo } from './testMedia';
import referenceClipUrl from './reference-shapes.mp4?url';
import { CompanionVoice } from './voice';
import { startCompanionListening, type ListeningCallbacks, type ListeningDiagnostics } from './listening';
import { startDoubaoListening } from './doubaoListening';
import { speechEmotionNames } from './doubaoProtocol';

export interface CompanionTestResult { summary: string; detail?: string }
export type CompanionTestProgress = (message: string, diagnostics?: ListeningDiagnostics) => void;
export type CompanionTestRun = (signal: AbortSignal, progress: CompanionTestProgress) => Promise<CompanionTestResult>;
type Endpoint = Pick<APIConfig, 'baseUrl' | 'apiKey' | 'model'>;

async function probe(api: Endpoint, body: object, signal: AbortSignal, char?: CharacterProfile, endpoint?: string) {
  const url = new URL(api.baseUrl.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('請填寫有效的 HTTP(S) API 地址');
  if (!api.model.trim()) throw new Error('請填寫模型 ID');
  const response = await safeFetchJson(endpoint ?? `${api.baseUrl.trim().replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST', signal, ...(endpoint ? { redirect: 'error' as const, credentials: 'omit' as const } : {}),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api.apiKey}` },
    body: JSON.stringify({ model: api.model, ...body }),
  }, 0, 60_000, { appId: 'companion', appName: '同行', charId: char?.id, charName: char?.name, purpose: '测试连接' });
  signal.throwIfAborted();
  const text = extractContent(response).trim();
  if (!text) throw new Error('介面已回應，但沒有返回正文；請檢查模型、輸出額度或思考參數');
  return text;
}

// Fixed diagnostic prompts intentionally do not load character context, memories or chat history.
export async function testCompanionDialogue(api: APIConfig, char: CharacterProfile | undefined, signal: AbortSignal) {
  const selected = resolveDialogueApi(api, char, api.companionDialogueApi);
  const detail = await probe(selected, { stream: selected.stream ?? true, max_tokens: dialogueMaxTokens(selected),
    messages: [{ role: 'user', content: '這是介面連通測試，請只回覆一句簡短的中文問候。' }] }, signal, char);
  return { summary: '已收到對話模型回覆', detail };
}

export async function testCompanionImage(api: APIConfig | VisionApiConfig, signal: AbortSignal, char?: CharacterProfile, dialogue = false) {
  const detail = await probe(api, { stream: dialogue ? (api as APIConfig).stream ?? true : false,
    max_tokens: dialogue ? dialogueMaxTokens(api as APIConfig) : 1200, messages: [{ role: 'user', content: [
    { type: 'text', text: '請簡短描述圖片中的形狀和顏色。' },
    { type: 'image_url', image_url: { url: companionTestImage() } },
  ] }] }, signal, char);
  return { summary: '已收到圖片描述，請核對是否為白底紅色圓形', detail };
}

export async function testCompanionVideo(api: CompanionVideoApiConfig, signal: AbortSignal, progress: (text: string) => void, char?: CharacterProfile) {
  progress('正在生成 2 秒圖形樣片，不使用攝影機');
  const clip = await companionTestVideo(signal), url = await blobDataUrl(clip.blob, signal);
  progress('樣片已生成，正在請求影片模型');
  return sendVideoTest(api, signal, url, clip.blob.size, char);
}

export async function testMiniMaxReferenceVideo(api: CompanionVideoApiConfig, signal: AbortSignal, progress: (text: string) => void) {
  if (!isOfficialCompanionMiniMax(api)) {
    throw new Error('MiniMax 共用 Key 僅用於所選地區的官方影片地址');
  }
  // The bundled H.264 clip has four seconds per scene and regular keyframes.
  signal.throwIfAborted();
  const response = await fetch(referenceClipUrl, { signal });
  if (!response.ok) throw new Error('無法讀取標準樣片，請重新整理測試站後重試');
  const clip = await response.blob();
  const url = await blobDataUrl(clip.slice(0, clip.size, 'video/mp4'), signal);
  progress('正在向 MiniMax 傳送 8 秒標準樣片');
  return sendVideoTest(api, signal, url, clip.size);
}

async function sendVideoTest(api: CompanionVideoApiConfig, signal: AbortSignal, url: string, bytes: number, char?: CharacterProfile) {
  signal.throwIfAborted();
  const endpoint = companionVideoEndpoint(api);
  const checkMiniMax = isOfficialCompanionMiniMax(api);
  const started = performance.now();
  const receipt = () => {
    if (!checkMiniMax) return '';
    const observed = performance.getEntriesByName?.(endpoint, 'resource').some(entry => entry.startTime >= started);
    return `樣片 ${bytes} 字節 · ${observed ? '瀏覽器網路記錄' : '請求目標（瀏覽器未提供網路記錄）'} api.minimax.cn · 禁止重新導向`;
  };
  let detail: string;
  try { detail = await probe(api, { stream: false, ...videoRequestParameters(api), messages: [{ role: 'user', content: [
    { type: 'video_url', video_url: { url, ...(['doubao', 'minimax'].includes(api.provider ?? '') ? { fps: 1 } : {}) } },
    { type: 'text', text: '請按先後順序，簡短描述這段影片中形狀和顏色的變化。' },
  ] }] }, signal, char, endpoint); }
  catch (error) {
    signal.throwIfAborted();
    if (!checkMiniMax) throw error;
    throw new Error(`${error instanceof Error ? error.message : '影片請求失敗'} · ${receipt()}`);
  }
  return { summary: '已收到影片描述，請核對是否為紅色圓形 → 藍色方形', detail: [detail, receipt()].filter(Boolean).join('\n\n') };
}

export async function testCompanionVoice(api: APIConfig, char: CharacterProfile, signal: AbortSignal, progress: (text: string) => void) {
  signal.throwIfAborted();
  const voice = new CompanionVoice(); voice.prime(api);
  const close = () => voice.close(); signal.addEventListener('abort', close, { once: true });
  let audible = false;
  progress('正在合成測試短句，請留意聲音');
  try {
    await voice.play('這是同行的語音測試，我能陪你一起逛街。', char, api, signal, () => {}, () => {
      audible = true; progress('正在播放目前角色的音色');
    }, { skipCache: true });
    signal.throwIfAborted();
    if (!audible) throw new Error('介面已結束，但未偵測到音訊播放，請檢查音色、額度和瀏覽器音訊權限');
    return { summary: '已合成並完成播放', detail: '若仍聽不到聲音，請檢查裝置音量和輸出裝置。' };
  } finally { signal.removeEventListener('abort', close); close(); }
}

export function testCompanionStt(config: CompanionSttConfig, signal: AbortSignal, progress: CompanionTestProgress): Promise<CompanionTestResult> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let stop: (() => void) | undefined, settled = false, latest = '請允許麥克風，說一句話後稍作停頓；最長 30 秒';
    let diagnostics: ListeningDiagnostics | undefined;
    const publish = (message = latest) => { latest = message; if (!settled) progress(message, diagnostics); };
    const finish = (error?: unknown, text?: string) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', cancel); stop?.();
      if (error) reject(error); else resolve({ summary: '已收到最終辨識文字', detail: text });
    };
    const cancel = () => finish(signal.reason ?? new DOMException('已取消', 'AbortError'));
    const timer = setTimeout(() => finish(new Error('30 秒內未得到確認文字；請檢查麥克風輸入、權限或辨識服務，再試一次')), 30_000);
    signal.addEventListener('abort', cancel, { once: true });
    publish();
    const callbacks: ListeningCallbacks = {
      speech: () => {}, partial: text => { if (text) publish(`暫時辨識：${text}`); },
      final: (text, tones) => {
        if (!text.trim()) return;
        const tone = tones?.map(item => speechEmotionNames[item.emotion]).join(' → ') || '本句未返回標籤';
        finish(undefined, config.provider === 'doubao' ? `${text.trim()}\n豆包估計的語氣：${tone}` : text.trim());
      },
      error: message => finish(new Error(message)),
      state: text => publish(`${text}；請說一句話後稍作停頓`),
      diagnostics: data => { diagnostics = data; publish(); },
    };
    try { stop = config.provider === 'doubao' ? startDoubaoListening(config, callbacks, { detectEmotion: true }) : startCompanionListening(callbacks); if (settled) stop(); }
    catch (error) { finish(error); }
  });
}

/** Provider errors can echo credentials. Redact before rendering, copying or keeping results in UI state. */
export function redactCompanionTestText(text: string, config: unknown) {
  const secrets: string[] = [];
  const scan = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string' && /key|token|secret|password/i.test(key) && item.trim()) secrets.push(item, encodeURIComponent(item));
      else if (item && typeof item === 'object') scan(item);
    }
  };
  scan(config);
  for (const secret of secrets.sort((a, b) => b.length - a.length)) text = text.split(secret).join('[已隱藏憑據]');
  return text.replace(/https?:\/\/[^\s<>"']+/g, '[介面地址]').slice(0, 1600);
}
