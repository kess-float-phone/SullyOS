import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useOS } from '../context/OSContext';
import { AppID } from '../types';
import { UPDATE_READY_MESSAGE, webUpdateSession } from '../utils/webUpdateSession';
import { RELEASE_CHANNEL } from '../utils/releaseChannel';
import { CanaryBird } from './CanaryBird';
import './WebUpdateNotice.css';

export default function WebUpdateNotice() {
  const state = useSyncExternalStore(webUpdateSession.subscribe, webUpdateSession.getSnapshot, webUpdateSession.getSnapshot);
  const { sysOperation, suspendedCall, suspendedDate, activeApp } = useOS();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    webUpdateSession.setBlocked(sysOperation.status === 'processing' || Boolean(suspendedCall) || Boolean(suspendedDate) || activeApp === 'call');
    webUpdateSession.setOnHome(activeApp === AppID.Launcher);
    return () => { webUpdateSession.setBlocked(false); webUpdateSession.setOnHome(false); };
  }, [sysOperation.status, suspendedCall, suspendedDate, activeApp]);
  if (!state.available || state.dismissed) return null;
  return createPortal(
    <aside className="sully-web-update" data-channel={RELEASE_CHANNEL} role="region" aria-label="網頁更新">
      {RELEASE_CHANNEL === 'canary' && <CanaryBird size={34} mode={state.working ? 'fly' : 'idle'} className="sully-web-update-bird" />}
      <strong>{confirming ? '更新並重新整理頁面？' : '新版本已準備好'}</strong>
      <p>{confirming ? '請先儲存正在編輯的內容。聊天記錄和角色資料會保留。' : '可以現在更新，也可以忙完後到設定裡點「檢查網頁更新」。'}</p>
      {state.message && state.message !== UPDATE_READY_MESSAGE && <p role="status">{state.message}</p>}
      <div>
        <button type="button" disabled={state.working} onClick={() => confirming ? void webUpdateSession.apply() : setConfirming(true)}>{state.working ? '正在更新…' : confirming ? '儲存好了，重新整理' : '立即更新'}</button>
        <button type="button" disabled={state.working} onClick={() => { setConfirming(false); webUpdateSession.dismiss(); }}>稍後</button>
      </div>
    </aside>, document.body,
  );
}
