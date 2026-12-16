/**
 * YouTube 连接面板（BYOK）
 * - 未连接：粘贴 YouTube Data API Key，保存即连接
 * - 已连接：显示已填写状态，可更换或断开
 * Key 只存在本机音乐设置（sully_music_cfg_v1），备份时去掉；绝不放 VITE_ 环境变量。
 * 跟「设置 → YouTube API Key」是同一个字段，这里只是让没登录网易云时也能从「我的」页连上。
 */
import React, { useState } from 'react';
import { useOS } from '../../context/OSContext';
import { useMusic } from '../../context/MusicContext';
import { C, Sparkle, MizuHeader, BokehBg, FIELD_BORDER } from './MusicUI';

interface Props {
  onBack: () => void;
}

const YouTubeConnectPanel: React.FC<Props> = ({ onBack }) => {
  const { addToast } = useOS();
  const { cfg, setCfg } = useMusic();
  const hasKey = cfg.youtubeApiKey.trim().length > 0;
  const [draft, setDraft] = useState(cfg.youtubeApiKey);
  const [showKey, setShowKey] = useState(false);
  const [editing, setEditing] = useState(!hasKey);

  const save = () => {
    const key = draft.trim();
    if (!key) {
      addToast('先粘贴 Key 再连接', 'info');
      return;
    }
    setCfg({ ...cfg, youtubeApiKey: key });
    addToast('YouTube 已连接', 'success');
    onBack();
  };

  const disconnect = () => {
    setCfg({ ...cfg, youtubeApiKey: '' });
    setDraft('');
    setEditing(true);
    addToast('已断开 YouTube', 'info');
  };

  return (
    <div className="flex flex-col h-full relative"
      style={{ background: `linear-gradient(180deg, #ffffff 0%, ${C.bg} 50%, ${C.bgDeep} 100%)` }}>
      <BokehBg />
      <MizuHeader title="连接 YouTube" onBack={onBack} />
      <div className="relative z-10 flex-1 overflow-y-auto px-4 pt-4 pb-24 shizuku-scrollbar">
        <div className="rounded-2xl p-4 shizuku-glass" style={{ boxShadow: `0 2px 16px ${C.glow}08` }}>
          <div className="text-[10px] mb-2 tracking-wider flex items-center justify-between" style={{ color: C.muted }}>
            <span className="flex items-center gap-1.5">
              <Sparkle size={6} color={C.sakura} delay={0.5} /> YouTube API Key
            </span>
            {hasKey && !editing ? (
              <button type="button" onClick={() => setEditing(true)} className="text-[10px] underline" style={{ color: C.primary }}>
                更换
              </button>
            ) : null}
          </div>
          {hasKey && !editing ? (
            <div className="w-full rounded-xl px-3 py-2.5 text-[11px] shizuku-glass flex items-center justify-between" style={{ color: C.muted }}>
              <span>已填写（{cfg.youtubeApiKey.trim().length} 字符，已隐藏）</span>
              <button type="button" onClick={disconnect} className="text-[10px] font-medium shrink-0 ml-2" style={{ color: C.primary }}>断开连接</button>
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
                placeholder="AIza…（粘贴你的 YouTube Data API Key）"
                autoComplete="off"
                style={{ color: C.text, fontFamily: 'monospace', border: FIELD_BORDER }}
              />
              <button
                onClick={save}
                className="mt-3 w-full py-2.5 rounded-xl text-xs text-white transition-all active:scale-[0.99]"
                style={{ background: `linear-gradient(135deg, ${C.primary}, ${C.accent})` }}
              >
                连接
              </button>
            </>
          )}
          <div className="text-[9px] mt-2 italic" style={{ color: C.faint }}>
            {hasKey && !editing
              ? '已填 Key：搜歌直接调 YouTube，不用经过服务器。Key 只存在这台设备，不进备份。'
              : '去 Google Cloud Console 建一个免费 Key（只开 YouTube Data API v3、不用开通结算），粘贴到这里就能搜 YouTube 的歌。Key 只存在这台设备，不进备份。'}
          </div>
        </div>
      </div>
    </div>
  );
};

export default YouTubeConnectPanel;
