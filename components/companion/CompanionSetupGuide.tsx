import React, { useRef } from 'react';
import type { APIConfig, CharacterProfile, TtsProvider } from '../../types';
import { resolveDialogueApi } from '../../utils/characterApi';
import { isVisionApiReady } from '../../utils/visionApi';
import { resolveTtsProvider } from '../../utils/ttsProvider';
import { canSynthesizeSpeech } from '../../utils/ttsRouter';
import { readStoredPresets, slotFromPreset } from '../../utils/apiSlots';
import { STT_PROVIDER_OPTIONS, isSttProviderConfigured } from '../../utils/speechToText';
import { COMPANION_VOICE_GUIDES, companionDialogueReady, companionSpeechProvider, type CompanionSetupTarget } from '../../utils/companion/setup';
import { COMPANION_VIDEO_PROVIDERS, domesticMiniMaxVideoKey, isOfficialCompanionMiniMax, resolveCompanionVideoApi, selectedVideoProvider, videoNeedsOwnEndpoint, videoProfile, type CompanionVideoProvider } from '../../utils/companion/videoProviders';
import type { CompanionImageMode } from '../../utils/companion/vision';
import { testCompanionDialogue, testCompanionVideo, testMiniMaxReferenceVideo, testCompanionImage, testCompanionStt, testCompanionVoice } from '../../utils/companion/apiTests';
import { FishVoiceTest } from './FishVoiceTest';
import { CompanionApiTest } from './CompanionApiTest';

export type CompanionService = 'dialogue' | 'video' | 'stt' | 'voice';
export const serviceTitles = { dialogue: '對話模型', video: '影片理解', stt: '語音辨識', voice: '角色語音' } as const;
const voiceKeyFields = { minimax: 'minimaxApiKey', fishaudio: 'fishAudioApiKey', elevenlabs: 'elevenLabsApiKey' } as const;

