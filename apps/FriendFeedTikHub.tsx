import React, {useState} from 'react';
import {CaretDown} from '@phosphor-icons/react';
import {readTikHubKey, saveTikHubKey} from '../utils/tikhub';
import {sourceLabel, type FriendFeedSource} from '../utils/friendFeedSource';

export function FriendFeedTikHubSettings() {
    const [hasKey, setHasKey] = useState(() => !!readTikHubKey()), [status, setStatus] = useState('');
    const [confirmingClear, setConfirmingClear] = useState(false);
    return <details className="friend-feed-advanced ff-disclosure">
        <summary><span>舊版匯入</span><small>相容設定</small><CaretDown size={16} aria-hidden="true"/></summary>
        <div className="ff-disclosure-body">
        <p>TikHub 付費接入已停用，已匯入的帖子仍可檢視和參與圈內討論。微博連線和綁定請在主頁設定或首頁「微博同步」中管理。</p>
        {hasKey && (confirmingClear ? (
            <div className="ff-setting-actions">
                <button type="button" className="ff-setting-button ff-setting-secondary" onClick={() => {
                    setConfirmingClear(false);
                    try {saveTikHubKey(''); setHasKey(false); setStatus('已移除本机旧 Key');}
                    catch {setStatus('移除失败，请检查浏览器存储权限');}
                }}>確認移除舊 Key</button>
                <button type="button" className="ff-setting-link" onClick={() => setConfirmingClear(false)}>取消</button>
            </div>
        ) : (
            <button type="button" className="ff-setting-link" onClick={() => setConfirmingClear(true)}>移除舊 Key</button>
        ))}
        {status && <p role="status">{status}</p>}
        </div>
    </details>;
}

export function FriendFeedSourceQuote({source}: {source: FriendFeedSource}) {
    return <aside className="friend-feed-source">
        <div><strong>{source.author}</strong><span>{sourceLabel(source)} · 真實帖子</span></div>
        <details><summary>{source.text.slice(0, 180)}{source.text.length > 180 ? '… 展開原帖' : ' · 展開'}</summary><p>{source.text}</p></details>
        {source.truncated && <small>正文為摘錄，完整內容請檢視原文。</small>}
        <a href={source.url} target="_blank" rel="noopener noreferrer">檢視原文 ↗</a>
    </aside>;
}

export function FriendFeedImport({onCancel}: {circleId: string; onDone: () => void; onCancel: () => void}) {
    return <div className="friend-feed-import"><h2>現實帖子接入調整中</h2>
        <p>TikHub 付費接入已停用。已匯入的帖子仍然保留。</p><button type="button" onClick={onCancel}>返回</button></div>;
}
