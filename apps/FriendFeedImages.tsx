import React, {useEffect, useRef, useState} from 'react';
import {CaretLeft, CaretRight, X, MagnifyingGlassPlus, MagnifyingGlassMinus, ImageSquare} from '@phosphor-icons/react';
import {useLocalBackHandler} from '../hooks/useLocalBackHandler';
import type {FriendFeedImage} from '../utils/friendFeedSource';
import {getProxyWorkerUrl, PROXY_WORKER_CHANGED_EVENT} from '../utils/proxyWorker';
import './friendFeedImages.css';
import {isFriendImage, isLocalFriendImage} from '../utils/friendFeedImages';
import {isThreadsImageUrl} from '../utils/threadsImageUrl';
import {useBlobRefUrl} from '../utils/blobRef';
import FriendFeedImageCards from './FriendFeedImageCards';
import type {FriendImageCard} from '../utils/friendFeedImages';

function Photo({image, full = false, alt, threads = false, onUnavailable}: {image: FriendFeedImage; full?: boolean; alt: string; threads?: boolean; onUnavailable?: () => void}) {
    const [failed, setFailed] = useState(0), [proxy,setProxy] = useState(getProxyWorkerUrl);
    useEffect(() => {const changed=()=>{setProxy(getProxyWorkerUrl());setFailed(0);};
        const storage=(e:StorageEvent)=>{if(e.key==='sully_proxy_worker_url_v1'||e.key===null)changed();};
        window.addEventListener(PROXY_WORKER_CHANGED_EVENT,changed);window.addEventListener('storage',storage);
        return()=>{window.removeEventListener(PROXY_WORKER_CHANGED_EVENT,changed);window.removeEventListener('storage',storage);};},[]);
    const original = full && failed < 2 ? image.url : image.thumbnail;
    const local = isLocalFriendImage(original);
    const localUrl = useBlobRefUrl(local ? original : undefined);
    const src = local ? localUrl : failed === 0 ? original : proxy.replace(/\/+$/,'')+'/weibo-image?url='+encodeURIComponent(original);
    if (failed >= 3) return <span className="ff-photo-unavailable"><ImageSquare size={24}/>圖片暫時無法載入
        {full && !local && <a href={image.url} target="_blank" rel="noopener noreferrer">檢視原圖 ↗</a>}</span>;
    return <img src={src} alt={alt} loading={full ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer"
        onError={() => {
            if (threads) onUnavailable?.();
            setFailed(n => local || threads ? 3 : n === 0 ? 1 : full && n === 1 && image.url !== image.thumbnail ? 2 : 3);
        }}/>;
}

function Viewer({images, initial, onClose, threads}: {images: FriendFeedImage[]; initial: number; onClose: () => void; threads: boolean}) {
    const [index, setIndex] = useState(initial), [zoom, setZoom] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const move = (step: number) => {setIndex(n => (n + step + images.length) % images.length); setZoom(false);};
    useLocalBackHandler(() => {onClose(); return true;}, 100);
    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null;
        const element = dialog.current!; element.showModal();
        return () => {element.close(); previous?.focus();};
    }, []);
    return <dialog ref={dialog} className="ff-photo-viewer" aria-label="動態配圖預覽" onCancel={e => {e.preventDefault(); onClose();}}
        onClick={e => {if (e.target === e.currentTarget) onClose();}}
        onKeyDown={e => {if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {e.preventDefault(); move(e.key === 'ArrowLeft' ? -1 : 1);}}}>
        <header><button type="button" onClick={onClose} aria-label="關閉配圖預覽" autoFocus><X size={24}/></button>
            <span aria-live="polite">{index + 1} / {images.length}</span>
            <button type="button" onClick={() => setZoom(v => !v)} aria-label={zoom ? '縮小配圖' : '放大配圖'}>
                {zoom ? <MagnifyingGlassMinus size={23}/> : <MagnifyingGlassPlus size={23}/>}</button></header>
        <div className={`ff-photo-stage${zoom ? ' is-zoomed' : ''}`} key={`${index}:${zoom}`}>
            <Photo key={images[index].url} image={images[index]} full threads={threads} alt={`動態配圖 ${index + 1}`}/>
        </div>
        {images.length > 1 && <footer><button type="button" aria-label="上一張配圖" onClick={() => move(-1)}><CaretLeft size={22}/></button>
            <span>檢視完整配圖</span><button type="button" aria-label="下一張配圖" onClick={() => move(1)}><CaretRight size={22}/></button></footer>}
    </dialog>;
}

export default function FriendFeedImages({images, imageCards, previewLimit = 9, carousel = false, threads = false, onUnavailable}: {images: FriendFeedImage[]; imageCards?:FriendImageCard[]; previewLimit?: 4 | 9; carousel?: boolean; threads?: boolean; onUnavailable?: () => void}) {
    const [opened, setOpened] = useState<number | null>(null);
    const [slide, setSlide] = useState(0), strip = useRef<HTMLDivElement>(null);
    const safe = images.filter(threads ? image => image.url === image.thumbnail && isThreadsImageUrl(image.url) : isFriendImage).slice(0,18);
    if (!safe.length && threads) return <p className="text-sm opacity-70">圖片暫時無法載入。</p>;
    if (!safe.length) return <FriendFeedImageCards cards={imageCards}/>;
    const limit = carousel ? safe.length : previewLimit;
    return <><div ref={strip} className={`ff-photo-grid${carousel ? ' ff-photo-carousel' : ''}`} data-count={Math.min(safe.length,limit)} aria-label="動態配圖"
        onScroll={carousel ? e => setSlide(Math.max(0, Math.min(safe.length - 1, Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth))))) : undefined}>
        {safe.slice(0,limit).map((image, i) => <button type="button" key={`${i}:${image.url}`} aria-label={`檢視配圖 ${i + 1}，共 ${safe.length} 張`}
            onClick={() => setOpened(i)}><Photo image={image} threads={threads} onUnavailable={onUnavailable} alt={`動態配圖 ${i + 1}`}/>
            {i === limit-1 && safe.length > limit && <span className="ff-photo-extra">+{safe.length - limit}</span>}</button>)}
    </div>{carousel && safe.length > 1 && <div className="ff-carousel-controls"><button type="button" aria-label="輪播上一張" disabled={slide === 0}
        onClick={() => strip.current?.scrollTo({left: (slide - 1) * strip.current.clientWidth})}><CaretLeft size={16}/></button><span>{slide + 1} / {safe.length} · 左右滑動</span>
        <button type="button" aria-label="輪播下一張" disabled={slide >= safe.length - 1} onClick={() => strip.current?.scrollTo({left: (slide + 1) * strip.current.clientWidth})}><CaretRight size={16}/></button></div>}
    {opened !== null && <Viewer images={safe} threads={threads} initial={Math.min(opened,safe.length-1)} onClose={() => setOpened(null)}/>}<FriendFeedImageCards cards={imageCards}/></>;
}
