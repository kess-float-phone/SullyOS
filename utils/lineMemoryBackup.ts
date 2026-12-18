/** Portable deletion facts only; the LINE inbox, raw messages and receipts are never exported. */
export type LineMemoryDeletionKey = readonly [characterId: string, memoryId: string];
export interface LineMemoryBackupTombstones {
    version: 1;
    nodes: LineMemoryDeletionKey[];
    replay?: LineMemoryReplayBackup;
}

// The same format carries digests of legacy scope keys and verified source/space/character/event keys.
// Both are opaque to the backup reader. No text or raw event ID.
export type LineMemoryReplayDecision = readonly [fingerprint: string, revision: number, excluded: boolean];
export interface LineMemoryReplayBackup {
    deleted: string[];
    decisions: LineMemoryReplayDecision[];
}
export const isLineReplayFingerprint = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function isLineReplayDecision(value: unknown): value is LineMemoryReplayDecision {
    return Array.isArray(value) && value.length === 3 && isLineReplayFingerprint(value[0])
        && Number.isSafeInteger(value[1]) && value[1] > 0 && typeof value[2] === 'boolean';
}
export function parseLineMemoryReplayBackup(value: unknown): LineMemoryReplayBackup | undefined {
    const replay = (value as Partial<LineMemoryBackupTombstones> | undefined)?.replay;
    if (replay === undefined) return undefined;
    if (!replay || !Array.isArray(replay.deleted) || !replay.deleted.every(isLineReplayFingerprint)
        || !Array.isArray(replay.decisions) || !replay.decisions.every(isLineReplayDecision)
        || new Set(replay.deleted).size !== replay.deleted.length
        || new Set(replay.decisions.map(([hash]) => hash)).size !== replay.decisions.length)
        throw Error('LINE 記憶事件防重播紀錄格式無效');
    return replay;
}

const validId = (id: unknown): id is string =>
    typeof id === 'string' && id.length > 0 && id.length <= 512 && !/[\x00-\x1f\x7f]/.test(id);

export function isLineMemoryDeletionKey(value: unknown): value is LineMemoryDeletionKey {
    return Array.isArray(value) && value.length === 2 && validId(value[0]) && validId(value[1]);
}

export function parseLineMemoryBackupTombstones(value: unknown): LineMemoryDeletionKey[] {
    if (value === undefined) return [];
    if (!value || typeof value !== 'object') throw Error('LINE 記憶刪除紀錄格式無效');
    const { version, nodes } = value as Partial<LineMemoryBackupTombstones>;
    if (version !== 1 || !Array.isArray(nodes) || !nodes.every(isLineMemoryDeletionKey))
        throw Error('LINE 記憶刪除紀錄格式無效');
    parseLineMemoryReplayBackup(value);
    return nodes;
}

type RestoreRow = { charId?: string; id?: string; memoryId?: string; memories?: { palaceMemoryId?: string }[] };

export function createLineMemoryRestoreFilter(keys: readonly LineMemoryDeletionKey[]) {
    const scoped = new Set(keys.map(key => JSON.stringify(key)));
    const candidates = new Set(keys.map(([, id]) => id));
    const nodeOwners = new Map<string, string | null>();
    const observeNode = (row: RestoreRow) => {
        if (!row?.id || !candidates.has(row.id)) return;
        const owner = typeof row.charId === 'string' ? row.charId : null;
        nodeOwners.set(row.id, nodeOwners.has(row.id) && nodeOwners.get(row.id) !== owner ? null : owner);
    };
    const matches = (owner?: string | null, id?: string) => !!owner && !!id && scoped.has(JSON.stringify([owner, id]));
    const filter = <T>(table: string, rows: T[]): T[] => {
        if (!scoped.size) return rows;
        if (table === 'characters') return rows.map(value => {
            const row = value as RestoreRow;
            if (!Array.isArray(row?.memories) || !row.memories.some(m => matches(row.id, m?.palaceMemoryId))) return value;
            return { ...value, memories: row.memories.filter(m => !matches(row.id, m?.palaceMemoryId)) };
        });
        if (table === 'memory_nodes') return rows.filter(value => {
            const row = value as RestoreRow;
            observeNode(row);
            return !matches(row?.charId, row?.id);
        });
        if (table === 'memory_vectors') return rows.filter(value => {
            const row = value as RestoreRow;
            // Vectors before the charId migration may identify their owner only
            // through the corresponding unique node in the same backup space.
            const owner = row?.charId == null || row.charId === '' ? nodeOwners.get(row?.memoryId ?? '') : row.charId;
            return !matches(owner, row?.memoryId);
        });
        return rows;
    };
    return { observeNode, filter };
}

/** Cleanup positively identified rows already present from older restores. Look up by primary
 * key, and check character ownership before deleting; never infer provenance from text or origin. */
export async function purgeDeletedLineMemoryRows(db: IDBDatabase, keys: readonly LineMemoryDeletionKey[]) {
    const tables = (['characters', 'memory_nodes', 'memory_vectors'] as const).filter(t => db.objectStoreNames.contains(t));
    if (!keys.length || !tables.length) return;
    const byOwner = new Map<string, Set<string>>();
    for (const [owner, id] of keys) {
        if (!byOwner.has(owner)) byOwner.set(owner, new Set());
        byOwner.get(owner)!.add(id);
    }
    const batch = 256;
    for (const [charId, ids] of byOwner) {
        const list = [...ids];
        for (let i = 0; i < list.length; i += batch) {
            await new Promise<void>((resolve, reject) => {
                const tx = db.transaction(tables, 'readwrite');
                tx.oncomplete = () => resolve();
                tx.onabort = () => reject(tx.error || Error('LINE 記憶刪除交易中止'));
                if (i === 0 && tables.includes('characters')) {
                    const chars = tx.objectStore('characters');
                    const req = chars.get(charId);
                    req.onsuccess = () => {
                        const row = req.result as RestoreRow | undefined;
                        if (!Array.isArray(row?.memories) || !row.memories.some(m => ids.has(m?.palaceMemoryId ?? ''))) return;
                        chars.put({ ...row, memories: row.memories.filter(m => !ids.has(m?.palaceMemoryId ?? '')) });
                    };
                }
                for (const id of list.slice(i, i + batch)) {
                    const removeVector = (linked: boolean) => {
                        if (!tables.includes('memory_vectors')) return;
                        const store = tx.objectStore('memory_vectors');
                        const req = store.get(id);
                        req.onsuccess = () => {
                            const row = req.result as RestoreRow | undefined;
                            if (row && (row.charId === charId || (linked && (row.charId == null || row.charId === '')))) store.delete(id);
                        };
                    };
                    if (!tables.includes('memory_nodes')) { removeVector(false); continue; }
                    const store = tx.objectStore('memory_nodes');
                    const req = store.get(id);
                    req.onsuccess = () => {
                        const linked = req.result?.charId === charId;
                        if (linked) store.delete(id);
                        removeVector(linked);
                    };
                }
            });
        }
    }
}
