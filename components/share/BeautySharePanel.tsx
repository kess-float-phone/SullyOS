import BeautyShareContents,{BEAUTY_CHECKBOX_CLASS} from './BeautyShareContents';
import Checkbox from '../os/Checkbox';
import {DEFAULT_SHARE_SELECTION,selectBeautyShareContents,type BeautyShareSelection} from '../../utils/beautyShareContents';
import {trackBeauty, trackBeautyInbox, trackBeautyWithdraw} from '../../utils/beautyAnalytics';
import BeautyRepoInbox from './BeautyRepoInbox';
import {readRememberedBeautyAuthor,rememberBeautyAuthor,forgetBeautyAuthor} from '../../utils/beautyAuthorBackup';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { APP_VERSION } from '../../utils/buildInfo';
import { BEAUTY_PLATFORMS, validateBeautyMetadata, validateBeautyPassword, type BeautyKind, type BeautyMetadata, type BeautyShare, type BeautySubmission } from '../../utils/beautyShareContract';
import { beautyRequest, downloadBeauty, normalizeBeautyPackage, readBeautyPackage, readBeautySession, saveBeautySession, type BeautySession } from '../../utils/beautyShareClient';
import { confirmExportSafety } from '../../utils/exportGuard';
import { shareOrDownloadFile } from '../../utils/shareExport';
import BeautyConfirmDialog from './BeautyConfirmDialog';
import {beautyFingerprint,readBeautyBinding,bindBeautySource} from '../../utils/beautySourceBinding';
import BeautyPresetPicker from './BeautyPresetPicker';
import BeautyPresetPreview from './BeautyPresetPreview';
import BeautyCatalogConsent from './BeautyCatalogConsent';
import BeautyTermsEditor from './BeautyTermsEditor';
import {validateCatalogCover} from '../../utils/beautyCatalogContract';
import './BeautySharePanel.css';
import type { BeautyCategory } from '../../utils/beautyCategories';
import { packageHas } from '../../utils/iosPackage';

export interface BeautySource { id: string; name: string; bindingId?:string; kind?: BeautyKind; categories?: BeautyCategory[]; revision?: unknown; read: () => Promise<unknown>; readCurrent?:()=>Promise<unknown>; beforeSubmit?:()=>Promise<void> }
interface Props {
  kind: BeautyKind;
  sources: BeautySource[];
  onReceive: (data: any, share: BeautyShare) => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  defaultOpen?: boolean;
  initialSource?: string;
  initialTab?: 'receive' | 'submit' | 'mine';
  receivedMessage?: string;
  embedded?: boolean;
  unified?: boolean;
  onOpenReceiver?: () => void;
  surface?:'receive'|'author';
}
const DEFAULTS = 'sully-beauty-author-defaults-v1';
function initialMetadata(): BeautyMetadata {
  let saved: Partial<BeautyMetadata> = {};
  try { saved = JSON.parse(localStorage.getItem(DEFAULTS) || '{}'); } catch { /* Fresh form */ }
  return { name: '', allowPublicListing:false, credit: typeof saved.credit === 'string' ? saved.credit : '', platforms: Array.isArray(saved.platforms) ? saved.platforms.filter(p => BEAUTY_PLATFORMS.includes(p as any)) : [], contact: saved.contact || '', allowRemix: saved.allowRemix === true, allowRedistribute: saved.allowRedistribute === true, exportVersion: APP_VERSION, bugFeedback: saved.bugFeedback === 'self-fix' ? 'self-fix' : 'welcome', message: saved.message || '' };
}
function Terms({ metadata: m }: { metadata: BeautyMetadata }) {
  return <div className="beauty-share-terms"><strong>{m.name}</strong><p>署名：{m.credit}</p><p>Repo 平臺：{m.platforms.join('、')}{m.contact && ` · ${m.contact}`}</p><p>{m.allowRemix ? '允許二改' : '不允許二改'} · {m.allowRedistribute ? '允許二次傳播' : '不允許二次傳播'}</p><p>匯出版本：{m.exportVersion}</p><p>{m.bugFeedback === 'welcome' ? '歡迎回饋 Bug' : 'Bug 請自行修復處理'}</p>{m.message && <p className="beauty-share-message">{m.message}</p>}</div>;
}

