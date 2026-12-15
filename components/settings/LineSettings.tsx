// components/settings/LineSettings.tsx
// 設定 →「LINE 接入」：綁定專屬 Worker（sullyos-line）、貼 LINE_WORKER_TOKEN、選角色、
// 上傳快照、拉回 LINE 對話、看伺服器狀態、緊急停用。
// 注意：這裡只貼 LINE_WORKER_TOKEN。LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN /
// JUZI_API_KEY 只放 Cloudflare Worker Secret，絕對不要貼進 App。
import React, { useCallback, useEffect, useState } from 'react';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import SettingsDetailPage from './SettingsDetailPage';
import Switch from '../os/Switch';
import { ApiInput, ApiSecretInput } from './ApiInput';
import { lineAuthHeaders, lineWebhookUrl, loadLineChannel, saveLineChannel, type LineChannelConfig } from '../../utils/lineChannel';
import { syncLineMessages, uploadCurrentLineSnapshot } from '../../utils/lineSnapshot';

export function LineSettingsEntry({ onOpen, configured, enabled }: {
  onOpen: () => void;
  configured: boolean;
  enabled?: boolean;
}) {
  return <div className="amsg-settings-entry-row"><button type="button" className="amsg-settings-entry" onClick={onOpen}>
    <span className="amsg-entry-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5" /><path strokeLinecap="round" strokeLinejoin="round" d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5Z" /></svg></span>
    <span className="min-w-0 flex-1 text-left">
      <span className="block text-sm font-semibold text-slate-600 tracking-wider">LINE 接入</span>
      <span className="mt-0.5 block truncate text-xs text-slate-400">{configured ? (enabled === false ? '已停用' : '已設定，LINE 上也能找他聊天') : '還沒設定 Worker'}</span>
    </span>
    <svg className="amsg-entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" /></svg>
  </button></div>;
}

interface LineStatus {
  ok: boolean;
  enabled: boolean;
  ownerUserId: string | null;
  characterId: string | null;
  pending: number;
  processing: number;
  failed: number;
  lastError: string | null;
  snapshot: { version: number; uploadedAt: number } | null;
}

