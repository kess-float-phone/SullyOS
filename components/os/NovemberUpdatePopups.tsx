import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, X } from '@phosphor-icons/react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { AMSG_RECENT_UPDATE_KEY, HELP_STICKERS_UPDATE_KEY, SULLY_SUPPORT_NOTICE_KEY } from '../../utils/novemberNotices';
import { SULLY_HELP_DESK_AVATAR } from '../../utils/sullyIdentity';
import { trackEvent } from '../../utils/analytics';
import { shouldOfferRelayNotice } from './RelayUpdatePopup';
import receiptCat from '../../assets/sully-support/receipts/cat.webp';
import silverHaloPreview from '../../assets/presets/silver-halo-preview.webp';
import './NovemberUpdatePopups.css';
import NovemberJournal from '../settings/receipts/NovemberJournal';
import { NovemberWorkStats } from './NovemberWorkStats';
import './SupportSafeDialog.css';

type NoticeActions = { onDone: () => void; onVisit: () => void };

export function NovemberNotice({ noticeKey, title, eyebrow, visitLabel, children, additionalPages = [], onDone, onVisit, onRead = onDone, secondary, support = false }: NoticeActions & {
    noticeKey: string; title: string; eyebrow: string; visitLabel: string; children: React.ReactNode; support?: boolean;
    additionalPages?: { title: string; body: React.ReactNode }[];
    onRead?: () => void;
    secondary?: { label: string; action: () => void };
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const finished = useRef(false);
    const titleId = useId();
    const [page, setPage] = useState(1);
    const pageCount = 1 + additionalPages.length;
    const currentPage = additionalPages[page - 2];
    const pageTitle = currentPage?.title ?? title;
    useEffect(() => {
        const node = dialog.current;
        node?.showModal();
        return () => node?.close();
    }, []);
    const finish = (action: () => void) => {
        if (finished.current) return;
        finished.current = true;
        try { localStorage.setItem(noticeKey, '1'); } catch { /* Storage failure must not trap the user. */ }
        action();
    };
    const back = () => {
        if (page > 1) setPage(page - 1);
        else finish(onDone);
        return true;
    };
    useLocalBackHandler(back, 100);
    return <dialog ref={dialog} className={`november-notice${support ? ' november-notice--support support-safe-dialog' : ''}`}
        aria-labelledby={titleId} onCancel={event => { event.preventDefault(); back(); }}>
        <div className="november-notice-layout">
            <header className="november-notice-heading">
                <p className="november-notice-eyebrow">{eyebrow}{pageCount > 1 && ` · ${page} / ${pageCount}`}</p>
                <h2 id={titleId} aria-live={pageCount > 1 ? 'polite' : undefined}>{pageTitle}</h2>
                <button type="button" className="november-notice-close" aria-label={`关闭${pageTitle}`} onClick={() => finish(onDone)}><X size={20} /></button>
            </header>
            <div key={page} className="november-notice-body" tabIndex={0} aria-label={`${pageTitle}说明`}>{currentPage?.body ?? children}</div>
            <footer className="november-notice-actions">
                {pageCount > 1 ? <>
                    {page === 1
                        ? <button type="button" onClick={() => finish(onVisit)}>{visitLabel}</button>
                        : <button type="button" onClick={() => setPage(page - 1)}>上一頁</button>}
                    {page < pageCount
                        ? <button type="button" className="november-notice-primary" onClick={() => setPage(page + 1)}>下一頁<ArrowRight size={16} aria-hidden="true" /></button>
                        : <button type="button" className="november-notice-primary" onClick={() => finish(onRead)}>知道了</button>}
                </> : <>
                    <button type="button" onClick={() => finish(secondary?.action ?? onDone)}>{secondary?.label ?? '知道了'}</button>
                    <button type="button" className="november-notice-primary" onClick={() => finish(onVisit)}>{visitLabel}<ArrowRight size={16} aria-hidden="true" /></button>
                </>}
            </footer>
        </div>
    </dialog>;
}

export function HelpStickersUpdatePopup({ onDone, onVisit }: NoticeActions) {
    const version = { 版本: 'changelog-2026-11-19-help-stickers' };
    const shown = useRef(false);
    useEffect(() => {
        if (shown.current) return;
        shown.current = true;
        trackEvent('弹出版本更新提醒', { 版本: 'changelog-2026-11-19-help-stickers' });
    }, []);
    return <NovemberNotice noticeKey={HELP_STICKERS_UPDATE_KEY} eyebrow="11 月 19 日 · 小更新"
        title="Sully-11 答疑與表情包更新" visitLabel="问 Sully-11"
        additionalPages={[{ title: '新内置白框「银晕」', body: <section>
            <img className="november-silver-halo-preview" src={silverHaloPreview} width="585" height="1266" alt="銀暈聊天實裝預覽，角色用淺銀色氣泡，自己的回覆用深灰色氣泡" />
            <p>「銀暈」給聊天換上深淺兩色的切角氣泡，每條訊息的時間都顯示在圓形頭像下方。</p>
            <p>在私聊點「＋」→「聊天裝扮」→「白框」。在「內建白框」裡選「銀暈」，點「立即應用」，再確認要使用的角色。</p>
        </section> }, { title: '点头像，看角色心声', body: <section>
            <p>在私聊裡，點<strong>角色訊息旁的頭像</strong>就能開啟名片。手機上也可以滑到最新一條訊息，鬆手，再從<strong>訊息區底部向上拉一次</strong>。</p>
            <p>開啟名片後，點「設定」可以改角色資料，點「日程」可以看 TA 今天的安排。</p>
            <p>想看心聲，先為角色開啟「日程與情緒」和「情緒感知」。有了心聲，就能在名片的「目前」頁讀到。</p>
        </section> }]}
        onRead={() => { trackEvent('查看更新说明', version); onDone(); }}
        onDone={() => { trackEvent('跳过本次更新说明', version); onDone(); }}
        onVisit={() => { trackEvent('点立刻体验', version); onVisit(); }}>
        <section>
            <img className="november-help-avatar" src={SULLY_HELP_DESK_AVATAR} width="60" height="60" alt="" />
            <h3>找不到設定？問問值班貓</h3>
            <p>在「使用幫助 → 問 Sully-11」寫下問題，也可以附上報錯截圖。點紙飛機傳送，再點閃電，11 號就會翻手冊幫你找答案。</p>
        </section>
        <section>
            <h3>把相簿裡的表情帶進聊天</h3>
            <p>在私聊點笑臉，再點鉛筆進入表情管理。可以一次選多張圖、匯入整個 ZIP，或貼上圖床連結。預設沿用檔名，也可以選中一批表情，讓主 API 看圖起名。</p>
            <p>按資料夾整理後，可以為每個角色勾選可用的分組。匯出時，本地圖片隨包儲存，圖床表情只儲存連結。</p>
        </section>
    </NovemberNotice>;
}

export function AmsgRecentUpdatePopup(props: NoticeActions) {
    const showRelay = typeof location === 'undefined' || shouldOfferRelayNotice(location.href);
    return <NovemberNotice {...props} noticeKey={AMSG_RECENT_UPDATE_KEY} eyebrow="SULLYOS · 近期更新" title="最近的主動訊息更新" visitLabel="去主动消息设置">
        <section>
            <h3>見面可以暫時掛起了</h3>
            <p>見面對話時回主頁、用懸浮球回桌面，或開啟別的 App，頂部會出現粉色返回條。點一下，就能回到原來的見面畫面。</p>
            <div className="november-notice-date-bar" aria-label="見面返回條示意"><span aria-hidden="true">♡</span> 見面中 · TA · 點選返回 <ArrowRight size={14} aria-hidden="true" /></div>
            <p className="november-notice-hint">掛起保留在本次開啟期間；重新整理或關閉 SullyOS 後不會保留。</p>
        </section>
        <section>
            <h3>離開一會兒，TA 會來找你</h3>
            <p>見面設定新增「離開提醒」：離開見面或退出 SullyOS 超過設定時長，角色會在私聊裡發來一條訊息。</p>
            <ul>
                <li>每個角色單獨開啟，<strong>預設關閉</strong>。滑塊可選 <strong>1–60 分鐘</strong>，預設 5 分鐘。</li>
                <li>回到見面，或在私聊裡跟 TA 說話，就會取消這次提醒。</li>
                <li>已啟用並配置主動訊息 2.0 時由雲端傳送；未配置時僅能前臺生成，SullyOS 切到後臺後無法保證送達。</li>
            </ul>
            <aside className="november-notice-worker"><strong>需要更新主動訊息 2.0 Worker</strong><p>已開啟自動更新的 Worker 會在 12 小時內陸續更新完畢；想立刻體驗，也可以在設定中手動更新。</p></aside>
        </section>
        <section>
            <h3>第一次設定，有了更詳細的指引</h3>
            <p>最佳化了主動訊息 2.0 首次進入時的引導，補充了配置步驟與說明。</p>
        </section>
        {showRelay && <section>
            <h3>大陸直連中轉上線</h3>
            <p>新增內建的主動訊息 2.0 大陸中轉服務，希望改善大陸網路連線自己 Worker 的體驗。領取令牌與使用方式，詳見 DC 相關說明。</p>
            <p className="november-notice-hint">入口：設定 → 主動訊息 2.0 → 後端 Worker → 大陸連線最佳化。開啟前請先閱讀資料轉發說明。</p>
        </section>}
    </NovemberNotice>;
}

export function SullySupportNotice({ onDone, onVisit, onDonate }: NoticeActions & { onDonate: () => void }) {
    const shown = useRef(false);
    useEffect(() => {
        if (!shown.current) trackEvent('打赏报告提醒', { 操作: '展示' });
        shown.current = true;
    }, []);
    return <NovemberNotice support noticeKey={SULLY_SUPPORT_NOTICE_KEY} eyebrow="SULLYOS / NOV. 2026"
        title="11月打賞報告已出，快來看看吧！" visitLabel="查看感谢名单"
        onDone={() => { trackEvent('打赏报告提醒', { 操作: '关闭' }); onDone(); }}
        onVisit={() => { trackEvent('打赏报告提醒', { 操作: '查看名单' }); onVisit(); }}
        secondary={{ label: '我要打赏', action: () => { trackEvent('打赏报告提醒', { 操作: '我要打赏' }); onDonate(); } }}>
        <div className="november-receipt-art"><div><i>Feeding Receipt</i><p>貓兒的十一月成績單</p></div><img src={receiptCat} alt="抱著愛心的 Sully 黑貓" /></div>
        <NovemberWorkStats />
        <NovemberJournal />
        <p>投餵過貓兒的你，來領一張和角色的合影小票吧。第一次來，也歡迎翻翻我們的十一月。如果糯米機剛好陪過你一程，你願意給的小魚乾，會用在它接下來的更新和維護上。♥</p>
    </NovemberNotice>;
}
