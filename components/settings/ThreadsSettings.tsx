import React, { useCallback, useEffect, useState } from 'react';
import {
    fetchThreadsStatus,
    fetchThreadsAuthorizeUrl,
    pullThreadsNow,
    publishThreadsPost,
    syncThreadsFromWorker,
    getLocalThreadsPosts,
} from '../../utils/threadsSync';
import { isThreadsFeedVisible, setThreadsFeedVisible } from '../../utils/threadsChatDraft';
import { THREADS_MAX_CHARS } from '../../worker/line/src/threads';

/**
 * Threads 設定頁（已掛進 apps/Settings.tsx，入口在 LINE 接入旁邊）。
 *
 * Worker 位址與前端口令由 LINE 接入設定擁有，這裡只收 props、不自己存。
 * 密鑰（THREADS_APP_ID／APP_SECRET／兩個 user token）只放 Cloudflare
 * Worker Secret，絕不寫進程式碼、檔案或 App 設定頁。
 */
export interface ThreadsSettingsProps {
    /** sullyos-line Worker 位址（例如 https://sullyos-line.xxx.workers.dev）。 */
    workerUrl: string;
    /** 前端口令（LINE_WORKER_TOKEN，與 LINE 共用）。 */
    workerToken: string;
}

type TokenState = 'valid' | 'expiring_soon' | 'expired' | 'missing' | 'unknown';

/** 設定列表入口（與 LineSettingsEntry 同款式）。Worker 位址與口令與 LINE 共用。 */
export function ThreadsSettingsEntry({ onOpen, configured }: {
  onOpen: () => void;
  configured: boolean;
}) {
  return <div className="amsg-settings-entry-row"><button type="button" className="amsg-settings-entry" onClick={onOpen}>
    <span className="amsg-entry-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9 9 0 1 0-9-9c0 2 .8 3.9 2.1 5.3L3 21l3.7-2.1A9 9 0 0 0 12 21Z" /><path strokeLinecap="round" strokeLinejoin="round" d="M8.5 12h.01M12 12h.01M15.5 12h.01" /></svg></span>
    <span className="min-w-0 flex-1 text-left">
      <span className="block text-sm font-semibold text-slate-600 tracking-wider">Threads</span>
      <span className="mt-0.5 block truncate text-xs text-slate-400">{configured ? '同步唯讀貼文；發布需獨立開啟' : '還沒設定 Worker（先設 LINE 接入）'}</span>
    </span>
    <svg className="amsg-entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" /></svg>
  </button></div>;
}

interface StatusView {
    enabled: boolean;
    publishEnabled?: boolean;
    himUsername?: string | null;
    tokens: {
        her: { configured: boolean; status: TokenState; expiresAt: number | null };
        him: { configured: boolean; status: TokenState; expiresAt: number | null };
    };
    lastPullAt: number;
    lastPullError: string | null;
    lastPublishAt: number;
    herUsername: string | null;
}

const TOKEN_LABEL: Record<TokenState, string> = {
    valid: '已授權',
    expiring_soon: '快到期，會自動刷新',
    expired: '已失效，請重新授權',
    missing: '尚未授權',
    unknown: '狀態不明',
};

