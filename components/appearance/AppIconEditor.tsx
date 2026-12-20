// PWA 应用图标编辑器：上传图片 / 填图床链接，动态注入 apple-touch-icon + manifest。
//
// 见 docs/superpowers/specs/2026-08-09-pwa-custom-icon-design.md

import React, { useState, useRef, useCallback } from 'react';
import NativeAppIconEditor from './NativeAppIconEditor';
import { isAndroidAppIcon } from '../../utils/nativeAppIcon';
import { packageHas } from '../../utils/iosPackage';
import { useOS } from '../../context/OSContext';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { processImageToBlob } from '../../utils/file';
import { putImageBlob, useBlobRefUrl } from '../../utils/blobRef';
import { isStandaloneDisplayMode } from '../../utils/iosStandalone';
import { injectPwaIcon, clearPwaIcon, PWA_ICON_APP_ID, PWA_CLASSIC_ICON_VALUE, PWA_DEFAULT_ICON_URL, PWA_CLASSIC_ICON_URL } from '../../utils/appIcon';

type Mode = 'upload' | 'url';

const PwaAppIconEditor: React.FC = () => {
  const { customIcons, setCustomIcon, addToast } = useOS();
  const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
  const currentValue: string | undefined = customIcons[PWA_ICON_APP_ID];
  const hasCustomUpload = Boolean(currentValue && currentValue !== PWA_CLASSIC_ICON_VALUE);

  const [mode, setMode] = useState<Mode>('upload');
  const [urlInput, setUrlInput] = useState('');
  const [processing, setProcessing] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const isStandalone = isStandaloneDisplayMode();
  const customPreviewUrl = useBlobRefUrl(currentValue === PWA_CLASSIC_ICON_VALUE ? undefined : currentValue);
  const previewUrl = currentValue === PWA_CLASSIC_ICON_VALUE ? PWA_CLASSIC_ICON_URL : customPreviewUrl || PWA_DEFAULT_ICON_URL;

  // ── 保存 ───────────────────────────────────────────────────

  const saveIcon = useCallback(async (blobRef: string) => {
    await setCustomIcon(PWA_ICON_APP_ID, blobRef);
    try {
      await injectPwaIcon(blobRef);
    } catch (e) {
      console.warn('[AppIconEditor] injectPwaIcon 失败', e);
    }
    addToast('PWA 圖示已更新 ✨', 'success');
  }, [setCustomIcon, addToast]);

  // ── 上传 ───────────────────────────────────────────────────

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProcessing(true);
    try {
      const blob = await processImageToBlob(file, { maxWidth: 512, quality: 0.92 });
      const ref = await putImageBlob(blob);
      await saveIcon(ref);
    } catch (err: any) {
      addToast(err.message || '圖片處理失敗', 'error');
    } finally {
      setProcessing(false);
      // 清掉 input 以便再次选同一文件时仍触发 onChange
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, [saveIcon, addToast]);

  // ── URL 输入 ───────────────────────────────────────────────

  const handleUrlConfirm = useCallback(async () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;

    // 基础校验
    if (!/^https?:\/\//i.test(trimmed)) {
      addToast('請輸入有效的 http/https 連結', 'error');
      return;
    }
    if (trimmed.length > 2048) {
      addToast('連結太長，最多 2048 個字元', 'error');
      return;
    }

    setProcessing(true);
    try {
      const resp = await fetch(trimmed, { mode: 'cors' });
      if (!resp.ok) throw new Error(`伺服器回傳 ${resp.status}`);
      const contentType = resp.headers.get('content-type') || '';
      if (!contentType.startsWith('image/')) {
        throw new Error('此連結指向的不是圖片檔案，請填寫圖片直接連結');
      }
      const fetchedBlob = await resp.blob();
      // 通过 processImageToBlob 统一压缩到 512px
      const file = new File([fetchedBlob], 'pwa-icon', { type: fetchedBlob.type || 'image/png' });
      const blob = await processImageToBlob(file, { maxWidth: 512, quality: 0.92 });
      const ref = await putImageBlob(blob);
      await saveIcon(ref);
      setUrlInput('');
    } catch (err: any) {
      addToast(err.message || '獲取圖片失敗', 'error');
    } finally {
      setProcessing(false);
    }
  }, [urlInput, saveIcon, addToast]);

  // ── 重置 ───────────────────────────────────────────────────

  const performReset = useCallback(async () => {
    await setCustomIcon(PWA_ICON_APP_ID, undefined);
    clearPwaIcon();
    addToast('PWA 圖示已還原預設', 'info');
  }, [setCustomIcon, addToast]);

  const handleReset = useCallback(async () => {
    if (!hasCustomUpload) {
      await performReset();
      return;
    }
    const ok = await requestConfirm({
      title: '還原預設 PWA 圖示？',
      message: '將清除目前自訂或已選的 PWA 圖示，還原為預設水母圖示。',
      confirmText: '確認重設',
      variant: 'warning',
    });
    if (!ok) return;
    await performReset();
  }, [hasCustomUpload, requestConfirm, performReset]);

  const chooseBuiltin = async (classic: boolean) => {
    if (processing) return;
    if (!classic && !currentValue) return;
    if (classic && currentValue === PWA_CLASSIC_ICON_VALUE) return;
    if (hasCustomUpload) {
      const ok = await requestConfirm({
        title: `切換為「${classic ? '經典' : '水母'}」圖示？`,
        message: '將清除目前上傳的自訂 PWA 圖示。',
        confirmText: '確認切換',
        variant: 'warning',
      });
      if (!ok) return;
    }
    setProcessing(true);
    try {
      if (classic) await saveIcon(PWA_CLASSIC_ICON_VALUE);
      else await performReset();
    } catch { addToast('圖示儲存失敗，請再試一次', 'error'); }
    finally { setProcessing(false); }
  };

  // ── 渲染 ───────────────────────────────────────────────────

  return (
    <section className="bg-white rounded-3xl p-5 shadow-sm border border-slate-100 space-y-4">
      {/* 标题 */}
      <div className="flex items-center gap-2">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5 text-primary">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25A2.25 2.25 0 0 1 13.5 18v-2.25Z" />
        </svg>
        <span className="text-sm font-medium text-slate-700">PWA 應用圖示</span>
      </div>

      <div className="grid grid-cols-2 gap-3" role="group" aria-label="內建 PWA 圖示">
        {[{ classic: false, name: '水母', image: PWA_DEFAULT_ICON_URL }, { classic: true, name: '經典', image: PWA_CLASSIC_ICON_URL }].map(option => {
          const selected = option.classic ? currentValue === PWA_CLASSIC_ICON_VALUE : !currentValue;
          return <button key={option.name} type="button" disabled={processing} aria-pressed={selected}
            onClick={()=>void chooseBuiltin(option.classic)} className={`flex flex-col items-center gap-2 p-3 rounded-2xl border transition-colors disabled:opacity-50 ${selected ? 'border-primary bg-primary/5' : 'border-slate-200'}`}>
            <img src={option.image} alt="" className="w-20 h-20 rounded-2xl"/>
            <span className="text-xs text-slate-700">{option.name}{selected ? ' · 已選' : ''}</span>
          </button>;
        })}
      </div>

      {/* 当前图标预览 */}
      <div className="flex items-center gap-4">
        <div className="w-16 h-16 rounded-2xl overflow-hidden shadow-sm bg-slate-100 shrink-0">
          {previewUrl ? (
            <img src={previewUrl} className="w-full h-full object-cover" alt="目前 PWA 圖示" />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1} stroke="currentColor" className="w-8 h-8 text-slate-300">
                <path strokeLinecap="round" strokeLinejoin="round" d="m2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0 0 22.5 18.75V5.25A2.25 2.25 0 0 0 20.25 3H3.75A2.25 2.25 0 0 0 1.5 5.25v13.5A2.25 2.25 0 0 0 3.75 21Z" />
              </svg>
            </div>
          )}
        </div>
        <div className="min-w-0">
          <div className="text-xs text-slate-500">
            {currentValue === PWA_CLASSIC_ICON_VALUE ? '經典圖示' : currentValue ? '已設定自訂圖示' : '水母圖示 · 預設'}
          </div>
          {currentValue && (
            <button
              onClick={() => void handleReset()}
              className="text-xs text-red-400 hover:text-red-500 mt-1"
              disabled={processing}
            >
              重置為預設
            </button>
          )}
        </div>
      </div>

      {/* 模式切换 */}
      <div className="flex bg-slate-100 rounded-xl p-1 gap-1">
        <button
          onClick={() => setMode('upload')}
          className={`flex-1 py-2 text-xs font-medium rounded-lg transition-colors ${
            mode === 'upload'
              ? 'bg-white text-slate-700 shadow-sm'
              : 'text-slate-400'
          }`}
        >
          上傳圖片
        </button>
        <button
          onClick={() => setMode('url')}
          className={`flex-1 py-2 text-xs font-medium rounded-lg transition-colors ${
            mode === 'url'
              ? 'bg-white text-slate-700 shadow-sm'
              : 'text-slate-400'
          }`}
        >
          填入連結
        </button>
      </div>

      {/* 上传模式 */}
      {mode === 'upload' && (
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleFileChange}
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={processing}
            className="w-full py-3 px-4 border-2 border-dashed border-slate-200 rounded-xl text-sm text-slate-400 hover:border-primary hover:text-primary transition-colors disabled:opacity-50"
          >
            {processing ? '處理中…' : '點選選擇圖片'}
          </button>
          <div className="text-[10px] text-slate-400 mt-1.5 text-center">
            支援 PNG / JPEG / WebP，自動縮放到 512px
          </div>
        </div>
      )}

      {/* URL 模式 */}
      {mode === 'url' && (
        <div className="space-y-2">
          <div className="flex gap-2">
            <input
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://example.com/icon.png"
              className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:border-primary focus:bg-white transition-colors"
              disabled={processing}
              onKeyDown={(e) => { if (e.key === 'Enter') handleUrlConfirm(); }}
            />
            <button
              onClick={handleUrlConfirm}
              disabled={processing || !urlInput.trim()}
              className="px-4 py-2 text-sm font-medium bg-primary text-white rounded-xl disabled:opacity-40 transition-opacity"
            >
              {processing ? '…' : '確認'}
            </button>
          </div>
          <div className="text-[10px] text-slate-400 text-center">
            輸入圖床直鏈（PNG / JPEG），自動抓取並壓縮
          </div>
        </div>
      )}

      {/* 环境感知提示 */}
      {isStandalone ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
          <div className="text-sm font-bold text-slate-700">
            主屏圖示更新說明
          </div>
          <div className="text-xs text-slate-500 leading-relaxed space-y-1.5">
            <p>
              <strong>功能更新不需要重灌。</strong>安卓 Chrome 安裝的 PWA 預設圖示通常會自動更新，但可能延遲；iPhone / iPad 主屏圖示通常需重新新增。自訂上傳或切換圖示不保證同步到已安裝的 App。
            </p>
            <p className="text-slate-600 font-medium">
              解除安裝或重新新增可能影響本地資料，尤其是 iOS 的獨立儲存。不要為換圖示直接刪 App。
            </p>
            <p className="text-red-600 font-bold">
              如需重新新增，請先到設定匯出完整備份，確認檔案已儲存，再操作並匯入。
            </p>
          </div>
        </div>
      ) : (
        <div className="rounded-xl bg-blue-50 border border-blue-200 p-3">
          <div className="text-xs text-blue-600 leading-relaxed">
            這裡的選擇會用於標籤頁及下次「新增到主螢幕」。已安裝圖示能否同步取決於系統；功能更新不需要重灌。
          </div>
        </div>
      )}
      {confirmDialog}
    </section>
  );
};

export default function AppIconEditor() {
  // iOS 包不带主屏图标编辑器（原因见 docs/ios-package.md）；已保存的图标数据不动。
  if (!packageHas('homeIconEditor')) return null;
  return isAndroidAppIcon() ? <NativeAppIconEditor /> : <PwaAppIconEditor />;
}
