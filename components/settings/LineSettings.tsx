// components/settings/LineSettings.tsx
// 設定 →「LINE 接入」：綁定專屬 Worker（sullyos-line）、貼 LINE_WORKER_TOKEN、選角色、
// 上傳快照、拉回 LINE 對話、看伺服器狀態、緊急停用。
// LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN 只放 Cloudflare Worker Secret。
// 模型 Key 沿用 App 原有 API 設定，不必在 LINE 頁再填一次。
import React, { useCallback, useEffect, useState } from 'react';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import SettingsDetailPage from './SettingsDetailPage';
import LineConversationMemoryPage from './LineConversationMemoryPage';
import {discardPendingLineMemoryReceipts} from '../../utils/lineConversationMemory';
import Switch from '../os/Switch';
import { ApiInput, ApiSecretInput } from './ApiInput';
import { lineAuthHeaders, lineWebhookUrl, loadLineChannel, saveLineChannel, type LineChannelConfig } from '../../utils/lineChannel';
import { migrateLegacyLineMirrors, syncLineMessages, uploadCurrentLineSnapshot } from '../../utils/lineSnapshot';
import { markLineSnapshotDirty } from '../../utils/lineSnapshotSync';
import { LineProviderSyncError, resolveLineProvider, syncLineProvider } from '../../utils/lineProvider';
import { describeProactiveRunResult, fetchLineProactiveStatus, loadLastKnownLineProactiveStatus, runLineProactiveNow, updateLineProactiveConfig, type LineProactiveConfigUpdate, type LineProactiveStatus } from '../../utils/lineProactive';
import { previewLineSocialSuggest, type LineSocialSuggestion } from '../../utils/lineSocialSuggest';
import { LINE_PROACTIVE_HOUR_MS, LINE_PROACTIVE_MIN_SPACING_HOURS, LINE_PROACTIVE_MAX_SPACING_HOURS, LINE_PROACTIVE_SPACING_STEP_HOURS } from '../../utils/lineProactiveSpacing';

