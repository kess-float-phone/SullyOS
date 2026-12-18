import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DB } from '../../utils/db';
import { isRemoteEmoji, stickerLink } from '../../utils/emojiOriginals';
import { migrateDataUrlToRef } from '../../utils/blobRef';
import type { Emoji, EmojiCategory } from '../../types';
import { trackEvent } from '../../utils/analytics';
import {
    importSticker,
    newPersonalGroup,
    openStickerFiles,
    planStickerName,
    prepareStickerImport,
    stickerBytes,
    stickerNameIndex,
    type ImportSticker,
    type StickerFiles,
} from '../../utils/emojiLibrary';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import Switch from '../os/Switch';

type Draft = ImportSticker & { hash: string; size: number; compact?: { blob: Blob; hash: string }; error?: string; done?: boolean; savedName?: string; savedHash?: string };
const createFolder = '__new_sticker_folder__';
type Props = {
    emojis: Emoji[];
    groups: EmojiCategory[];
    target?: string;
    onChange: () => Promise<void>;
    onClose: () => void;
    onLinksSaved: (group: string, message: string) => void;
    onNameImported: (items: Emoji[]) => void;
};

function FilePreview({ item }: { item: Draft }) {
    const [src, setSrc] = useState('');
    useEffect(() => {
        let active = true,
            url = '';
        if (!item.read) return;
        item.read()
            .then((blob) => {
                if (active) {
                    url = URL.createObjectURL(blob);
                    setSrc(url);
                }
            })
            .catch(() => {});
        return () => {
            active = false;
            if (url) URL.revokeObjectURL(url);
        };
    }, [item.read]);
    if (item.url) return <span className="st-link-preview">連結</span>;
    return src ? <img src={src} alt="" /> : <span />;
}

