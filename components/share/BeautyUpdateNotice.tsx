import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import './BeautyConfirmDialog.css';

export const BEAUTY_CATALOG_NOTICE = 'sully-beauty-catalog-notice-v1';
export const BEAUTY_AUTHOR_NOTICE = 'sully-beauty-author-notice-v1';
export function needsBeautyNotice(key: string) {
  try { return localStorage.getItem(key) !== 'seen'; } catch { return true; }
}
export default function BeautyUpdateNotice({ author = false, onClose }: { author?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = () => {
    try { localStorage.setItem(author ? BEAUTY_AUTHOR_NOTICE : BEAUTY_CATALOG_NOTICE, 'seen'); } catch { /* 本次仍可关闭 */ }
    onClose();
  };
  useEffect(() => { ref.current?.showModal(); return () => ref.current?.close(); }, []);
  return createPortal(<dialog ref={ref} className="beauty-confirm-dialog" aria-label={author ? '給美化作者的新功能' : '裝扮庫上線啦'} onCancel={event => { event.preventDefault(); close(); }}>
    <h3>{author ? '給美化作者的新功能' : '裝扮庫上線啦'}</h3>
    <div className="beauty-confirm-body">{author ? <>
      <p>你提交過的作品，現在可以由你決定是否放進裝扮庫，供大家搜尋、預覽和領取。</p>
      <p>原有作品不會自動公開。在「我的提交 → 選擇檔案更新」中勾選「允許公開展示」，補上封面並提交，審核通過後才會進入裝扮庫。</p>
      <p>「我的提交」還支援單獨或批次修改協議，包括二改、轉載與回饋約定，無需重新選檔案。修改後仍需人工審核，通常需要 1–2 天；透過後原分享碼提供新版本。</p>
      <p>也可以取消公開展示。目錄快取會稍後更新，已下載的副本無法收回。</p>
    </> : <>
      <p>聊天裝扮新增「裝扮庫（測試版）」入口，可以按分類和名稱搜尋作者公開的作品，檢視效果後再領取到自己的收藏。</p>
      <p>列表先顯示封面，點開作品後可按需體驗互動預覽。審核後更新目錄，再次進入或點「重新整理目錄」即可檢視新上架的作品。</p>
      <p>只有作者同意公開且審核通過的作品才會展示；領取前記得檢視作者的使用約定。</p>
    </>}</div>
    <footer><button autoFocus onClick={close}>知道了</button></footer>
  </dialog>, document.body);
}
