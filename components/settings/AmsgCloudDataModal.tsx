import React, { useEffect, useRef, useState } from 'react';
import SettingsDetailPage from './SettingsDetailPage';
import Modal from '../os/Modal';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import ConfirmDialog from '../os/ConfirmDialog';
import Checkbox from '../os/Checkbox';
import { AmsgIcon } from './AmsgArtwork';
import type { CharacterProfile } from '../../types';
import { ActiveMsgClient } from '../../utils/activeMsgClient';
import { ActiveMsgStore } from '../../utils/activeMsgStore';
import {
  CloudDataError, CLOUD_RESOURCE_LABELS, cloudResourceIdentity, describeCloudOperation, mergeCloudResourcePage, readCloudPageSummary,
  type CloudDataSession, type CloudResource, type CloudResourceType, type CloudDataGap,
  type CloudDataSummary, type CloudCleanupPlan, type CloudCleanupOperation, type CloudOwner, type CloudOwnerState,
} from '../../utils/amsgCloudData';
import { collectCloudInventory, formatCloudSize, type CloudInventory } from '../../utils/amsgCloudInventory';
import { pendingCloudRetirements, retireCloudCharacter } from '../../utils/amsgCloudRetirement';
import { readDetachedWorkers } from '../../utils/amsgDetachedWorkers';
import { AMSG_GLOBAL_CONFIG_EVENT, isAmsg2GloballyEnabled } from '../../utils/amsgGlobalGate';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  characters: CharacterProfile[];
  addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const buttonClass = 'rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 disabled:opacity-40';
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const ownerKey = (owner: CloudOwner) => JSON.stringify([owner.type, owner.id]);
const RESOURCE_STATUS_LABELS: Record<string, string> = { pending: '待處理', running: '處理中', processing: '處理中', completed: '已完成', failed: '失敗', acked: '已接收', delivered: '已送達', registered: '已登記', unreadable: '內容無法讀取', 'orphan-chunks': '未清理完的緩存碎片' };
const resourceStatus = (status: string) => RESOURCE_STATUS_LABELS[status] ?? status;
const localDate = (time: number | null) => time == null ? '更新时间未知' : new Date(time).toLocaleString();

const Gaps: React.FC<{ gaps: CloudDataGap[] }> = ({ gaps }) => gaps.length ? (
  <div className="space-y-1 rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-800" role="status">
    <p className="font-semibold">部分資料尚未查清，不能據此判斷雲端已空</p>
    {gaps.map((gap, index) => <p key={`${gap.source}:${gap.code}:${index}`}>{gap.message}</p>)}
  </div>
) : null;

