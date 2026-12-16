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
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('请填写有效的 HTTP(S) Base URL');
      if (blocked) throw new Error('请先填写自己的跨域地址');
      if (!draft.model) throw new Error('请填写支持视频输入的模型 ID');
      save(draft);
      setKey(''); setClearKey(false); setMessage('已保存。回到同行，在「视频理解」选择这个服务即可使用。');
    } catch (error) { setMessage(error instanceof Error ? error.message : '保存失败'); }
  }}>
    {blocked && <p role="note">這個官方入口需要自行配置跨域地址。開鏡頭時僅在本機預覽。</p>}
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
    <CompanionApiTest label="測試影片 API" successLabel="已收到回复" description="傳送紅圓變藍方的樣片，核對模型能否說對畫面。可能消耗少量額度。" config={testConfig ?? draft}
      disabled={blocked || !testConfig || !draft.baseUrl || !draft.model} begin={begin} run={(signal, progress) => officialMiniMax
        ? testMiniMaxReferenceVideo(testConfig ?? draft, signal, progress) : testCompanionVideo(testConfig ?? draft, signal, progress)}/>
    <details><summary>無法直連？配置自己的跨域地址</summary>
      <p>連續上傳影片流量較大，同行不提供公共影片轉發。豆包 Agent Plan 和智譜國內介面需要自配跨域地址。可讓 AI 指導部署，再選擇「自配介面」填入自己的地址。</p>
      <button type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(CORS_HELP); setCopyStatus('已复制，可粘贴给 AI'); }
        catch { setCopyStatus(CORS_HELP); }
      }}>複製給 AI 的配置說明</button>
      {copyStatus && <p role="status">{copyStatus}</p>}
      <CompanionApiTest label="檢查瀏覽器直連" successLabel="检查完成" description="傳送空請求檢查跨域，不傳送影片。" config={testConfig ?? draft}
        disabled={!draft.baseUrl} begin={begin} run={signal => testCompanionVideoDirect(testConfig ?? draft, signal)}/>
    </details>
  </form>;
}

const CORS_HELP = '我想给 SullyOS 同行配置自己的视频转发地址。请先问我网页来源和视频服务商，再指导我在自己的 Cloudflare Worker 上部署。只转发到指定的官方 Chat Completions 端点，要求访问鉴权，限制来源、请求大小和频率。支持 OPTIONS 和 POST，允许 Authorization 和 Content-Type，拒绝重定向。保留请求中的 Base64 MP4 和模型参数，不存储或记录视频及 Key。不要让我把真实 Key 发到聊天里。最后告诉我在「视频理解 → 自配接口」填写哪个 Base URL 和模型 ID，并用内置样片验证。';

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
