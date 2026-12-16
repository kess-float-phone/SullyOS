import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChatCircle, Heart, X } from '@phosphor-icons/react';
import { trackEvent } from '../../utils/analytics';
import { OCTOBER_CHANGELOG, OCTOBER_UPDATE_KEY } from '../../utils/octoberUpdate';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import BibiIcon from './BibiIcon';
import caian from '../../assets/sar/caian-chibi.png';
import aiven from '../../assets/sar/aiven-chibi.png';
import './october-update.css';

const costumes = [
    { file: 'black-cat', base: caian, clip: 'ellipse(29% 28% at 50% 53%)' },
    { file: 'little-devil', base: aiven },
    { file: 'ghost-cloak', base: caian, clip: 'ellipse(20% 20% at 50% 52%)' },
];
const pages = ['彼方万圣夜', '3D 家园万圣系列', '哔哔新 App'] as const;
const asset = (path: string) => import.meta.env.BASE_URL + path;

export default function OctoberUpdatePopup({ onDone, preview = false }: {
    onDone: () => void;
    /** Isolated design preview: no read receipt and no analytics. */
    preview?: boolean;
}) {
    const [page, setPage] = useState(0);
    const dialog = useRef<HTMLDialogElement>(null), scroll = useRef<HTMLDivElement>(null);
    const shown = useRef(false), finished = useRef(false), changedPage = useRef(false);
    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null;
        const element = dialog.current;
        element?.showModal();
        element?.querySelector<HTMLButtonElement>('.october-release-primary')?.focus({ preventScroll: true });
        if (!shown.current && !preview) { shown.current = true; trackEvent('弹出版本更新提醒', { 版本: OCTOBER_CHANGELOG }); }
        return () => { element?.close(); if (previous?.isConnected) previous.focus(); };
    }, [preview]);
    useEffect(() => {
        if (scroll.current) scroll.current.scrollTop = 0;
        if (changedPage.current) dialog.current?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
    }, [page]);
    const turnPage = (next: number) => { changedPage.current = true; setPage(Math.max(0, Math.min(2, next))); };
    const finish = (completed = false) => {
        if (finished.current) return;
        finished.current = true;
        if (!preview) {
            try { localStorage.setItem(OCTOBER_UPDATE_KEY, '1'); } catch { /* Closing still works when storage is unavailable. */ }
            trackEvent(completed ? '查看更新说明' : '跳过本次更新说明', { 版本: OCTOBER_CHANGELOG });
        }
        onDone();
    };
    useLocalBackHandler(() => { if (page > 0) turnPage(page - 1); else finish(); return true; }, 100);

    return <dialog ref={dialog} className={'october-release october-theme-' + page} aria-labelledby="october-release-title" onCancel={e => { e.preventDefault(); finish(); }}>
        <header className="october-release-top"><span>SullyOS <i>糯米機</i></span><span>v3.15 · 十月更新</span><button type="button" aria-label="關閉十月更新介紹" onClick={() => finish()}><X size={19}/></button></header>
        <div ref={scroll} className="october-release-scroll">
            <div key={page} className="october-release-page">
                {page === 0 ? <>
                    <section className="october-release-hero">
                        <p className="october-release-date">10.29 — 10.31 <span>彼方限時活動</span></p>
                        <h2 id="october-release-title" tabIndex={-1}>彼方也要<span>萬聖節！</span></h2>
                        <p className="october-release-intro">換一身小衣服，敲敲門，討顆糖。</p>
                        <div className="october-release-cast" role="img" aria-label="黑貓、小惡魔與小幽靈裝扮預覽">
                            <span className="october-release-star star-one" aria-hidden="true">✦</span><span className="october-release-star star-two" aria-hidden="true">✧</span>
                            {costumes.map(c => <figure key={c.file}><img src={c.base} style={{clipPath:c.clip}} alt="" draggable={false}/><img src={asset('kanata-halloween/' + c.file + '.png')} alt="" draggable={false}/></figure>)}
                            <span className="october-release-bubble">不給糖就搗蛋！</span>
                        </div>
                    </section>
                    <div className="october-release-copy">
                        <section className="october-release-feature"><h3>大家都換好了，就等你來</h3><p>五套隨機裝扮，點點角色就能換裝、討糖。凱恩和艾文也準備了萬聖節特別對話。</p></section>
                        <section className="october-release-feature"><h3>把萬聖夜留在收藏冊裡</h3><p>收集糖果，領走戴巫師帽的黑紫小恐龍！活動期間釣到的魚，也有自己的萬聖節帽子。</p></section>
                        <p className="october-release-note">10 月 29 日開場，31 日結束。<br/>已經獲得的糖果、恐龍和收藏，活動結束後都會保留。</p>
                    </div>
                </> : page === 1 ? <>
                    <section className="october-release-hero">
                        <p className="october-release-date">3D HOME <span>萬聖系列上新</span></p>
                        <h2 id="october-release-title" tabIndex={-1}>家裡也要<span>過萬聖！</span></h2>
                        <p className="october-release-intro">開啟節日衣櫥，把小屋也裝扮起來。</p>
                        <div className="october-release-wardrobe" role="img" aria-label="3D 家園巫師裙、南瓜裝與幽靈上衣預覽">
                            <span className="october-wardrobe-rail"/>
                            <img className="october-outfit-left" src={asset('room3d/wardrobe/thumbnails/halloween-pumpkin-romper.png')} alt=""/>
                            <img className="october-outfit-main" src={asset('room3d/wardrobe/thumbnails/halloween-witch-dress.png')} alt=""/>
                            <img className="october-outfit-right" src={asset('room3d/wardrobe/thumbnails/halloween-ghost-hooded-top.png')} alt=""/>
                            <span className="october-wardrobe-label">今晚，穿哪一件？</span>
                        </div>
                    </section>
                    <div className="october-release-copy">
                        <section className="october-release-feature"><h3>小人的節日衣櫥</h3><p>巫師、南瓜、幽靈……萬聖節衣服和配飾來了，給小人搭一套今晚的新造型。</p></section>
                        <section className="october-release-feature"><h3>小屋的萬聖節佈置</h3><p>點亮南瓜燈，擺上蝙蝠沙發，還有一整套萬聖傢俱。佈置好房間，再留下一張合影。</p></section>
                        <p className="october-release-note">在 3D 家園的換裝和佈置房屋中，找到這次的新系列。</p>
                    </div>
                </> : <>
                    <section className="october-release-hero">
                        <p className="october-release-date">BIBI <span>獨立 App 上線</span></p>
                        <h2 id="october-release-title" tabIndex={-1}>來嗶嗶，<span>聊點日常</span></h2>
                        <p className="october-release-intro">今天的小事，也想講給你聽。</p>
                        <div className="october-release-bibi" role="img" aria-label="嗶嗶日常動態與評論示意">
                            <div className="october-bibi-post"><span className="october-bibi-caption">今日份日常</span><p>把今天的小開心<br/>也分享給你。</p><span className="october-bibi-reactions"><Heart size={17}/><ChatCircle size={17}/><span>朋友們的留言板</span></span></div>
                            <BibiIcon className="october-bibi-mascot" size={106}/>
                            <span className="october-bibi-reply">我也有好多話想說！</span>
                        </div>
                    </section>
                    <div className="october-release-copy">
                        <section className="october-release-feature"><h3>朋友們的新動態</h3><p>發一條圖文，刷刷大家的日常，在評論區接著聊。回覆與留言，也有了自己的提醒。</p></section>
                        <section className="october-release-feature"><h3>關注你想認識的每一面</h3><p>管理角色的小號、關注和身份關係，讓朋友們的日常在這裡相遇。</p></section>
                        <p className="october-release-note">桌面上的嗶嗶 App、家園裡的小手機，都能開啟這塊留言板。</p>
                    </div>
                </>}
            </div>
        </div>
        <footer className="october-release-footer">
            <div className="october-release-progress"><span role="status">{page + 1} / 3 · {pages[page]}</span><span className="october-release-steps" aria-hidden="true">{pages.map((name, i) => <i key={name} className={page === i ? 'active' : ''}/>)}</span></div>
            <div className="october-release-actions"><button type="button" disabled={page === 0} onClick={() => turnPage(page - 1)}><ArrowLeft size={16}/> 上一頁</button><button type="button" className="october-release-primary" autoFocus onClick={() => page < 2 ? turnPage(page + 1) : finish(true)}>{page < 2 ? <>下一頁 <ArrowRight size={18}/></> : '知道啦'}</button></div>
        </footer>
    </dialog>;
}
