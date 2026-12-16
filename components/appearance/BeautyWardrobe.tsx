import type {BeautyUpdateHints} from '../../hooks/useBeautyUpdateHints';
import type {WardrobeUsage, WardrobeUsageReader} from '../../utils/wardrobeUsage';
import React, { useEffect, useRef, useState } from 'react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { createPortal } from 'react-dom';
import { DB } from '../../utils/db';
import type { BeautyShare } from '../../utils/beautyShareContract';
import {useWardrobeDetailDialog} from '../chat/ChatDecorationTrial';
import {useModalOpenMarker} from '../../utils/modalOpenMarker';
import {validateDecoration} from '../../utils/chatDecoration';
import BeautyPresetPreview from '../share/BeautyPresetPreview';
import type { BeautySource } from '../share/BeautySharePanel';
import './BeautyWardrobe.css';
import { BeautyRepoBadge } from '../share/BeautyRepoInvitation';
import {readDecorationOrigin,originLabel,canEditDecoration,type DecorationOrigin} from '../../utils/decorationLibrary';

export interface WardrobeEntry extends BeautySource { attributionKey: () => Promise<string>; contents?: string; readLocal?: () => Promise<unknown> }
interface WardrobeActions {updateHints?:BeautyUpdateHints;getUsage?:WardrobeUsageReader;onEdit?:(entry:WardrobeEntry)=>void;onExport?:(entry:WardrobeEntry)=>void;onShare?:(entry:WardrobeEntry)=>void;onDelete?:(entry:WardrobeEntry)=>void;onUpdate?:(entry:WardrobeEntry)=>void|Promise<void>}
interface Loaded { pack: unknown; share: BeautyShare | null; origin:DecorationOrigin }