function formatTime(ts: number): string {
    if (!ts) return '還沒有';
    return new Date(ts).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function ThreadsSettings({ workerUrl, workerToken }: ThreadsSettingsProps) {
    const [showFeed, setShowFeed] = useState(isThreadsFeedVisible);
    const [status, setStatus] = useState<StatusView | null>(null);
    const [loading, setLoading] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [localCount, setLocalCount] = useState(0);
    const [draft, setDraft] = useState('');
    const [publishing, setPublishing] = useState(false);
    const [lastPublished, setLastPublished] = useState<string | null>(null);

    const configured = Boolean(workerUrl.trim() && workerToken.trim());
    const canPublish = configured && status?.publishEnabled === true;
    const publishAccount = canPublish ? status?.himUsername : null;
    const changeFeed = (visible: boolean) => {
        try {
            setThreadsFeedVisible(visible);
            setShowFeed(visible);
        } catch {
            setNotice('無法儲存分頁設定');
        }
    };

    const refresh = useCallback(async () => {
        setStatus(null);
        if (!configured) return;
        setLoading(true);
        try {
            const s = await fetchThreadsStatus(workerUrl, workerToken);
            setStatus(s as StatusView);
            const posts = await getLocalThreadsPosts();
            setLocalCount(posts.length);
            setNotice(null);
        } catch (e) {
            setNotice(e instanceof Error ? e.message : '讀取狀態失敗');
        } finally {
            setLoading(false);
        }
    }, [workerUrl, workerToken, configured]);

    useEffect(() => { refresh(); }, [refresh]);

    const authorize = async (account: 'her' | 'him') => {
        if (account === 'him' && !canPublish) return;
        try {
            const { authorizeUrl } = await fetchThreadsAuthorizeUrl(workerUrl, workerToken, account);
            window.open(authorizeUrl, '_blank', 'noopener');
            setNotice('授權頁已開啟：完成授權後回來按「重新整理」');
        } catch (e) {
            setNotice(e instanceof Error ? e.message : '開啟授權頁失敗');
        }
    };

    const pullNow = async () => {
        setLoading(true);
        try {
            const r = await pullThreadsNow(workerUrl, workerToken);
            setNotice(r.inserted > 0 ? `同步到 ${r.inserted} 則新貼文` : '沒有新貼文');
            await refresh();
        } catch (e) {
            setNotice(e instanceof Error ? e.message : '同步失敗');
        } finally {
            setLoading(false);
        }
    };

    const syncOnly = async () => {
        setLoading(true);
        try {
            const r = await syncThreadsFromWorker(workerUrl, workerToken);
            setNotice(r.fetched > 0 ? `同步到 ${r.fetched} 則貼文` : '沒有新貼文');
            await refresh();
        } catch (e) {
            setNotice(e instanceof Error ? e.message : '同步失敗');
        } finally {
            setLoading(false);
        }
    };

    const publish = async () => {
        const text = draft.trim();
        if (!publishAccount || publishing || !text) return;
        if (!window.confirm('確定以 @' + publishAccount + ' 公開發布這段文字？')) return;
        setPublishing(true);
        try {
            const r = await publishThreadsPost(workerUrl, workerToken, text);
            setLastPublished(r.permalinks[0] ?? null);
            setDraft('');
            setNotice(r.publishedIds.length > 1
                ? `已發佈 ${r.publishedIds.length} 則串文`
                : '已發佈');
            await refresh();
        } catch (e) {
            setNotice(e instanceof Error ? e.message : '發佈失敗');
        } finally {
            setPublishing(false);
        }
    };

    const charCount = [...draft].length;
    const overLimit = charCount > THREADS_MAX_CHARS;

    return (
        <div className="flex flex-col gap-4 p-4">
            <div>
                <h2 className="text-lg font-semibold">Threads</h2>
                <p className="text-sm opacity-70">你的貼文獨立同步。公開發文與回覆預設關閉。</p>
            </div>

            {!configured && (
                <p className="text-sm rounded-lg bg-slate-100 text-slate-600 px-3 py-2">
                    先在 LINE 設定裡填好伺服器位址，才能連接 Threads。
                </p>
            )}

            <label className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
                <span>在哔哔顯示獨立 Threads 分頁</span>
                <input type="checkbox" checked={showFeed} disabled={!configured && !showFeed}
                    onChange={event => changeFeed(event.target.checked)} />
                <small className="basis-full opacity-70">只控制分頁顯示，不會停止伺服器同步或刪除貼文。</small>
            </label>

            {status && !status.enabled && (
                <p className="text-sm rounded-lg bg-red-50 text-red-700 px-3 py-2">
                    目前暫停伺服器拉取與 token 刷新；發布許可另由 Threads 設定。
                </p>
            )}

            <section className="flex flex-col gap-2">
                <h3 className="font-medium">授權</h3>
                <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate">你的帳號{status?.herUsername ? `（${status.herUsername}）` : ''}</span>
                    <span className="shrink-0 flex items-center gap-2">
                        <span className="text-sm opacity-70">{status ? TOKEN_LABEL[status.tokens.her.status] : '—'}</span>
                        <button
                            type="button"
                            className="shrink-0 rounded-full bg-primary text-white text-sm px-3 py-1.5 disabled:opacity-50"
                            disabled={!configured || loading}
                            onClick={() => authorize('her')}
                        >
                            授權
                        </button>
                    </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate">發布帳號{status?.himUsername ? `（@${status.himUsername}）` : ''}</span>
                    <span className="shrink-0 flex items-center gap-2">
                        <span className="text-sm opacity-70">{status ? TOKEN_LABEL[status.tokens.him.status] : '—'}</span>
                        <button
                            type="button"
                            className="shrink-0 rounded-full bg-primary text-white text-sm px-3 py-1.5 disabled:opacity-50"
                            disabled={!canPublish || loading}
                            onClick={() => authorize('him')}
                        >
                            授權
                        </button>
                    </span>
                </div>
                <p className="text-xs opacity-60">授權每 60 天自動刷新一次；失效時會在這裡提醒重新授權。</p>
            </section>

            <section className="flex flex-col gap-2">
                <h3 className="font-medium">你的貼文</h3>
                <div className="text-sm flex flex-col gap-1 opacity-80">
                    <span>本機已存 {localCount} 則</span>
                    <span>上次同步：{formatTime(status?.lastPullAt ?? 0)}</span>
                    {status?.lastPullError && <span className="text-red-600">上次同步失敗，請稍後再試</span>}
                </div>
                <div className="flex gap-2">
                    <button
                        type="button"
                        className="rounded-full bg-slate-100 text-slate-600 text-sm px-3 py-1.5 disabled:opacity-50"
                        disabled={!configured || loading}
                        onClick={pullNow}
                    >
                        立即同步
                    </button>
                    <button
                        type="button"
                        className="rounded-full bg-slate-100 text-slate-600 text-sm px-3 py-1.5 disabled:opacity-50"
                        disabled={!configured || loading}
                        onClick={syncOnly}
                    >
                        只拉回本機
                    </button>
                    <button
                        type="button"
                        className="rounded-full bg-slate-100 text-slate-600 text-sm px-3 py-1.5 disabled:opacity-50"
                        disabled={!configured || loading}
                        onClick={refresh}
                    >
                        重新整理
                    </button>
                </div>
            </section>

            {!canPublish ? <p className="rounded-lg border px-3 py-2 text-sm" role="status">
                唯讀模式：Worker 沒有開啟 Threads 發布許可。
            </p> : <section className="flex flex-col gap-2">
                <h3 className="font-medium">發文</h3>
                <textarea
                    className="w-full rounded-lg border border-slate-300 bg-white text-slate-900 p-2 text-sm min-h-20"
                    placeholder={publishAccount ? `公開發佈在 @${publishAccount}` : '請先確認或授權發布帳號'}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    disabled={!publishAccount}
                />
                <div className="flex items-center justify-between gap-2">
                    <span className={`text-xs ${overLimit ? 'text-amber-600' : 'opacity-60'}`}>
                        {charCount}／{THREADS_MAX_CHARS} 字{overLimit ? '，會自動拆成串文' : ''}
                    </span>
                    <button
                        type="button"
                        className="rounded-full bg-primary text-white text-sm px-4 py-1.5 disabled:opacity-50"
                        disabled={!publishAccount || publishing || !draft.trim()}
                        onClick={publish}
                    >
                        {publishing ? '發佈中…' : '發佈'}
                    </button>
                </div>
                {lastPublished && (
                    <a className="text-sm text-primary underline truncate" href={lastPublished} target="_blank" rel="noreferrer">
                        看剛發的貼文
                    </a>
                )}
            </section>}

            {notice && <p className="text-sm rounded-lg bg-slate-100 text-slate-600 px-3 py-2">{notice}</p>}
        </div>
    );
}
