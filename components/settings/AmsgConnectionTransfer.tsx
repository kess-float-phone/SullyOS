import { ApiTextarea, ApiInput, ApiSecretInput } from './ApiInput';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ActiveMsg2GlobalConfig } from '../../types';
import { createAmsgConnectionCode, parseAmsgConnectionCode, verifyAmsgConnection, type AmsgConnection } from '../../utils/amsgConnectionCode';
import { discoverAmsgBackends, type ExistingAmsgBackend } from '../../utils/cfProvision';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { focusSettingsBackIfNeeded } from './SettingsDetailPage';
import { AmsgIcon } from './AmsgArtwork';

export interface AmsgDiscoveryRequest { token: string; scriptName: string; }

export default function AmsgConnectionTransfer({ config, onApply, receive = false, initialToken = '', initialScriptName = 'sullyos-amsg', active = true, discoveryRequest, onDiscoveryStarted, onRestoreBackup, onRedeploy, intent = 'connect' }: {
  config: ActiveMsg2GlobalConfig; onApply: (connection: AmsgConnection) => Promise<void>; receive?: boolean; initialToken?: string; active?: boolean;
  discoveryRequest?: AmsgDiscoveryRequest | null; onDiscoveryStarted?: () => void;
  onRestoreBackup?: () => void;
  onRedeploy?: (token: string, backend: ExistingAmsgBackend) => Promise<void>;
  intent?: 'connect' | 'redeploy';
  initialScriptName?: string;
}) {
  const [mode, setMode] = useState<'send' | 'receive' | null>(receive ? 'receive' : null);
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<AmsgConnection | null>(null);
  const [exportCode, setExportCode] = useState('');
  const [token, setToken] = useState(initialToken);
  const [scriptName, setScriptName] = useState(initialScriptName);
  const [found, setFound] = useState<ExistingAmsgBackend[] | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [discoveryOpen, setDiscoveryOpen] = useState(intent === 'redeploy');
  const [discoveryError, setDiscoveryError] = useState('');
  const [automaticDiscovery, setAutomaticDiscovery] = useState(false);
  const [focusTarget, setFocusTarget] = useState<'discovery' | 'results' | 'code' | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [selectedAccount, setSelectedAccount] = useState('');
  const [pendingRedeploy, setPendingRedeploy] = useState<ExistingAmsgBackend | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const codeForm = useRef<HTMLDivElement>(null);
  const discovery = useRef<HTMLDetailsElement>(null);
  const discoveryStarted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const section = useRef<HTMLElement>(null);
  useEffect(() => { if (active) focusSettingsBackIfNeeded(section.current); }, [active, mode, preview, exportCode]);
  useLocalBackHandler(() => {
    if (busy) return true;
    if (pendingRedeploy) { setPendingRedeploy(null); return true; }
    if (mode === 'receive' && preview) { setPreview(null); setError(''); return true; }
    if (mode === 'send' && exportCode) { setExportCode(''); setNotice(''); return true; }
    if (recovering && found?.length) { setRecovering(false); setDiscoveryOpen(true); setFocusTarget('results'); return true; }
    if (!receive && mode) { setMode(null); setError(''); return true; }
    return false;
  }, 40, active);
  const find = useCallback(async (lookupToken: string, lookupScriptName: string) => {
    setBusy(true); setDiscoveryError(''); setFound(null); setWarnings([]);
    try {
      const result = await discoverAmsgBackends(
        lookupToken,
        lookupScriptName.trim(),
        ...(config.useRelay ? [{ useRelay: config.useRelay, relayToken: config.relayToken }] : []),
      );
      setFound(result.backends); setWarnings(result.warnings); setToken(lookupToken);
      setSelectedAccount(result.backends.length === 1 ? result.backends[0].account.id : '');
      setRecovering(false); setPendingRedeploy(null); setFocusTarget(result.backends.length ? 'results' : 'discovery');
    }
    catch (e) { setDiscoveryError(e instanceof Error ? e.message : '查找失敗，請稍後重試。'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    // A deployment collision hands off one lookup. Tab changes and StrictMode
    // effect replays must not send it again or retain a second copy of the token.
    if (!active || !discoveryRequest || discoveryStarted.current) return;
    discoveryStarted.current = true;
    setMode('receive'); setDiscoveryOpen(true); setAutomaticDiscovery(true); setFocusTarget('discovery');
    setToken(discoveryRequest.token); setScriptName(discoveryRequest.scriptName);
    void find(discoveryRequest.token, discoveryRequest.scriptName);
    onDiscoveryStarted?.();
  }, [active, discoveryRequest, find, onDiscoveryStarted]);
  useEffect(() => {
    if (!active || !focusTarget) return;
    // Run after the parent has reset the connection page's scroll position.
    const frame = requestAnimationFrame(() => {
      const target = focusTarget === 'results' ? resultsRef.current : focusTarget === 'code' ? codeForm.current : discovery.current;
      const control = focusTarget === 'code' ? target?.querySelector('textarea') : focusTarget === 'discovery' ? target?.querySelector('summary') : target;
      control?.focus({ preventScroll: true }); target?.scrollIntoView?.({ block: 'start' });
      setFocusTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, focusTarget]);
  const apply = async () => {
    if (!preview) return;
    setBusy(true); setError('');
    try {
      const checked = parseAmsgConnectionCode(createAmsgConnectionCode(preview));
      await verifyAmsgConnection(checked, { useRelay: config.useRelay, relayToken: config.relayToken });
      await onApply(checked);
      setCode(''); setToken(''); setPreview(null); setMode(null); setNotice('已接回原後台。請到「通知與設備」檢查這台設備的通知。');
    } catch (e) { setError(e instanceof Error ? e.message : '連線失敗，請重試。'); }
    finally { setBusy(false); }
  };
  return <section ref={section} className="amsg-transfer">
    {!receive && <>
      <h3>在另一台設備使用</h3>
      <p className="amsg-caption">只遷移後台連線，無須匯出聊天記錄。</p>
      <div className="amsg-action-list">
        <button type="button" disabled={busy || !config.initializedAt} onClick={() => { setMode('send'); setError(''); }}><span>給新設備一份連線碼<small>在當前設備生成</small></span><span aria-hidden>↗</span></button>
        <button type="button" disabled={busy} onClick={() => { setMode('receive'); setExportCode(''); setError(''); }}><span>接入已有後台<small>在新設備貼上連線碼</small></span><span aria-hidden>→</span></button>
      </div>
    </>}
    {mode === 'send' && <div className="amsg-transfer-form">
      <p>連線碼包含後台地址、密鑰和原使用者身份，拿到它就能訪問你的後台。請只傳給自己的設備。</p>
      <button type="button" className="amsg-button-primary" onClick={() => {
        try { setExportCode(createAmsgConnectionCode(config)); setError(''); } catch (e) { setError((e as Error).message); }
      }}>生成連線碼</button>
      {exportCode && <><textarea aria-label="本機連線碼" readOnly value={exportCode} rows={3} spellCheck={false} />
        <button type="button" className="amsg-button-secondary" onClick={async () => {
          try { await navigator.clipboard.writeText(exportCode); setNotice('連線碼已複製，請在新設備的「換設備／接回已有後台」中貼上。'); }
          catch { setError('無法自動複製，請長按上方連線碼全選複製。'); }
        }}>複製連線碼</button><button type="button" className="amsg-text-button" onClick={() => setExportCode('')}>隱藏連線碼</button></>}
    </div>}
    {mode === 'receive' && <div className="amsg-transfer-form">
      {((!found?.length && intent === 'connect') || recovering) && <div ref={codeForm} className="amsg-transfer-form">
      <h3>接回原來的後台</h3>
      <p>在原設備的「後台管理 › 換機與遷移」生成連線碼，貼上到這裡。</p>
      <ApiTextarea aria-label="貼上連線碼" placeholder="SULLY-AMSG2:…" value={code} rows={3} disabled={busy} onChange={e => { setCode(e.target.value); setPreview(null); setError(''); }} />
      {!preview ? <button type="button" className="amsg-button-primary" disabled={busy || !code.trim()} onClick={() => {
        try { setPreview(parseAmsgConnectionCode(code)); setError(''); } catch (e) { setError((e as Error).message); }
      }}>讀取連線碼</button> : <div className="amsg-connection-preview">
        <span className="amsg-eyebrow">即將連線</span><strong className="break-all">{preview.workerUrl.replace(/^https:\/\//, '')}</strong>
        <label>後台地址（可換成自己的域名）<ApiInput type="url" value={preview.workerUrl} disabled={busy} onChange={e => setPreview({ ...preview, workerUrl: e.target.value })} /></label>
        <p>會沿用原使用者身份和雲端任務。這台設備登記通知後會替換原設備的通知接收位置，原設備仍可重新登記。</p>
        <p>連線碼不包含角色和聊天記錄；沒有原角色的設備不能自動恢復它們。需要完整接續聊天時，請恢復個人備份。</p>
        <button type="button" className="amsg-button-primary" disabled={busy} onClick={() => {
          try { parseAmsgConnectionCode(createAmsgConnectionCode(preview)); void apply(); } catch (e) { setError((e as Error).message); }
        }}>{busy ? '正在連線…' : '驗證並連線這台設備'}</button>
      </div>}
      {recovering && <button type="button" className="amsg-text-button" disabled={busy} onClick={() => { setRecovering(false); setPreview(null); setDiscoveryOpen(true); setFocusTarget('results'); }}>返回查找結果</button>}
      </div>}
      {!recovering && <details ref={discovery} className="amsg-disclosure amsg-details" open={discoveryOpen} onToggle={event => setDiscoveryOpen(event.currentTarget.open)}><summary>{intent === 'redeploy' ? '查找要重新部署的後台' : automaticDiscovery ? '查找已有部署' : '只記得 Cloudflare Token？查找已有部署'}<AmsgIcon name="chevron" className="amsg-details-chevron ml-auto" /></summary>
        {found?.length ? <div ref={resultsRef} tabIndex={-1} className="amsg-discovery-actions" aria-label="已有後台的下一步">
          <h4>找到 {found.length} 個已有後台</h4>
          {found.length > 1 && <label>選擇後台<select aria-label="選擇已有後台" disabled={busy || !!pendingRedeploy} value={selectedAccount} onChange={event => setSelectedAccount(event.target.value)}><option value="">請選擇帳號</option>{found.map(item => <option key={item.account.id} value={item.account.id}>{item.account.name} · {item.scriptName}</option>)}</select></label>}
          {found.filter(item => item.account.id === selectedAccount).map(item => <div key={item.account.id} className="amsg-discovered-backend"><strong>{item.account.name} · {item.scriptName}</strong>{item.urls.map(url => <p key={url}>{url}</p>)}{item.redeploying && <p>後台已暫停，繼續完成上次的重新配置。</p>}</div>)}
          {pendingRedeploy ? <div className="amsg-redeploy-confirm" aria-label="重新部署確認">
            <h4>重新部署 {pendingRedeploy.scriptName}？</h4>
            <p>先停止這個後台接收和執行新任務，等待舊任務結束，再換新密鑰和資料庫。首次等待約 31 分鐘，可以關閉頁面後回來繼續。</p>
            <p className="amsg-caption">舊資料庫和本機聊天保留，舊設備需要重新連線。已經發出的通知可能晚到；其他獨立部署的後台不會被停用。</p>
            <p className="amsg-caption">使用這個後台的所有使用者空間都會受影響。角色設定保留，部署後繼續檢查通知和角色開關。</p>
            <button type="button" className="amsg-button-primary" disabled={busy} onClick={async () => {
              if (!onRedeploy || !token) return;
              setBusy(true); setDiscoveryError('');
              try { await onRedeploy(token, pendingRedeploy); }
              catch (error) { setDiscoveryError(error instanceof Error ? error.message : '未能開始重新部署，請重試。'); }
              finally { setBusy(false); }
            }}>{busy ? '正在準備…' : '確認重新部署'}</button>
            <button type="button" className="amsg-button-secondary" disabled={busy} onClick={() => setPendingRedeploy(null)}>保留原後台</button>
          </div> : <>
            <p className="amsg-caption">{intent === 'redeploy' ? '確認帳號和地址，再重新部署。' : '選擇接回原配置，或重新開始。'}</p>
            {intent === 'connect' && !found.find(item => item.account.id === selectedAccount)?.redeploying && <><button type="button" className="amsg-button-primary" disabled={busy} onClick={() => { setRecovering(true); setFocusTarget('code'); }}>用連線碼接回</button>
            {onRestoreBackup && <button type="button" className="amsg-button-secondary" disabled={busy} onClick={onRestoreBackup}>從備份恢復</button>}</>}
            {onRedeploy && <button type="button" className={intent === 'redeploy' || found.find(item => item.account.id === selectedAccount)?.redeploying ? 'amsg-button-primary' : 'amsg-button-secondary'} disabled={busy || !selectedAccount || !token} onClick={() => setPendingRedeploy(found.find(item => item.account.id === selectedAccount) || null)}>{found.find(item => item.account.id === selectedAccount)?.redeploying ? '繼續重新部署' : '重新部署，不接續舊資料'}</button>}
            {found.length > 1 && !selectedAccount && <p className="amsg-caption">重新部署前，先選擇上方的帳號。</p>}
            <button type="button" className="amsg-text-button" disabled={busy} onClick={() => { setFound(null); setWarnings([]); setFocusTarget('discovery'); }}>換個 Token 或重新查找</button>
          </>}
          <p className="amsg-caption">Token 僅在本次頁面內使用，退出後清除。</p>
        </div> : <>
        <div className="amsg-transfer-form">
          {automaticDiscovery && <p className="amsg-caption">檢測到已有部署，已為你轉到查找，並帶入剛才填寫的 Token。</p>}
          <p>查找這枚 Token 有權限訪問的後台。此操作只讀取部署資訊，不會重新安裝或清空資料。</p>
          <label>Cloudflare API Token<ApiSecretInput value={token} disabled={busy} onApply={next => { setToken(next); setFound(null); setWarnings([]); }} placeholder="貼上 Cloudflare API Token" /></label>
          <label>Worker 名稱<ApiInput value={scriptName} disabled={busy} onChange={e => { setScriptName(e.target.value); setFound(null); setWarnings([]); }} /></label>
          <p className="amsg-caption">一鍵部署預設是 sullyos-amsg。Token 經當前網路代理查詢 Cloudflare，本頁不儲存。</p>
          <button type="button" className="amsg-button-secondary" disabled={busy || !token.trim()} onClick={() => void find(token, scriptName)}>{busy ? '正在查找…' : '查找已有後台'}</button>
          {found && <div role="status" className="amsg-discovery-results">
            <h4>{found.length ? `找到 ${found.length} 個已有後台` : '沒有找到可確認的後台'}</h4>
            {found.map(item => <div key={item.account.id}><strong>{item.account.name} · {item.scriptName}</strong>{item.urls.length ? item.urls.map(url => <p key={url} className="break-all">{url}</p>) : <p>已找到部署，訪問地址請從原設備的連線碼獲取。</p>}</div>)}
            <p>{found.length ? '接下來：在原設備複製連線碼，或恢復包含後端連線的個人備份。Cloudflare 不返回已儲存的密鑰，Token 本身不能恢復原使用者身份。' : '請確認 Token 的帳號範圍、Worker 名稱和讀取權限。沒有找到並不代表原後台已刪除。'}</p>
          </div>}
        </div>
        </>}
        {discoveryError && <p role="alert" className="amsg-form-error">{discoveryError}</p>}
        {warnings.map(warning => <p key={warning} role="status">{warning}</p>)}
      </details>}
      {intent === 'connect' && (!found?.length || recovering) && <details className="amsg-disclosure amsg-details"><summary>原設備不在身邊，或已經匯入備份<AmsgIcon name="chevron" className="amsg-details-chevron ml-auto" /></summary><p>個人備份匯出時需勾選「包含主動訊息 2.0 的後端連線」，恢復時同意恢復連線。如果沒帶上，可回原設備複製連線碼。只憑 Token 和地址無法恢復舊密鑰；沒有連線碼、原設備或帶連線的備份時，可選擇重新部署。</p>{onRestoreBackup && <button type="button" className="amsg-button-secondary" disabled={busy} onClick={onRestoreBackup}>從備份恢復</button>}<p>「遷入獨立使用者」會保留目的地的後台連線，不接續來源任務。</p></details>}
    </div>}
    {error && <p role="alert" className="amsg-form-error">{error}</p>}
    {notice && <p role="status" className="amsg-form-notice">{notice}</p>}
  </section>;
}
