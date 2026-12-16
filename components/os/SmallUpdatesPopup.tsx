import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, X, MagnifyingGlassPlus } from '@phosphor-icons/react';
import { trackEvent } from '../../utils/analytics';
import './SmallUpdatesPopup.css';

export const SMALL_UPDATES_KEY = 'sullyos_update_2026_09_small_updates_seen';
const CHANGELOG = 'changelog-2026-09-small-updates';
const TITLES = ['TO 的近期更新', '把 TA 拍进生活里', '上下文，哪里变多了？'];
const PHOTOS = [
    { src: 'camera-snow.webp', label: '雪山 · 晴天' },
    { src: 'camera-neon.webp', label: '街景 · 霓虹' },
];

/** 独立已读标记；切页和看图不算读完，明确关闭后才推进更新队列。 */
export default function SmallUpdatesPopup({ onDone }: { onDone: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const [page, setPage] = useState(0);
    const [photo, setPhoto] = useState<number | null>(null);
    useEffect(() => {
        dialog.current?.showModal();
        trackEvent('弹出版本更新提醒', { 版本: CHANGELOG });
        return () => dialog.current?.close();
    }, []);
    useEffect(() => { content.current?.scrollTo({ top: 0 }); }, [page, photo]);
    const close = () => {
        try { localStorage.setItem(SMALL_UPDATES_KEY, '1'); } catch { /* 不阻断关闭 */ }
        trackEvent('跳过本次更新说明', { 版本: CHANGELOG });
        onDone();
    };
    const imageUrl = (file: string) => `${import.meta.env.BASE_URL}assets/updates/2026-09/${file}`;

    return <dialog ref={dialog} className="small-updates" aria-labelledby="small-updates-title"
        onCancel={event => { event.preventDefault(); photo === null ? close() : setPhoto(null); }}>
        <header className="small-updates-header">
            <span>糯米機 · 近期小更新</span>
            <button type="button" aria-label={photo === null ? '關閉更新說明' : '返回更新說明'} onClick={() => photo === null ? close() : setPhoto(null)}><X size={20} /></button>
        </header>
        <div ref={content} className="small-updates-body">
            <p className="small-updates-eyebrow">{photo === null ? ['01 / 主动消息与修复', '02 / 聊天相机', '03 / 神经链接'][page] : '相機效果對比'}</p>
            <h2 id="small-updates-title">{photo === null ? TITLES[page] : PHOTOS[photo].label}</h2>
            {photo !== null ? <>
                <p>左右滑動，檢視原圖、溶圖和 CCD 的細節。</p>
                <div className="small-updates-zoom" tabIndex={0} aria-label="可橫向滾動的相機對比圖"><img src={imageUrl(PHOTOS[photo].src)} alt={`${PHOTOS[photo].label}：原圖貼入、溶圖、溶圖加 CCD 三種效果`} /></div>
            </> : page === 0 ? <>
                <p>感謝 <a href="https://github.com/Tosd0" target="_blank" rel="noopener noreferrer">TO（@Tosd0）</a> 帶來的這些更新。</p>
                <section><h3>主動訊息 2.0，更好掌握節奏</h3>
                    <p>可以調整連續主動次數、間隔、每日上限、未回覆時暫停重複任務，以及任務數量等。這裡的「次」指一次主動聯絡，與一次發出幾個氣泡無關。</p>
                    <div className="small-updates-note">聊天設定 → 主動訊息 2.0 → 主動頻率 → 調整</div>
                    <p>SAR 模組生效期間的聊天也支援即時對話；透過一鍵部署安裝的 Worker 支援自動更新。</p>
                    <p className="small-updates-caption">請讓 Worker 更新到新版。手動部署仍需手動更新；若雲端模型與本地選擇不一致，也可先手動點一次更新 Worker。</p>
                </section>
                <section><h3>順手修好了這些</h3><ul>
                    <li>本地聊天呼叫排程工具，不再出現空回覆。</li>
                    <li>選完模型直接生效，並修復部分雲端與本地模型選擇不一致的情況。</li>
                    <li>未選角色時，進入記憶宮殿全域配置不再崩潰。</li>
                    <li>MiniMax 開發代理支援按地區分流。</li>
                </ul></section>
            </> : page === 1 ? <>
                <p>聊天裡的「＋ → 相簿 → 拍照」，可以把角色立繪、Live2D 快照和貼紙放進照片，再搭配溶圖、濾鏡、CCD 效果與相框。</p>
                <div className="small-updates-photos">{PHOTOS.map((item, index) => <button type="button" key={item.src} onClick={() => setPhoto(index)} aria-label={`放大檢視${item.label}`}>
                    <img src={imageUrl(item.src)} alt={`${item.label}：原圖、溶圖與 CCD 效果對比`} loading="lazy" width={1480} height={700} />
                    <span>{item.label}<span><MagnifyingGlassPlus size={15} /> 放大對比</span></span>
                </button>)}</div>
                <section><h3>喜歡這張照片，記得主動儲存</h3>
                    <p>拍照和編輯中的圖片只是臨時內容。確認傳送後會留在糯米機的聊天與相簿裡，<strong>不會自動存進手機系統相簿</strong>。想留在手機裡，請開啟大圖手動儲存。</p>
                </section>
                <p className="small-updates-caption">背景照片、角色立繪與 Live2D 模型請遵守各自作者的授權；示例展示不代表附帶素材使用授權。<a href={`${import.meta.env.BASE_URL}licenses/camera.html`} target="_blank" rel="noopener noreferrer">檢視內建素材與元件許可</a></p>
            </> : <>
                <p>神經連結新增「角色統計」，排查上下文太長時，可以先來看看是哪部分佔得多。</p>
                <div className="small-updates-note">神經連結 → 選擇角色 → 角色統計</div>
                <section><h3>訊息、記憶、世界書，分開看</h3>
                    <p>檢視角色目前可讀範圍的正文字元數、內容構成和 Token 估算，也能檢查上下文水位線與記憶宮殿狀態。</p>
                    <p>如果最近突然變得很長，可以從聊天記錄、記憶或世界書入手排查。檢視統計本身不會呼叫模型。</p>
                </section>
                <section><h3>估算和實際請求有區別</h3>
                    <p>這裡是本地可讀內容的快照，不等於每個 App 實際發出的完整請求；App 專屬規則、圖片等也可能佔用上下文。</p>
                    <p>Token 只是粗略估算，實際用量以 API 返回的 usage 為準。</p>
                </section>
            </>}
        </div>
        <footer className="small-updates-footer">
            {photo !== null ? <button type="button" className="small-updates-primary" onClick={() => setPhoto(null)}><ArrowLeft size={16} /> 返回說明</button> : <>
                <div className="small-updates-pages" aria-label={`第 ${page + 1} 頁，共 3 頁`}>{TITLES.map((title, index) => <button key={title} type="button" aria-label={`檢視${title}`} aria-current={page === index ? 'step' : undefined} onClick={() => setPage(index)} />)}</div>
                <div className="small-updates-actions">
                    <button type="button" onClick={() => page === 0 ? close() : setPage(page - 1)}>{page === 0 ? '先收下' : '上一頁'}</button>
                    <button type="button" className="small-updates-primary" autoFocus onClick={() => page === 2 ? close() : setPage(page + 1)}>{page === 2 ? '知道啦' : '下一頁'}{page < 2 && <ArrowRight size={16} />}</button>
                </div>
            </>}
        </footer>
    </dialog>;
}
