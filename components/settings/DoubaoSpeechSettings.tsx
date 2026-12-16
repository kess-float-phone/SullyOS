import { ApiSecretInput } from './ApiInput';
import React, { useState } from 'react';
import type { CompanionSttConfig } from '../../types';
import { normalizeApiCredential } from '../../utils/apiConfigNormalize';
import { testCompanionStt } from '../../utils/companion/apiTests';
import { CompanionApiTest } from '../companion/CompanionApiTest';

/** Keep credential drafts in the parent settings form so every save path sees the same values. */
export function useDoubaoSpeechDraft(config?: CompanionSttConfig) {
  const [key, setKey] = useState('');
  const [clear, setClear] = useState(false);
  const [spec, setSpec] = useState<CompanionSttConfig['resourceId']>();
  const reset = () => { setKey(''); setClear(false); setSpec(undefined); };
  React.useEffect(reset, [config?.apiKey, config?.resourceId]);
  const resourceId = spec ?? config?.resourceId ?? 'volc.seedasr.sauc.duration';
  const apiKey = normalizeApiCredential(key) || (clear ? '' : config?.apiKey ?? '');
  const savedMode = apiKey ? config?.provider ?? 'browser' : 'browser';
  const configDraft: CompanionSttConfig = { provider: savedMode, resourceId, apiKey };
  return { key, setKey, clear, setClear, resourceId, setSpec, reset, configDraft,
    edited: Boolean(key || clear || spec), hasSavedKey: Boolean(config?.apiKey) };
}

export function DoubaoSpeechSettings({ form, save, beforeTest }: {
  form: ReturnType<typeof useDoubaoSpeechDraft>;
  save(config: CompanionSttConfig): void;
  beforeTest?(): void;
}) {
  const { key, setKey, clear, setClear, resourceId, setSpec, configDraft } = form;
  const draft: CompanionSttConfig = { ...configDraft, provider: 'doubao' };
  const apiKey = draft.apiKey;
  const [message, setMessage] = useState('');
  return <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700">
    <strong>豆包串流語音識別 2.0</strong>
    <label className="block">豆包語音 API Key<ApiSecretInput aria-label="豆包語音 API Key"
      className="mt-1 block w-full rounded border p-2" value={key} onApply={next => setKey(next)}
      placeholder={form.hasSavedKey ? '已儲存，留空沿用' : '填寫豆包語音控制檯的 Key'}/></label>
    {form.hasSavedKey && <label className="flex gap-2"><input type="checkbox" checked={clear} onChange={e => setClear(e.target.checked)}/>移除已儲存的 Key</label>}
    <label className="block">服務規格<select aria-label="豆包識別服務規格" className="ml-2 rounded border p-1" value={resourceId} onChange={e => setSpec(e.target.value as typeof resourceId)}>
      <option value="volc.seedasr.sauc.duration">小時版</option><option value="volc.seedasr.sauc.concurrent">併發版</option>
    </select></label>
    <div className="flex flex-wrap gap-3 text-primary underline">
      <a href="https://console.volcengine.com/speech/new/overview" target="_blank" rel="noreferrer">開通豆包語音</a>
      <a href="https://console.volcengine.com/speech/new/setting/apikeys?projectName=default" target="_blank" rel="noreferrer">獲取語音 Key</a>
    </div>
    <p>開始識別後，麥克風音訊和語音 Key 經應用語音代理發給豆包。Key 儲存在本機並隨系統設定備份。</p>
    <CompanionApiTest label="測試豆包語音識別" description="說一句話並停頓，顯示識別文字後自動停止。測試使用目前填寫的 Key。" config={draft}
      disabled={!apiKey} begin={() => beforeTest?.()} run={(signal, progress) => testCompanionStt(draft, signal, progress)}/>
    <button type="button" className="rounded-lg bg-primary px-3 py-2 font-semibold text-white disabled:opacity-40" disabled={!apiKey && !clear}
      onClick={() => { save({ ...draft, provider: apiKey ? 'doubao' : 'browser' }); form.reset(); setMessage(apiKey ? '已保存，同行和电话共用这份语音设置。' : '已移除语音 Key'); }}>
      {clear && !apiKey ? '確認移除豆包 Key' : '儲存並使用豆包'}</button>
    {message && <p role="status">{message}</p>}
  </div>;
}
