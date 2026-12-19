import { DB } from './db';
import { deleteLineLegacyArchiveRows, lineImportLock, listLineLegacyArchive } from './lineLegacyMigration';
import { excludeLineMemoryReceipt, finishVerifiedLineReceiverWithdrawal, includeLineMemoryReceipt, lineQuoteLabel, receipts, removeLineMemoryReceipt, readSuppressedLineMemoryNodeIds, stageVerifiedLineReceiverWithdrawal, suppressRemovedLineMemoryNodes, type Receipt, type State } from './lineReceipts';
import { prepareLineDerivedEventOrigin } from './lineDerivedCommandQueue';
import { SESSION_SPACE_ID } from './userSpaces';
import { markLineSnapshotDirty } from './lineSnapshotSync';
import { MemoryNodeDB, MemoryVectorDB } from './memoryPalace/db';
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
        && receipt.key === JSON.stringify([receipt.scope, charId, receipt.role === 'assistant' ? 'reply' : 'event', receipt.eventId]);
}

async function listVerified(charId: string, includeLegacy = true, sourceSnapshot?: Receipt[]): Promise<OwnRow[]> {
    if (!charId || !(await DB.getCharacter(charId))) return [];
    const [source, nodes, archive] = await Promise.all([
        sourceSnapshot ?? receipts(charId), MemoryNodeDB.getByCharId(charId), includeLegacy ? listLineLegacyArchive(charId) : [],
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
        // opted_out keeps a quote only when the user excluded that one message.
        const raw = receipt.state === 'excluded' ? undefined
            : receipt.state === 'stored' || receipt.state === 'opted_out' ? receipt.original : receipt.text;
        return { nodes: linked, source: receipt, row: {
            id: 'receipt:' + receipt.key, kind: 'memory', status: receipt.state,
            summary: linked.map(node => node.content).join('\n\n'),
            eventAt: validTime(receipt.eventAt),
            original: typeof raw === 'string' ? lineQuoteLabel(receipt) + '\n' + raw : null,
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

/** 私聊裡唯讀顯示用的 LINE 紀錄：每則一筆，只有時間、發送者和 App 有保留的原文；不讀記憶節點。 */
export interface LineChatRecordItem {
    id: string;
    at: number;
    /** linePush 寫進私聊的那則會帶同一個 id，用來避免重複計數。 */
    eventId: string | null;
    speaker: 'user' | 'assistant' | null;
    text: string | null;
}

export async function listLineChatRecord(charId: string): Promise<LineChatRecordItem[]> {
    if (!charId) return [];
    const [source, archive] = await Promise.all([receipts(charId), listLineLegacyArchive(charId)]);
    const items: LineChatRecordItem[] = [];
    for (const receipt of source) {
        const at = validTime(receipt.eventAt);
        if (!at || !verifiedReceipt(receipt, charId)) continue;
        // excluded 是角色回覆或非文字訊息：新版 Worker 另送唯讀原文（display＋role），舊版沒有就只顯示佔位。
        const excluded = receipt.state === 'excluded';
        const raw = excluded ? receipt.display
            : receipt.state === 'stored' || receipt.state === 'opted_out' ? receipt.original : receipt.text;
        items.push({ id: 'receipt:' + receipt.key, at, eventId: receipt.eventId,
            speaker: excluded ? receipt.role ?? null : receipt.role ?? 'user', text: typeof raw === 'string' ? raw : null });
    }
    for (const { id, message } of archive) {
        const at = validTime(message.timestamp);
        if (at) items.push({ id: 'legacy:' + id, at, eventId: null,
            speaker: message.role === 'user' ? 'user' : 'assistant', text: message.content });
    }
    return items.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

/** UI-only grouping: adjacent rows of the same kind, each within 30 minutes of the next, fold into one run. */
const RUN_GAP_MS = 30 * 60_000;
export function groupLineConversationRuns(rows: readonly LineConversationMemoryRow[]): LineConversationMemoryRow[][] {
    const runs: LineConversationMemoryRow[][] = [];
    for (const row of rows) {
        const run = runs.at(-1), last = run?.at(-1);
        if (run && last && last.kind === row.kind && last.eventAt != null && row.eventAt != null
            && Math.abs(last.eventAt - row.eventAt) <= RUN_GAP_MS) run.push(row);
        else runs.push([row]);
    }
    return runs;
}

export const canExcludeLineConversationMemory = (row: LineConversationMemoryRow): boolean =>
    row.kind === 'memory' && row.status !== 'excluded' && row.status !== 'opted_out';

async function underImportLock<T>(charId: string, work: () => Promise<T>): Promise<T> {
    if (!globalThis.navigator?.locks) throw Error('此瀏覽器無法安全鎖定 LINE 記憶，沒有變更');
    // A concurrent import uses this same lock and can no longer re-add what we remove.
    return navigator.locks.request(lineImportLock(SESSION_SPACE_ID, charId), work);
}

// Delete only nodes whose receipt linkage is auditable.
async function dropNodes(charId: string, nodes: MemoryNode[]) {
    await suppressRemovedLineMemoryNodes(charId, nodes.map(node => node.id));
    for (const node of nodes) await deleteNodeAndLinkedArchive(node, 'delete', { lineLocalVector: true });
}

function includeVerifiedReplays<T extends OwnRow>(all: T[], selected: T[], allowed: (row: LineConversationMemoryRow) => boolean): T[] {
    const hashes = new Set(selected.flatMap(item => 'source' in item && item.source.replayFingerprint
        ? [item.source.replayFingerprint] : []));
    if (!hashes.size) return selected;
    const ids = new Set(selected.map(item => item.row.id));
    return all.filter(item => ids.has(item.row.id) || ('source' in item && item.source.replayFingerprint
        && hashes.has(item.source.replayFingerprint) && allowed(item.row)));
}

type RemoteWithdrawal = { status: 'deleted'; originKey: string };

async function selectVerifiedWithdrawalReceipts(job: Receipt, evidence: RemoteWithdrawal, resume = false): Promise<OwnReceipt[] | undefined> {
    if (evidence.status !== 'deleted' || !job.replayFingerprint) return;
    const origin = await prepareLineDerivedEventOrigin(job);
    if (!origin || evidence.originKey !== origin.key) return;
    const raw = await receipts(job.charId);
    const all = (await listVerified(job.charId, false, raw)).filter((item): item is OwnReceipt => 'source' in item);
    const anchor = all.find(({source}) => source.key === job.key);
    if (!anchor || anchor.source.binding !== job.binding || anchor.source.replayFingerprint !== job.replayFingerprint ||
        anchor.source.outboxId !== job.outboxId || anchor.source.derivedReviewRevision !== job.derivedReviewRevision) return;
    const affected = includeVerifiedReplays(all, [anchor], () => true);
    const known = new Set(affected.map(item => item.source.key));
    if (raw.some(source => source.replayFingerprint === job.replayFingerprint && !known.has(source.key))) return;
    const nativeAbsent = (id: string) => nativeWithdrawalNodeAbsent(job.charId, id);
    const staged = resume && affected.every(({source}) => source.derivedWithdrawalOrigin === evidence.originKey)
        ? await readSuppressedLineMemoryNodeIds(job.charId) : undefined;
    for (const {source, nodes} of affected) {
        // Only exact owner events. A reused ID, ambiguous node, untracked partial import
        // or missing node requires reconciliation, not inferred ownership.
        if (!(await prepareLineDerivedEventOrigin(source)) || source.state === 'running') return;
        if (source.state === 'stored') {
            const ids = source.nodes;
            if (!ids?.length || new Set(ids).size !== ids.length ||
                !nodes.every(node => ids.includes(node.id)) ||
                raw.some(other => other.key !== source.key && other.nodes?.some(id => ids.includes(id)))) return;
            for (const id of ids) {
                if (!nodes.some(node => node.id === id) && (!staged?.has(id) || !(await nativeAbsent(id)))) return;
            }
        } else if (source.attempts !== 0 || source.nodes?.length) return;
    }
    return affected;
}

/** Isolation preflight; never a capability to delete later. Recompute under the
 * same import lock when applying withdrawal and persist tombstones before unlinking. */
export async function preflightLineReceiverWithdrawal(job: Receipt, evidence: RemoteWithdrawal):
    Promise<'linked-receipts-verified' | 'needs-reconciliation'> {
    return underImportLock(job.charId, async () => {
        const affected = await selectVerifiedWithdrawalReceipts(job, evidence);
        return affected?.some(item => item.nodes.length) ? 'linked-receipts-verified' : 'needs-reconciliation';
    });
}

/** Isolation only: persist a recoverable withdrawal without touching native
 * nodes. No production caller may be wired until resume/finish is implemented. */
export async function stageLinkedLineReceiverWithdrawal(job: Receipt, evidence: RemoteWithdrawal):
    Promise<'staged' | 'needs-reconciliation'> {
    return underImportLock(job.charId, async () => {
        const affected = await selectVerifiedWithdrawalReceipts(job, evidence);
        if (!affected?.some(item => item.nodes.length)) return 'needs-reconciliation';
        return stageVerifiedLineReceiverWithdrawal(job, evidence, affected.map(item => item.source));
    });
}

async function nativeWithdrawalNodeAbsent(charId: string, id: string) {
    const [node, vector, character] = await Promise.all([
        MemoryNodeDB.getById(id), MemoryVectorDB.getByMemoryId(id), DB.getCharacter(charId),
    ]);
    return !node && !vector && !!character && !character.memories?.some(fragment => fragment.palaceMemoryId === id);
}

/** Isolated only. Native node/vector/archive deletion remains on the existing
 * atomic API. Receipts are retained if recovery cannot prove full removal. */
export async function applyLinkedLineReceiverWithdrawal(job: Receipt, evidence: RemoteWithdrawal):
    Promise<'applied' | 'needs-reconciliation'> {
    return underImportLock(job.charId, async () => {
        const affected = await selectVerifiedWithdrawalReceipts(job, evidence, true);
        if (!affected?.some(item => item.source.nodes?.length)) return 'needs-reconciliation';
        const sources = affected.map(item => item.source);
        if (await stageVerifiedLineReceiverWithdrawal(job, evidence, sources) !== 'staged') return 'needs-reconciliation';
        for (const item of affected) await dropNodes(job.charId, item.nodes);
        for (const source of sources) {
            for (const id of source.nodes ?? []) {
                if (!(await nativeWithdrawalNodeAbsent(job.charId, id))) return 'needs-reconciliation';
            }
        }
        return await finishVerifiedLineReceiverWithdrawal(job.charId, evidence.originKey, sources)
            ? 'applied' : 'needs-reconciliation';
    });
}

async function deleteMatching(charId: string, ids: readonly string[], exact: boolean): Promise<number> {
    if (!charId || !ids.length || new Set(ids).size !== ids.length) throw Error('缺少可核對的 LINE 記憶清單');
    return underImportLock(charId, async () => {
        const all = await listVerified(charId);
        const selected = all.filter(({row}) => ids.includes(row.id));
        if (selected.length !== ids.length || (exact && all.length !== ids.length))
            throw Error('LINE 記憶清單已變更，請重新整理並確認');
        const targets = includeVerifiedReplays(all, selected, () => true);
        if (targets.some(item => 'source' in item && item.source.derivedWithdrawalOrigin))
            throw Error('LINE 撤回尚未完成，暫不變更收據');
        for (const item of targets) {
            if (!('source' in item)) continue;
            await dropNodes(charId, item.nodes);
            await removeLineMemoryReceipt(item.source);
        }
        await deleteLineLegacyArchiveRows(charId, selected.flatMap(item => 'archiveId' in item ? [item.archiveId] : []));
        // The Worker's owner 1:1 history skips deleted turns once the new tombstones are uploaded.
        markLineSnapshotDirty('line-memory-deleted');
        return selected.length;
    });
}

export const deleteLineConversationMemory = (charId: string, id: string): Promise<number> =>
    deleteMatching(charId, [id], false);
export const deleteLineConversationMemories = (charId: string, ids: readonly string[]): Promise<number> =>
    deleteMatching(charId, ids, false);
export const deleteAllLineConversationMemories = (charId: string, expectedIds: readonly string[]): Promise<number> =>
    deleteMatching(charId, expectedIds, true);

async function changeEach(charId: string, ids: readonly string[], allowed: (row: LineConversationMemoryRow) => boolean,
    change: (item: OwnReceipt) => Promise<void>): Promise<number> {
    if (!charId || !ids.length || new Set(ids).size !== ids.length) throw Error('缺少可核對的 LINE 記憶');
    return underImportLock(charId, async () => {
        const all = await listVerified(charId);
        const selected = all.filter(({row}) => ids.includes(row.id));
        if (selected.length !== ids.length || selected.some(item => !('source' in item) || !allowed(item.row)))
            throw Error('LINE 記憶清單已變更，請重新整理並確認');
        const targets = includeVerifiedReplays(all, selected, allowed);
        if (targets.some(item => 'source' in item && item.source.derivedWithdrawalOrigin))
            throw Error('LINE 撤回尚未完成，暫不變更收據');
        for (const item of targets) {
            if ('source' in item) await change(item);
        }
        markLineSnapshotDirty('line-memory-excluded');
        return selected.length;
    });
}

/** Keep the messages, remove what they produced, and never import them again. */
export const excludeLineConversationMemories = (charId: string, ids: readonly string[]): Promise<number> =>
    changeEach(charId, ids, canExcludeLineConversationMemory, async item => {
        await dropNodes(charId, item.nodes);
        await excludeLineMemoryReceipt(item.source);
    });

/** Only a message the user excluded keeps its quote, so only that can go back into the queue. */
export const canIncludeLineConversationMemory = (row: LineConversationMemoryRow): boolean =>
    row.kind === 'memory' && row.status === 'opted_out' && row.original != null;

/** Undo an exclusion: the message is organised into memory again by the normal import, later. */
export const includeLineConversationMemories = (charId: string, ids: readonly string[]): Promise<number> =>
    changeEach(charId, ids, canIncludeLineConversationMemory, item => includeLineMemoryReceipt(item.source));