export function CompanionSetupGuide({ service, char, api, canListen, navigate, save, imageMode, changeImageMode, beforeTest }: {
  service: CompanionService; char?: CharacterProfile; api: APIConfig; canListen: boolean;
  navigate(target: CompanionSetupTarget, provider?: string): void; save(config: Partial<APIConfig>): void; beforeTest(): void;
  imageMode: CompanionImageMode; changeImageMode(mode: CompanionImageMode): void;
}) {
  const running = useRef<() => void>();
  const begin = (cancel: () => void) => { running.current?.(); running.current = cancel; beforeTest(); };
  const selectedApi = resolveDialogueApi(api, char, api.companionDialogueApi);
  const choice = (id: string, name: string, active: boolean, choose: () => void, detail?: string) =>
    <button type="button" className="companion-service-choice" key={id} aria-pressed={active} onClick={choose}>
      <span>{name}</span>{detail && <small>{detail}</small>}<b aria-hidden="true">{active ? '✓' : '›'}</b>
    </button>;
  if (service === 'dialogue') {
    const presets = readStoredPresets();
    return <div className="companion-service-form">
      {choice('default', '沿用聊天模型', !api.companionDialogueApi, () => save({ companionDialogueApi: undefined }), resolveDialogueApi(api, char).model)}
      {presets.map(p => choice(p.id, p.name, api.companionDialogueApi?.presetId === p.id, () => save({ companionDialogueApi: slotFromPreset(p) }), p.config.model))}
      <button className="companion-link" onClick={() => navigate('api')}>管理對話 API 預設 ↗</button>
      <CompanionApiTest label="測試對話模型" description={selectedApi.model} config={selectedApi} begin={begin} disabled={!companionDialogueReady(api, char)} run={signal => testCompanionDialogue(api, char, signal)}/>
    </div>;
  }
  if (service === 'video') {
    const provider = selectedVideoProvider(api);
    const resolve = (id: CompanionVideoProvider) => resolveCompanionVideoApi(videoProfile(api, id), domesticMiniMaxVideoKey(api), api.minimaxRegion === 'overseas' ? api.minimaxApiKey : '');
    const selected = resolve(provider);
    const ready = (id: CompanionVideoProvider) => {
      const video = resolve(id);
      return !!video?.baseUrl && !!video.model && !videoNeedsOwnEndpoint(video.baseUrl) && (id === 'custom' || !!video.apiKey);
    };
    return <div className="companion-service-form">
      {(Object.keys(COMPANION_VIDEO_PROVIDERS) as CompanionVideoProvider[]).filter(id => id !== 'zhipu' || provider === id).map(id =>
        choice(id, COMPANION_VIDEO_PROVIDERS[id].name, id === provider, () => ready(id) ? save({ companionVideoProvider: id }) : navigate('video', id), ready(id) ? undefined : '前往設定'))
      }
      <p><strong>方舟 Agent Plan 套餐需要自行設定相容的跨來源轉接服務。</strong>購買前請確認你已有可用的轉接網址。</p>
      <button className="companion-link" onClick={() => navigate('video', provider)}>設定影片理解 ↗</button>
      {ready(provider) && selected && <CompanionApiTest label="測試影片 API" description="傳送範例影片，核對畫面內容。" config={selected} begin={begin}
        run={(signal, progress) => isOfficialCompanionMiniMax(selected) ? testMiniMaxReferenceVideo(selected, signal, progress) : testCompanionVideo(selected, signal, progress)}/>}
    <details><summary>給角色補充截圖</summary>
      <p>預設只傳送影片摘要。本次同行可另選一種方式補充畫面細節。</p>
      <label><input type="checkbox" checked={imageMode === 'direct'} onChange={e => changeImageMode(e.target.checked ? 'direct' : 'none')}/> 主對話模型支援圖片，隨完整回覆附圖</label>
      <label><input type="checkbox" disabled={!isVisionApiReady(api.visionApi)} checked={imageMode === 'helper'} onChange={e => changeImageMode(e.target.checked ? 'helper' : 'none')}/> 用獨立圖片辨識 API 轉成文字</label>
      <button type="button" className="companion-link" onClick={() => navigate('vision')}>去設定圖片辨識 API</button>
      {imageMode === 'direct' && <CompanionApiTest label="測試主模型識圖" description="傳送白底紅圓測試圖。" config={selectedApi}
        disabled={!companionDialogueReady(api, char)} begin={begin} run={signal => testCompanionImage(selectedApi, signal, char, true)}/>}
      <CompanionApiTest label="測試獨立識圖 API" description="使用已儲存的圖片辨識設定傳送測試圖。" config={api.visionApi}
        disabled={!api.visionApi?.baseUrl || !api.visionApi.model} begin={begin} run={signal => testCompanionImage(api.visionApi!, signal)}/>
    </details>
    </div>;
  }
  if (service === 'stt') {
    const active = companionSpeechProvider(api);
    const follow = api.companionSttProvider === 'settings' || (!api.companionSttProvider && !api.companionStt);
    return <div className="companion-service-form">
      {choice('settings', '沿用語音設定', follow, () => save({ companionSttProvider: 'settings' }))}
      {STT_PROVIDER_OPTIONS.map(opt => {
        const ready = isSttProviderConfigured(opt.id, api);
        return choice(opt.id, opt.label, !follow && active === opt.id, () => ready ? save({ companionSttProvider: opt.id }) : navigate('stt', opt.id),
          ready ? opt.id === 'doubao' ? '連續收音' : '點一下開始錄音' : '前往設定');
      })}
      {choice('browser', '瀏覽器語音辨識', !follow && active === 'browser', () => save({ companionSttProvider: 'browser' }), canListen ? '連續收音' : '目前裝置不支援')}
      <button className="companion-link" onClick={() => navigate('stt', active)}>設定語音辨識 ↗</button>
      {active === 'doubao' && <p>豆包辨識出的語氣會和文字一起傳給角色，可先測試結果。</p>}
      {(active === 'browser' || active === 'doubao') && <CompanionApiTest label="測試語音辨識" description="說一句話並停頓，確認轉成文字的結果。" config={[active, api.companionStt]}
        disabled={active === 'browser' ? !canListen : !api.companionStt?.apiKey} begin={begin}
        run={(signal, progress) => testCompanionStt({ apiKey: '', resourceId: 'volc.seedasr.sauc.duration', ...api.companionStt, provider: active }, signal, progress)}/>}
    </div>;
  }
  const voice = api.companionTtsProvider ?? resolveTtsProvider(api);
  const draft = { ...api, ttsProvider: voice };
  return <div className="companion-service-form">
    {choice('settings', '沿用設定中的角色語音', !api.companionTtsProvider, () => save({ companionTtsProvider: undefined }), COMPANION_VOICE_GUIDES[resolveTtsProvider(api)].name)}
    {(Object.keys(COMPANION_VOICE_GUIDES) as TtsProvider[]).map(id => {
      const ready = Boolean(api[voiceKeyFields[id]]?.trim());
      return choice(id, COMPANION_VOICE_GUIDES[id].name, id === api.companionTtsProvider, () => ready ? save({ companionTtsProvider: id }) : navigate('voice', id), ready ? undefined : '前往設定');
    })}
    <button className="companion-link" onClick={() => navigate('voice', voice)}>設定語音平台 ↗</button>
    <button className="companion-link" disabled={!char} onClick={() => navigate('character')}>設定目前角色音色 ↗</button>
    {voice === 'fishaudio' ? <FishVoiceTest api={draft} characters={char ? [char] : []} begin={begin}/> :
      <CompanionApiTest label="試聽角色語音" description="用目前角色音色合成一句話。" config={draft} disabled={!char || !canSynthesizeSpeech(char, draft)} begin={begin}
        run={(signal, progress) => testCompanionVoice(draft, char!, signal, progress)}/>}
  </div>;
}
