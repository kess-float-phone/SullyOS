import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { webUpdateSession } from '../../utils/webUpdateSession';

export default function WebCacheControl() {
  const state = useSyncExternalStore(webUpdateSession.subscribe, webUpdateSession.getSnapshot, webUpdateSession.getSnapshot);
  const [confirmClear, setConfirmClear] = useState(false);
  const entry = useRef<HTMLButtonElement>(null);
  const title = useId();
  useEffect(() => { if (state.supported) void webUpdateSession.refreshStats(); }, [state.supported]);
  if (!state.supported) return null;
  const mb = (bytes: number) => bytes > 0 && bytes < 0.1 * 1024 * 1024
    ? '不到 0.1 MB' : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  const canClear = !state.working && (state.stats?.runtimeEntries ?? 0) > 0;
  const close = () => {
    setConfirmClear(false);
    entry.current?.focus();
  };

  return (
    <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
      <h3 className="font-semibold text-slate-700">網頁更新與快取</h3>
      <p className="mt-2 leading-relaxed">
        {state.stats?.offlineReady ? '已準備好離線啟動。' : '首次使用請保持連線，讓 App 下載啟動檔。'}
        {' '}AI 回覆仍需連線；未下載的資源可能無法離線使用。
      </p>
      {state.stats && <p className="mt-2 text-slate-500">啟動檔 {mb(state.stats.shellBytes)}・按需下載快取 {mb(state.stats.runtimeBytes)}（{state.stats.runtimeEntries} 項）</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={state.working} onClick={() => void webUpdateSession.check()} className="rounded-xl bg-violet-100 px-3 py-2 text-violet-700 disabled:opacity-50">{state.working ? '處理中…' : '檢查網頁更新'}</button>
        <button ref={entry} type="button" aria-expanded={confirmClear} disabled={state.working} onClick={() => {
          if (confirmClear) close();
          else {
            setConfirmClear(true);
            void webUpdateSession.refreshStats();
          }
        }} className="rounded-xl bg-white px-3 py-2 disabled:opacity-50">瘦身</button>
        <button type="button" disabled={state.working} onClick={() => void webUpdateSession.refreshStats()} className="px-2 py-2 text-slate-500">更新用量</button>
        {state.stats && !state.stats.offlineReady && <button type="button" disabled={state.working} onClick={() => void webUpdateSession.prepareOffline()} className="px-2 py-2 text-violet-700">重試下載啟動檔</button>}
      </div>
      {confirmClear && <section aria-labelledby={title} className="mt-3 rounded-xl bg-white p-3">
        <h4 id={title} className="font-semibold text-slate-700">瘦身會清除什麼？</h4>
        <p className="mt-2">只清除 App 按需下載的快取，例如介面圖片和模型。下次使用時可能要連線重新下載。</p>
        <p className="mt-2" aria-live="polite">{state.stats
          ? state.stats.runtimeEntries > 0
            ? `預估可清除 ${state.stats.runtimeEntries} 項（${mb(state.stats.runtimeBytes)}）。`
            : '目前沒有可清除的快取。'
          : '還沒讀到快取用量。若沒有顯示，請點「更新用量」。'}</p>
        <p className="mt-2 font-semibold">角色、對話、世界書、記憶、金鑰、備份及離線啟動檔都會保留。</p>
        <div className="mt-3 flex gap-3">
          <button type="button" autoFocus onClick={close} className="rounded-xl bg-slate-100 px-3 py-2">取消</button>
          <button type="button" disabled={!canClear} onClick={() => {
            if (!canClear) return;
            close();
            void webUpdateSession.clearRuntime();
          }} className="rounded-xl bg-violet-100 px-3 py-2 text-violet-700 disabled:opacity-50">確認瘦身</button>
        </div>
      </section>}
      {state.message && <p role="status" className="mt-2 leading-relaxed text-slate-500">{state.message}</p>}
    </div>
  );
}