export function LineSettingsPages({ onClose, addToast, characters, userProfile, apiConfig }: {
  onClose: () => void;
  addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  characters: CharacterProfile[];
  userProfile: UserProfile;
  apiConfig: APIConfig;
}) {
  const [config, setConfig] = useState<LineChannelConfig>(() => loadLineChannel());
  const [status, setStatus] = useState<LineStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [syncInfo, setSyncInfo] = useState('');

  const persist = useCallback((next: LineChannelConfig) => {
    setConfig(next);
    saveLineChannel(next);
  }, []);

  const fetchStatus = useCallback(async (cfg: LineChannelConfig = config) => {
    const headers = lineAuthHeaders(cfg);
    if (!cfg.workerUrl.trim() || !headers) { setStatus(null); return; }
    try {
      const res = await fetch(`${cfg.workerUrl.trim().replace(/\/+$/, '')}/line-status`, { headers });
      if (!res.ok) { setStatus(null); return; }
      setStatus(await res.json() as LineStatus);
    } catch { setStatus(null); }
  }, [config]);

  useEffect(() => { void fetchStatus(); }, [fetchStatus]);

  const character = characters.find(item => item.id === config.characterId);
  const webhookUrl = lineWebhookUrl(config.workerUrl);
  const ready = Boolean(config.workerUrl.trim() && config.token.trim() && config.characterId);

  const run = async (label: string, task: () => Promise<string>) => {
    if (busy) return;
    setBusy(label);
    try {
      const message = await task();
      addToast(message, 'success');
    } catch (error) {
      addToast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const uploadSnapshot = () => run('上傳快照', async () => {
    if (!character) throw new Error('請先選一個角色');
    await uploadCurrentLineSnapshot(config, character, userProfile, apiConfig);
    await fetchStatus();
    return '快照已上傳，Worker 現在知道他是誰、記得什麼';
  });

  const syncNow = () => run('同步', async () => {
    if (!config.characterId) throw new Error('請先選一個角色');
    const result = await syncLineMessages(config, config.characterId);
    setSyncInfo(result.pulled ? `拉回 ${result.pulled} 則，寫入 ${result.saved} 則` : '沒有新訊息');
    return result.pulled ? `已把 LINE 對話寫回私聊（${result.saved} 則）` : 'LINE 上沒有新訊息';
  });

  const toggleEnabled = async (next: boolean) => {
    const nextConfig = { ...config, enabled: next };
    persist(nextConfig);
    // 同步告訴 Worker：停用後他只收訊息不回覆，重新開啟才繼續。
    const headers = lineAuthHeaders(nextConfig);
    if (nextConfig.workerUrl.trim() && headers) {
      try {
        await fetch(`${nextConfig.workerUrl.trim().replace(/\/+$/, '')}/line-admin`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: next }),
        });
      } catch { /* 伺服器沒連上時本機開關仍已存，下次打開頁面會再同步狀態 */ }
    }
    await fetchStatus(nextConfig);
    addToast(next ? 'LINE 已開啟' : 'LINE 已停用（收到訊息也不會回）', 'info');
  };

  const copyWebhook = async () => {
    if (!webhookUrl) { addToast('請先填 Worker 地址', 'error'); return; }
    try {
      await navigator.clipboard.writeText(webhookUrl);
      addToast('Webhook 地址已複製，貼到 LINE Developers 就好', 'success');
    } catch {
      addToast(webhookUrl, 'info');
    }
  };

  return <SettingsDetailPage isOpen title="LINE 接入" onClose={onClose}>
    <div className="space-y-5 p-1 text-sm text-slate-600">
      <p className="text-xs leading-5 text-slate-500">
        在 LINE 上加他為好友就能聊天，關掉 App 也會回（伺服器端生成）。對話會寫回 App 裡跟他的私聊，兩邊是同一份記憶。
        設定方法見 <span className="font-semibold">docs/line-bot-setup.md</span>。
      </p>

      <section className="space-y-2">
        <label className="block text-xs font-semibold text-slate-500">Worker 地址</label>
        <ApiInput value={config.workerUrl} placeholder="https://sullyos-line.你的子域.workers.dev"
          aria-label="Worker 地址" onChange={event => persist({ ...config, workerUrl: event.target.value })} />
        <label className="block pt-1 text-xs font-semibold text-slate-500">LINE_WORKER_TOKEN（只貼這一把）</label>
        <ApiSecretInput value={config.token} placeholder="貼上 Worker Secret 裡的 LINE_WORKER_TOKEN"
          aria-label="LINE_WORKER_TOKEN" onApply={value => persist({ ...config, token: value })} />
        <p className="text-xs leading-5 text-rose-500">Channel Secret 和 Channel Access Token 只放在 Cloudflare Worker Secret，千萬不要貼進這裡。</p>
      </section>

      <section className="space-y-2">
        <label className="block text-xs font-semibold text-slate-500">綁定的角色</label>
        <select className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
          value={config.characterId} aria-label="綁定的角色"
          onChange={event => persist({ ...config, characterId: event.target.value })}>
          <option value="">請選擇…</option>
          {characters.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        {character ? <p className="text-xs text-slate-400">LINE 上的他就是 {character.name}，用同一份設定和世界書回覆。</p> : null}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-500">LINE 總開關</span>
          <Switch checked={config.enabled} aria-label="LINE 總開關" onChange={next => void toggleEnabled(next)} />
        </div>
        <p className="text-xs leading-5 text-slate-400">關掉後 Worker 收到訊息只會回 200，不會生成、不會回覆；打開後待辦的訊息會繼續處理。</p>
      </section>

      <section className="space-y-2">
        <div className="text-xs font-semibold text-slate-500">伺服器狀態</div>
        {status ? <ul className="space-y-1 text-xs leading-5">
          <li>狀態：{status.enabled ? '開啟中' : '已停用'}</li>
          <li>擁有者：{status.ownerUserId ? '已鎖定（只有你能叫他）' : '還沒人傳過訊息，第一次傳訊息的人會自動鎖定'}</li>
          <li>待處理：{status.pending} 則{status.failed ? `，失敗 ${status.failed} 則` : ''}</li>
          <li>快照：{status.snapshot ? `第 ${status.snapshot.version} 版，${new Date(status.snapshot.uploadedAt).toLocaleString()}` : '還沒上傳'}</li>
          {status.lastError ? <li className="text-rose-500">最近錯誤：{status.lastError}</li> : null}
        </ul> : <p className="text-xs text-slate-400">連不上 Worker：檢查地址和 Token 是否填對、Worker 是否已部署。</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
            disabled={!ready || busy !== null} onClick={uploadSnapshot}>{busy === '上傳快照' ? '上傳中…' : '上傳快照'}</button>
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50"
            disabled={!ready || busy !== null} onClick={syncNow}>{busy === '同步' ? '同步中…' : '立即同步對話'}</button>
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold"
            disabled={!webhookUrl} onClick={() => void copyWebhook()}>複製 Webhook 地址</button>
        </div>
        {syncInfo ? <p className="text-xs text-slate-400">{syncInfo}</p> : null}
        {webhookUrl ? <p className="break-all text-xs text-slate-400">Webhook：{webhookUrl}</p> : null}
      </section>

      <section className="space-y-1 text-xs leading-5 text-slate-400">
        <div className="font-semibold text-slate-500">白名單（只有你）</div>
        <p>第一個在 LINE 上傳訊息給他的人會自動鎖定為擁有者，之後只回你一個人。群組以後再說，現在先不開。</p>
      </section>
    </div>
  </SettingsDetailPage>;
}
