/**
 * 「我的歌單」頂部的 YouTube 帳號同步區（T-47）：只有手動「立即同步」，沒有背景排程。
 * Token Model：每次按「立即同步」才向 Google 要一把短效 access token（彈窗），只放這次同步的記憶體，
 * 不存任何 token。授權在 utils/youtubeOAuth.ts，抓取與合併在 utils/youtubeLibrarySync.ts。
 * Client ID 在音樂「連線設定」填（BYOK），這裡只讀。
 */
import React, { useEffect, useRef, useState } from 'react';
import { useOptionalMusic } from '../../context/MusicContext';
import { trackEvent } from '../../utils/analytics';
import type { MyPlaylist } from '../../utils/myPlaylists';
import {
  loadGoogleIdentity,
  requestYouTubeAccessToken,
  youtubeOAuthSupported,
  YouTubeOAuthError,
} from '../../utils/youtubeOAuth';
import {
  fetchYouTubeLibrary,
  mergeYouTubeLibrary,
  removeSyncedPlaylists,
  YouTubeSyncError,
  type FetchProgress,
} from '../../utils/youtubeLibrarySync';
import { C } from './MusicUI';

type Toast = (msg: string, type?: 'info' | 'success' | 'error') => void;

type Props = {
  lists: MyPlaylist[];
  /** 寫回歌單；回傳有沒有存進本機。 */
  onLists: (next: MyPlaylist[]) => boolean;
  onOpenSettings?: () => void;
  onToast?: Toast;
};

const failReason = (e: unknown): 'auth' | 'quota' | 'storage' | 'other' => {
  if (e instanceof YouTubeOAuthError) return e.code === 'load' ? 'other' : 'auth';
  if (e instanceof YouTubeSyncError) return e.reason === 'auth' ? 'auth' : e.reason === 'quota' ? 'quota' : 'other';
  return 'other';
};

