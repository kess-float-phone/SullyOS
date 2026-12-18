import React, { useEffect, useState } from 'react';
import type { CharacterProfile, Emoji, UserProfile } from '../../types';
import { buildCharacterStats, countContextCharacters } from '../../utils/characterStats';
import { clampManualContextLimit, loadCharacterContextRange } from '../../utils/chatContextRange';
import { resolveMemoryPalaceWaterline } from '../../utils/memoryPalace/waterline';
import { DB } from '../../utils/db';
import { WORLDBOOK_POSITION_LABELS, WORLDBOOK_ROLE_LABELS } from '../../utils/worldbook';

const EMPTY_EMOJIS: Emoji[] = [];
const number = (n: number) => n.toLocaleString('zh-CN');
const statuses: Record<string, string> = { readable: '當前可讀', waiting: '等待關鍵詞', probability: '機率待定', disabled: '已停用', bookDisabled: '世界書已停用', empty: '空正文', zero: '機率為 0', otherScene: '未在私聊啟用' };

function TextRows({ rows }: { rows: { title: string; content: string; note?: string }[] }) {
    const [limit, setLimit] = useState(20);
    return <div className="divide-y divide-slate-100">
        {rows.slice(0, limit).map((row, i) => <details key={`${row.title}-${i}`} className="group py-3">
            <summary className="flex cursor-pointer list-none items-start justify-between gap-3 text-xs hover:text-primary">
                <span className="min-w-0 break-words leading-5">{row.title}{row.note && <span className="block text-[10px] text-slate-400">{row.note}</span>}</span>
                <span className="shrink-0 pt-1 font-mono text-slate-500">{number(countContextCharacters(row.content))} 字 <span className="inline-block transition-transform group-open:rotate-90 motion-reduce:transition-none">›</span></span>
            </summary>
            <p className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-xs leading-6 text-slate-600">{row.content || '無正文'}</p>
        </details>)}
        {rows.length > limit && <button className="w-full py-3 text-xs text-primary" onClick={() => setLimit(n => n + 50)}>繼續顯示（剩餘 {rows.length - limit} 條）</button>}
        {!rows.length && <p className="py-4 text-xs text-slate-400">目前沒有可讀條目</p>}
    </div>;
}

