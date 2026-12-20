/**
 * YouTube 連接面板（BYOK）
 * - 未連接：貼上 YouTube Data API Key，儲存即連接
 * - 已連接：顯示已填寫狀態，可更換或中斷
 * Key 只存在本機連線設定（sully_music_cfg_v1），備份時去掉；絕不放 VITE_ 環境變數。
 * 跟「連線設定 → YouTube API Key」是同一個欄位，這裡是讓搜尋頁也能直接連上。
 */
import React, { useState } from 'react';
import { useOS } from '../../context/OSContext';
import { useMusic } from '../../context/MusicContext';
import { C, Sparkle, MizuHeader, BokehBg, FIELD_BORDER } from './MusicUI';

interface Props {
  onBack: () => void;
  reserveYouTubeSpace?: boolean;
}

const YouTubeConnectPanel: React.FC<Props> = ({ onBack, reserveYouTubeSpace }) => {
  const { addToast } = useOS();
  const { cfg, setCfg } = useMusic();
  const hasKey = cfg.youtubeApiKey.trim().length > 0;
  const [draft, setDraft] = useState(cfg.youtubeApiKey);
  const [showKey, setShowKey] = useState(false);
  const [editing, setEditing] = useState(!hasKey);

  const save = () => {
    const key = draft.trim();
    if (!key) {
      addToast('請先貼上 YouTube Key', 'info');
      return;
    }
    setCfg({ ...cfg, youtubeApiKey: key });
    addToast('已儲存。回音樂首頁試搜。', 'success');
    onBack();
  };

  const disconnect = () => {
    setCfg({ ...cfg, youtubeApiKey: '' });
    setDraft('');
    setEditing(true);
    addToast('已清除 YouTube Key', 'info');
  };

  return (
    <div className="flex flex-col h-full relative"
      style={{ background: `linear-gradient(180deg, #ffffff 0%, ${C.bg} 50%, ${C.bgDeep} 100%)` }}>
      <BokehBg />
      <MizuHeader title="設定 YouTube 搜歌" onBack={onBack} />
      <div className="relative z-10 flex-1 overflow-y-auto px-4 pt-4 pb-[calc(6rem+var(--home-indicator-inset,0px))] shizuku-scrollbar">
        {reserveYouTubeSpace && <div aria-hidden="true" className="shrink-0" style={{ height: 246 }} />}
        <div className="rounded-2xl p-4 shizuku-glass" style={{ boxShadow: `0 2px 16px ${C.glow}08` }}>
          <div className="text-[10px] mb-2 tracking-wider flex items-center justify-between" style={{ color: C.muted }}>
            <span className="flex items-center gap-1.5">
              <Sparkle size={6} color={C.sakura} delay={0.5} /> YouTube API Key
            </span>
            {hasKey && !editing ? (
              <button type="button" onClick={() => setEditing(true)} className="text-[10px] underline" style={{ color: C.primary }}>
                更換
              </button>
            ) : null}
          </div>
          {hasKey && !editing ? (
            <div className="w-full rounded-xl px-3 py-2.5 text-[11px] shizuku-glass flex items-center justify-between" style={{ color: C.muted }}>
              <span>已填寫（{cfg.youtubeApiKey.trim().length} 字元，已隱藏）</span>
              <button type="button" onClick={disconnect} className="text-[10px] font-medium shrink-0 ml-2" style={{ color: C.primary }}>清除 Key</button>
            </div>
          ) : (
            <>
              <input
                type={showKey ? 'text' : 'password'}
                className="w-full rounded-xl px-3 py-2 outline-none text-[10px] shizuku-glass"
                value={draft}
                onFocus={() => setShowKey(true)}
                onChange={e => {
                  setDraft(e.target.value);
                  setShowKey(Boolean(e.target.value.trim()));
                }}
                placeholder="AIza…（貼上你的 YouTube Data API Key）"
                autoComplete="off"
                style={{ color: C.text, fontFamily: 'monospace', border: FIELD_BORDER }}
              />
              <button
                onClick={save}
                className="mt-3 w-full py-2.5 rounded-xl text-xs text-white transition-all active:scale-[0.99]"
                style={{ background: `linear-gradient(135deg, ${C.primary}, ${C.accent})` }}
              >
                儲存
              </button>
            </>
          )}
          <div className="text-[9px] mt-2 italic" style={{ color: C.faint }}>
            {hasKey && !editing
              ? '這把 Key 只用來搜歌。備份時可選擇是否包含金鑰。'
              : '貼上自己的 YouTube Data API Key。播放已知連結不用 Key。'}
          </div>
        </div>
      </div>
    </div>
  );
};

export default YouTubeConnectPanel;
