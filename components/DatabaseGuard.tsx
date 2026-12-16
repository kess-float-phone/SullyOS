import React, { useEffect, useState } from 'react';
import { openDB } from '../utils/db';
import { checkDatabaseReadable, databaseFailure, subscribeDatabaseFailure, type DatabaseFailure } from '../utils/databaseHealth';
import { trackEvent } from '../utils/analytics';
import { IS_IOS_PACKAGE } from '../utils/iosPackage';
import type { DatabaseRescueResult } from '../utils/databaseRescueExport';
import DatabaseDiagnosticDetails from './DatabaseDiagnosticDetails';
import './DatabaseGuard.css';

export default function DatabaseGuard({ children, readiness }: { children: React.ReactNode; readiness?: Promise<void> }) {
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<DatabaseFailure | null>(null);
  const [rescuing, setRescuing] = useState(false);
  const [rescueProgress, setRescueProgress] = useState('');
  const [rescueResult, setRescueResult] = useState<DatabaseRescueResult | null>(null);
  const [rescueError, setRescueError] = useState('');
  const [savingFile, setSavingFile] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');

  useEffect(() => {
    let active = true, failed = false;
    const fail = (error: unknown) => {
      if (!active) return;
      failed = true;
      setFailure(databaseFailure(error));
      setReady(false);
    };
    const unsubscribe = subscribeDatabaseFailure(fail);
    void (readiness || checkDatabaseReadable(openDB)).then(() => {
      if (active && !failed) setReady(true);
    }, fail);
    return () => { active = false; unsubscribe(); };
  }, [readiness]);

  if (ready && !failure) return <>{children}</>;
  // Keep a mounted marker for the pre-React startup watchdog while storage is checked silently.
  if (!failure) return <div hidden data-database-pending aria-busy="true" />;
  const duplicateIndex = failure.message.includes('Index with the same ID already exists');
  const missingFile = failure.name === 'NotReadableError' || /missing file|Affected record should be considered irrecoverable/i.test(failure.message);

  const handleStartRescue = async () => {
    if (rescuing) return;
    setRescuing(true);
    setRescueError('');
    setRescueResult(null);
    setSaveStatus('');
    setRescueProgress('正在扫描本地数据库…');
    try {
      const { exportDamagedDatabaseRescue } = await import('../utils/databaseRescueExport');
      const result = await exportDamagedDatabaseRescue(text => setRescueProgress(text));
      setRescueResult(result);
      setRescueProgress('');
      trackEvent('导出数据库抢救备份', { 结果: '成功' });
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : String(error || '未知错误');
      setRescueError(`抢救导出未能完成：${msg}`);
      setRescueProgress('');
      trackEvent('导出数据库抢救备份', { 结果: '失败' });
    } finally {
      setRescuing(false);
    }
  };

  const handleSaveRescueFile = async () => {
    if (!rescueResult || savingFile) return;
    setSavingFile(true);
    setSaveStatus('');
    try {
      const { shareOrDownloadBlob } = await import('../utils/shareExport');
      const outcome = await shareOrDownloadBlob({
        blob: rescueResult.blob,
        fileName: rescueResult.fileName,
        shareTitle: 'SullyOS 紧急抢救备份',
        nativeChunked: true,
      });
      if (outcome === 'shared') {
        setSaveStatus('已拉起系统分享，请确认备份文件已妥善保存到本地或网盘后再做清理操作。');
        trackEvent('保存数据库抢救备份', { 结果: '已分享' });
      } else if (outcome === 'downloaded') {
        setSaveStatus('已开始下载抢救备份，请确认文件完整保存后再做清理操作。');
        trackEvent('保存数据库抢救备份', { 结果: '已下载' });
      } else {
        setSaveStatus('已取消保存，可再次点击上方按钮保存抢救备份。');
        trackEvent('保存数据库抢救备份', { 结果: '取消' });
      }
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : String(error || '保存失败');
      setSaveStatus(`保存失败：${msg}`);
      trackEvent('保存数据库抢救备份', { 结果: '失败' });
    } finally {
      setSavingFile(false);
    }
  };

  return <main className="database-guard">
    <section aria-labelledby="database-guard-title">
      <span className="database-guard-label">SULLYOS · 本地存檔</span>
      <h1 id="database-guard-title">暫時無法讀取本地資料</h1>
      {/* iOS 包里数据在 App 自己的存储中，也没有网页更新可查（docs/ios-package.md），说法换成对 App 成立的。 */}
      <p role="alert">{IS_IOS_PACKAGE ? '讀取失敗不代表資料已被清空。主介面已暫停載入，請先不要刪除 App。' : '讀取失敗不代表資料已被清空。主介面已暫停載入，請先保留目前瀏覽器和原訪問網址。'}</p>
      {duplicateIndex && <p>{IS_IOS_PACKAGE ? '系統報告資料庫內部索引衝突。目前無法確認存檔是否完整；刪除 App 無法保留原存檔。' : '瀏覽器報告資料庫內部索引衝突。目前無法確認存檔是否完整；清理網站資料無法保留原存檔。'}</p>}
      {missingFile && <p>{IS_IOS_PACKAGE ? '系统' : '浏览器'}報告本地資料檔案缺失，目前無法確認受損範圍。可先在下方生成搶救備份，儲存仍能讀取的資料；已經丟失的檔案無法保證恢復。</p>}
      <ul>
        <li>{IS_IOS_PACKAGE ? '不要刪除 App，也不要用空備份覆蓋已有備份。' : '不要解除安裝應用、清除網站資料或用空備份覆蓋已有備份。'}</li>
        <li>{IS_IOS_PACKAGE ? '可從後臺徹底關閉 App 後重新開啟再試' : '可關閉同站點的其他標籤頁與桌面入口，再重試'}；持續失敗請先匯出搶救備份並回饋診斷。</li>
      </ul>
      <div className="database-guard-actions">
        <button type="button" onClick={() => location.reload()}>重新讀取</button>
        {!IS_IOS_PACKAGE && <a href={`${import.meta.env.BASE_URL}recover.html`}>檢查網頁更新</a>}
      </div>
      <div className="database-guard-rescue" aria-labelledby="database-guard-rescue-title">
        <h2 id="database-guard-rescue-title">緊急搶救匯出備份</h2>
        <p>逐條掃描本機仍可訪問的聊天、角色、記憶與素材，自動跳過已損壞無法讀取的記錄並打包成標準備份（不會修改或刪除目前本地資料）。</p>
        <div className="database-guard-rescue-actions">
          {!rescueResult ? (
            <button type="button" onClick={handleStartRescue} disabled={rescuing}>
              {rescuing ? '正在搶救打包…' : '生成搶救備份包'}
            </button>
          ) : (
            <>
              <button type="button" className="database-guard-primary" onClick={handleSaveRescueFile} disabled={savingFile || rescuing}>
                {savingFile ? '正在調起儲存…' : '儲存搶救備份 (.zip)'}
              </button>
              <button type="button" onClick={handleStartRescue} disabled={rescuing || savingFile}>
                {rescuing ? '正在重新打包…' : '重新生成'}
              </button>
            </>
          )}
        </div>
        {rescueProgress && <span role="status">{rescueProgress}</span>}
        {rescueError && <p role="alert" className="database-guard-rescue-error">{rescueError}</p>}
        {rescueResult && <p role="status" className="database-guard-rescue-summary">{rescueResult.summaryText}</p>}
        {saveStatus && <span role="status">{saveStatus}</span>}
      </div>
      <DatabaseDiagnosticDetails failure={failure} initiallyOpen />
    </section>
  </main>;
}
