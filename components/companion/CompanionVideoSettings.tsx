import { ApiInput, ApiSecretInput } from '../settings/ApiInput';
import { CallChoice } from '../call/CallChoice';
import React, { useRef, useState } from 'react';
import { ArrowUpRight } from '@phosphor-icons/react';
import type { APIConfig, CompanionVideoApiConfig } from '../../types';
import { normalizeApiBaseUrl, normalizeApiCredential, normalizeApiModel } from '../../utils/apiConfigNormalize';
import { COMPANION_VIDEO_PROVIDERS, DEFAULT_COMPANION_VIDEO, domesticMiniMaxVideoKey, isCompanionArkPlan, isOfficialCompanionMiniMax, resolveCompanionVideoApi, selectedVideoProvider, videoProfile, videoNeedsOwnEndpoint, type CompanionVideoProvider } from '../../utils/companion/videoProviders';
import { CompanionApiTest, type BeginCompanionTest } from './CompanionApiTest';
import { companionVideoRouteLabel, testCompanionVideoDirect } from '../../utils/companion/videoConnection';
import { testCompanionVideo, testMiniMaxReferenceVideo } from '../../utils/companion/apiTests';
import './CompanionVideoSettings.css';

function VideoApiFields({ config, domesticMiniMaxKey, overseasKey, save, begin }: { config?: CompanionVideoApiConfig; domesticMiniMaxKey: string; overseasKey: string; save: (config: CompanionVideoApiConfig) => void; begin: BeginCompanionTest }) {
  const initial = config ?? DEFAULT_COMPANION_VIDEO;
  const provider = initial.provider ?? 'custom';
  const [showEndpoint, setShowEndpoint] = useState(!initial.provider || initial.provider === 'custom' || videoNeedsOwnEndpoint(initial.baseUrl));
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [model, setModel] = useState(initial.model);
  const [key, setKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [message, setMessage] = useState('');
  const guide = COMPANION_VIDEO_PROVIDERS[provider];
  const blocked = videoNeedsOwnEndpoint(baseUrl);
  const sameEndpoint = normalizeApiBaseUrl(baseUrl) === config?.baseUrl && provider === (config?.provider ?? 'custom');
  const draft: CompanionVideoApiConfig = { provider, baseUrl: normalizeApiBaseUrl(baseUrl), model: normalizeApiModel(model),
    apiKey: normalizeApiCredential(key) || (!clearKey && sameEndpoint ? config?.apiKey ?? '' : '') };
  const officialMiniMax = isOfficialCompanionMiniMax(draft);
  const testConfig = resolveCompanionVideoApi(draft, domesticMiniMaxKey, overseasKey);
  const useSharedKey = officialMiniMax && !draft.apiKey && !!(provider === 'minimax-overseas' ? overseasKey : domesticMiniMaxKey);
  const [copyStatus, setCopyStatus] = useState('');
  return <form className="companion-video-fields" onSubmit={event => {
    event.preventDefault();
    const url = normalizeApiBaseUrl(baseUrl);
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('請填寫有效的 HTTP(S) Base URL');
      if (blocked) throw new Error('請先填寫自己的跨域地址');
      if (!draft.model) throw new Error('請填寫支援影片輸入的模型 ID');
      save(draft);
      setKey(''); setClearKey(false); setMessage('已儲存。回到同行，在「影片理解」選擇這個服務即可使用。');
    } catch (error) { setMessage(error instanceof Error ? error.message : '儲存失敗'); }
  }}>
    {blocked && <p role="note">這個官方入口需要自行設定跨域地址。開鏡頭時僅在本機預覽。</p>}
    {!blocked && provider === 'doubao' && <small>使用普通方舟 Key，費用單獨計算。</small>}
    {provider === 'custom' && <small>影片和專用 Key 會傳送到你填寫的地址。</small>}
    <label>影片 API Key<ApiSecretInput aria-label="影片 API Key" value={key} onApply={next => { setKey(next); setMessage(''); }}
      placeholder={useSharedKey ? '已沿用設定中同地區的 MiniMax Key' : config?.apiKey && sameEndpoint && !clearKey ? '已儲存，留空保留原 Key' : '貼上影片服務的 Key'}/></label>
    {!blocked && provider !== 'custom' && !useSharedKey && <ExternalLink href={guide.keys}>獲取影片模型 Key</ExternalLink>}
    {config?.apiKey && sameEndpoint && <label className="companion-image-choice"><input type="checkbox" checked={clearKey} onChange={event => setClearKey(event.target.checked)}/>儲存時移除影片專用 Key</label>}
    <details open={showEndpoint} onToggle={event => setShowEndpoint(event.currentTarget.open)}><summary>模型與介面地址</summary>
      <label>影片 API Base URL<ApiInput aria-label="影片 API Base URL" type="url" required value={baseUrl} onChange={event => { setBaseUrl(event.target.value); setKey(''); setClearKey(true); }} placeholder="https://…/v1"/></label>
      <label>影片模型 ID<ApiInput aria-label="影片模型 ID" required value={model} onChange={event => setModel(event.target.value)}/></label>
      <small>{companionVideoRouteLabel(draft)}</small>
    </details>
    <p>開鏡頭後，每段約 8 秒的影片會直髮所選地址。</p>
    <div className="companion-setup-actions"><button type="submit" disabled={blocked}>儲存影片 API</button></div>
    {message && <p role="status">{message}</p>}
    <CompanionApiTest label="測試影片 API" successLabel="已收到回覆" description="傳送紅圓變藍方的樣片，核對模型能否說對畫面。可能消耗少量額度。" config={testConfig ?? draft}
      disabled={blocked || !testConfig || !draft.baseUrl || !draft.model} begin={begin} run={(signal, progress) => officialMiniMax
        ? testMiniMaxReferenceVideo(testConfig ?? draft, signal, progress) : testCompanionVideo(testConfig ?? draft, signal, progress)}/>
    <details><summary>無法直連？設定自己的跨域地址</summary>
      <p>連續上傳影片流量較大，同行不提供公共影片轉貼。豆包 Agent Plan 和智譜國內介面需要自配跨域地址。可讓 AI 指導部署，再選擇「自配介面」填入自己的地址。</p>
      <button type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(CORS_HELP); setCopyStatus('已複製，可貼上給 AI'); }
        catch { setCopyStatus(CORS_HELP); }
      }}>複製給 AI 的設定說明</button>
      {copyStatus && <p role="status">{copyStatus}</p>}
      <CompanionApiTest label="檢查瀏覽器直連" successLabel="檢查完成" description="傳送空請求檢查跨域，不傳送影片。" config={testConfig ?? draft}
        disabled={!draft.baseUrl} begin={begin} run={signal => testCompanionVideoDirect(testConfig ?? draft, signal)}/>
    </details>
  </form>;
}

