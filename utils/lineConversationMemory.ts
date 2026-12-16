import { DB } from './db';
import { deleteLineLegacyArchiveRows, lineImportLock, listLineLegacyArchive } from './lineLegacyMigration';
import { receipts, removeLineMemoryReceipt, suppressRemovedLineMemoryNodes, type Receipt, type State } from './lineReceipts';
import { SESSION_SPACE_ID } from './userSpaces';
import { MemoryNodeDB } from './memoryPalace/db';
import { deleteNodeAndLinkedArchive } from './memoryPalace/linkedArchiveDeletion';
import type { MemoryNode } from './memoryPalace/types';
export { discardPendingLineMemoryReceipts } from './lineReceipts';

export interface LineConversationMemoryRow {
    id: string;
    kind: 'memory' | 'legacy';
    status: State;
    summary: string;
    eventAt: number | null;
    original: string | null;
}
type OwnReceipt = { row: LineConversationMemoryRow; nodes: MemoryNode[]; source: Receipt };
type OwnArchive = { row: LineConversationMemoryRow; archiveId: number };
type OwnRow = OwnReceipt | OwnArchive;

const statuses = new Set<State>(['pending','excluded','running','lock','provider','empty','stored','existing',
    'review','legacy','over_limit','expired','opted_out']);
const validTime = (value: unknown): number | null =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;

function verifiedReceipt(receipt: Receipt, charId: string): boolean {
    if (receipt.charId !== charId || !/^[a-f0-9]{64}$/.test(receipt.scope) || !receipt.binding
        || !statuses.has(receipt.state) || !Number.isSafeInteger(receipt.outboxId) || receipt.outboxId < 1) return false;
    if (receipt.state === 'excluded')
        return receipt.key === JSON.stringify([receipt.scope, charId, 'excluded', receipt.outboxId]);
    return typeof receipt.eventId === 'string' && !!receipt.eventId
        && receipt.key === JSON.stringify([receipt.scope, charId, 'event', receipt.eventId]);
}

async function listVerified(charId: string): Promise<OwnRow[]> {
    if (!charId || !(await DB.getCharacter(charId))) return [];
    const [source, nodes, archive] = await Promise.all([
        receipts(charId), MemoryNodeDB.getByCharId(charId), listLineLegacyArchive(charId),
    ]);
    const own = source.filter(row => verifiedReceipt(row, charId));
    const claims = new Map<string, Receipt | null>();
    for (const receipt of own) {
        if (receipt.state !== 'stored' || !Array.isArray(receipt.nodes)) continue;
        for (const id of new Set(receipt.nodes)) claims.set(id, claims.has(id) ? null : receipt);
    }
    const owned: OwnRow[] = own.map(receipt => {
        const linked = receipt.state === 'stored' ? nodes.filter(node => node.charId === charId
            && claims.get(node.id) === receipt && node.origin === 'extraction' && !node.isBoxSummary && !node.sourceId) : [];
        const raw = receipt.state === 'excluded' || receipt.state === 'opted_out' ? undefined
            : receipt.state === 'stored' ? receipt.original : receipt.text;
        return { nodes: linked, source: receipt, row: {
            id: 'receipt:' + receipt.key, kind: 'memory', status: receipt.state,
            summary: linked.map(node => node.content).join('\n\n'),
            eventAt: validTime(receipt.eventAt),
            original: typeof raw === 'string' ? '【LINE 私訊・使用者引文】\n' + raw : null,
        } };
    });
    for (const { id, message } of archive) {
        owned.push({ archiveId: id, row: {
            id: 'legacy:' + id, kind: 'legacy', status: 'legacy',
            summary: message.role === 'user' ? '切換前封存 · 使用者' : '切換前封存 · 角色',
            eventAt: validTime(message.timestamp), original: message.content,
        } });
    }
    return owned.sort((a,b) => (b.row.eventAt ?? 0) - (a.row.eventAt ?? 0) || a.row.id.localeCompare(b.row.id));
}

export async function listLineConversationMemories(charId: string): Promise<LineConversationMemoryRow[]> {
    return (await listVerified(charId)).map(item => item.row);
}

async function deleteMatching(charId: string, ids: readonly string[], exact: boolean): Promise<number> {
    if (!charId || !ids.length || new Set(ids).size !== ids.length) throw Error('缺少可核對的 LINE 記憶清單');
    if (!globalThis.navigator?.locks) throw Error('此瀏覽器無法安全鎖定 LINE 記憶，沒有刪除');
    return navigator.locks.request(lineImportLock(SESSION_SPACE_ID, charId), async () => {
        const all = await listVerified(charId);
        const selected = all.filter(({row}) => ids.includes(row.id));
        if (selected.length !== ids.length || (exact && all.length !== ids.length))
            throw Error('LINE 記憶清單已變更，請重新整理並確認');
        for (const item of selected) {
            if (!('source' in item)) continue;
            // A concurrent import uses this same lock and can no longer re-add a
            // removed receipt. Delete only nodes whose receipt linkage is auditable.
            await suppressRemovedLineMemoryNodes(charId, item.nodes.map(node => node.id));
            for (const node of item.nodes) await deleteNodeAndLinkedArchive(node, 'delete', { lineLocalVector: true });
            await removeLineMemoryReceipt(item.source);
        }
        await deleteLineLegacyArchiveRows(charId, selected.flatMap(item => 'archiveId' in item ? [item.archiveId] : []));
        return selected.length;
    });
}

export const deleteLineConversationMemory = (charId: string, id: string): Promise<number> =>
    deleteMatching(charId, [id], false);
export const deleteAllLineConversationMemories = (charId: string, expectedIds: readonly string[]): Promise<number> =>
    deleteMatching(charId, expectedIds, true);