export function LineSettingsEntry({ onOpen, configured, enabled }: {
  onOpen: () => void;
  configured: boolean;
  enabled?: boolean;
}) {
  return <div className="amsg-settings-entry-row"><button type="button" className="amsg-settings-entry" onClick={onOpen}>
    <span className="amsg-entry-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5" /><path strokeLinecap="round" strokeLinejoin="round" d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5Z" /></svg></span>
    <span className="min-w-0 flex-1 text-left">
      <span className="block text-sm font-semibold text-slate-600 tracking-wider">LINE 接入</span>
      <span className="mt-0.5 block truncate text-xs text-slate-400">{configured ? (enabled === false ? '已停用' : '已設定，LINE 上也能找他聊天') : '還沒完成設定'}</span>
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
  const [memoryPage, setMemoryPage] = useState(false);
  const [memorySwitchBusy, setMemorySwitchBusy] = useState(false);
  const [status, setStatus] = useState<LineStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [syncInfo, setSyncInfo] = useState('');
  const [socialSuggestion, setSocialSuggestion] = useState<LineSocialSuggestion | null>(null);
  // 主動訊息（Worker 的 /proactive-status）：連不上時顯示上次看到的狀態，不 crash。
  const [proactive, setProactive] = useState<LineProactiveStatus | null>(() => loadLastKnownLineProactiveStatus());
  const [proactiveStale, setProactiveStale] = useState(false);
  const [capDraft, setCapDraft] = useState('');
  const [spacingDraft, setSpacingDraft] = useState<string | null>(null);
  const effectiveSpacingHours = (proactive?.minSpacingMs ?? LINE_PROACTIVE_HOUR_MS) / LINE_PROACTIVE_HOUR_MS;
  const spacingValue = spacingDraft ?? String(effectiveSpacingHours);
  const spacingHours = Number(spacingValue);
  const validSpacing = spacingHours >= LINE_PROACTIVE_MIN_SPACING_HOURS &&
    spacingHours <= LINE_PROACTIVE_MAX_SPACING_HOURS &&
    spacingHours % LINE_PROACTIVE_SPACING_STEP_HOURS === 0;
  const stepSpacing = (direction: -1 | 1) => {
    const hours = validSpacing ? spacingHours : effectiveSpacingHours;
    const next = Math.min(LINE_PROACTIVE_MAX_SPACING_HOURS, Math.max(
      LINE_PROACTIVE_MIN_SPACING_HOURS, hours + direction * LINE_PROACTIVE_SPACING_STEP_HOURS,
    ));
    setSpacingDraft(String(next));
  };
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
      setSpacingDraft(null);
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

  /** 改主動訊息開關／每日上限／發送間隔／安靜時段：直接寫 Worker 的 D1 flag，成功才更新畫面。 */
  const updateProactive = async (update: LineProactiveConfigUpdate) => {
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
      } else if (typeof update.minSpacingMs === 'number') {
        setSpacingDraft(null);
        addToast(`發送間隔已改成 ${update.minSpacingMs / LINE_PROACTIVE_HOUR_MS} 小時`, 'success');
      } else if (typeof update.quietStartHour === 'number' || typeof update.quietEndHour === 'number') {
        if (next.quietHoursPending) {
          // POST 成功但 Worker 沒認安靜時段欄位：畫面顯示的仍是舊的生效時段，別讓她以為改好了。
          addToast(`安靜時段還沒生效：服務還沒更新到支援安靜時段設定的版本，目前仍是 ${next.quietStartHour ?? 0}:00–${next.quietEndHour ?? 7}:00；等服務更新後再試一次`, 'info');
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
    setProactiveTestResult('正在傳送測試訊息…');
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
  // 一般設定只顯示易懂的連線狀態；技術細節（地址／Token／快照／Webhook）在進階設定。
  const connectionConfigured = Boolean(config.workerUrl.trim() && config.token.trim());
  const connectionLabel = !connectionConfigured ? '尚未完成設定'
    : !config.characterId ? '待綁定角色'
    : !config.enabled ? '已停用'
    : status ? '已連接' : '待驗證';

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
      ? '已同步角色和 LINE 回覆設定'
      : '已同步角色。LINE 回覆未啟用，請檢查開關和 API 設定。';
  });

  const syncNow = () => run('同步', async () => {
    if (!config.characterId) throw new Error('請先選一個角色');
    const result = await syncLineMessages(config, config.characterId);
    setSyncInfo(result.pulled ? `收到 ${result.pulled} 筆，排除 ${result.excluded} 筆，新增 ${result.saved} 筆收據` : '沒有新訊息');
    return result.pulled ? '已確認收件，記憶整理依角色設定另行處理' : 'LINE 上沒有新訊息';
  });

  const trySocialSuggest = () => run('社群建議', async () => {
    setSocialSuggestion(null);
    const result = await previewLineSocialSuggest(config);
    setSocialSuggestion(result);
    return result.draft ? '試跑完成，草稿沒有送出' : '試跑完成，這次他沒挑貼文';
  });

  const migrateMirrors = () => run('保存舊 LINE 鏡像', async () => {
    if (!config.characterId) throw new Error('請先選一個角色');
    if (!window.confirm('確認已備份、關閉其他裝置和分頁，並開啟記憶宮殿手動維護？舊 LINE 紀錄只保存，不會重新整理。')) return '未搬移';
    const result = await migrateLegacyLineMirrors(config, config.characterId);
    return `已保存 ${result.archived} 則舊紀錄。切換時間到後，再關閉手動維護並同步新私訊。`;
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

  const toggleMemoryImport = async (disabled: boolean) => {
    if (memorySwitchBusy) return;
    setMemorySwitchBusy(true);
    try {
      saveLineChannel({...loadLineChannel(), memoryImportEnabled: !disabled});
      const saved = loadLineChannel();
      if ((saved.memoryImportEnabled !== false) !== !disabled) throw new Error('設定沒有儲存');
      setConfig(saved);
      if (disabled) await discardPendingLineMemoryReceipts();
      addToast(disabled ? '之後的 LINE 對話不會寫入記憶' : '已開啟新 LINE 對話的記憶匯入', 'info');
    } catch {
      addToast('無法完成設定，請確認開關後再試。', 'error');
    } finally {
      setMemorySwitchBusy(false);
    }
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

  return <>
  <SettingsDetailPage isOpen hidden={memoryPage} title="LINE 接入" onClose={onClose}>
    <div className="space-y-5 p-1 text-sm text-slate-600">
      <p className="text-xs leading-5 text-slate-500">
        設定好後，在 LINE 加他為好友就能聊天。不用一直開著糯米。開啟記憶匯入時，只有已驗證的擁有者私訊文字會交給記憶宮殿整理，不會出現在 App 聊天紀錄。
      </p>

      <section className="space-y-2" aria-label="連線狀態">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-500">連線狀態</span>
          <span className="text-xs font-semibold text-slate-600">{connectionLabel}</span>
        </div>
        {!connectionConfigured ? <p className="text-xs leading-5 text-slate-400">展開下方「進階設定」完成連線設定後，再回來綁定角色。</p>
          : !config.characterId ? <p className="text-xs leading-5 text-slate-400">選好要綁定的角色後，就能在 LINE 上聊天。</p>
          : !config.enabled ? <p className="text-xs leading-5 text-slate-400">目前不會回覆 LINE 新訊息。</p>
          : status ? <p className="text-xs leading-5 text-slate-400">LINE 上也能找他聊天。</p>
          : <p className="text-xs leading-5 text-slate-400">還連不上服務，請展開下方「進階設定」檢查。</p>}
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
        <p className="text-xs leading-5 text-slate-400">關閉後不會回覆 LINE 新訊息，上方連線狀態會顯示已停用。</p>
      </section>

      <section className="space-y-2" aria-label="LINE 記憶管理">
        <button type="button" className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-sm font-semibold"
          onClick={() => setMemoryPage(true)}>LINE 對話記憶 <span aria-hidden="true">›</span></button>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500">LINE 對話不寫入記憶</span>
          <Switch checked={config.memoryImportEnabled === false} disabled={memorySwitchBusy}
            aria-label="LINE 對話不寫入記憶" onChange={next => void toggleMemoryImport(next)} />
        </div>
        <p className="text-xs leading-5 text-slate-400">開啟後仍會接收 LINE 訊息，但不會整理成記憶。不會清除已寫入的記憶。</p>
      </section>

      <section className="space-y-2">
        <div className="text-xs font-semibold text-slate-500">通知偏好（LINE 主動訊息）</div>
        <p className="text-xs leading-5 text-slate-400">開啟後，他可以主動傳 LINE。安靜時段不發；平常回覆不算在每日上限。</p>
        {proactive ? <>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">主動訊息開關</span>
            <Switch checked={proactive.enabled} aria-label="主動訊息開關" onChange={next => void updateProactive({ enabled: next })} />
          </div>
          <ul className="space-y-1 text-xs leading-5">
            <li>狀態：{proactive.enabled ? '開啟中' : '關閉中'}</li>
            <li>今日已發：{proactive.todaySent} / {proactive.dailyCap} 則</li>
            <li>下次可發：{proactive.nextAllowedAt > 0 && proactive.nextAllowedAt > Date.now() ? new Date(proactive.nextAllowedAt).toLocaleString() : '沒有間隔限制'}</li>
            {proactive.quietHours ? <li>安靜時段：{proactive.quietHours}（不發）</li> : null}
            <li>每則至少間隔：{effectiveSpacingHours} 小時</li>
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
          <p className="text-xs leading-5 text-slate-400">設為 0 就不會排程主動傳訊息；改上限不影響開關，也不影響手動測試。</p>
          <div className="flex flex-wrap items-center gap-2 pt-1" role="group" aria-label="每則最短發送間隔">
            <span className="text-xs font-semibold text-slate-500">發送間隔</span>
            <button type="button" className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 text-sm font-semibold disabled:opacity-50"
              disabled={proactiveBusy || (validSpacing && spacingHours === LINE_PROACTIVE_MIN_SPACING_HOURS)}
              aria-label="發送間隔減半小時" onClick={() => stepSpacing(-1)}>−</button>
            <input type="number" inputMode="decimal" min={LINE_PROACTIVE_MIN_SPACING_HOURS} max={LINE_PROACTIVE_MAX_SPACING_HOURS}
              step={LINE_PROACTIVE_SPACING_STEP_HOURS} value={spacingValue} aria-label="最短發送間隔（小時）"
              className="h-8 w-16 rounded-lg border border-slate-200 bg-white px-2 text-center text-sm"
              disabled={proactiveBusy} onChange={event => setSpacingDraft(event.target.value)} />
            <button type="button" className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 text-sm font-semibold disabled:opacity-50"
              disabled={proactiveBusy || (validSpacing && spacingHours === LINE_PROACTIVE_MAX_SPACING_HOURS)}
              aria-label="發送間隔加半小時" onClick={() => stepSpacing(1)}>＋</button>
            <span className="text-xs text-slate-400">小時</span>
            <button type="button" className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              disabled={proactiveBusy || !validSpacing || spacingHours === effectiveSpacingHours}
              onClick={() => void updateProactive({ minSpacingMs: spacingHours * LINE_PROACTIVE_HOUR_MS })}>{proactiveBusy ? '儲存中…' : '儲存'}</button>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span className="text-xs font-semibold text-slate-500">安靜時段（臺北時間）</span>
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
            <span className="text-xs text-slate-400">會真的傳一則 LINE 訊息（測試用）。開關關閉或在安靜時段時不傳。</span>
          </div>
          {proactiveTestResult ? <p className="text-xs leading-5 text-slate-500">{proactiveTestResult}</p> : null}
          {quietHoursPending ? <p className="text-xs leading-5 text-amber-600">新時段還沒生效。請更新服務後再試。</p> : null}
          {proactiveStale ? <p className="text-xs leading-5 text-amber-600">連不上服務。目前顯示上次的狀態。</p> : null}
        </> : <p className="text-xs text-slate-400">完成下方「進階設定」的連線設定後，才看得到主動訊息狀態。</p>}
      </section>

      <details className="space-y-2" aria-label="進階設定">
        <summary className="flex cursor-pointer list-none items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
          進階設定
          <span aria-hidden="true" className="text-slate-400">›</span>
        </summary>
        <p className="pt-2 text-xs leading-5 text-slate-400">連線位址、金鑰、快照同步與 Webhook 都在這裡；平常不用打開。設定方法見 <span className="font-semibold">docs/line-bot-setup.md</span>。</p>
        <div className="space-y-5 pt-3">
      <section className="space-y-2">
        <label className="block text-xs font-semibold text-slate-500">Worker 地址</label>
        <ApiInput value={config.workerUrl} placeholder="https://sullyos-line.你的子域.workers.dev"
          aria-label="Worker 地址" onChange={event => persist({ ...config, workerUrl: event.target.value })} />
        <label className="block pt-1 text-xs font-semibold text-slate-500">LINE_WORKER_TOKEN（只貼這一把）</label>
        <ApiSecretInput value={config.token} placeholder="貼上 Worker Secret 裡的 LINE_WORKER_TOKEN"
          aria-label="LINE_WORKER_TOKEN" onApply={value => persist({ ...config, token: value })} />
        <p className="text-xs leading-5 text-rose-500">Channel Secret 和 Channel Access Token 只放在 Cloudflare Worker Secret，千萬不要貼進這裡。</p>
        <p className="text-xs leading-5 text-slate-500">請只連自己的 Worker。LINE 用角色的「獨立 API」；沒設才用全域。到「API 設定」填自己的金鑰，不用在這裡再填。</p>
      </section>

      <section className="space-y-2">
        <div className="text-xs font-semibold text-slate-500">伺服器狀態</div>
        {status ? <ul className="space-y-1 text-xs leading-5">
          <li>狀態：{status.enabled ? '開啟中' : '已停用'}</li>
          <li>擁有者：{status.ownerUserId ? '已鎖定' : '還沒人傳過訊息，第一次傳訊息的人會自動鎖定'}</li>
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
        <details className="text-xs text-slate-500">
          <summary>舊 LINE 記憶遷移</summary>
          <p className="py-1">先備份，再關閉其他裝置和分頁、開啟記憶宮殿手動維護。Worker 必須先設定切換時間。</p>
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-50"
            disabled={!ready || busy !== null} onClick={migrateMirrors}>唯讀保存舊 LINE 紀錄</button>
        </details>
        {webhookUrl ? <p className="break-all text-xs text-slate-400">Webhook：{webhookUrl}</p> : null}
      </section>

      <section className="space-y-2" aria-label="生活與感知">
        <div className="text-xs font-semibold text-slate-500">生活與感知</div>
        <p className="text-xs leading-5 text-slate-400">試跑社群建議：他從你最近的 Threads 貼文挑一則，起草想在 LINE 傳給你的話。只給你看，不會送出、不會發文，也不會記進記憶；每按一次會用一次角色的模型額度。日記、天氣和位置沿用糯米原本的功能。</p>
        <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50"
          disabled={!ready || busy !== null} onClick={trySocialSuggest}>{busy === '社群建議' ? '試跑中…' : '試跑社群建議（不會送出）'}</button>
        {socialSuggestion ? <div className="space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600">
          {socialSuggestion.draft ? <>
            {socialSuggestion.postText ? <p>挑中的貼文：{socialSuggestion.postText}</p> : null}
            <p>LINE 草稿（沒有送出）：{socialSuggestion.draft}</p>
          </> : <p>這次他覺得沒有值得分享的貼文。</p>}
          {socialSuggestion.reason ? <p className="text-slate-400">原因：{socialSuggestion.reason}</p> : null}
        </div> : null}
      </section>

      <section className="space-y-1 text-xs leading-5 text-slate-400">
        <div className="font-semibold text-slate-500">擁有者</div>
        <p>如果部署時沒指定擁有者，請由你先在 LINE 私訊他。群組是否可用由部署設定決定。</p>
      </section>
        </div>
      </details>
    </div>
  </SettingsDetailPage>
  {memoryPage && <LineConversationMemoryPage characters={characters} initialCharacterId={config.characterId} onClose={() => setMemoryPage(false)}/>}
  </>;
}