function WardrobeTile({ entry, onOpen, getUsage, ...actions }: WardrobeActions & { entry: WardrobeEntry; onOpen: (entry: WardrobeEntry, loaded?: Loaded) => void }) {
  const tile = useRef<HTMLButtonElement>(null);
  const latest = useRef(entry); latest.current = entry;
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>();
  const [error, setError] = useState('');
  useEffect(() => {
    const observer = new IntersectionObserver(items => {
      if (items.some(item => item.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '100px' });
    if (tile.current) observer.observe(tile.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let alive = true; setLoaded(undefined); setError('');
    loadEntry(latest.current).then(value => { if (alive) setLoaded(value); }).catch(e => { if (alive) setError(e instanceof Error ? e.message : '装扮读取失败'); });
    return () => { alive = false; };
  }, [visible, entry.id, entry.revision]);
  const [usage,setUsage]=useState<WardrobeUsage>('');
  useEffect(()=>{let alive=true;setUsage('');if(loaded&&getUsage)void getUsage(loaded.pack).then(value=>{if(alive)setUsage(value);});return()=>{alive=false;};},[loaded,getUsage]);
  return <article className="wardrobe-item"><button ref={tile} type="button" className="wardrobe-tile" onClick={() => onOpen(entry, loaded)} aria-label={`預覽 ${entry.name}`}>
    <div className="wardrobe-cover" aria-hidden="true">
      {loaded ? <BeautyPresetPreview data={loaded.pack} compact/> : <span className="wardrobe-placeholder">{error ? '點按重試預覽' : '預覽載入中'}</span>}
    </div>
    <strong>{entry.name}</strong>{usage&&<span className="wardrobe-usage">{usage}</span>}<span className="wardrobe-credit">{loaded ? `${originLabel(loaded.origin)}${loaded.origin.credit?' · '+loaded.origin.credit:''}${!canEditDecoration(loaded.origin)?' · 禁止二改':''}` : error ? '讀取失敗 · 可重試或刪除' : '正在讀取來源'}</span>
  </button>{error&&<p className="wardrobe-credit" role="alert">{error}</p>}<CardActions entry={entry} origin={loaded?.origin} {...actions}/ >{loaded?.share && <BeautyRepoBadge share={loaded.share}/>}</article>;
}

function CardActions({entry,origin,onEdit,onShare,onDelete,onUpdate,updateHints}:WardrobeActions & {entry:WardrobeEntry;origin?:DecorationOrigin}){
 const [checking,setChecking]=useState(false);
 const share=origin?.kind==='imported'?origin.share:undefined;
 const code=share?.code;
 const revision=share?.revision;
 const kind=entry.kind;
 const probe=onUpdate && updateHints?.check;
 useEffect(()=>{
   if(probe && code && revision && kind) void probe(code,kind).catch(()=>{ /* Manual checks can retry and report the error. */ });
 },[probe,code,revision,kind]);
 const published=code && kind && updateHints?.revisions.get(kind+'/'+code);
 const hasUpdate=Boolean(published && revision && published!==revision);
 // Removal only needs the local identity, never a readable preview or author metadata.
 // Unknown permissions must not unlock editing or sharing.
 // 二次确认由上层的 BeautyConfirmDialog 负责
 const remove = onDelete && <button className="is-danger" onClick={()=>onDelete(entry)}>刪除</button>;
 if(!origin)return onDelete?<div className="wardrobe-card-actions" aria-label={`${entry.name}的操作`}>{remove}</div>:null;
 if(origin.kind==='builtin')return null;
 return <div className="wardrobe-card-actions" aria-label={`${entry.name}的操作`}>
  {origin.kind==='imported'&&origin.share&&onUpdate&&<button disabled={checking} aria-label={hasUpdate?'檢查更新，有新版本':undefined} onClick={async()=>{setChecking(true);try{await onUpdate(entry);}finally{setChecking(false);}}}>{checking?'檢查中…':'檢查更新'}{hasUpdate&&<span className="wardrobe-update-dot" aria-hidden="true"/>}</button>}
  {onEdit&&<button disabled={!canEditDecoration(origin)} title={!canEditDecoration(origin)?'作者禁止二改':undefined} onClick={()=>onEdit(entry)}>編輯</button>}
  {origin.kind==='self'&&onShare&&<button onClick={()=>onShare(entry)}>分享</button>}
  {remove}
 </div>;
}

async function loadEntry(entry: WardrobeEntry): Promise<Loaded> {
  const pack = await (entry.readLocal || entry.read)();
  let share: BeautyShare | null = null;
  try {
    const raw = await DB.getAsset('beauty_source_' + await entry.attributionKey());
    const value = raw ? JSON.parse(raw) : null;
    if (value?.metadata && /^S-[A-F0-9]{12}$/.test(value.code)) share = value;
  } catch { /* An ordinary local preset does not need attribution to work. */ }
  return { pack, share,origin:await readDecorationOrigin(await entry.attributionKey()) };
}

function WardrobeDetail({ entry, initial, onClose, onApply,onEdit,onExport,onShare,onDelete,onUpdate,updateHints }: WardrobeActions & { entry: WardrobeEntry; initial?: Loaded; onClose: () => void; onApply: (entry: WardrobeEntry) => void;onEdit?:(entry:WardrobeEntry)=>void;onExport?:(entry:WardrobeEntry)=>void }) {
  const {dialog,trial} = useWardrobeDetailDialog();
  // 试用聊天装扮时预览收起，只在预览开着时压住悬浮球
  useModalOpenMarker(!trial?.active);
  const [starting,setStarting] = useState(false);
  const [loaded, setLoaded] = useState(initial);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useLocalBackHandler(() => { if(!starting)onClose(); return true; }, 40);
  useEffect(() => {
    if (initial) return;
    let alive = true; setError('');
    loadEntry(entry).then(value => { if (alive) setLoaded(value); }).catch(e => { if (alive) setError(e instanceof Error ? e.message : '预览读取失败'); });
    return () => { alive = false; };
  }, [entry, initial, attempt]);
  const metadata = loaded?.share?.metadata;
  return createPortal(<dialog ref={dialog} className="wardrobe-detail" aria-labelledby="wardrobe-detail-title" onCancel={e=>{e.preventDefault();if(!starting)onClose();}}>
    <header><button type="button" disabled={starting} onClick={onClose} aria-label="返回我的裝扮">‹</button><span>裝扮預覽</span>{loaded?.share ? <BeautyRepoBadge share={loaded.share}/> : <span className="wardrobe-detail-label" aria-hidden="true"/>}</header>
    <div className="wardrobe-detail-scroll">
      <div className="wardrobe-detail-stage">{loaded ? <BeautyPresetPreview data={loaded.pack}/> : error ? <div role="alert"><p>{error}</p><button onClick={() => setAttempt(v => v + 1)}>重新載入</button></div> : <p role="status">正在載入預覽…</p>}</div>
      <div className="wardrobe-detail-info"><h2 id="wardrobe-detail-title">{entry.name}</h2><p>{metadata ? `作者 · ${metadata.credit}` : '儲存在這臺裝置上的裝扮'}</p>
        {loaded&&<p>{originLabel(loaded.origin)}{!canEditDecoration(loaded.origin)?' · 作者禁止二改，編輯已鎖定':''}</p>}
        <CardActions entry={entry} origin={loaded?.origin} updateHints={updateHints} onEdit={onEdit?item=>{onClose();onEdit(item);}:undefined} onShare={onShare?item=>{onClose();onShare(item);}:undefined} onUpdate={onUpdate?item=>{onClose();onUpdate(item);}:undefined} onDelete={onDelete?item=>{onClose();onDelete(item);}:undefined}/>
        {entry.contents && <p>會應用：{entry.contents}。按作者提供的完整作品應用。</p>}
        {metadata && <details><summary>作者留言與使用規範</summary>
          {metadata.message && <p className="wardrobe-message">{metadata.message}</p>}
          <p>{metadata.allowRemix ? '允許二改' : '不允許二改'} · {metadata.allowRedistribute ? '允許二次傳播' : '不允許二次傳播'}</p>
          <p>导出版本：{metadata.exportVersion}</p><p>Repo：{metadata.platforms.join('、')}{metadata.contact && ` · ${metadata.contact}`}</p>
          <p>{metadata.bugFeedback === 'welcome' ? '歡迎回饋 Bug' : 'Bug 請自行修復處理'}</p>
        </details>}
      </div>
    </div>
    {loaded&&error&&<p role="alert">{error}</p>}
    <footer>{trial && entry.kind==='chat-decoration' && !entry.categories?.some(c=>['date','story','collaboration','journal','schedule'].includes(c)) ?
      <button type="button" className="is-secondary" disabled={!loaded||starting} onClick={async()=>{
        if(!loaded)return;
        setStarting(true);setError('');
        try{await trial.start(validateDecoration(loaded.pack),loaded.origin);}
        catch(e){setError(e instanceof Error?e.message:'试用失败');}
        finally{setStarting(false);}
      }}>{starting?'準備中…':'試用'}</button>:<span>應用後檢視實際效果</span>}<button type="button" disabled={!loaded||starting} onClick={() => { onClose(); onApply(entry); }}>立即應用</button></footer>
  </dialog>, document.body);
}

export default function BeautyWardrobe({ entries, getUsage, onApply,onEdit,onExport,onShare,onDelete,onUpdate, updateHints, searchOpen = false, title = '我的收藏' }: WardrobeActions & { entries: WardrobeEntry[]; onApply: (entry: WardrobeEntry) => void;onEdit?:(entry:WardrobeEntry)=>void;onExport?:(entry:WardrobeEntry)=>void; searchOpen?: boolean; title?: string }) {
  const [query, setQuery] = useState('');
  useEffect(() => { if (!searchOpen) { setQuery(''); setPage(0); } }, [searchOpen]);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<{ entry: WardrobeEntry; loaded?: Loaded }>();
  const filtered = entries.filter(entry => entry.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const pages = Math.max(1, Math.ceil(filtered.length / 12));
  const current = Math.min(page, pages - 1);
  const list = useRef<HTMLDivElement>(null);
  const turnPage = (value: number) => { setPage(value); list.current?.scrollIntoView({ block: 'start' }); };
  return <div ref={list} className="wardrobe-library">
    {searchOpen && <input autoFocus className="wardrobe-search" aria-label="查詢本機裝扮" placeholder="搜尋已收藏的裝扮" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }}/ >}
    <div className="wardrobe-list-caption"><h3>{title}</h3><span>本機 · {filtered.length} 款</span></div>
    <div className="wardrobe-grid">{filtered.slice(current * 12, current * 12 + 12).map(entry => <WardrobeTile updateHints={updateHints} getUsage={getUsage} key={entry.id} entry={entry} onEdit={onEdit} onShare={onShare} onDelete={onDelete} onUpdate={onUpdate} onOpen={(item, loaded) => setSelected({ entry: item, loaded })}/>)}</div>
    {!filtered.length && <div className="wardrobe-empty"><span>✧</span><h3>{query ? '沒有找到這款裝扮' : '把喜歡的裝扮留在這裡'}</h3><p>{query ? '換個名稱試試。' : '儲存預設、匯入檔案或用分享碼領取後，就能在這裡預覽和應用。'}</p></div>}
    {pages > 1 && <nav className="wardrobe-pagination" aria-label="本機裝扮分頁"><button disabled={current === 0} onClick={() => turnPage(current - 1)}>上一頁</button><span>{current + 1} / {pages}</span><button disabled={current + 1 === pages} onClick={() => turnPage(current + 1)}>下一頁</button></nav>}
    {selected && <WardrobeDetail updateHints={updateHints} entry={selected.entry} initial={selected.loaded} onClose={() => setSelected(undefined)} onApply={onApply} onEdit={onEdit} onExport={onExport} onShare={onShare} onDelete={onDelete} onUpdate={onUpdate}/>}
  </div>;
}
