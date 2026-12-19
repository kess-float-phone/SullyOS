import type { Message } from '../types';
import { openDB } from './db';

const archiveStore = 'line_legacy_mirrors';
export const LINE_CUTOVER_PROTOCOL = 'owner-text-cutover-v2';
export const lineImportLock = (space: string, charId: string) => 'line-import:' + JSON.stringify([space, charId]);

export type Cutover = { scope: string; cutoff: number; binding: string };
type Receipt = Cutover & { charId: string; id: 0; version: 1; archived: number };
type ArchiveRow = { charId: string; id: number; message: Message };

function valueOf<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function done(tx: IDBTransaction) {
    return new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || Error('LINE 保存交易未完成'));
        tx.onerror = () => reject(tx.error || Error('LINE 保存交易失敗'));
    });
}

export const sameCutover = (a: Cutover, b: Cutover) =>
    a.scope === b.scope && a.cutoff === b.cutoff && a.binding === b.binding;

/** Receipt/metadata only. No archive body is read by the model or chat. */
export async function readLineLegacyCutover(charId: string): Promise<Receipt | undefined> {
    const db = await openDB();
    const entry = await valueOf(db.transaction(archiveStore).objectStore(archiveStore).get([charId, 0]));
    if (entry && (entry.version !== 1 || typeof entry.scope !== 'string'
        || !Number.isSafeInteger(entry.cutoff) || typeof entry.binding !== 'string'
        || !Number.isSafeInteger(entry.archived))) throw Error('LINE 保存收據未通過核對');
    return entry;
}

/** 舊版從 LINE 拉回私聊的副本。角色從 App 發去 LINE 的、在 LINE 上用原生功能留下的提示／卡片
 *  也標 source: 'line'，但那是 App 自己的訊息，不搬移、不擋同步。 */
export const isLegacyLineMirror = (row: Message): boolean => row.metadata?.source === 'line'
    && !row.groupId && row.metadata.linePush !== true && !row.metadata.lineAction;

const singleKeys = new Set(['messageId', 'sourceMessageId', 'anchorMessageId', 'lastMessageId']);
const listKeys = new Set(['messageIds', 'sourceMessageIds', 'basisMessageIds']);
function linksAny(row: any, removed: Set<number>, visited = new WeakSet<object>()): boolean {
    if (!row || typeof row !== 'object' || visited.has(row)) return false;
    visited.add(row);
    if (row.replyTo && removed.has(row.replyTo.id)) return true;
    // 群聊話題盒的起訖編號和私聊共用流水號，範圍蓋到不等於引用：舊副本都是私聊。
    if (!row.groupId && Number.isSafeInteger(row.sourceStartMessageId) && Number.isSafeInteger(row.sourceEndMessageId)
        && [...removed].some(id => id >= row.sourceStartMessageId && id <= row.sourceEndMessageId)) return true;
    return Object.entries(row).some(([key, item]) =>
        (singleKeys.has(key) && typeof item === 'number' && removed.has(item)) ||
        (listKeys.has(key) && Array.isArray(item) && item.some(id => removed.has(id))) ||
        (item && typeof item === 'object' && !ArrayBuffer.isView(item) && linksAny(item, removed, visited)));
}