export default function CharacterStatsPanel({ character, user, emojis = EMPTY_EMOJIS, onOpenMemory }: { character: CharacterProfile; user: UserProfile; emojis?: Emoji[]; onOpenMemory: () => void }) {
    const [stats, setStats] = useState<ReturnType<typeof buildCharacterStats> | null>(null);
    const [revision, setRevision] = useState(0);
    const [error, setError] = useState(false);
    useEffect(() => {
        let cancelled = false;
        setStats(null); setError(false);
        Promise.all([
            loadCharacterContextRange(character),
            emojis.length ? Promise.resolve(emojis) : DB.getEmojis(),
            // 门牌不存在角色对象上，统计时现读（纯本地读，不调模型）。
            character.memoryPalaceEnabled
                ? import('../../utils/memoryPalace/roomPlates').then(m => m.buildRoomPlatesInjection(character.id, user.name))
                : Promise.resolve(''),
        ]).then(([range, availableEmojis, roomPlatesInjection]) => {
            if (!cancelled) setStats(buildCharacterStats({ ...character, roomPlatesInjection }, user, range, availableEmojis));
        }).catch(() => { if (!cancelled) setError(true); });
        return () => { cancelled = true; };
    }, [character, user, emojis, revision]);
    const refresh = () => setRevision(n => n + 1);
    const waterline = resolveMemoryPalaceWaterline(character.memoryPalaceWaterline);
    return <section className="mx-auto max-w-2xl text-slate-700" aria-label="角色統計">
        <header className="flex items-start justify-between gap-4 pb-6">
            <div><p className="text-[10px] font-semibold tracking-[0.2em] text-primary">CONTEXT INSIGHT</p><h2 className="mt-2 text-xl font-semibold tracking-tight text-slate-900">角色統計</h2><p className="mt-1 text-xs text-slate-400">看見記憶，也看見上下文的負擔。</p></div>
            <button onClick={refresh} className="rounded-full border border-slate-200 px-3 py-1.5 text-xs transition-colors hover:border-primary/50 hover:text-primary">重新整理</button>
        </header>
        {error ? <p role="alert" className="py-8 text-sm">讀取失敗，請點選重新整理重試。</p> : !stats ? <p role="status" className="py-8 text-sm text-slate-400">正在讀取目前範圍…</p> : <>
            <div className="border-y border-slate-200 py-5">
                <div className="flex items-center justify-between text-xs"><span>記憶宮殿</span><span className={character.memoryPalaceEnabled ? 'text-primary' : 'text-slate-400'}>● {character.memoryPalaceEnabled ? '已啟動' : '未啟動'}</span></div>
                <div className="mt-4 flex items-start justify-between gap-4 text-xs"><span>上下文水位線</span><span className="text-right font-medium">{stats.range.mode === 'adaptive' ? '跟隨記憶宮殿' : `使用者設定 · 最近 ${clampManualContextLimit(character.contextLimit)} 條`}</span></div>
                <p className="mt-3 text-[11px] leading-5 text-slate-400">{stats.range.mode === 'adaptive' ? '讀取記憶宮殿整理水位之後的對話原文。' : '手動範圍不隨宮殿整理水位收縮。'}{stats.range.effectiveStartMessageId ? ` 目前共讀取 ${stats.range.messages.length} 條原文。` : ' 目前範圍為空。'}{stats.range.userStartMessageId ? ' 已按你指定的起點擷取。' : ''}{stats.range.userBreakpointExpired ? ' 之前手動指定的起點已隨新訊息自動失效。' : ''}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">自動歸檔{character.autoArchiveEnabled ? '開啟' : '關閉'} · 平時保留 {waterline.hotZoneSize} 條原文 / 每滿 {waterline.bufferThreshold} 條整理一次（整理節奏，不是上下文條數上限）</p>
            </div>
            <div className="py-7"><p className="text-xs text-slate-500">已統計正文</p><p className="mt-2 font-mono text-4xl tracking-tight text-slate-900">{number(stats.total)}<span className="ml-2 font-sans text-xs tracking-normal text-slate-400">字元</span></p>
                <div className="mt-5 flex h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">{[stats.historyCharacters, stats.memoryCharacters, stats.worldbookCharacters, stats.otherCharacters].map((v, i) => <div key={i} className={['bg-primary', 'bg-slate-500', 'bg-primary/20', 'bg-slate-300'][i]} style={{ width: `${stats.total ? v / stats.total * 100 : 0}%` }} />)}</div>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-[10px] text-slate-500">{[['訊息', stats.historyCharacters], ['記憶', stats.memoryCharacters], ['世界書', stats.worldbookCharacters], ['其他', stats.otherCharacters]].map(([label, n]) => <span key={label}>{label} <b className="font-mono font-medium">{number(Number(n))}</b></span>)}</div>
                <p className="mt-4 text-[11px] leading-5 text-slate-400">本地可讀範圍快照，不等於實際請求或 token 數。包含正文與訊息格式文字；不包含圖片、App 專屬規則及本輪動態召回；人設等按設定正文統計，不含提示詞包裝。不同 App 還會按場景篩選訊息。</p>
            </div>
            <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-4">
                <p className="text-sm font-semibold text-amber-900">≈ {number(stats.estimatedTokens)} Token · 估計值，非真實用量</p>
                <p className="mt-2 text-[11px] leading-5 text-amber-800">僅估算上方已統計正文：ASCII 字元約 4 字 / Token，其他字元約 1 字 / Token。不是模型專屬分詞結果，也不是完整請求用量；實際以 API 返回的 usage 為準。</p>
                <details className="mt-3 text-xs text-amber-900"><summary className="cursor-pointer">為什麼換模型後 Token 不一樣？</summary><p className="mt-2 text-[11px] leading-5">同一段中文會被不同分詞器切成不同數量。國產模型、Gemini、Claude 沒有通用固定比例或保證的大小順序，模型版本和內容也會影響結果。例：DeepSeek 官方給出的粗略換算為 1 中文字元 ≈ 0.6 Token，即 1 萬中文字元約 6,000 Token；不能推廣到所有國產模型。Gemini / Claude 應使用各自的 Token 計數介面核對。本頁不會為統計額外呼叫 API。</p><div className="mt-2 flex flex-wrap gap-3 text-[11px] underline"><a href="https://api-docs.deepseek.com/zh-cn/quick_start/token_usage/" target="_blank" rel="noreferrer">DeepSeek 說明 ↗</a><a href="https://ai.google.dev/gemini-api/docs/tokens" target="_blank" rel="noreferrer">Gemini 計數 ↗</a><a href="https://platform.claude.com/docs/en/build-with-claude/token-counting" target="_blank" rel="noreferrer">Claude 計數 ↗</a></div></details>
            </div>
            <details open className="border-t border-slate-200 py-5"><summary className="cursor-pointer text-sm font-semibold">神經連結記憶 <span className="float-right font-mono text-xs font-normal text-slate-400">{stats.memoryRows.length} 條 / {number(stats.memoryCharacters)} 字</span></summary>
                <div className="my-4 border-l-2 border-primary/50 bg-primary/5 px-3 py-3 text-xs leading-6 text-primary">
                    {stats.memories.daily.length ? `小眼睛已開啟：${stats.memories.daily.map(g => `${g.month}（${g.entries.length} 條）`).join('、')}。這些日度記憶仍可被讀取。` : '所有日度記憶的小眼睛均已關閉。'}
                    <span className="block">月度總結 {stats.memories.monthly.length} 條，關閉小眼睛後仍然可讀。</span>
                    <button onClick={onOpenMemory} className="mt-1 underline underline-offset-4">前往記憶檢查 →</button>
                </div><TextRows rows={stats.memoryRows} />
            </details>
            <details open className="border-t border-slate-200 py-5"><summary className="cursor-pointer text-sm font-semibold">世界書 <span className="float-right font-mono text-xs font-normal text-slate-400">{stats.books.filter(b => b.status === 'readable').length} 條 / {number(stats.worldbookCharacters)} 字</span></summary>
                <p className="my-3 text-[11px] leading-5 text-slate-400">按目前訊息視窗檢查關鍵詞，不進行機率抽籤。待觸發和停用條目列出但不計入總量；下一次輸入可能改變結果。</p>
                <TextRows rows={stats.books.map(({ book, content, status, probability }) => ({ title: book.title || '未命名世界書', content, note: `${statuses[status]}${status === 'probability' ? ` ${probability}%` : ''} · ${WORLDBOOK_POSITION_LABELS[book.position ?? 1]}${book.position === 4 ? ` · 深度 ${book.depth ?? 4} · ${WORLDBOOK_ROLE_LABELS[book.role ?? 0]}` : ''} · 順序 ${book.order ?? 100}` }))} />
            </details>
            <details className="border-t border-slate-200 py-5"><summary className="cursor-pointer text-sm font-semibold">其他常駐來源 <span className="float-right font-mono text-xs font-normal text-slate-400">{number(stats.otherCharacters)} 字</span></summary><TextRows rows={stats.otherRows} /></details>
            <details open className="border-t border-slate-200 py-5"><summary className="cursor-pointer text-sm font-semibold">訊息來源 <span className="float-right font-mono text-xs font-normal text-slate-400">{stats.sources.reduce((n, s) => n + s.count, 0)} 條</span></summary>
                <p className="my-3 text-[11px] leading-5 text-slate-400">按訊息最初產生的 App 分類。它們位於角色共享記錄中，不代表只有對應 App 才能讀取；未寫入共享記錄的獨立對話不在此處。</p>
                {stats.sources.map(source => <div key={source.name} className="border-b border-slate-100 py-3"><div className="flex justify-between gap-3 text-xs"><span className="break-all">{source.name}</span><span className="shrink-0 font-mono text-slate-500">{number(source.characters)} 字</span></div><div className="mt-2 flex items-center gap-3"><div className="h-1 flex-1 rounded-full bg-slate-100"><div className="h-full rounded-full bg-primary/30" style={{ width: `${stats.historyCharacters ? source.characters / stats.historyCharacters * 100 : 0}%` }} /></div><span className="text-[10px] text-slate-400">{source.count} 條</span></div></div>)}
                {!stats.sources.length && <p className="py-4 text-xs text-slate-400">目前沒有可讀訊息</p>}
            </details>
        </>}
    </section>;
}