const CORS_HELP = '我想給 SullyOS 同行設定自己的影片轉發地址。請先問我網頁來源和影片服務商，再指導我在自己的 Cloudflare Worker 上部署。只轉發到指定的官方 Chat Completions 端點，要求存取鑑權，限制來源、請求大小和頻率。支援 OPTIONS 和 POST，允許 Authorization 和 Content-Type，拒絕重新導向。保留請求中的 Base64 MP4 和模型參數，不儲存或記錄影片及 Key。不要讓我把真實 Key 發到聊天裡。最後告訴我在「影片理解 → 自配介面」填寫哪個 Base URL 和模型 ID，並用內置樣片驗證。';

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}<ArrowUpRight size={13} aria-hidden="true"/></a>;
}

export function CompanionVideoSettings({ api, initialProvider, saveVideoApi, onBeginTest }: {
  api: APIConfig; initialProvider?: CompanionVideoProvider; onBeginTest?: BeginCompanionTest; saveVideoApi(config: CompanionVideoApiConfig): void;
}) {
  const [provider, setProvider] = useState<CompanionVideoProvider>(initialProvider ?? selectedVideoProvider(api));
  const active = useRef<() => void>();
  const begin: BeginCompanionTest = cancel => { active.current?.(); active.current = cancel; onBeginTest?.(cancel); };
  return <div className="companion-video-settings">
    <CallChoice<CompanionVideoProvider> label="影片服務商" value={provider} onChange={setProvider} options={Object.entries(COMPANION_VIDEO_PROVIDERS).map(([value, guide]) => ({ value: value as CompanionVideoProvider, label: guide.name }))}/>
    {provider === 'doubao' && <p><strong>已買 Agent Plan？請選擇「自配介面」。套餐官方地址無法從測試站直接上傳影片。</strong></p>}
    <VideoApiFields key={provider} config={videoProfile(api, provider)} domesticMiniMaxKey={domesticMiniMaxVideoKey(api)}
      overseasKey={api.minimaxRegion === 'overseas' ? api.minimaxApiKey || '' : ''} begin={begin} save={saveVideoApi}/>
  </div>;
}
