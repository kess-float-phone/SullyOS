import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
    disconnectThreads, fetchThreadsAuthorizeUrl, fetchThreadsStatus, pullThreadsNow, publishThreadsPost,
    saveThreadsSettings, type ThreadsAccount, type ThreadsStatus,
} from '../../utils/threadsSync';
import {isThreadsFeedVisible, setThreadsFeedVisible, threadsPermalink} from '../../utils/threadsChatDraft';

const publicLabels = {
    disabled: '未設定公開帳號',
    not_connected: '請先連線你的帳號',
    pending: '等待同步',
    ready: '已開啟讀取',
    permission_required: '需要 Meta 的公開帳號讀取權限',
    unavailable: 'Meta 目前無法提供這個帳號的貼文',
} as const;
const actionClass = 'ff-setting-button ff-setting-secondary';

export function ThreadsSettings({workerUrl, workerToken}: {workerUrl: string; workerToken: string}) {
    const [status, setStatus] = useState<ThreadsStatus | null>(null);
    const [showFeed, setShowFeed] = useState(isThreadsFeedVisible);
    const [username, setUsername] = useState('');
    const [busy, setBusy] = useState(false);
    const running = useRef(false);
    const [notice, setNotice] = useState('');
    const [oauth, setOAuth] = useState<{account: ThreadsAccount; url: string} | null>(null);
    const [confirmDisconnect, setConfirmDisconnect] = useState<ThreadsAccount | null>(null);
    const [draft, setDraft] = useState('');
    const [publishedLink, setPublishedLink] = useState<string | null>(null);
    const configured = Boolean(workerUrl.trim() && workerToken.trim());
    const refresh = useCallback(async () => {
        const next = await fetchThreadsStatus(workerUrl, workerToken);
        setStatus(next);
        setUsername(next.publicProfile?.username || '');
    }, [workerUrl, workerToken]);

    useEffect(() => {
        if (!configured) return;
        let active = true;
        setStatus(null);
        setBusy(true);
        void fetchThreadsStatus(workerUrl, workerToken).then(next => {
            if (active) { setStatus(next); setUsername(next.publicProfile?.username || ''); }
        }, () => { if (active) setNotice('讀不到連線狀態，請重新檢查。'); })
            .finally(() => { if (active) setBusy(false); });
        return () => { active = false; };
    }, [configured, workerUrl, workerToken]);

    const run = async (action: () => Promise<void>, error: string) => {
        if (!configured || busy || running.current) return;
        running.current = true;
        setBusy(true);
        setNotice('');
        try { await action(); }
        catch { setNotice(error); }
        finally { running.current = false; setBusy(false); }
    };
    const prepareOAuth = (account: ThreadsAccount, includePublic = false) => run(async () => {
        setOAuth(null);
        const {authorizeUrl} = await fetchThreadsAuthorizeUrl(workerUrl, workerToken, account, includePublic);
        setOAuth({account, url: authorizeUrl});
    }, '無法準備授權，請確認 Worker 已設定 Meta App。');
    const disconnect = (account: ThreadsAccount) => run(async () => {
        await disconnectThreads(workerUrl, workerToken, account);
        setConfirmDisconnect(null);
        setOAuth(null);
        if (account === 'her') setStatus(previous => previous && ({
            ...previous, herUsername: null, tokens: {...previous.tokens, her: {configured: false, status: 'missing', expiresAt: null}},
        }));
        await refresh().catch(() => undefined);
        setNotice('已斷開糯米連線。若要從 Meta 撤銷授權，請到 Threads 帳號設定。');
    }, '斷開失敗，連線尚未確認解除。');
    const updateSettings = (change: {publicUsername?: string; autoSyncEnabled?: boolean}) => run(async () => {
        const next = await saveThreadsSettings(workerUrl, workerToken, change);
        setOAuth(null);
        setStatus(previous => previous && {...previous, ...next});
        if (change.publicUsername !== undefined) setUsername(next.publicProfile.username);
        setNotice('已儲存。');
    }, '無法儲存同步設定，請檢查公開帳號名稱和 Worker 版本。');
    const her = status?.tokens.her;
    const connected = Boolean(her?.configured && her.status !== 'expired');
    const canPublish = status?.publishEnabled === true;
    const publisher = canPublish ? status.himUsername : null;

    const oauthLink = (account: ThreadsAccount) => oauth?.account === account &&
        <a className="ff-setting-button ff-setting-primary" href={oauth.url} target="_blank" rel="noopener noreferrer">前往 Threads 授權</a>;
    const disconnectButtons = (account: ThreadsAccount) => confirmDisconnect === account ? <>
        <p>斷開後會停止使用此授權，不會刪除已保存的本機資料。</p>
        <div className="ff-setting-actions">
            <button type="button" className={actionClass} disabled={busy} onClick={() => void disconnect(account)}>確認斷開連線</button>
            <button type="button" className="ff-setting-link" disabled={busy} onClick={() => setConfirmDisconnect(null)}>取消</button>
        </div>
    </> : <button type="button" className={actionClass} disabled={busy} onClick={() => setConfirmDisconnect(account)}>斷開連線</button>;

    return <div className="friend-feed-form ff-settings-page" aria-label="連線 Threads">
        <section className="ff-settings-section">
            <h2>連線狀態</h2>
            <p>{!configured ? '請先在系統設定的「LINE 接入」填 Worker 位址和連線口令。'
                : status ? connected ? `已連線${status.herUsername ? `：@${status.herUsername}` : ''}${her?.status === 'expiring_soon' ? '（授權快到期）' : ''}`
                    : her?.status === 'expired' ? '授權已失效，請重新連線。' : '尚未連線。只看貼文，用你的帳號就好。'
                : busy ? '正在讀取連線狀態…' : '目前無法確認連線狀態。'}</p>
            <div className="ff-setting-actions">
                <button type="button" className="ff-setting-button ff-setting-primary" disabled={busy || !configured}
                    onClick={() => void prepareOAuth('her')}>{connected ? '重新連線' : '連線 Threads'}</button>
                <button type="button" className={actionClass} disabled={busy || !configured}
                    onClick={() => void run(refresh, '讀不到連線狀態。')}>重新檢查</button>
                {oauthLink('her')}
            </div>
            {her?.configured && disconnectButtons('her')}
        </section>

        <section className="ff-settings-section">
            <h2>同步設定</h2>
            <label className="friend-feed-cover-option">
                <input type="checkbox" checked={showFeed} disabled={!configured && !showFeed} onChange={event => {
                    const checked = event.currentTarget.checked;
                    try { setThreadsFeedVisible(checked); setShowFeed(checked); }
                    catch { setNotice('無法儲存分頁設定。'); }
                }}/>在嗶嗶顯示 Threads 分頁
            </label>
            <label className="friend-feed-cover-option">
                <input type="checkbox" checked={status?.autoSyncEnabled === true} disabled={busy || status?.autoSyncEnabled === undefined}
                    onChange={event => void updateSettings({autoSyncEnabled: event.currentTarget.checked})}/>自動同步新貼文
            </label>
            <p>{status?.lastPullAt ? `上次同步：${new Date(status.lastPullAt).toLocaleString('zh-TW')}` : '沒有同步紀錄。'}</p>
            {status && !status.enabled && <p>Worker 已暫停讀取新貼文。</p>}
            {status?.lastPullError && <p>上次同步未完成，請再試一次。</p>}
            <button type="button" className={actionClass} disabled={busy || !connected || !status?.enabled} onClick={() => void run(async () => {
                const result = await pullThreadsNow(workerUrl, workerToken);
                await refresh();
                setNotice(result.inserted > 0 ? `已同步 ${result.inserted} 則新貼文。` : '沒有新貼文。');
            }, '同步失敗，請檢查連線狀態。')}>立即同步</button>
        </section>

        <section className="ff-settings-section">
            <h2>閱讀權限</h2>
            <p>可讀你的貼文，也可指定一個公開帳號。不讀首頁動態或追蹤清單。</p>
            <label className="ff-setting-field">他的公開帳號
                <input autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username}
                    placeholder="@帳號（選填）" maxLength={61} disabled={busy || !status?.publicProfile}
                    onChange={event => setUsername(event.currentTarget.value)}/>
            </label>
            <div className="ff-setting-actions">
                <button type="button" className={actionClass} disabled={busy || !status?.publicProfile || username.trim() === status.publicProfile.username}
                    onClick={() => void updateSettings({publicUsername: username.trim()})}>儲存帳號</button>
                {status?.publicProfile?.username && <button type="button" className={actionClass} disabled={busy}
                    onClick={() => void prepareOAuth('her', true)}>用我的帳號授權讀取公開貼文</button>}
            </div>
            {status?.publicProfile && <p>{publicLabels[status.publicProfile.status]}</p>}
            <p>公開貼文要經 Meta 允許。若帳號不公開、被停權或權限不足，仍能讀你自己的貼文。</p>
        </section>

        <section className="ff-settings-section">
            <h2>隱私</h2>
            <p>Threads 授權只存於 Worker。同步不會把貼文混進嗶嗶動態或記憶宮殿；只有你點「讓他回這篇」時，才把那篇文字交給角色使用的模型。回覆只留在糯米。</p>
            <p>斷開不等於從 Meta 撤銷授權。請到 Threads「設定 → 帳號 → 網站權限」移除應用程式。</p>
            <a href="https://www.threads.com/settings/website_permissions" target="_blank" rel="noopener noreferrer">到 Threads 取消授權</a>
        </section>

        <section className="ff-settings-section">
            <h2>公開發布</h2>
            {!canPublish ? <p>唯讀模式。公開發布預設關閉，閱讀不需要他的授權。</p> : <>
                <p>只有以他的帳號發布時才需要他的授權。{publisher ? `發布帳號：@${publisher}` : ''}</p>
                <div className="ff-setting-actions">
                    <button type="button" className={actionClass} disabled={busy} onClick={() => void prepareOAuth('him')}>授權發布帳號</button>
                    {oauthLink('him')}
                </div>
                {status.tokens.him.configured && disconnectButtons('him')}
                <label className="ff-setting-field">發文<textarea value={draft} disabled={busy || !publisher} onChange={event => setDraft(event.currentTarget.value)}/></label>
                <button type="button" className={actionClass} disabled={busy || !publisher || !draft.trim()} onClick={() => {
                    if (!publisher || !window.confirm(`確定以 @${publisher} 公開發布？`)) return;
                    void run(async () => {
                        const result = await publishThreadsPost(workerUrl, workerToken, draft.trim());
                        setDraft('');
                        setPublishedLink(threadsPermalink(result.permalinks[0] ?? ''));
                        setNotice('已發布。');
                    }, '發布未完成，請先到 Threads 確認。');
                }}>公開發布</button>
                {publishedLink && <a href={publishedLink} target="_blank" rel="noopener noreferrer">查看剛發的貼文</a>}
            </>}
        </section>
        {notice && <p className="ff-setting-status" role="status">{notice}</p>}
    </div>;
}