export default function BeautySharePanel(props: Props) {
  // iOS 包不带美化投稿（原因见 docs/ios-package.md）：作者页整块不渲染，其余入口只留用码领取。
  // 备份带来的作者身份也走不到登录、投稿和「我的提交」。
  if (!packageHas('beautySubmission')) return props.surface === 'author' ? null : <BeautySharePanelBody {...props} surface="receive" initialTab="receive"/>;
  return <BeautySharePanelBody {...props}/>;
}
function BeautySharePanelBody({ kind, sources, onReceive, onBusyChange, defaultOpen = false, initialTab = 'receive', receivedMessage, embedded = false, unified = false, onOpenReceiver, surface, initialSource }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [tab, setTab] = useState<'receive' | 'submit' | 'mine' | 'inbox'>(initialTab);
  const [session, setSession] = useState(readBeautySession);
  const [remembered,setRemembered]=useState(readRememberedBeautyAuthor);
  const [remember,setRemember]=useState(!!remembered);
  const [memoryPassword,setMemoryPassword]=useState('');
  const [loginMode, setLoginMode] = useState(!!remembered);
  const [authorCode, setAuthorCode] = useState(remembered?.authorCode||'');
  const [password, setPassword] = useState(remembered?.password||'');
  const [repeat, setRepeat] = useState('');
  const [mustSave, setMustSave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [metadata, setMetadata] = useState(() => ({ ...initialMetadata(), name: sources.find(s=>s.id===initialSource)?.name || sources[0]?.name || '' }));
  const [source, setSource] = useState(initialSource || sources[0]?.id || 'file');
  const [fileKind, setFileKind] = useState(kind);
  const submissionKind = unified ? sources.find(s => s.id === source)?.kind || fileKind : kind;
  const [file, setFile] = useState<File | null>(null);
  const [withdrawItem, setWithdrawItem] = useState<BeautySubmission | null>(null);
  const [editing, setEditing] = useState<BeautySubmission | null>(null);
  const [submissions, setSubmissions] = useState<BeautySubmission[]>([]);
  const [selectedTerms,setSelectedTerms]=useState<BeautySubmission[]>([]);
  const [termsItems,setTermsItems]=useState<BeautySubmission[]|null>(null);
  const [loaded, setLoaded] = useState(false);
  const [page, setPage] = useState({ offset: 0, total: 0, pageSize: 12, nextOffset: null as number | null });
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [updateCandidate,setUpdateCandidate]=useState<{item:BeautySubmission;source:BeautySource;pack:unknown;selection:BeautyShareSelection}|null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [share, setShare] = useState<BeautyShare | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [previewPack, setPreviewPack] = useState<unknown>(null);
  const [submissionPreview,setSubmissionPreview]=useState<unknown>(null);
  const [confirmedWork,setConfirmedWork]=useState<{pack:unknown;kind:BeautyKind;name:string;source:string;selection:BeautyShareSelection}|null>(null);
  const selectedWork=useMemo(()=>confirmedWork?selectBeautyShareContents(confirmedWork.pack,confirmedWork.selection):null,[confirmedWork]);
  const selectedCandidate=useMemo(()=>updateCandidate?selectBeautyShareContents(updateCandidate.pack,updateCandidate.selection):null,[updateCandidate]);
  useLocalBackHandler(()=>{
    if(busy||mustSave)return true;
    if(deleteId)setDeleteId(null);
    else if(updateCandidate)setUpdateCandidate(null);
    else if(termsItems)setTermsItems(null);
    else if(confirmedWork)setConfirmedWork(null);
    else if(editing)setEditing(null);
    else if(previewPack)setPreviewPack(null);
    else return false;
    return true;
  }, 30, open);
  const [catalogCover,setCatalogCover]=useState('');
  const [candidateCover,setCandidateCover]=useState('');
  useEffect(()=>setCatalogCover(''),[confirmedWork]);
  useEffect(()=>setCandidateCover(''),[updateCandidate]);
  const flowRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(tab==='submit'&&confirmedWork){flowRef.current?.scrollIntoView?.({block:'start'});flowRef.current?.focus({preventScroll:true});}},[confirmedWork,tab]);
  const confirmWork=()=>{
    if(!submissionPreview)return;
    const name=sources.find(s=>s.id===source)?.name||file?.name||'我的美化';
    setConfirmedWork({pack:structuredClone(submissionPreview),kind:submissionKind,name,source,selection:{...DEFAULT_SHARE_SELECTION}});
    setError('');setNotice('');
  };
  const field = <K extends keyof BeautyMetadata>(key: K, value: BeautyMetadata[K]) => setMetadata(m => ({ ...m, [key]: value }));
  const run = async (work: () => Promise<void>) => {
    setBusy(true); onBusyChange?.(true); setError(''); setNotice('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : '操作失敗，請重試'); }
    finally { setBusy(false); onBusyChange?.(false); }
  };
  const refresh = async (auth = session, offset = page.offset, status = filter, search = appliedQuery) => {
    if (!auth) return;
    const result = await beautyRequest<{ submissions: BeautySubmission[]; total: number; offset: number; pageSize: number; nextOffset: number | null }>(`/submissions?offset=${offset}&status=${status}&q=${encodeURIComponent(search)}`, { token: auth.token });
    setSubmissions(result.submissions); setPage(result); setLoaded(true); setDeleteId(null);
  };
  const authenticate = () => run(async () => {
    validateBeautyPassword(password);
    if (!loginMode && password !== repeat) throw Error('两次输入的密码不一致');
    const next = await beautyRequest<BeautySession>(loginMode ? '/auth/login' : '/auth/register', { method: 'POST', body: loginMode ? { authorCode, password } : { password } });
    if(remember)rememberBeautyAuthor(next.authorCode,password);else forgetBeautyAuthor();setRemembered(readRememberedBeautyAuthor());
    saveBeautySession(next); setSession(next); setPassword(''); setRepeat(''); setMustSave(!loginMode);
    await refresh(next, 0);
  });
  const submit = () => run(async () => {
    if (!session || mustSave) throw Error('请先保存作者码和密码');
    if (!confirmedWork) throw Error('请先确认要分享的作品');
    const m = validateBeautyMetadata({ ...metadata, exportVersion: APP_VERSION });
    const selected = sources.find(s => s.id === confirmedWork.source);
    if(confirmedWork.source!=='file')await selected?.beforeSubmit?.();
    const pack = normalizeBeautyPackage(selectedWork, confirmedWork.kind);
    if (!(await confirmExportSafety(pack))) return;
    const fingerprint=await beautyFingerprint(pack,confirmedWork.kind);
    const result=await beautyRequest<{id:string;revision:string}>(editing ? `/submissions/${editing.id}` : '/submissions', { method: 'POST', token: session.token, body: { metadata: m, package: pack, ...(m.allowPublicListing?{catalogCover:validateCatalogCover(catalogCover)}:{}), ...(editing ? { expectedRevision: editing.latestRevision } : {}) } });
    if(selected?.bindingId&&result?.id){try{await bindBeautySource(session.authorCode,result.id,{sourceId:selected.bindingId,kind:confirmedWork.kind,fingerprint,revision:result.revision,selection:confirmedWork.selection});}catch{setError('投稿已成功，但本機關聯未儲存。請在我的提交中手動選擇作品更新。');}}
    trackBeauty('submit',editing?'revision':'new');
    localStorage.setItem(DEFAULTS, JSON.stringify({ ...m, name: '' }));
    setMetadata(m=>({...m,allowPublicListing:false}));setEditing(null);setConfirmedWork(null); setTab('mine'); setFilter('all'); setQuery(''); setAppliedQuery(''); setNotice('作品已送達，感謝你的分享。人工審核通常需要 1–2 天，通過後就能把專屬美化碼帶給大家了。');await refresh(session, 0, 'all', '');
  });

  const checkOriginal=(item:BeautySubmission)=>run(async()=>{
    if(!session||item.pendingRevision)throw Error('请等待当前版本审核完成');
    const binding=await readBeautyBinding(session.authorCode,item.id);
    const original=binding&&sources.find(s=>s.bindingId===binding.sourceId&&s.kind===binding.kind);
    if(!binding||!original)throw Error('本机没有关联的原始装扮，请用「选择文件更新」重新选择并关联作品。');
    if(binding.revision!==item.latestRevision)throw Error('此作品已在其他地方更新，请用「选择文件更新」确认并重新关联。');
    await original.beforeSubmit?.();
    const pack=normalizeBeautyPackage(await (original.readCurrent||original.read)(),item.kind);
    const selection=binding.selection||{...DEFAULT_SHARE_SELECTION};
    const fingerprint=await beautyFingerprint(selectBeautyShareContents(pack,selection),item.kind);
    if(fingerprint===binding.fingerprint&&item.status!=='withdrawn'){setNotice('原始裝扮沒有變化，無需重複提交。');return;}
    setUpdateCandidate({item,source:original,pack:structuredClone(pack),selection});
  });
  useEffect(() => { if (open && session && surface !== 'receive') void run(() => refresh(session, 0)); }, [open]);
  return <section className="beauty-share-panel">
    {!embedded && <button type="button" className="beauty-share-heading" disabled={busy} aria-expanded={open} onClick={() => setOpen(v => !v)}>美化分享碼 <span>{open ? '收起' : surface === 'receive' ? '用碼領取' : '匯出 / 領取 / 我的提交'}</span></button>}
    {open && <>
      {surface !== 'receive' && <nav aria-label="美化分享">
        {surface !== 'author' && <button disabled={busy} aria-pressed={tab === 'receive'} onClick={() => onOpenReceiver ? onOpenReceiver() : setTab('receive')}>用碼領取</button>}
        <button disabled={busy} aria-pressed={tab === 'submit'} onClick={() => setTab('submit')}>投稿獲取分享碼</button>
        <button disabled={busy} aria-pressed={tab === 'mine'} onClick={() => { setTab('mine'); void run(() => refresh()); }}>我的提交</button>
        <button disabled={busy} aria-pressed={tab === 'inbox'} onClick={() => {
          if (tab === 'inbox') return;
          setError(''); setNotice(''); setTab('inbox');
          if (!session) setLoginMode(true);
          trackBeautyInbox('open');
        }}>作者收件箱</button>
      </nav>}
      {error && <p role="alert" className="beauty-share-error">{error}</p>}{notice && <p role="status">{notice}</p>}
      <fieldset disabled={busy}>
        {tab === 'submit' && <div className="beauty-submit-flow" ref={flowRef} tabIndex={-1}>
          <ol className="beauty-submit-steps" aria-label="投稿進度"><li aria-current={!confirmedWork?'step':undefined}><span>{confirmedWork?'✓':'01'}</span>確認作品</li><li aria-current={confirmedWork?'step':undefined}><span>02</span>署名與規範</li></ol>
          <div className="beauty-submit-intro"><small>{editing?'更新作品':'分享你的創作'}</small><h3>{confirmedWork?'為這份美化，留下你的名字':`先看看，是這份${submissionKind==='appearance'?'桌面主题':'美化作品'}嗎？`}</h3><p>{confirmedWork?'寫好署名與使用規範，讓收到它的人知道如何珍惜。':'確認預覽和作品名稱，再把它送到大家手中。'}</p></div>
          {!confirmedWork?<>
            {unified && source === 'file' && <label>投稿檔案類型<select value={fileKind} onChange={e => setFileKind(e.target.value as BeautyKind)}><option value="appearance">桌面主題</option><option value="chat-decoration">聊天 / App 美化</option></select></label>}
            <BeautyPresetPicker kind={submissionKind} sources={sources} source={source} file={file} onPreview={setSubmissionPreview} onFile={setFile} onSource={id=>{setSource(id);setSubmissionPreview(null);const s=sources.find(s=>s.id===id);if(s&&!editing)field('name',s.name);}}/>
            <div className="beauty-submit-next"><p>這一步只確認作品，還不會上傳。</p><button className="beauty-submit-primary" disabled={!submissionPreview} onClick={confirmWork}>就是這份，繼續 <span aria-hidden="true">→</span></button></div>
          </>:<div className="beauty-confirmed-work"><div><small>已確認 · {confirmedWork.kind==='appearance'?'桌面主題':'美化作品'}</small><strong>{confirmedWork.name}</strong></div><button onClick={()=>{setConfirmedWork(null);setSubmissionPreview(null);}}>重新選擇</button><BeautyShareContents pack={confirmedWork.pack} selection={confirmedWork.selection} onChange={selection=>setConfirmedWork({...confirmedWork,selection})}/><details><summary>再看一眼預覽</summary><BeautyPresetPreview data={selectedWork}/></details></div>}
        </div>}
        {tab === 'receive' ? <>
          {unified && <p>桌面主題、氣泡、頭像框、白框等美化碼都在這裡領取，自動識別，無需選擇分類。</p>}
          <label>美化碼<input value={code} maxLength={20} placeholder="S-…" autoCapitalize="characters" onChange={e => { setCode(e.target.value); setShare(null); setAccepted(false); setPreviewPack(null); }}/></label>
          <button onClick={() => run(async () => {
            const normalized = code.trim().toUpperCase();
            if (!/^S-[A-F0-9]{12}$/.test(normalized)) throw Error('请输入完整的美化码（S- 开头）');
            setShare(null); setAccepted(false); setPreviewPack(null);
            const result = await beautyRequest<BeautyShare>(`/shares/${normalized}`);
            if (!unified && result.kind !== kind) throw Error(kind === 'appearance' ? '这是聊天装扮，请到外观 App 的统一用码领取入口领取' : '这是桌面主题，请到外观 App 的统一用码领取入口领取');
            setShare(result);
          })}>檢視說明</button>
          {share && <><Terms metadata={share.metadata}/>{previewPack ? <BeautyPresetPreview data={previewPack}/> : <button onClick={() => run(async () => { setPreviewPack(await downloadBeauty(share, unified ? share.kind : kind)); })}>預覽效果</button>}<label className="beauty-share-check"><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={accepted} onChange={next => setAccepted(next)}/>我已閱讀作者的使用規範</label><button disabled={!accepted} onClick={() => run(async () => { const pack = await downloadBeauty(share, unified ? share.kind : kind); await onReceive(pack, share); trackBeauty('import','code'); setNotice(receivedMessage || (kind === 'appearance' ? '已存入外觀預設，可在預設列表中選擇應用。' : '已載入，請在裝扮確認區選擇需要套用的部分。')); })}>領取並載入預設</button></>}
        </> : (tab!=='submit'||confirmedWork) && <>
          {!session ? <div>
            <p>{tab === 'inbox' ? '用投稿時的作者碼和密碼登入，即可檢視讀者給你作品的 Repo。' : '首次提交建立作者身份，目前瀏覽器會記住登入。換裝置時，用作者碼和密碼恢復。'}</p>
            <div className="beauty-share-actions"><button aria-pressed={!loginMode} onClick={() => setLoginMode(false)}>首次使用</button><button aria-pressed={loginMode} onClick={() => setLoginMode(true)}>恢復作者身份</button></div>
            {loginMode && <label>作者碼<input value={authorCode} maxLength={20} autoComplete="username" onChange={e => setAuthorCode(e.target.value)}/></label>}
            <label>密碼（12–128 字元）<input type="password" value={password} minLength={12} maxLength={128} autoComplete={loginMode ? 'current-password' : 'new-password'} onChange={e => setPassword(e.target.value)}/></label>
            {!loginMode && <label>再次輸入密碼<input type="password" value={repeat} maxLength={128} autoComplete="new-password" onChange={e => setRepeat(e.target.value)}/></label>}
            <label className="beauty-share-check"><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={remember} onChange={next=>setRemember(next)}/>記住作者身份，隨個人完整備份搬家（含密碼，不進入美化分享檔案）</label>
            <button onClick={authenticate}>{loginMode ? '登入' : '建立作者身份'}</button>
          </div> : <>
            <p>作者碼：<strong className="beauty-share-code">{session.authorCode}</strong></p>
            <div className="beauty-share-actions"><button onClick={() => run(async () => { await shareOrDownloadFile({ content: `糯米机美化作者码：${session.authorCode}\n请另行妥善保存您设置的密码。恢复身份需要作者码和密码；本文件不是美化分享码。`, fileName: '糯米机-作者码.txt', mimeType: 'text/plain' }); })}>儲存作者碼</button><button onClick={() => run(async () => { await beautyRequest('/auth/logout', { method: 'POST', token: session.token }); saveBeautySession(null);forgetBeautyAuthor();setRemembered(null);setRemember(false);setPassword('');setAuthorCode(''); setSession(null); if (tab === 'inbox') setLoginMode(true); setSubmissions([]); setLoaded(false); setMustSave(false); })}>退出登入</button></div>
            <details className="beauty-author-backup"><summary>作者身份與搬家</summary>{remembered?.authorCode===session.authorCode?<><p>已記住作者身份。個人完整備份會攜帶作者碼和密碼，匯入後可直接登入，原投稿綁定也會保留。</p><button onClick={()=>{forgetBeautyAuthor();setRemembered(null);setRemember(false);}}>不再隨備份儲存身份</button></>:<><p>首次開啟請驗證一次密碼。僅寫入本機及個人完整備份，不會出現在美化分享檔案裡。</p><label>驗證作者密碼<input type="password" maxLength={128} autoComplete="current-password" value={memoryPassword} onChange={e=>setMemoryPassword(e.target.value)}/></label><button onClick={()=>run(async()=>{validateBeautyPassword(memoryPassword);const next=await beautyRequest<BeautySession>('/auth/login',{method:'POST',body:{authorCode:session.authorCode,password:memoryPassword}});rememberBeautyAuthor(next.authorCode,memoryPassword);saveBeautySession(next);setSession(next);setRemembered(readRememberedBeautyAuthor());setMemoryPassword('');setNotice('已開啟作者身份搬家');})}>驗證並記住身份</button></>}</details>
            {mustSave && <label className="beauty-share-check"><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={false} onChange={() => setMustSave(false)}/>我已妥善儲存作者碼和密碼（清快取或換裝置後需要使用）</label>}
            {tab === 'inbox' ? <BeautyRepoInbox key={session.token} token={session.token}/> : tab === 'submit' ? <>
              {editing && <><h3>更新：{editing.metadata.name}</h3><button onClick={() => { setEditing(null);setConfirmedWork(null);setSubmissionPreview(null); setMetadata(initialMetadata()); }}>取消更新，改為新投稿</button></>}
              <label>美化名<input value={metadata.name} maxLength={80} onChange={e => field('name', e.target.value)}/></label>
              <label>署名<input value={metadata.credit} maxLength={60} onChange={e => field('credit', e.target.value)}/></label>
              <p>發放平臺（可多選，方便使用者找到作者 Repo）</p>{BEAUTY_PLATFORMS.map(p => <label className="beauty-share-check" key={p}><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={metadata.platforms.includes(p)} onChange={next => field('platforms', next ? [...metadata.platforms, p] : metadata.platforms.filter(v => v !== p))}/>{p}</label>)}
              <label>如何找到你（選填）<input value={metadata.contact} maxLength={160} placeholder="如群暱稱或 DC 使用者名稱" onChange={e => field('contact', e.target.value)}/></label>
              <label className="beauty-share-check"><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={metadata.allowRemix} onChange={next => field('allowRemix', next)}/>允許二改</label><label className="beauty-share-check"><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={metadata.allowRedistribute} onChange={next => field('allowRedistribute', next)}/>允許二次傳播</label>
              <label className="beauty-share-check"><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={metadata.allowPublicListing===true} onChange={next=>field('allowPublicListing',next)}/>允許在裝扮庫公開展示（選填）</label>
              {metadata.allowPublicListing&&confirmedWork&&<BeautyCatalogConsent key={confirmedWork.source} pack={selectedWork} cover={catalogCover} onCover={setCatalogCover}/>}
              <p>糯米機版本：{APP_VERSION}（目前匯出版本）</p>
              <label>Bug 回饋<select value={metadata.bugFeedback} onChange={e => field('bugFeedback', e.target.value as BeautyMetadata['bugFeedback'])}><option value="welcome">歡迎回饋</option><option value="self-fix">Bug 請自行修復處理</option></select></label>
              <label>作者留言<textarea rows={4} value={metadata.message} maxLength={2000} onChange={e => field('message', e.target.value)}/></label>
              <div className="beauty-submit-next"><p>人工審核通常需要 1–2 天，審核前僅你和管理員可見。{editing?'透過後才會替換原分享碼的內容。':'透過後獲得專屬分享碼。'}檔案最多 20 MB。</p><button className="beauty-submit-primary" disabled={mustSave} onClick={submit}>送交審核 <span aria-hidden="true">→</span></button></div>
            </> : <>
              <div className="beauty-list-tools"><label>提交狀態<select value={filter} onChange={e => { setFilter(e.target.value); void run(() => refresh(session, 0, e.target.value)); }}><option value="all">全部</option><option value="pending">人工審核中</option><option value="approved">已透過</option><option value="rejected">已退回</option><option value="withdrawn">已撤回</option></select></label><label>查詢作品<input value={query} maxLength={80} placeholder="名稱或美化碼" onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); setAppliedQuery(query); void run(() => refresh(session, 0, filter, query)); } }}/></label></div>
              <div className="beauty-share-actions"><button onClick={() => { setAppliedQuery(query); void run(() => refresh(session, 0, filter, query)); }}>查詢</button><button onClick={() => run(() => refresh())}>重新整理狀態</button><span className="beauty-list-count">共 {page.total} 份作品</span></div>
              <div className="beauty-share-actions"><button disabled={!submissions.some(item=>item.shareCode&&!item.pendingRevision)} onClick={()=>setSelectedTerms(current=>[...current,...submissions.filter(item=>item.shareCode&&!item.pendingRevision&&!current.some(x=>x.id===item.id))])}>選擇本頁可修改的作品</button><button disabled={!selectedTerms.length} onClick={()=>setTermsItems(selectedTerms)}>批次修改協議（{selectedTerms.length}）</button>{selectedTerms.length>0&&<button onClick={()=>setSelectedTerms([])}>清空選擇</button>}</div>
              {loaded && !submissions.length && <p className="beauty-empty">{filter !== 'all' || appliedQuery ? '沒有符合條件的提交，試試其他狀態或名稱。' : '還沒有提交。點選「投稿獲取分享碼」分享你的第一份美化吧。'}</p>}
              {submissions.map(item => <article key={item.id}>{item.shareCode&&!item.pendingRevision&&<label className="beauty-share-check"><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={selectedTerms.some(x=>x.id===item.id)} onChange={next=>setSelectedTerms(current=>next?[...current.filter(x=>x.id!==item.id),item]:current.filter(x=>x.id!==item.id))}/>選擇修改協議</label>}<strong>{item.metadata.name}</strong><p className="beauty-item-meta">{item.kind === 'appearance' ? '桌面主題' : '美化預設'} <span className={`beauty-status is-${item.status}`}>{item.status === 'pending' ? '人工審核中' : item.status === 'approved' ? '審核通過' : item.status === 'withdrawn' ? '已撤回' : '已退回'}</span></p>{item.status === 'pending' && <p className="beauty-share-message">人工審核通常需要 1–2 天，請耐心等待。</p>}{item.reviewNote && <p className="beauty-share-message">審核說明：{item.reviewNote}</p>}{item.shareCode && <><p className="beauty-share-code">{item.shareCode}</p>{item.status !== 'approved' && <p>分享碼仍提供上次審核通過的版本。</p>}<button onClick={() => run(async () => { await shareOrDownloadFile({ content: `${item.shareCode}\n在糯米机「聊天装扮」或「外观装扮」的「导入装扮 → 用码领取」输入此码，自动识别美化类型。`, fileName: '美化分享码.txt', mimeType: 'text/plain' }); })}>分享碼儲存為檔案</button><button onClick={() => run(async () => { await navigator.clipboard.writeText(item.shareCode!); setNotice('美化碼已複製'); })}>複製美化碼</button></>}
                <div className="beauty-share-actions">{item.shareCode && <button onClick={() => run(async () => { const { openBeautyPoster } = await import('./BeautyPosterDialog'); await openBeautyPoster(item.shareCode!); })}>分享預覽圖</button>}<button disabled={!!item.pendingRevision || (!unified && item.kind !== kind)} onClick={() => { setEditing(item);setConfirmedWork(null);setSubmissionPreview(null); if (unified) { setFileKind(item.kind); setSource(sources.find(s => s.kind === item.kind)?.id || 'file'); setFile(null); } setMetadata({ ...item.metadata, allowPublicListing:!item.catalogHidden&&item.metadata.allowPublicListing===true, exportVersion: APP_VERSION }); setTab('submit'); }}>選擇檔案更新</button><button disabled={!!item.pendingRevision} onClick={()=>checkOriginal(item)}>一鍵更新</button>{item.shareCode&&<button disabled={!!item.pendingRevision} onClick={()=>setTermsItems([item])}>修改協議</button>}{!item.catalogHidden&&(item.catalogPublic||item.metadata.allowPublicListing)&&<button onClick={()=>run(async()=>{await beautyRequest(`/submissions/${item.id}/hide-catalog`,{method:'POST',token:session.token});await refresh();setNotice('已取消公開展示。靜態目錄與快取會稍後更新，已下載副本無法收回；原分享碼仍可使用。');})}>取消公開展示</button>}<button onClick={() => setDeleteId(item.id)}>刪除</button>{item.pendingRevision && <button onClick={() => setWithdrawItem(item)}>撤回本次提交</button>}</div>{!unified && item.kind !== kind && <p>請到{item.kind === 'appearance' ? '桌面主題' : '美化預設'}更新此作品。</p>}
              {deleteId === item.id && <div className="beauty-delete-confirm"><p>刪除「{item.metadata.name}」？分享碼立即失效，已下載的副本無法收回。</p><button onClick={() => run(async () => { await beautyRequest(`/submissions/${item.id}`, { method: 'DELETE', token: session.token }); if (editing?.id === item.id) setEditing(null); await refresh(); setNotice('已刪除該作品。'); })}>確定刪除</button><button onClick={() => setDeleteId(null)}>取消</button></div>}</article>)}
              {page.total > 0 && <div className="beauty-pagination" aria-label="我的提交分頁"><button disabled={!page.offset} onClick={() => run(() => refresh(session, Math.max(0, page.offset - page.pageSize)))}>上一頁</button><span>第 {Math.floor(page.offset / page.pageSize) + 1} / {Math.max(1, Math.ceil(page.total / page.pageSize))} 頁</span><button disabled={page.nextOffset === null} onClick={() => run(() => refresh(session, page.nextOffset!))}>下一頁</button></div>}
            </>}
          </>}
        </>}
      </fieldset>
      {busy && <p role="status">處理中，請稍候…</p>}
    </>}
    {withdrawItem&&session&&<BeautyConfirmDialog title="撤回本次提交" confirm="确认撤回" onClose={()=>setWithdrawItem(null)} onConfirm={async()=>{
      try {
        await beautyRequest(`/submissions/${withdrawItem.id}/withdraw`,{method:'POST',token:session.token,body:{expectedRevision:withdrawItem.pendingRevision}});
      } catch (error) {
        trackBeautyWithdraw('failure');
        try { await refresh(); } catch { /* Keep the withdrawal error visible. */ }
        throw error;
      }
      trackBeautyWithdraw('success');
      setNotice(withdrawItem.publishedRevision?'已撤回本次更新，原分享碼繼續提供已上線版本。':'已撤回本次提交，可以修改後重新送審。');
      try { await refresh(); } catch { setError('撤回已成功，狀態重新整理失敗，請手動重新整理。'); }
    }}><p>撤回「{withdrawItem.metadata.name}」的待審版本？</p><p>{withdrawItem.publishedRevision?'只撤回這次更新，已上線版本和原分享碼繼續保留。':'撤回後將退出審核佇列。'}</p><p>本機作品不會刪除，之後可以重新提交。若管理員已完成審核，則無法撤回這次提交。</p></BeautyConfirmDialog>}
    {termsItems&&session&&<BeautyTermsEditor items={termsItems} session={session} onClose={()=>setTermsItems(null)} onDone={async()=>{setSelectedTerms([]);await refresh();}}/>}
    {updateCandidate&&<BeautyConfirmDialog title={updateCandidate.item.status==='withdrawn'?'重新提交裝扮':'提交新版裝扮'} confirm="提交审核" onClose={()=>setUpdateCandidate(null)} onConfirm={async()=>{
      if(!session)throw Error('请重新登录作者身份');
      const candidate=updateCandidate;
      const pack=normalizeBeautyPackage(selectedCandidate,candidate.item.kind);
      const fingerprint=await beautyFingerprint(pack,candidate.item.kind);
      await candidate.source.beforeSubmit?.();
      if(!(await confirmExportSafety(pack)))throw Error('尚未确认文件分享');
      const result=await beautyRequest<{id:string;revision:string}>(`/submissions/${candidate.item.id}`,{method:'POST',token:session.token,body:{metadata:{...candidate.item.metadata,allowPublicListing:!candidate.item.catalogHidden&&candidate.item.metadata.allowPublicListing===true,exportVersion:APP_VERSION},...(!candidate.item.catalogHidden&&candidate.item.metadata.allowPublicListing?{catalogCover:validateCatalogCover(candidateCover)}:{}),package:pack,expectedRevision:candidate.item.latestRevision}});
      trackBeauty('submit','revision');
      // A submitted snapshot, not a later edit, becomes the comparison baseline.
      try{await bindBeautySource(session.authorCode,candidate.item.id,{sourceId:candidate.source.bindingId!,kind:candidate.item.kind,fingerprint,revision:result.revision,selection:candidate.selection});}catch{setError('新版已提交，但本機關聯未儲存，請勿重複提交。');}
      setNotice('新版已送交人工審核，通常需要 1–2 天。通過後原分享碼將提供新版，審核期間繼續提供已通過的版本。');
      setUpdateCandidate(null);
      try{await refresh();}catch{setError('提交成功，狀態重新整理失敗，請手動重新整理。');}
    }}><p>{updateCandidate.item.status==='withdrawn'?'這份作品已撤回，是否重新提交審核？':'偵測到您的原始裝扮已經更新，是否提交？'}</p><p>「{updateCandidate.source.name}」</p><BeautyShareContents pack={updateCandidate.pack} selection={updateCandidate.selection} onChange={selection=>setUpdateCandidate({...updateCandidate,selection})}/><p>沿用原投稿的署名和使用規範。需要修改說明時，請使用「選擇檔案更新」。</p>{!updateCandidate.item.catalogHidden&&updateCandidate.item.metadata.allowPublicListing&&<BeautyCatalogConsent pack={selectedCandidate} cover={candidateCover} onCover={setCandidateCover}/>}<details><summary>檢視本次更新預覽</summary><BeautyPresetPreview data={selectedCandidate}/></details></BeautyConfirmDialog>}
  </section>;
}
