import React, { useEffect, useState } from 'react';
import type { DialogueApiConfig } from '../types';
import ApiSlotEditor from '../components/settings/ApiSlotEditor';
import { readFriendFeedApi, saveFriendFeedApi } from '../utils/friendFeedApi';

export default function FriendFeedApi(_props: { onSaved?: () => void; onBack?: () => void }) {
  const [savedSlot, setSavedSlot] = useState<DialogueApiConfig | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const sync = () => {
      void readFriendFeedApi()
        .then((value) => {
          if (alive) {
            setSavedSlot(value);
            setLoaded(true);
          }
        })
        .catch((e) => {
          if (alive) {
            setError(e instanceof Error ? e.message : '读取失败');
            setLoaded(true);
          }
        });
    };
    sync();
    window.addEventListener('sully:api-preset-updated', sync);
    return () => {
      alive = false;
      window.removeEventListener('sully:api-preset-updated', sync);
    };
  }, []);

  return (
    <div className="friend-feed-form ff-settings-page pb-8" aria-label="嗶嗶 API 設定">
      <header className="ff-settings-intro">
        <h2>嗶嗶用哪個 API？</h2>
        <p>用於首頁重新整理、重新整理評論區和使用者評論後的即時接話。</p>
      </header>
      {loaded && (
        // ff-system-ui：让好友圈的按钮/输入框重置跳过这块，统一 API 组件保持全站样式（friendFeed.css）
        <div className="ff-system-ui rounded-2xl bg-white p-4 shadow-sm border border-slate-200/80 text-slate-800">
          <ApiSlotEditor
            slotName="哔哔"
            value={savedSlot}
            onCommit={async (next) => {
              setError('');
              setSavedSlot(next ?? null);
              try {
                await saveFriendFeedApi(next ?? null);
              } catch (e) {
                setError(e instanceof Error ? e.message : '保存失败');
              }
            }}
            followButtonLabel="恢复跟随角色与全局设置"
            helperText="開啟獨立 API 時優先使用此處配置；恢復跟隨則按『本次互動角色獨立 API → 全域主對話 API』自動選擇。"
            meta={{ appId: 'friend_feed', appName: '哔哔' }}
          />
        </div>
      )}
      <p className="friend-feed-settings-hint">
        主回覆裡順帶互動仍用本次主 API；20% 自主瀏覽仍搭情緒副 API 的便車。在自發圖帖下接話、重新整理評論區以及分享配圖，均沿用聊天的識圖配置。
      </p>
      {error && (
        <p role="alert" className="friend-feed-error">
          {error}
        </p>
      )}
    </div>
  );
}
