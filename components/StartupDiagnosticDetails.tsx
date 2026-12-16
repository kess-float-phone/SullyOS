import React, { useState } from 'react';
import { trackEvent } from '../utils/analytics';

function report(): string {
  // Provided by the dependency-free script in index.html and recover.html.
  const read = (window as Window & { __sullyStartupDiagnosticReport?: () => string }).__sullyStartupDiagnosticReport;
  return read?.() || '当前页面未提供启动记录。旧版本的故障无法补记。';
}

export default function StartupDiagnosticDetails() {
  const [diagnostic, setDiagnostic] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  return <details className="group w-full py-3 text-left" onToggle={event => {
    if (!event.currentTarget.open) return;
    setDiagnostic(report());
    trackEvent('展开网页启动诊断');
  }}>
    <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-slate-600 [&::-webkit-details-marker]:hidden">網頁啟動診斷（含最近異常記錄）<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" aria-hidden="true" className="ml-auto h-3 w-3 shrink-0 text-slate-300 transition-transform group-open:rotate-180"><path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg></summary>
    <p className="mt-2 leading-relaxed">啟動異常自動保留在本機，恢復後也能複製。不儲存聊天或金鑰，不自動上傳。</p>
    <textarea aria-label="网页启动诊断" readOnly value={diagnostic}
      className="mt-2 h-44 w-full select-text rounded-lg border border-slate-200 bg-white p-2 font-mono font-normal text-xs" />
    <button type="button" className="mt-2 rounded-lg border border-slate-200 px-3 py-2" onClick={async () => {
      const latest = report();
      setDiagnostic(latest);
      trackEvent('复制网页启动诊断');
      try { await navigator.clipboard.writeText(latest); setCopyStatus('已复制，可发给开发者排查'); }
      catch { setCopyStatus('请长按或选中上方文字复制'); }
    }}>複製啟動診斷</button>
    <span role="status" className="mt-2 block">{copyStatus}</span>
  </details>;
}