/** Atomically move historical mirrors. Runs once, when a sync first meets a Worker past its cutover. */
export async function sealLineLegacyMirrors(charId: string, cutover: Cutover, isCurrent: () => boolean) {
    const db = await openDB();
    const parents = ['messages', 'characters', 'memory_nodes', 'topic_boxes', 'event_boxes', 'anticipations',
        'memory_batches', 'groups'];
    const stores = [archiveStore, ...parents.filter(store => db.objectStoreNames.contains(store))];
    const tx = db.transaction(stores, 'readwrite');
    const completion = done(tx);
    // If an awaited read fails, still consume the concurrent transaction rejection.
    void completion.catch(() => undefined);
    const archive = tx.objectStore(archiveStore);
    const messages = tx.objectStore('messages');
    try {
        const [prior, character, ownMessages] = await Promise.all([
            valueOf(archive.get([charId, 0])) as Promise<Receipt | undefined>,
            valueOf(tx.objectStore('characters').get(charId)),
            valueOf(messages.index('charId').getAll(charId)) as Promise<Message[]>,
        ]);
        if (!character || !isCurrent()) throw Error('LINE 綁定或角色已變更');
        const mirrors = ownMessages.filter(isLegacyLineMirror);
        if (prior) {
            if (prior.version !== 1 || prior.cutoff !== cutover.cutoff || mirrors.length)
                throw Error('LINE 保存收據與綁定不符，或切換後仍有舊版寫入');
            // Only the explicit maintenance flow can verify a new binding. Keep the original
            // cutover boundary and archive; sync on its own still rejects a rotated scope.
            const receipt: Receipt = { ...prior, ...cutover };
            if (!sameCutover(prior, cutover)) archive.put(receipt);
            await completion;
            return receipt;
        }
        if (mirrors.some(row => !Number.isSafeInteger(row.id) || row.id < 1))
            throw Error('LINE 舊資料 ID 不完整，尚未保存');
        const removed = new Set(mirrors.map(row => row.id));
        if (removed.size) {
            const references = await Promise.all(stores.filter(s => s !== archiveStore).map(async store => {
                const table = tx.objectStore(store);
                return valueOf(table.getAll());
            }));
            if (references.flat().some(row => !removed.has(row.id) && linksAny(row, removed)))
                throw Error('舊 LINE 鏡像仍被其他記錄直接引用，尚未搬移；請先離線核對引用');
        }
        if (!isCurrent()) throw Error('LINE 綁定已變更，尚未保存');
        for (const row of mirrors) {
            archive.add({ charId, id: row.id, message: row } satisfies ArchiveRow);
            messages.delete(row.id);
        }
        const receipt: Receipt = { ...cutover, charId, id: 0, version: 1, archived: mirrors.length };
        archive.add(receipt);
        await completion;
        return receipt;
    } catch (error) {
        try { tx.abort(); } catch { /* Already closed. */ }
        await completion.catch(() => undefined);
        throw error;
    }
}
// Old mirrors may already have generated nodes, references or archive fragments.
// Even a high watermark cannot prove whether one event was extracted.
export async function hasLegacyLineMirror(charId: string) {
  const db = await openDB();
  return new Promise<boolean>((resolve,reject) => {
    const tx = db.transaction('messages');
    const req = tx.objectStore('messages').index('charId').openCursor(charId);
    tx.onabort = () => reject(tx.error);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve(false);
      if (isLegacyLineMirror(cursor.value)) return resolve(true);
      cursor.continue();
    };
  });
}


function isVerifiedArchiveRow(row: unknown, charId: string): row is ArchiveRow {
    const r = row as ArchiveRow | undefined;
    return !!r && r.charId === charId && Number.isSafeInteger(r.id) && r.id > 0
        && r.message?.id === r.id && r.message.charId === charId
        && r.message.metadata?.source === 'line' && typeof r.message.content === 'string';
}

export async function listLineLegacyArchive(charId: string): Promise<ArchiveRow[]> {
    const db = await openDB();
    const store = db.transaction(archiveStore).objectStore(archiveStore);
    const rows = await valueOf(store.getAll(IDBKeyRange.bound([charId, 1], [charId, Number.MAX_SAFE_INTEGER])));
    return rows.filter(row => isVerifiedArchiveRow(row, charId));
}

export async function deleteLineLegacyArchiveRows(charId: string, ids: readonly number[]): Promise<void> {
    if (!ids.length) return;
    const db = await openDB();
    const tx = db.transaction(archiveStore, 'readwrite');
    const completion = done(tx);
    void completion.catch(() => undefined);
    const store = tx.objectStore(archiveStore);
    try {
        const rows = await Promise.all(ids.map(id => valueOf(store.get([charId, id]))));
        if (rows.some(row => !isVerifiedArchiveRow(row, charId))) throw Error('LINE 封存清單已變更，請重新整理');
        for (const id of ids) store.delete([charId, id]);
        await completion;
    } catch (error) {
        try { tx.abort(); } catch { /* no-op */ }
        await completion.catch(() => undefined);
        throw error;
    }
}