const formatTime = (ms: number): string => {
  try { return new Date(ms).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  catch { return ''; }
};

export default function YouTubeSyncPanel({ lists, onLists, onOpenSettings, onToast }: Props) {
  const cfg = useOptionalMusic()?.cfg;
  const clientId = (cfg?.youtubeOAuthClientId || '').trim();
  const supported = youtubeOAuthSupported();
  const [busy, setBusy] = useState<'auth' | 'sync' | null>(null);
  const [progress, setProgress] = useState<FetchProgress | null>(null);
  const [message, setMessage] = useState('');
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const listsRef = useRef(lists);
  listsRef.current = lists;
  const lastSynced = lists.reduce((t, l) => Math.max(t, l.youtubeSource?.syncedAt || 0), 0);
  const syncedCount = lists.filter(l => l.youtubeSource).length;

  // 先載 Google 登入元件，按下按鈕時才能在同一個點擊裡開授權彈窗、不被瀏覽器擋。
  useEffect(() => {
    if (supported && clientId) loadGoogleIdentity().catch(() => { /* 按下時再報錯 */ });
  }, [supported, clientId]);

  const fail = (e: any) => {
    trackEvent('同步 YouTube 歌单', { result: 'failed', reason: failReason(e) });
    const text = e?.message || '同步失敗';
    setMessage(text);
    onToast?.(text, 'error');
  };

  const runSync = () => {
    setMessage('');
    setProgress(null);
    setBusy('auth');
    // 一定要在點擊當下就呼叫（前面不能有 await），授權彈窗才不會被擋。
    requestYouTubeAccessToken({ clientId })
      .then(async accessToken => {
        setBusy('sync');
        const remote = await fetchYouTubeLibrary({ accessToken, onProgress: setProgress });
        const result = mergeYouTubeLibrary(listsRef.current, remote);
        if (!onLists(result.lists)) {
          trackEvent('同步 YouTube 歌单', { result: 'failed', reason: 'storage' });
          const text = '本機儲存空間不足，同步結果沒存進去（原本的歌單沒變）';
          setMessage(text);
          onToast?.(text, 'error');
          return;
        }
        trackEvent('同步 YouTube 歌单', { result: 'success' });
        const parts = [`同步完成：${remote.length} 份清單、${result.songs} 首`];
        if (result.removed) parts.push(`移除 ${result.removed} 份 YouTube 上已刪的歌單`);
        if (result.truncated.length) parts.push(`「${result.truncated.join('」「')}」太長，只匯入前 5000 首`);
        const text = parts.join('；');
        setMessage(text);
        onToast?.(text, 'success');
      })
      .catch(fail)
      .finally(() => {
        setBusy(null);
        setProgress(null);
      });
  };

  const removeSynced = () => {
    setConfirmingRemove(false);
    const text = onLists(removeSyncedPlaylists(listsRef.current))
      ? '已移除同步來的歌單（YouTube 上的不受影響）' : '本機儲存失敗，歌單沒變';
    setMessage(text);
    onToast?.(text, 'info');
  };

  const btn = 'rounded-full px-4 py-1.5 text-sm font-medium disabled:opacity-50';

  return (
    <section className="mb-3 rounded-2xl bg-white/80 px-3 py-3" aria-label="YouTube 帳號同步">
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-semibold" style={{ color: C.text }}>YouTube 帳號歌單</h2>
      </div>
      <p className="mt-1 text-xs" style={{ color: C.muted }}>
        把你 YouTube 上的歌單和喜歡的影片單向匯入成「我的歌單」，只讀、不會改你的 YouTube。
        同步來的歌單照 YouTube 內容更新，自建的歌單不受影響。
      </p>

      {!supported ? (
        <p className="mt-2 text-xs" style={{ color: C.muted }}>
          安裝包版本還不能同步 YouTube 帳號，請用網頁版開啟。
        </p>
      ) : !clientId ? (
        <div className="mt-2 flex items-center gap-2">
          <p className="min-w-0 flex-1 text-xs" style={{ color: C.muted }}>
            先到連線設定填你自己的 OAuth Client ID（設定手冊在連線設定裡）。
          </p>
          {onOpenSettings && (
            <button type="button" onClick={onOpenSettings} className={btn}
              style={{ color: C.primary, border: `1px solid ${C.primary}40` }}>
              前往連線設定
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!busy} onClick={runSync} className={`${btn} text-white`}
              style={{ background: C.primary }}>
              {busy === 'auth' ? '等待 Google 授權…' : busy === 'sync' ? '同步中…' : '立即同步'}
            </button>
            {syncedCount > 0 && (confirmingRemove ? (
              <>
                <button type="button" disabled={!!busy} onClick={removeSynced} className={btn}
                  style={{ color: '#c0564f', border: '1px solid #c0564f55' }}>
                  確定移除同步歌單
                </button>
                <button type="button" disabled={!!busy} onClick={() => setConfirmingRemove(false)} className={btn}
                  style={{ color: C.muted, border: `1px solid ${C.faint}66` }}>
                  取消
                </button>
              </>
            ) : (
              <button type="button" disabled={!!busy} onClick={() => setConfirmingRemove(true)}
                className="ml-auto text-xs underline" style={{ color: C.muted }}>
                移除同步歌單
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs" style={{ color: C.muted }}>
            每次同步都會開 Google 授權視窗；授權只用在這次同步，不會存在這台裝置。
            {!!lastSynced && ` 上次同步 ${formatTime(lastSynced)} · ${syncedCount} 份同步歌單`}
          </p>
        </>
      )}
      {progress && (
        <p role="status" className="mt-1 truncate text-xs" style={{ color: C.muted }}>
          正在讀取（{Math.min(progress.done + 1, progress.total)}/{progress.total}）：{progress.title}
        </p>
      )}
      {!!message && !progress && (
        <p role="status" className="mt-1 text-xs" style={{ color: C.muted }}>{message}</p>
      )}
    </section>
  );
}