export default function StickerImportPanel({
    emojis,
    groups,
    target,
    onChange,
    onClose,
    onLinksSaved,
    onNameImported,
}: Props) {
    const pictures = useRef<HTMLInputElement>(null),
        zip = useRef<HTMLInputElement>(null);
    const source = useRef<StickerFiles>(),
        stopped = useRef(false),
        alive = useRef(true),
        working = useRef(false);
    const [rows, setRows] = useState<Draft[]>([]),
        [index, setIndex] = useState(new Map<string, string>());
    const [destination, setDestination] = useState(target || ''),
        [page, setPage] = useState(0);
    const [creating, setCreating] = useState(false), [folderName, setFolderName] = useState('');
    const [compress, setCompress] = useState(true);
    const [pasting, setPasting] = useState(false), [links, setLinks] = useState('');
    const [busy, setBusy] = useState(false),
        [summary, setSummary] = useState(''),
        [progress, setProgress] = useState('');
    const kind = useRef<'本地选图' | 'ZIP'>('本地选图');
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
            stopped.current = true;
            void source.current?.close();
        };
    }, []);
    const back = () => {
        if (working.current) stopped.current = true;
        else if (pasting) { setPasting(false); setSummary(''); }
        else onClose();
        return true;
    };
    useLocalBackHandler(back, 45);
    const preview = useMemo(() => {
        const taken = new Map(index);
        return rows.map((item) => {
            const hash = compress && item.compact ? item.compact.hash : item.hash;
            const next = planStickerName(item.name, hash, taken);
            taken.set(next.name, hash);
            return next;
        });
    }, [rows, index, compress]);
    const imported = useMemo(() => {
        const saved = new Map(rows.filter((row) => row.savedName).map((row) => [row.savedName, row.savedHash]));
        return emojis.filter((row) => saved.has(row.name) && saved.get(row.name) === (stickerLink(row) || row.contentHash));
    }, [rows, emojis]);
    async function select(files: File[], mode: '本地选图' | 'ZIP') {
        if (!files.length || working.current) return;
        working.current = true;
        stopped.current = false;
        setBusy(true);
        setRows([]);
        setPage(0);
        setSummary('');
        kind.current = mode;
        let opened: StickerFiles | undefined;
        try {
            await source.current?.close();
            setProgress('正在讀取文件…');
            opened = await openStickerFiles(files);
            if (!alive.current) {
                await opened.close();
                return;
            }
            source.current = opened;
            if (!opened.items.length) throw new Error('沒有找到可匯入的圖片');
            const drafts: Draft[] = [];
            for (const [i, item] of opened.items.entries()) {
                if (stopped.current) break;
                setProgress('正在核對圖片 ' + (i + 1) + ' / ' + opened.items.length);
                try {
                    drafts.push({ ...item, ...await prepareStickerImport(item) });
                } catch {
                    drafts.push({ ...item, hash: '', size: 0, error: '讀取失敗' });
                }
            }
            if (!alive.current) return;
            setIndex(
                await stickerNameIndex(
                    emojis,
                    drafts.map((r) => r.name)
                )
            );
            setRows(drafts);
            setSummary(
                (stopped.current ? '已停止讀取。' : '') +
                    (opened.ignored ? '已略過 ' + opened.ignored + ' 個非圖片或加密文件。' : '')
            );
        } catch (e) {
            if (alive.current) setSummary(e instanceof Error ? e.message : '無法讀取文件');
            trackEvent('批量导入表情', { 方式: mode, 结果: '失败' });
        } finally {
            working.current = false;
            if (alive.current) {
                setBusy(false);
                setProgress('');
            }
        }
    }
    async function addFolder() {
        const name = folderName.trim();
        if (!name || working.current) return;
        if (groups.some((g) => g.name === name)) { setSummary('已有同名資料夾，請在「匯入到」中選擇。'); return; }
        working.current = true;
        setBusy(true);
        try {
            const folder = newPersonalGroup(name);
            await DB.saveEmojiCategory(folder);
            await onChange();
            if (alive.current) {
                setDestination(folder.id);
                setCreating(false);
                setFolderName('');
                setSummary('');
            }
        } catch {
            if (alive.current) setSummary('資料夾建立失敗，請重試。');
        } finally {
            working.current = false;
            if (alive.current) setBusy(false);
        }
    }
    async function saveLinks() {
        if (working.current || !links.trim() || creating) return;
        const lines = links.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const remaining: string[] = [];
        let saved = 0, invalid = 0, failed = 0;
        working.current = true;
        stopped.current = false;
        setBusy(true);
        setSummary('');
        try {
            for (const [i, line] of lines.entries()) {
                if (stopped.current) { remaining.push(...lines.slice(i)); break; }
                const separator = line.indexOf('--');
                const name = line.slice(0, separator).trim(), url = line.slice(separator + 2).trim();
                if (separator < 1 || !name || !(isRemoteEmoji(url) || url.startsWith('data:image/'))) {
                    invalid++; remaining.push(line); continue;
                }
                try {
                    const stored = url.startsWith('data:') ? await migrateDataUrlToRef(url) : url;
                    await DB.saveEmoji(name, stored, destination && destination !== 'default' ? destination : undefined);
                    saved++;
                } catch {
                    failed++; remaining.push(line);
                }
            }
            const result = !remaining.length ? '完成' : saved ? '部分完成' : stopped.current ? '取消' : '失败';
            trackEvent('批量导入表情', { 方式: '粘贴链接', 结果: result });
            const message = '已匯入 ' + saved + ' 條表情連結。' +
                (invalid ? invalid + ' 行格式有誤，請按「名稱--圖片連結」填寫。' : '') +
                (failed ? failed + ' 行儲存失敗，可重試。' : '') + (stopped.current ? '已停止。' : '');
            if (alive.current) { setLinks(remaining.join('\n')); setSummary(message); }
            if (saved) await onChange();
            if (alive.current && !remaining.length && !rows.length) onLinksSaved(destination || 'default', message);
        } catch {
            if (alive.current) setSummary('表情列表重新整理失敗，重新開啟表情庫可查看已儲存的連結。');
        } finally {
            working.current = false;
            if (alive.current) setBusy(false);
        }
    }
    async function save() {
        if (working.current) return;
        working.current = true;
        stopped.current = false;
        setBusy(true);
        setSummary('');
        const next = rows.slice();
        let saved = 0,
            skipped = 0,
            failed = 0;
        const personal = new Map(groups.filter((g) => g.personalOnly).map((g) => [g.name, g]));
        try {
            const live = await stickerNameIndex(
                emojis,
                rows.map((r) => r.name)
            );
            const known = new Map(emojis.map((e) => [e.name, { url: e.url, hash: live.get(e.name) || '' }]));
            for (const [i, row] of rows.entries()) {
                if (stopped.current) break;
                if (row.done) continue;
                setProgress('正在匯入 ' + (i + 1) + ' / ' + rows.length);
                try {
                    let group = groups.find((g) => g.id === destination);
                    if (destination && !group) throw new Error('目標分組已刪除');
                    if (!group) {
                        group = personal.get(row.group) || newPersonalGroup(row.group);
                        personal.set(row.group, group);
                    }
                    const compact = compress && row.compact ? row.compact : undefined;
                    const item = compact ? { name: row.name, group: row.group, read: async () => compact.blob } : row;
                    const result = await importSticker(
                        item,
                        group,
                        !groups.some((existing) => existing.id === group.id),
                        known
                    );
                    if (result.duplicate) skipped++;
                    else saved++;
                    next[i] = {
                        ...row,
                        done: true,
                        error: undefined,
                        savedName: result.duplicate ? undefined : result.name,
                        savedHash: compact?.hash || row.hash,
                    };
                } catch (error) {
                    failed++;
                    next[i] = { ...row, error: error instanceof Error ? error.message : '寫入失敗' };
                    if ((error as Error)?.name === 'QuotaExceededError') {
                        stopped.current = true;
                        break;
                    }
                }
            }
            const result = stopped.current
                ? saved || skipped
                    ? '部分完成'
                    : '取消'
                : failed
                  ? saved || skipped
                      ? '部分完成'
                      : '失败'
                  : '完成';
            trackEvent('批量导入表情', { 方式: kind.current, 结果: result });
            if (alive.current) {
                setRows(next);
                setSummary(
                    '已匯入 ' +
                        saved +
                        ' 張，跳過重複 ' +
                        skipped +
                        ' 張，失敗 ' +
                        failed +
                        ' 張。' +
                        (stopped.current ? '已停止。' : '')
                );
            }
        } catch (e) {
            trackEvent('批量导入表情', { 方式: kind.current, 结果: '失败' });
            if (alive.current) setSummary(e instanceof Error ? e.message : '匯入失敗');
        } finally {
            try {
                await onChange();
            } finally {
                working.current = false;
                if (alive.current) {
                    setBusy(false);
                    setProgress('');
                }
            }
        }
    }
    return (
        <section className="st-work">
            <header className="st-heading">
                <button onClick={back}>{busy ? '停止' : '返回'}</button>
                <h2>{pasting ? '貼上表情連結' : '匯入表情'}</h2>
            </header>
            <input
                hidden
                type="file"
                accept="image/*"
                multiple
                ref={pictures}
                onChange={(e) => {
                    const files = Array.from(e.currentTarget.files || []);
                    e.currentTarget.value = '';
                    void select(files, '本地选图');
                }}
            />
            <input
                hidden
                type="file"
                accept=".zip,application/zip"
                multiple
                ref={zip}
                onChange={(e) => {
                    const files = Array.from(e.currentTarget.files || []);
                    e.currentTarget.value = '';
                    void select(files, 'ZIP');
                }}
            />
            {!pasting && <div className="st-actions">
                <button className="st-primary" disabled={busy} onClick={() => pictures.current?.click()}>
                    本地選圖
                </button>
                <button disabled={busy} onClick={() => zip.current?.click()}>
                    開啟 ZIP
                </button>
                <button disabled={busy || creating} onClick={() => { setPasting(true); setSummary(''); }}>
                    貼上連結
                </button>
            </div>}
            <label className="st-field">
                匯入到
                <select value={creating ? createFolder : destination} disabled={busy} onChange={(e) => {
                    const value = e.target.value;
                    setCreating(value === createFolder);
                    if (value !== createFolder) setDestination(value);
                    setSummary('');
                }}>
                    <option value="">{pasting ? '預設分組' : '按資料夾分組 · 僅自己使用'}</option>
                    <option value={createFolder}>＋ 新增資料夾…</option>
                    {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                            {g.name}
                        </option>
                    ))}
                </select>
            </label>
            {creating && <div className="st-new-folder">
                <label className="st-field">新資料夾名稱
                    <input autoFocus value={folderName} disabled={busy} onChange={e => setFolderName(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); void addFolder(); } }} />
                </label>
                <button type="button" disabled={busy || !folderName.trim()} onClick={() => void addFolder()}>建立並選用</button>
            </div>}
            {pasting ? <>
                <label className="st-field">表情名稱和圖片連結
                    <textarea autoFocus rows={6} value={links} disabled={busy}
                        placeholder={'開心--https://example.com/happy.gif\n抱抱--https://example.com/hug.png'}
                        onChange={e => setLinks(e.target.value)} />
                </label>
                <p>每行一個「名稱--圖片連結」。同名表情會被覆蓋。</p>
                <p role="status">{summary}</p>
                <div className="st-actions">
                    <button disabled={busy} onClick={back}>返回匯入</button>
                    <button className="st-primary" disabled={busy || creating || !links.trim()}
                        onClick={() => void saveLinks()}>匯入連結</button>
                </div>
            </> : <>
            <label className="st-check">
                <span>壓縮較大的靜態圖片</span>
                <Switch aria-label="壓縮較大的靜態圖片" checked={compress} disabled={busy || rows.some(r => r.done)} onChange={setCompress} />
            </label>
            <p>省空間模式會縮小較大的靜態照片和 PNG，保留透明背景。動圖和從糯米機匯出的 ZIP 會保留原檔案。</p>
            {!rows.length && !busy && (
                <p>可以一次選擇多張。預設沿用檔名，匯入後仍可改名或選擇「看圖起名」。</p>
            )}
            <p role="status">{progress || summary}</p>
            {!!rows.length && (
                <>
                    <div className="st-heading">
                        <strong>{rows.length} 張圖片</strong>
                        <span>{preview.filter((r) => r.duplicate).length} 張同名同圖</span>
                    </div>
                    <p>本批圖片檔案 {stickerBytes(rows.reduce((sum, row, i) => sum + (preview[i].duplicate ? 0 : (compress ? row.compact?.blob.size : undefined) ?? row.size), 0))}，外鏈僅儲存連結。</p>
                    {rows.slice(page * 24, (page + 1) * 24).map((item, n) => {
                        const i = page * 24 + n,
                            plan = preview[i];
                        return (
                            <label className="st-import-row" key={i}>
                                <FilePreview item={item} />
                                <div>
                                    <input
                                        aria-label={'表情名稱 ' + (i + 1)}
                                        disabled={busy || item.done}
                                        value={item.name}
                                        onChange={(e) =>
                                            setRows((old) =>
                                                old.map((r, j) =>
                                                    j === i ? { ...r, name: e.target.value } : r
                                                )
                                            )
                                        }
                                    />
                                    <small>
                                        {item.done
                                            ? '已處理'
                                            : item.error ||
                                              (plan.duplicate
                                                  ? '同名同圖 · 跳過'
                                                  : plan.name !== item.name
                                                    ? '儲存為 ' + plan.name
                                                    : destination
                                                      ? ''
                                                      : item.group)}
                                    </small>
                                </div>
                            </label>
                        );
                    })}
                    <div className="st-foot">
                        <button disabled={!page} onClick={() => setPage(page - 1)}>
                            上一頁
                        </button>
                        <span>
                            {page + 1} / {Math.ceil(rows.length / 24)}
                        </span>
                        <button disabled={(page + 1) * 24 >= rows.length} onClick={() => setPage(page + 1)}>
                            下一頁
                        </button>
                    </div>
                    <div className="st-commit">
                        {!busy && imported.length > 0 && (
                            <button onClick={() => onNameImported(imported)}>
                                為新匯入的 {imported.length} 張看圖起名
                            </button>
                        )}
                        <button
                            className="st-primary"
                            disabled={busy || creating}
                            onClick={() => (rows.every((r) => r.done) ? onClose() : void save())}
                        >
                            {rows.every((r) => r.done)
                                ? '完成'
                                : rows.some((r) => r.done)
                                  ? '繼續匯入剩餘圖片'
                                  : '確認匯入'}
                        </button>
                    </div>
                </>
            )}
            </>}
        </section>
    );
}