/** 以服务端资源为清单；本地角色只补充身份提示。清理状态留在服务端，不随关页丢失。 */
const AmsgCloudDataModal: React.FC<Props> = ({ isOpen, onClose, characters, addToast }) => {
  const [knownCharacters, setKnownCharacters] = useState(characters);
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void import('../../utils/userSpaceCloudSettings').then(module => module.allSpaceCharacters()).then(all => {
      if (!cancelled) setKnownCharacters(all);
    }).catch(() => { /* Cloud identities remain available if local storage cannot be read. */ });
    return () => { cancelled = true; };
  }, [isOpen, characters]);
  const [session, setSession] = useState<CloudDataSession | null>(null);
  const [resources, setResources] = useState<CloudResource[]>([]);
  const [summary, setSummary] = useState<CloudDataSummary | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [gaps, setGaps] = useState<CloudDataGap[]>([]);
  const [complete, setComplete] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<CloudResourceType | ''>('');
  const [selectedOwner, setSelectedOwner] = useState<CloudOwner | null>(null);
  const [knownOwners, setKnownOwners] = useState<CloudOwnerState[]>([]);
  const [ownerState, setOwnerState] = useState<CloudOwnerState | null>(null);
  const [operations, setOperations] = useState<CloudCleanupOperation[]>([]);
  const [plan, setPlan] = useState<CloudCleanupPlan | null>(null);
  const [restore, setRestore] = useState<CloudOwner | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unsupported, setUnsupported] = useState(false);
  const [legacy, setLegacy] = useState<CloudInventory | null>(null);
  const [operationError, setOperationError] = useState('');
  const [pendingRetirements, setPendingRetirements] = useState<Array<{ id: string; name: string }>>([]);
  const [lookupId, setLookupId] = useState('');
  const [detached, setDetached] = useState<string[]>([]);
  const [globallyPaused, setGloballyPaused] = useState(false);
  const [pausedWorkerUrl, setPausedWorkerUrl] = useState('');
  const epoch = useRef(0);
  const executing = useRef(false);
  const requestId = useRef('');

  const loadResources = async (current: CloudDataSession, options: { type?: CloudResourceType; owner?: CloudOwner; cursor?: string }, requestEpoch: number, includeSummary = false) => {
    const page = await current.listResources({ ...options, limit: 50 });
    if (epoch.current !== requestEpoch) return;
    setResources(previous => options.cursor ? mergeCloudResourcePage(previous, page.resources) : page.resources);
    setCursor(page.nextCursor);
    setComplete(page.complete);
    setGaps(previous => options.cursor ? [...previous, ...page.gaps] : page.gaps);
    if (includeSummary) {
      try {
        const pageSummary = await readCloudPageSummary(current, page);
        if (epoch.current === requestEpoch) setSummary(pageSummary);
      } catch (failure) {
        if (epoch.current === requestEpoch) setGaps(previous => [...previous, { source: 'summary', code: 'READ_FAILED', message: errorText(failure) }]);
      }
    }
  };

  const open = async () => {
    const requestEpoch = ++epoch.current;
    setBusy(true); setComplete(false); setGaps([]); setPendingRetirements([]); setError(''); setUnsupported(false); setLegacy(null); setSession(null);
    setResources([]); setSelected(new Set()); setFilter(''); setSelectedOwner(null); setOwnerState(null); setKnownOwners([]);
    setSummary(null); setOperations([]); setOperationError(''); setPlan(null); setRestore(null); setCursor(null);
    setGloballyPaused(false); setPausedWorkerUrl('');
    try {
      const globalConfig = await ActiveMsgStore.getGlobalConfig();
      if (epoch.current !== requestEpoch) return;
      if (globalConfig.workerUrl?.trim() && globalConfig.userId) {
        try {
          setPendingRetirements(pendingCloudRetirements({ workerUrl: globalConfig.workerUrl, userId: globalConfig.userId }));
        } catch {
          setError('本機的未確認請求記錄無法讀取，雲端清單仍可查看和管理。');
        }
      }
      if (!isAmsg2GloballyEnabled(globalConfig)) {
        setGloballyPaused(true);
        setPausedWorkerUrl(globalConfig.workerUrl?.trim() || '');
        return;
      }
      const current = await ActiveMsgClient.openCloudDataSession();
      if (epoch.current !== requestEpoch) return;
      setSession(current);
      try { setPendingRetirements(pendingCloudRetirements(current)); }
      catch { setError('本機的未確認請求記錄無法讀取，雲端清單仍可查看和管理。'); }
      const results = await Promise.allSettled([
        loadResources(current, {}, requestEpoch, true), current.listOperations(), current.listOwners(),
      ]);
      if (epoch.current !== requestEpoch) return;
      if (results[0].status === 'rejected') setError(errorText(results[0].reason));
      if (results[1].status === 'fulfilled') {
        setOperations(results[1].value.operations);
        if (!results[1].value.complete) setOperationError('最近清理記錄未能完整讀取，請重新整理記錄重試。');
      } else setOperationError(errorText(results[1].reason));
      if (results[2].status === 'fulfilled') {
        const directory = results[2].value; setKnownOwners(directory.owners);
        if (!directory.complete || directory.gaps.length) setGaps(previous => [...previous, { source: 'owners', code: 'INCOMPLETE', message: '角色目錄尚未完整讀取，已停用角色可能暫未列出。' }, ...directory.gaps]);
      } else { const message = errorText(results[2].reason); setGaps(previous => [...previous, { source: 'owners', code: 'READ_FAILED', message }]); }
    } catch (failure) {
      if (epoch.current !== requestEpoch) return;
      setUnsupported(failure instanceof CloudDataError && failure.code === 'CLOUD_DATA_UNSUPPORTED');
      setError(errorText(failure));
    } finally { if (epoch.current === requestEpoch) setBusy(false); }
  };

  useEffect(() => {
    if (isOpen) {
      setDetached(readDetachedWorkers().map(row => row.url));
      void open();
      const onGlobalCfg = () => { void open(); };
      window.addEventListener(AMSG_GLOBAL_CONFIG_EVENT, onGlobalCfg);
      return () => {
        epoch.current += 1;
        window.removeEventListener(AMSG_GLOBAL_CONFIG_EVENT, onGlobalCfg);
      };
    }
    return () => { epoch.current += 1; };
  }, [isOpen]);

  // 只轮询未结束操作的轻量记录；不会按时扫描整个数据库。
  const pendingIds = operations.filter(operation => operation.status === 'pending' || operation.status === 'running').map(operation => operation.id).join('|');
  useEffect(() => {
    if (!isOpen || !session || !pendingIds) return;
    let cancelled = false;
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const updates = await Promise.allSettled(pendingIds.split('|').map(id => session.getOperation(id)));
        if (cancelled) return;
        const successful = updates.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
        setOperations(previous => previous.map(operation => successful.find(update => update.id === operation.id) ?? operation));
        if (updates.some(result => result.status === 'rejected')) setOperationError('暫時讀不到部分清理進度，雲端操作不會因此取消。');
        else setOperationError('');
      } finally { polling = false; }
    }, 4000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isOpen, session, pendingIds]);

  const refresh = async (nextFilter = filter, nextOwner = selectedOwner, nextCursor?: string) => {
    if (!session || busy) return;
    const requestEpoch = ++epoch.current;
    setBusy(true); setError('');
    if (!nextCursor) { setResources([]); setCursor(null); setSelected(new Set()); }
    setFilter(nextFilter); setSelectedOwner(nextOwner); setOwnerState(null);
    try {
      await loadResources(session, { ...(nextFilter ? { type: nextFilter } : {}), ...(nextOwner ? { owner: nextOwner } : {}), ...(nextCursor ? { cursor: nextCursor } : {}) }, requestEpoch, !nextCursor);
      if (nextOwner) {
        const state = await session.getOwner(nextOwner);
        if (epoch.current === requestEpoch) setOwnerState(state);
      } else setOwnerState(null);
    } catch (failure) { if (epoch.current === requestEpoch) setError(errorText(failure)); }
    finally { if (epoch.current === requestEpoch) setBusy(false); }
  };

  const preview = async (owner?: CloudOwner) => {
    if (!session || executing.current) return;
    executing.current = true; setBusy(true); setError('');
    try {
      const next = await session.prepare(owner ? { mode: 'retire-owner', owner } : { mode: 'purge', resourceIds: [...selected] });
      requestId.current = crypto.randomUUID();
      setPlan(next);
    } catch (failure) { setError(errorText(failure)); }
    finally { executing.current = false; setBusy(false); }
  };

  const execute = async () => {
    if (!session || !plan || executing.current) return;
    executing.current = true; setBusy(true); setError('');
    try {
      const operation = await session.start(plan, requestId.current);
      setOperations(previous => [operation, ...previous.filter(row => row.id !== operation.id)]);
      setPlan(null); setSelected(new Set());
      addToast(operation.status === 'failed' ? '清理未完成，請查看下面的失敗原因。' : describeCloudOperation(operation).complete ? '雲端已確認清理完成。' : '清理已交給雲端，可在最近清理中查看進度。', operation.status === 'failed' ? 'error' : 'info');
    } catch (failure) { setError(errorText(failure)); }
    finally { executing.current = false; setBusy(false); }
  };

  const restoreOwner = async () => {
    if (!session || !restore || executing.current) return;
    executing.current = true; setBusy(true);
    try {
      await session.restoreOwner(restore);
      setRestore(null);
      addToast('已允許這個角色重新寫入雲端，舊資料和舊任務不會恢復。', 'success');
      await open();
    } catch (failure) { setRestore(null); setError(errorText(failure)); }
    finally { executing.current = false; setBusy(false); }
  };

  const retryRetirement = async (character: { id: string; name: string }) => {
    if (busy || executing.current) return;
    executing.current = true; setBusy(true);
    try {
      const result = await retireCloudCharacter(character, session ?? undefined);
      if (result.status === 'failed') { setError(result.detail); return; }
      if (result.status !== 'accepted') { setError('當前連線還不能確認完整清理，請更新 Worker 後重試。'); return; }
      addToast(result.completed ? '雲端清理完成。' : '雲端已受理，可在最近清理中查看進度。', 'info');
      await open();
    } finally { executing.current = false; setBusy(false); }
  };

  const readLegacy = async () => {
    setBusy(true);
    try { setLegacy(await collectCloudInventory(characters)); }
    catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  };

  const refreshOperations = async () => {
    if (!session) return;
    try {
      const result = await session.listOperations(); setOperations(result.operations);
      setOperationError(result.complete ? '' : '清理記錄尚未完整讀取。');
    } catch (failure) { setOperationError(errorText(failure)); }
  };

  const owners = [...new Map([
    ...knownOwners.filter(state => state.owner.type === 'character').map(state => state.owner),
    ...resources.flatMap(row => row.owner?.type === 'character' ? [row.owner] : []),
    ...operations.flatMap(row => row.owner?.type === 'character' ? [row.owner] : []),
    ...(selectedOwner ? [selectedOwner] : []),
  ].map(owner => [ownerKey(owner), owner])).values()];
  const close = () => { if (!executing.current) onClose(); };
  useLocalBackHandler(() => { if (!busy) { setPlan(null); setRestore(null); setError(''); } return true; }, 60, isOpen && Boolean(plan || restore));
  const allGaps = [...gaps, ...(summary?.gaps ?? []), ...(summary && !summary.complete && !summary.gaps.length ? [{ source: 'summary', code: 'INCOMPLETE', message: '雲端彙總尚未確認完整。' }] : [])];

  return <>
    <SettingsDetailPage isOpen={isOpen} hidden={Boolean(plan || restore)} title="雲端資料管理" onClose={close} footer={session ? (
      // 左上返回就是关闭，底部只留「预览清理」，一个面板只留一个出口
      <button type="button" disabled={busy || !selected.size} onClick={() => void preview()} className="flex-1 rounded-xl bg-rose-600 px-3 py-2.5 text-xs font-bold text-white disabled:opacity-40">預覽清理 ({selected.size})</button>
    ) : undefined}>
      <div className="space-y-4 text-xs leading-relaxed">
        <p className="text-slate-600">直接查看這台 Worker 為當前使用者存下的資料。本機找不到的角色也會顯示；其他設備可能仍在使用，請按實際需要選擇。</p>
        {session && <p className="break-all border-l-2 border-primary/30 pl-3 text-slate-500">當前連線：{session.workerUrl}</p>}
        {globallyPaused && (
          <div role="status" className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-800">
            <p className="font-semibold">主動訊息 2.0 總開關已暫停</p>
            <p>暫停期間不向 Worker 發起查詢或清理請求。要查看或清理雲端清單，請先在設定中恢復總開關。</p>
            {pausedWorkerUrl ? <p className="break-all text-[11px] text-amber-700/80">已儲存連線：{pausedWorkerUrl}</p> : null}
          </div>
        )}
        {globallyPaused && !!pendingRetirements.length && (
          <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-amber-800">
            <p className="font-semibold">本機待補送的刪除請求</p>
            <p>以下角色在暫停期間已在本地刪除，恢復總開關後會自動補送雲端停用清理。</p>
            {pendingRetirements.map(character => (
              <div key={character.id} className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-all">{character.name}（{character.id}）</span>
                <button type="button" disabled className={`${buttonClass} shrink-0`}>待恢復後補送</button>
              </div>
            ))}
          </div>
        )}
        {error && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">{error}<button type="button" className={`${buttonClass} mt-2 block bg-white`} disabled={busy} onClick={() => void open()}>重新連線</button></div>}
        {busy && <p role="status" className="text-slate-500">正在向雲端確認…</p>}
        {unsupported && <div className="space-y-2"><p className="text-amber-800">舊版清單不包含所有結果和未知歸屬資料，只能作為線索。完整管理需要更新 Worker。</p><button type="button" className={buttonClass} disabled={busy} onClick={() => void readLegacy()}>查看舊版有限清單</button></div>}
        {legacy && <div className="divide-y divide-slate-100">{[...legacy.live, ...legacy.orphans].map(row => <div key={row.charId} className="py-2"><p>{row.local?.name ?? '本機未關聯角色'}</p><p className="break-all text-slate-400">{row.charId}</p><p>{row.taskCount} 個任務，{row.credPurposes.length} 項憑據</p></div>)}{legacy.gaps.map(gap => <p key={gap.kind} className="py-2 text-amber-700">{gap.message}</p>)}{legacy.globals.map(row => <p key={row.namespace} className="break-all py-2">{row.namespace}：{formatCloudSize(row.usage.byteSize)}</p>)}</div>}
        {session && <>
          {summary && <div className="flex flex-wrap gap-x-4 gap-y-1 border-y border-slate-100 py-3 text-slate-600">{summary.counts.map(row => <span key={row.type}>{CLOUD_RESOURCE_LABELS[row.type]} <b>{row.count}</b></span>)}</div>}
          <Gaps gaps={allGaps} />
          {!!pendingRetirements.length && <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-amber-800"><p className="font-semibold">本機尚未確認受理的刪除請求</p><p>這是請求記錄，實際清理進度以雲端為準。</p>{pendingRetirements.map(character => <div key={character.id} className="flex items-center justify-between gap-2"><span className="min-w-0 break-all">{character.name}（{character.id}）</span><button type="button" disabled={busy} className={`${buttonClass} shrink-0`} onClick={() => void retryRetirement(character)}>重試刪除</button></div>)}</div>}
          <div className="grid grid-cols-2 gap-2">
            <select aria-label="資料類別" value={filter} disabled={busy} onChange={event => void refresh(event.target.value as CloudResourceType | '')} className="min-w-0 rounded-xl border border-slate-200 bg-white p-2 text-slate-700"><option value="">所有類別</option>{Object.entries(CLOUD_RESOURCE_LABELS).map(([type, label]) => <option key={type} value={type}>{label}</option>)}</select>
            <select aria-label="角色歸屬" value={selectedOwner ? ownerKey(selectedOwner) : ''} disabled={busy} onChange={event => void refresh(filter, owners.find(owner => ownerKey(owner) === event.target.value) ?? null)} className="min-w-0 rounded-xl border border-slate-200 bg-white p-2 text-slate-700"><option value="">所有歸屬</option>{owners.map(owner => <option key={ownerKey(owner)} value={ownerKey(owner)}>{owner.label ?? owner.id}</option>)}</select>
          </div>
          <details className="amsg-details text-slate-500"><summary>按角色 ID 查找（包括已停用角色）<AmsgIcon name="chevron" className="amsg-details-chevron" /></summary><div className="mt-2 flex gap-2"><input aria-label="角色 ID" value={lookupId} onChange={event => setLookupId(event.target.value)} placeholder="完整角色 ID" className="min-w-0 flex-1 rounded-xl border border-slate-200 p-2" /><button type="button" disabled={busy || !lookupId.trim()} className={buttonClass} onClick={() => void refresh('', { type: 'character', id: lookupId.trim() })}>查詢</button></div></details>
          {selectedOwner && <div className="space-y-2 border-l-2 border-rose-200 pl-3"><p className="break-all text-slate-600">{selectedOwner.label ?? '未命名角色'}：{selectedOwner.id}</p>{ownerState?.retired ? <p className="text-rose-700">雲端已停用此角色，舊請求不能重新寫入。</p> : null}<div className="flex flex-wrap gap-2"><button type="button" disabled={busy} className={`${buttonClass} text-rose-700`} onClick={() => void preview(selectedOwner)}>徹底移除雲端資料</button>{ownerState?.complete && <button type="button" disabled={busy} className={buttonClass} onClick={() => setRestore(selectedOwner)}>{ownerState.retired ? '允許重新使用' : '在本機重新連線'}</button>}</div></div>}
          <div className="flex items-center justify-between gap-2 text-slate-500"><span>已載入 {resources.length} 項{cursor ? '，後面還有' : complete ? '' : '，清單未確認完整'}</span><button type="button" className={buttonClass} disabled={busy} onClick={() => void refresh()}>重新清點</button></div>
          {resources.length > 0 && <div className="flex gap-3"><button type="button" className="text-primary" disabled={busy} onClick={() => setSelected(new Set(resources.map(row => row.id)))}>選中已載入項</button><button type="button" className="text-slate-500" disabled={busy} onClick={() => setSelected(new Set())}>取消選擇</button></div>}
          <div className="divide-y divide-slate-100">
            {resources.map(row => {
              const identity = cloudResourceIdentity(row, knownCharacters);
              return <Checkbox key={row.id} checked={selected.has(row.id)} disabled={busy} onChange={() => setSelected(previous => { const next = new Set(previous); if (next.has(row.id)) next.delete(row.id); else next.add(row.id); return next; })} className="w-full gap-3 py-3" label={
                <span className="block min-w-0"><span className="block break-words font-semibold text-slate-800">{identity.name}</span><span className="block break-all text-[10px] text-slate-500">{identity.detail}{row.owner?.type === 'character' ? identity.local ? '（本機有關聯）' : '（本機未關聯）' : ''}</span><span className="mt-1 block break-all text-slate-600">{CLOUD_RESOURCE_LABELS[row.type]}：{row.label}</span><span className="block text-[10px] text-slate-400">{row.byteSize == null ? '大小未知' : formatCloudSize(row.byteSize)} · {localDate(row.updatedAt)}{row.status ? ` · ${resourceStatus(row.status)}` : ''}</span></span>
              } />;
            })}
          </div>
          {!busy && resources.length === 0 && <p className="py-4 text-center text-slate-400">{complete && !allGaps.length ? '此範圍無雲端資料。' : '尚無記錄，清單待確認。'}</p>}
          {cursor && <button type="button" className={`${buttonClass} w-full`} disabled={busy} onClick={() => void refresh(filter, selectedOwner, cursor)}>繼續載入</button>}
          <section className="space-y-2 border-t border-slate-200 pt-4"><div className="flex items-center justify-between"><h4 className="font-bold text-slate-700">最近清理</h4><button type="button" className={buttonClass} onClick={() => void refreshOperations()}>重新整理記錄</button></div><p className="text-slate-500">後續批次由 Worker 的定時觸發繼續處理；若暫停了後台任務，請先恢復。完成後可重新清點核對。</p>{operationError && <p role="alert" className="text-amber-700">{operationError}</p>}
            {operations.map(operation => {
              const result = describeCloudOperation(operation);
              return <div key={operation.id} className="space-y-1 border-b border-slate-100 py-3"><p className={result.complete ? 'font-semibold text-emerald-700' : 'font-semibold text-slate-700'}>{result.label}{operation.owner ? ` · ${operation.owner.label ?? operation.owner.id}` : ''}</p><p className="text-slate-500">已刪 {result.deleted}，剩餘 {result.remaining}，失敗 {result.failed}</p>{operation.counts.map(row => <p key={row.type} className="text-[10px] text-slate-500">{CLOUD_RESOURCE_LABELS[row.type]}：已刪 {row.deleted} / 剩餘 {row.remaining} / 失敗 {row.failed}</p>)}{operation.errors.map((item, index) => <p key={index} className="break-words text-rose-700">{item.message}</p>)}<p className="break-all text-[10px] text-slate-400">{operation.id}</p>{operation.owner?.type === 'character' && <button type="button" className="text-primary" disabled={busy} onClick={() => void refresh('', operation.owner)}>查看此角色</button>}</div>;
            })}
            {!operations.length && !operationError && <p className="text-slate-400">還沒有清理記錄。</p>}
          </section>
        </>}
        {!!detached.length && <details className="amsg-details border-t border-slate-100 pt-3 text-slate-500"><summary>以前斷開的 Worker<AmsgIcon name="chevron" className="amsg-details-chevron" /></summary><p className="py-2">當前清單不包含這些連線。需要管理時，在配置裡重新連線對應地址。</p>{detached.map(url => <p key={url} className="break-all">{url}</p>)}</details>}
      </div>
    </SettingsDetailPage>
    <Modal isOpen={isOpen && !!plan} title={plan?.mode === 'retire-owner' ? '確認徹底移除' : '確認清理範圍'} onClose={() => { if (!busy) { setPlan(null); setError(''); } }} footer={<div className="flex w-full gap-2"><button type="button" disabled={busy} onClick={() => { setPlan(null); setError(''); }} className={`${buttonClass} flex-1`}>返回</button><button type="button" disabled={busy || !plan?.complete || !!plan.gaps.length} onClick={() => void execute()} className="flex-1 rounded-xl bg-rose-600 px-3 py-2.5 text-xs font-bold text-white disabled:opacity-40">{busy ? '正在提交…' : plan?.mode === 'retire-owner' ? '徹底移除' : '清理'}</button></div>}>
      {plan && <div className="space-y-3 text-xs leading-relaxed text-slate-600"><p>以下範圍由雲端確認，共 {plan.count} 項。</p>{plan.counts.map(row => <p key={row.type}>{CLOUD_RESOURCE_LABELS[row.type]}：{row.count} 項</p>)}{!!plan.resources.length && <details className="amsg-details"><summary className="font-semibold">查看具體資料<AmsgIcon name="chevron" className="amsg-details-chevron" /></summary><div className="mt-2 max-h-48 space-y-2 overflow-y-auto">{plan.resources.map(resource => <p key={resource.id} className="break-all">{cloudResourceIdentity(resource, characters).name} · {CLOUD_RESOURCE_LABELS[resource.type]}：{resource.label}</p>)}</div></details>}<p className="break-all">當前連線：{session?.workerUrl}</p>{plan.owner && <p className="break-all">歸屬：{plan.owner.label ?? plan.owner.id}（{plan.owner.id}）</p>}<p className="font-semibold text-rose-700">{plan.mode === 'retire-owner' ? '先停用此角色，再清除執行時它名下的全部雲端資料。之後必須明確允許重新使用，才可繼續上傳；已發出的通知無法撤回。歸屬未知的記錄需要單獨檢查。' : '只刪除預覽中選定的資料，不會刪除本地記錄。後續聊天可能重新上傳；清除上下文或憑據可能使相關任務失敗。'}</p>{plan.impacts.map((impact, index) => <p key={index}>{impact}</p>)}<Gaps gaps={plan.gaps} /><p>已清除的資料無法撤銷。</p>{error && <p role="alert" className="text-rose-700">{error}</p>}</div>}
    </Modal>
    <ConfirmDialog isOpen={isOpen && !!restore} title="允許重新寫入雲端" message={`允許「${restore?.label ?? '此角色'}」（${restore?.id ?? ''}）在這台設備上重新使用雲端。舊資料和舊任務不會恢復，也不會重新接受刪除前的舊請求。`} confirmText={busy ? '處理中…' : '允許'} onConfirm={() => void restoreOwner()} onCancel={() => { if (!busy) setRestore(null); }} />
  </>;
};

export default AmsgCloudDataModal;
