import { ApiInput, ApiTextarea } from './ApiInput';
import React, { useEffect, useState } from 'react';
import SettingsDetailPage from './SettingsDetailPage';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { generateVapidKeyPair } from '../../utils/vapidGen';
import { loadPushVapid, savePushVapid, clearPushVapid } from '../../utils/pushVapid';
import { trackEvent } from '../../utils/analytics';

interface PushVapidSettingsModalProps {
  open: boolean;
  onClose: () => void;
  addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

/**
 * 推送凭据 (VAPID) 配置面板.
 *
 * 这对密钥是主动消息 2.0 Worker 签推送用的: 一键部署时自动沿用, 手动部署时照着填进
 * Worker env. 入口归于主动消息 2.0 的高级配置，不用本机副本判断原生通知状态.
 *
 * 私钥也存 localStorage 方便复制到 CF Worker env, 这里不当成一次性密钥处理.
 */
export const PushVapidSettingsModal: React.FC<PushVapidSettingsModalProps> = ({ open, onClose, addToast }) => {
  const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });

  const [publicKey, setPublicKey] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [showPrivateKey, setShowPrivateKey] = useState(false);
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    if (!open) return;
    const v = loadPushVapid();
    setPublicKey(v.vapidPublicKey);
    setPrivateKey(v.vapidPrivateKey);
    setShowPrivateKey(false);
  }, [open]);

  const persist = (pub: string, priv: string) => {
    savePushVapid({ vapidPublicKey: pub, vapidPrivateKey: priv });
  };

  const handleGenerate = async () => {
    const saved = loadPushVapid();
    const hasExisting = Boolean(
      publicKey.trim() || privateKey.trim() || saved.vapidPublicKey.trim() || saved.vapidPrivateKey.trim(),
    );
    if (hasExisting) {
      const ok = await requestConfirm({
        title: '重新產生 VAPID 金鑰對？',
        message: '新金鑰對會覆蓋現有金鑰並立即儲存。重新部署 Worker 後，舊裝置的推送訂閱都會失效，需要重新開啟推送。',
        confirmText: '確認重新產生',
        variant: 'warning',
      });
      if (!ok) return;
    }
    setGenerating(true);
    try {
      const kp = await generateVapidKeyPair();
      setPublicKey(kp.publicKey);
      setPrivateKey(kp.privateKey);
      persist(kp.publicKey, kp.privateKey);
      setShowPrivateKey(true);
      addToast('已產生新的 VAPID 金鑰對', 'success');
      // 只报「这次生成成没成」。不带「之前配没配过」——那等于上报凭据配置状态。
      trackEvent('生成 VAPID 密钥对', { result: 'success' });
    } catch (e) {
      const err = e as { message?: string } | null;
      addToast(err?.message ?? '產生失敗', 'error');
      // 只报「失败了」这一件事：报错原文可能带路径，留在 toast / console 里就够。
      trackEvent('生成 VAPID 密钥对', { result: 'error' });
    } finally {
      setGenerating(false);
    }
  };

  const handleClear = async () => {
    const ok = await requestConfirm({
      title: '清空 VAPID 金鑰對？',
      message: '之後重新部署的 Worker 會換成新的一對金鑰，舊裝置的推送訂閱需要重建。',
      confirmText: '確認清空',
      variant: 'danger',
    });
    if (!ok) {
      trackEvent('清空 VAPID 密钥对', { confirmed: false });
      return;
    }
    trackEvent('清空 VAPID 密钥对', { confirmed: true });
    clearPushVapid();
    setPublicKey('');
    setPrivateKey('');
    addToast('VAPID 已清空', 'success');
  };

  const handleCopyPublicKey = async () => {
    if (!publicKey) return;
    await navigator.clipboard.writeText(publicKey);
    addToast('公鑰已複製', 'success');
    trackEvent('复制 VAPID 公钥');
  };

  const handleCopyPrivateKey = async () => {
    if (!privateKey) {
      addToast('私鑰尚未產生', 'error');
      return;
    }
    await navigator.clipboard.writeText(privateKey);
    addToast('私鑰已複製', 'success');
    trackEvent('复制 VAPID 私钥');
  };

  const handleCopyEnv = async () => {
    let pub = publicKey.trim();
    let priv = privateKey.trim();
    if (!pub || !priv) {
      await handleGenerate();
      const v = loadPushVapid();
      pub = v.vapidPublicKey;
      priv = v.vapidPrivateKey;
      if (!pub || !priv) return;
    }
    const lines = [
      `VAPID_PUBLIC_KEY=${pub}`,
      `VAPID_PRIVATE_KEY=${priv}`,
      `# 可选：`,
      `# VAPID_EMAIL=mailto:you@example.com`,
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    addToast('env 已複製（含真實金鑰）', 'success');
    trackEvent('复制 Worker env 清单');
  };

  const handleSave = () => {
    persist(publicKey.trim(), privateKey.trim());
    addToast('推送憑據已儲存', 'success');
    onClose();
  };

  const maskedPrivateKey = privateKey
    ? privateKey.slice(0, 4) + '•'.repeat(Math.max(8, privateKey.length - 8)) + privateKey.slice(-4)
    : '';

  return (
    <>
    <SettingsDetailPage
      isOpen={open}
      title="推送憑據 (VAPID)"
      onClose={onClose}
      /* 左上返回就是「不保存离开」，底部不再放「取消」，一个面板只留一个出口 */
      footer={
        <button
          type="button"
          onClick={handleSave}
          className="flex-1 py-2.5 bg-primary text-white font-bold rounded-xl text-sm"
        >
          儲存
        </button>
      }
    >
      <div className="space-y-5 text-sm">

        <div className="bg-slate-100 rounded-2xl p-4 text-xs text-slate-600 leading-relaxed">
          <p className="font-semibold mb-2">部署與維護後端時使用</p>
          <p className="mb-2">一鍵部署會自動準備這對金鑰。這裡沒有本機副本，不代表 App 的通知通道不可用。</p>
          <p>
            瀏覽器訂閱 push 用<b>公鑰</b>; Worker 簽署 push 用<b>私鑰</b>.
            主動訊息 2.0 部署 Worker 時<b>用的就是這一對</b> ——
            Worker 上的公鑰和瀏覽器訂閱綁定的不一致時, 推送會被 403 拒絕.
          </p>
          <p className="mt-1">
            產生 / 改了之後, 你的 CF Worker env (<code>VAPID_PUBLIC_KEY</code> + <code>VAPID_PRIVATE_KEY</code>) 也要同步更新, 否則簽章驗證會失敗.
          </p>
        </div>

        {/* 公钥 */}
        <div className="bg-slate-50 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-[11px] text-slate-500 font-medium">VAPID 公鑰</label>
            {publicKey && (
              <button
                type="button"
                onClick={() => void handleCopyPublicKey()}
                className="text-[11px] text-slate-500 hover:text-slate-700 font-medium"
              >
                複製
              </button>
            )}
          </div>
          <ApiInput
            type="text"
            value={publicKey}
            onChange={(e) => setPublicKey(e.target.value)}
            placeholder="BA…（點下方「產生新金鑰對」自動產生）"
            className="w-full text-[11px] font-mono bg-white border border-slate-200 rounded-xl px-3 py-2 focus:outline-none focus:border-primary"
          />
        </div>

        {/* 私钥 */}
        <div className="bg-slate-50 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-[11px] text-slate-500 font-medium">VAPID 私鑰</label>
            <div className="flex items-center gap-3">
              {privateKey && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowPrivateKey((s) => !s)}
                    className="text-[11px] text-slate-500 hover:text-slate-700 font-medium"
                  >
                    {showPrivateKey ? '隱藏' : '顯示'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyPrivateKey()}
                    className="text-[11px] text-primary font-medium"
                  >
                    複製
                  </button>
                </>
              )}
            </div>
          </div>
          {showPrivateKey ? (
            <ApiTextarea
              value={privateKey}
              onChange={(e) => setPrivateKey(e.target.value)}
              rows={3}
              placeholder="點下方「產生新金鑰對」自動產生"
              className="w-full font-mono text-[11px] bg-white border border-slate-200 rounded-xl p-2 resize-none leading-relaxed focus:outline-none focus:border-primary"
            />
          ) : (
            <div className="w-full text-[11px] font-mono bg-white border border-slate-200 rounded-xl px-3 py-2 text-slate-500 select-none break-all">
              {maskedPrivateKey || '尚未產生'}
            </div>
          )}
          <p className="text-[10px] text-slate-400 leading-relaxed">
            私鑰儲存在目前瀏覽器中，方便部署或更新 Worker 時隨時複製。
          </p>
        </div>

        {/* 操作 */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={generating}
            className={`py-2.5 rounded-xl text-[11px] font-bold ${generating ? 'bg-slate-200 text-slate-400' : 'bg-primary text-white'}`}
          >
            {generating ? '產生中…' : (publicKey ? '🔄 重新產生金鑰對' : '產生新金鑰對')}
          </button>
          <button
            type="button"
            onClick={() => void handleCopyEnv()}
            disabled={generating}
            className={`py-2.5 rounded-xl text-[11px] font-bold border border-slate-200 ${generating ? 'bg-slate-100 text-slate-400' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
          >
            複製 env 清單
          </button>
        </div>

        {(publicKey || privateKey) && (
          <div className="text-center">
            <button
              type="button"
              onClick={() => void handleClear()}
              className="text-[11px] text-rose-500 hover:text-rose-600 font-medium underline-offset-2 hover:underline"
            >
              清空 VAPID（重新部署後推送訂閱要重建）
            </button>
          </div>
        )}
      </div>
    </SettingsDetailPage>
    {confirmDialog}
    </>
  );
};
