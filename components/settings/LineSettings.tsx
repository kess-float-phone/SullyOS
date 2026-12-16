// components/settings/LineSettings.tsx
// 設定 →「LINE 接入」：綁定專屬 Worker（sullyos-line）、貼 LINE_WORKER_TOKEN、選角色、
// 上傳快照、拉回 LINE 對話、看伺服器狀態、緊急停用。
// LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN 只放 Cloudflare Worker Secret。
// 模型 Key 沿用 App 原有 API 設定，不必在 LINE 頁再填一次。
import React, { useCallback, useEffect, useState } from 'react';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import SettingsDetailPage from './SettingsDetailPage';
import Switch from '../os/Switch';
import { ApiInput, ApiSecretInput } from './ApiInput';
import { lineAuthHeaders, lineWebhookUrl, loadLineChannel, saveLineChannel, type LineChannelConfig } from '../../utils/lineChannel';
import { syncLineMessages, uploadCurrentLineSnapshot } from '../../utils/lineSnapshot';
import { markLineSnapshotDirty } from '../../utils/lineSnapshotSync';
import { LineProviderSyncError, resolveLineProvider, syncLineProvider } from '../../utils/lineProvider';
import { describeProactiveRunResult, fetchLineProactiveStatus, loadLastKnownLineProactiveStatus, runLineProactiveNow, updateLineProactiveConfig, type LineProactiveStatus } from '../../utils/lineProactive';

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
  // 主動訊息（Worker 的 /proactive-status）：連不上時顯示上次看到的狀態，不 crash。
  const [proactive, setProactive] = useState<LineProactiveStatus | null>(() => loadLastKnownLineProactiveStatus());
  const [proactiveStale, setProactiveStale] = useState(false);
  const [capDraft, setCapDraft] = useState('');
  // 安靜時段（台北時間整點）：預設 0:00–7:00，跟 Worker 的 fallback 一致；她改了才變。
  const [quietStartDraft, setQuietStartDraft] = useState('0');
  const [quietEndDraft, setQuietEndDraft] = useState('7');
  const [quietHoursPending, setQuietHoursPending] = useState(false);
  const [proactiveBusy, setProactiveBusy] = useState(false);
  const [proactiveTestBusy, setProactiveTestBusy] = useState(false);
  const [proactiveTestResult, setProactiveTestResult] = useState<string | null>(null);

  const persist = useCallback((next: LineChannelConfig) => {
    const previous = loadLineChannel();
    setConfig(next);
    saveLineChannel(next);
    // An explicit unbind can still revoke the old bound role while the same
    // authenticated Worker is selected. Never send an old key to a new Worker.
    if (previous.characterId && !next.characterId && previous.workerUrl === next.workerUrl.trim().replace(/\/+$/, '')
        && previous.token === next.token.trim()) {
      const stillUnbound = () => {
        const live = loadLineChannel();
        return !live.characterId && live.workerUrl === previous.workerUrl && live.token === previous.token;
      };
      void syncLineProvider(previous, null, { isCurrent: stillUnbound }).catch(error => {
        if (stillUnbound()) addToast(error instanceof LineProviderSyncError ? error.message : 'LINE 模型設定未能撤下', 'error');
      });
    }
    // LINE 綁定設定（地址／Token／角色／開關）變了：快照可能要重推（換角色／重開）。
    markLineSnapshotDirty('line-channel');
  }, [addToast]);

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

  const fetchProactiveStatus = useCallback(async (cfg: LineChannelConfig = config) => {
    const headers = lineAuthHeaders(cfg);
    if (!cfg.workerUrl.trim() || !headers) { setProactive(null); setProactiveStale(false); return; }
    const next = await fetchLineProactiveStatus(cfg);
    if (next) {
      setProactive(next);
      setProactiveStale(false);
      setCapDraft(String(next.dailyCap));
      setQuietStartDraft(String(next.quietStartHour ?? 0));
      setQuietEndDraft(String(next.quietEndHour ?? 7));
      setQuietHoursPending(false);
    } else {
      // 連不上：顯示上次看到的狀態（可能不是最新的），設定頁不 crash。
      setProactive(loadLastKnownLineProactiveStatus());
      setProactiveStale(true);
    }
  }, [config]);

  useEffect(() => { void fetchProactiveStatus(); }, [fetchProactiveStatus]);

  /** 改主動訊息開關／每日上限／安靜時段：直接寫 Worker 的 D1 flag，成功才更新畫面。 */
  const updateProactive = async (update: { enabled?: boolean; dailyCap?: number; quietStartHour?: number; quietEndHour?: number }) => {
    if (proactiveBusy) return;
    setProactiveBusy(true);
    try {
      const next = await updateLineProactiveConfig(config, update, proactive);
      setProactive(next);
      setProactiveStale(false);
      setCapDraft(String(next.dailyCap));
      setQuietStartDraft(String(next.quietStartHour ?? 0));
      setQuietEndDraft(String(next.quietEndHour ?? 7));
      setQuietHoursPending(next.quietHoursPending);
      if (typeof update.enabled === 'boolean') {
        addToast(update.enabled ? `主動訊息已開啟：他每天最多主動找你 ${next.dailyCap} 則` : '主動訊息已關閉', 'info');
      } else if (typeof update.dailyCap === 'number') {
        addToast(`每日上限已改成 ${next.dailyCap} 則`, 'success');
      } else if (typeof update.quietStartHour === 'number' || typeof update.quietEndHour === 'number') {
        if (next.quietHoursPending) {
          // POST 成功但 Worker 沒認安靜時段欄位：畫面顯示的仍是舊的生效時段，別讓她以為改好了。
          addToast(`安靜時段還沒生效：Worker 還沒更新到支援安靜時段設定的版本，目前仍是 ${next.quietStartHour ?? 0}:00–${next.quietEndHour ?? 7}:00；等 Worker 更新後再試一次`, 'info');
        } else {
          addToast(`安靜時段已改成 ${next.quietStartHour ?? 0}:00–${next.quietEndHour ?? 7}:00（台北時間）`, 'success');
        }
      }
    } catch (error) {
      addToast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setProactiveBusy(false);
    }
  };

  /** 立即測試主動訊息：跟每 2 小時排程同一條路（POST /proactive-run + force），不用等下次檢查。 */
  const testProactiveNow = async () => {
    if (proactiveBusy || proactiveTestBusy) return;
    if (!proactive?.enabled) {
      addToast('主動訊息開關還關著，先打開再測試', 'info');
      return;
    }
    setProactiveBusy(true);
    setProactiveTestBusy(true);
    setProactiveTestResult('正在請他決定要不要發…');
    try {
      const result = await runLineProactiveNow(config);
      setProactiveTestResult(describeProactiveRunResult(result));
      if (result.sent) addToast('已發送到 LINE', 'success');
      await fetchProactiveStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setProactiveTestResult(`測試失敗：${message}`);
      addToast(message, 'error');
    } finally {
      setProactiveBusy(false);
      setProactiveTestBusy(false);
    }
  };

  const clampCapDraft = (value: string): string => {
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n)) return '3';
    return String(Math.min(100, Math.max(0, n)));
  };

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
    return config.enabled && resolveLineProvider(apiConfig, character).provider
      ? '快照和 LINE 模型設定已同步'
      : '快照已上傳，LINE 模型未啟用，不會生成回覆';
  });

  const syncNow = () => run('同步', async () => {
    if (!config.characterId) throw new Error('請先選一個角色');
    const result = await syncLineMessages(config, config.characterId);
    setSyncInfo(result.pulled ? `拉回 ${result.pulled} 則，寫入 ${result.saved} 則` : '沒有新訊息');
    if (result.saved > 0) return `已把 LINE 對話寫回私聊（${result.saved} 則）`;
    return result.pulled ? '已確認重播訊息，沒有重複寫入' : 'LINE 上沒有新訊息';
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
        <p className="text-xs leading-5 text-slate-500">請只連你自己管理的 Worker。LINE 使用 App 目前有效的對話 API（角色設定優先於全域），模型金鑰會透過已驗證的 HTTPS 連線另行同步，不放進快照。未設定可用的 OpenAI 相容 API 金鑰時，LINE 不會生成回覆。</p>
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
        <div className="text-xs font-semibold text-slate-500">主動訊息（LINE 上他主動找你）</div>
        <p className="text-xs leading-5 text-slate-400">他想你／有事要說時，會自己在 LINE 上找你。回覆你的訊息不吃上限；安靜時段不發。</p>
        {proactive ? <>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">主動訊息開關</span>
            <Switch checked={proactive.enabled} aria-label="主動訊息開關" onChange={next => void updateProactive({ enabled: next })} />
          </div>
          <ul className="space-y-1 text-xs leading-5">
            <li>狀態：{proactive.enabled ? '開啟中' : '關閉中'}</li>
            <li>今日已發：{proactive.todaySent} / {proactive.dailyCap} 則</li>
            <li>下次可發：{proactive.nextAllowedAt > 0 && proactive.nextAllowedAt > Date.now() ? new Date(proactive.nextAllowedAt).toLocaleString() : '現在就可以發'}</li>
            {proactive.quietHours ? <li>安靜時段：{proactive.quietHours}（不發）</li> : null}
            {proactive.minSpacingMs ? <li>每則至少間隔：{proactive.minSpacingMs >= 3600000 ? `${proactive.minSpacingMs / 3600000} 小時` : `${Math.round(proactive.minSpacingMs / 60000)} 分鐘`}</li> : null}
          </ul>
          <div className="flex items-center gap-2 pt-1">
            <span className="text-xs font-semibold text-slate-500">每日上限</span>
            <button type="button" className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 text-sm font-semibold disabled:opacity-50"
              disabled={proactiveBusy} aria-label="每日上限減一"
              onClick={() => setCapDraft(clampCapDraft(String(Math.max(0, Number(capDraft || proactive.dailyCap) - 1))))}>−</button>
            <input type="number" inputMode="numeric" min={0} max={100} step={1} value={capDraft} aria-label="每日主動訊息上限"
              className="h-8 w-16 rounded-lg border border-slate-200 bg-white px-2 text-center text-sm"
              onChange={event => setCapDraft(event.target.value)} onBlur={() => setCapDraft(clampCapDraft(capDraft))} />
            <button type="button" className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 text-sm font-semibold disabled:opacity-50"
              disabled={proactiveBusy} aria-label="每日上限加一"
              onClick={() => setCapDraft(clampCapDraft(String(Math.min(100, Number(capDraft || proactive.dailyCap) + 1))))}>＋</button>
            <span className="text-xs text-slate-400">則／天</span>
            <button type="button" className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              disabled={proactiveBusy || Number(capDraft) === proactive.dailyCap}
              onClick={() => void updateProactive({ dailyCap: Number(clampCapDraft(capDraft)) })}>{proactiveBusy ? '儲存中…' : '儲存'}</button>
          </div>
          <p className="text-xs leading-5 text-slate-400">0 表示完全不主動發。改上限不會動開關；開關預設是關的，要他主動找你得先打開。</p>
          <div className="flex items-center gap-2 pt-1">
            <span className="text-xs font-semibold text-slate-500">安靜時段（台北時間）</span>
            <select aria-label="安靜時段開始時間" value={quietStartDraft} disabled={proactiveBusy}
              className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-sm [color-scheme:light]"
              onChange={event => setQuietStartDraft(event.target.value)}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={String(h)}>{String(h).padStart(2, '0')}:00</option>)}
            </select>
            <span className="text-xs text-slate-400">到</span>
            <select aria-label="安靜時段結束時間" value={quietEndDraft} disabled={proactiveBusy}
              className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-sm [color-scheme:light]"
              onChange={event => setQuietEndDraft(event.target.value)}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={String(h)}>{String(h).padStart(2, '0')}:00</option>)}
            </select>
            <button type="button" className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              disabled={proactiveBusy || (proactive !== null && Number(quietStartDraft) === (proactive.quietStartHour ?? 0) && Number(quietEndDraft) === (proactive.quietEndHour ?? 7))}
              onClick={() => void updateProactive({ quietStartHour: Number(quietStartDraft), quietEndHour: Number(quietEndDraft) })}>{proactiveBusy ? '儲存中…' : '儲存'}</button>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button type="button" className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              disabled={proactiveBusy || proactiveTestBusy}
              onClick={() => void testProactiveNow()}>{proactiveTestBusy ? '測試中…' : '立即測試'}</button>
            <span className="text-xs text-slate-400">馬上跑一次檢查，不用等兩小時</span>
          </div>
          {proactiveTestResult ? <p className="text-xs leading-5 text-slate-500">{proactiveTestResult}</p> : null}
          {quietHoursPending ? <p className="text-xs leading-5 text-amber-600">Worker 還沒更新到支援安靜時段設定的版本，上面顯示的仍是目前生效的時段；等 Worker 更新後再試一次。</p> : null}
          {proactiveStale ? <p className="text-xs leading-5 text-amber-600">連不上 Worker，上面是上次看到的狀態（可能不是最新的）；改設定會再試著連一次。</p> : null}
        </> : <p className="text-xs text-slate-400">填好 Worker 地址和 Token 後才看得到主動訊息狀態。</p>}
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
