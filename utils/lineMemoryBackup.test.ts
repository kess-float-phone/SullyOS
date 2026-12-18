import { beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { FullBackupData } from '../types';
import { DB, openSpaceDB } from './db';
import { openLegacyBackup, writeV2Backup } from './backupFormat';
import { openBackupZip } from './backupZipReader';
import { exportUserSpaces, importUserSpaces } from './userSpaceBackup';
import { importLegacyAsIndependentUser } from './legacyIndependentUserImport';
import { commitSpaceRows, readSpaceStore } from './userSpaceData';
import { claim, deleteLineReceiptDatabase, excludeLineMemoryReceipt, exportLineMemoryTombstones, includeLineMemoryReceipt, receipts, receive, removeLineMemoryReceipt, retainLineMemoryDeletionKeys, retainLineMemoryReplayBackup, settle } from './lineReceipts';
import { saveUserSpaces, selectUserSpace } from './userSpaces';

const source = 'default';
const other = 'u_line_restore';
const deleted = ['line-role', 'node-deleted'] as const;
const keys = { version: 1 as const, nodes: [deleted] };
const getSample = () => ({
    timestamp: 1, version: 3,
    characters: [{ id: 'line-role', name: 'LINE角色', memories: [{ id: 'fragment-1', palaceMemoryId: 'node-deleted' }, { id: 'fragment-2' }] }, { id: 'other-role', name: '其他角色', memories: [{ id: 'fragment-3', palaceMemoryId: 'node-deleted' }] }],
    memoryNodes: [
        { id: 'node-deleted', charId: 'line-role', content: 'test line deletion' },
        { id: 'node-survives', charId: 'line-role', content: 'different memory' },
        { id: 'node-other', charId: 'other-role', content: 'other character memory' },
    ],
    memoryVectors: [
        { memoryId: 'node-deleted', charId: 'line-role', dimensions: 2, vector: [.5, 1] },
        { memoryId: 'node-survives', charId: 'line-role', dimensions: 2, vector: [.5, 1] },
        { memoryId: 'node-other', charId: 'other-role', dimensions: 2, vector: [.5, 1] },
    ],
});
const restore = (data: Partial<FullBackupData>) => DB.importFullData(data as FullBackupData);
const sourceZip = async (blob: Blob, asNewUsers?: boolean) => {
    const reader = await openBackupZip(blob);
    try { return await importUserSpaces(reader, false, { asNewUsers }); }
    finally { await reader.close(); }
};
const idsIn = async (space = source) => {
    const db = await openSpaceDB(space);
    return {
        nodes: (await readSpaceStore(db, 'memory_nodes')).map(n => n.id).sort(),
        vectors: (await readSpaceStore(db, 'memory_vectors')).map(v => v.memoryId).sort(),
    };
};
const clean = { nodes: ['node-other', 'node-survives'], vectors: ['node-other', 'node-survives'] };

beforeEach(async () => {
    localStorage.clear();
    saveUserSpaces([{ id: source, name: '主空間' }, { id: other, name: '另一空間' }]);
    for (const space of [source, other]) {
        await deleteLineReceiptDatabase(space);
        const db = await openSpaceDB(space);
        await commitSpaceRows(db, { characters: [], memory_nodes: [], memory_vectors: [] }, true);
    }
});

describe('LINE memory restore respects scoped, monotonic deletion markers', () => {
    it('filters an old legacy backup and clears tombstoned rows left by earlier restores', async () => {
        await restore(getSample());
        await retainLineMemoryDeletionKeys([deleted]);
        await restore({ version: 3, timestamp: 1 });
        expect(await idsIn()).toEqual(clean);
        await restore(getSample());
        expect(await idsIn()).toEqual(clean);
    });

    it('cleans linked archive copies and old vectors without charId only with proven ownership', async () => {
        const data = getSample();
        delete (data.memoryVectors[0] as Partial<typeof data.memoryVectors[number]>).charId;
        await restore(data);
        await retainLineMemoryDeletionKeys([deleted]);
        await restore({ timestamp: 1, version: 3 });
        expect(await idsIn()).toEqual(clean);
        const legacy = getSample();
        delete (legacy.memoryVectors[0] as Partial<typeof legacy.memoryVectors[number]>).charId;
        await restore(legacy);
        expect(await idsIn()).toEqual(clean);
        const characters = await readSpaceStore(await openSpaceDB(source), 'characters');
        expect(characters.find(c => c.id === 'line-role')!.memories).toEqual([{ id: 'fragment-2' }]);
        expect(characters.find(c => c.id === 'other-role')!.memories).toEqual([{ id: 'fragment-3', palaceMemoryId: 'node-deleted' }]);
    });

    it('uses paged single-space node and packed vector data without writing deleted rows', async () => {
        const zip = new JSZip();
        const {memoryVectors, ...data} = getSample();
        await writeV2Backup(zip, { ...data, lineMemoryTombstones: keys }, {
            mode: 'full',
            vectors: {
                bin: new Uint8Array(new Float32Array(memoryVectors.flatMap(v => v.vector)).buffer),
                index: memoryVectors.map(({vector, ...v}, i) => ({ ...v, byteOffset: i * 8, byteLength: 8 })),
            },
        });
        const reader = await openBackupZip(await zip.generateAsync({ type: 'blob' }));
        try { await restore(await openLegacyBackup(reader) as FullBackupData); }
        finally { await reader.close(); }
        expect(await idsIn()).toEqual(clean);
        expect(await exportLineMemoryTombstones()).toEqual(keys);
    });

    it('ports deletion information to a new device, then retains it across an old multiple-space restore', async () => {
        await restore(getSample());
        const variantDB = await openSpaceDB(other);
        await commitSpaceRows(variantDB, {
            characters: [{ id: 'different-space-role', name: '不同空間' }],
            memory_nodes: [{id: 'node-deleted', charId: 'different-space-role'}],
            memory_vectors: [{memoryId: 'node-deleted', charId: 'different-space-role', vector: [1]}],
        });
        const past = await exportUserSpaces('full', 'all');
        await retainLineMemoryDeletionKeys([deleted]);
        const later = await exportUserSpaces('text_only', 'all');
        await deleteLineReceiptDatabase(source); // Fresh destination with no deletion history.
        await sourceZip(later);
        await sourceZip(past);
        expect(await idsIn()).toEqual(clean);
        expect(await idsIn(other)).toEqual({ nodes: ['node-deleted'], vectors: ['node-deleted'] });
        expect(await exportLineMemoryTombstones(other)).toBeUndefined();
    });

    it('isolates remapped IDs in independent legacy imports while filtering before remap', async () => {
        const sample = getSample();
        const newlyImported = await importLegacyAsIndependentUser({ ...sample, lineMemoryTombstones: keys } as FullBackupData, null);
        const space = newlyImported[0].id;
        const db = await openSpaceDB(space);
        const out = await readSpaceStore(db, 'memory_nodes');
        expect(out.map(n => n.content).sort()).toEqual(['different memory', 'other character memory']);
        const portability = await exportLineMemoryTombstones(space);
        const localOwner = (await readSpaceStore(db, 'characters')).find(c => c.name === 'LINE角色')!;
        expect(portability?.nodes).toEqual([[localOwner.id, expect.any(String)]]);
        expect(portability?.nodes[0][1]).not.toEqual(deleted[1]);
        expect(await readSpaceStore(db, 'memory_vectors')).toHaveLength(2);
        expect(await exportLineMemoryTombstones(source)).toBeUndefined();
    });

    it('does not remove another character’s colliding ID or accept malformed metadata', async () => {
        const data = getSample();
        data.memoryNodes[0].charId = 'other-role';
        data.memoryVectors[0].charId = 'other-role';
        await retainLineMemoryDeletionKeys([deleted]);
        await restore(data);
        expect((await idsIn()).nodes).toContain('node-deleted');
        expect((await idsIn()).vectors).toContain('node-deleted');
        await expect(restore({ ...getSample(), lineMemoryTombstones: {version: 1, nodes: [['line-role']] } } as any))
            .rejects.toThrow('LINE 記憶刪除紀錄格式無效');
        expect((await idsIn()).nodes).toContain('node-deleted');
    });
});

describe('portable replay protection for an unchanged LINE binding', () => {
    const scope = 'a'.repeat(64), char = 'line-role', binding = 'fixture';
    const row = (id: number) => ({ id, eventId: 'synthetic-event-' + id, role: 'user' as const,
        content: 'synthetic private content ' + id, decision: 'owner-text' as const,
        createdAt: 100 + id, lineUserId: 'synthetic-user' });
    const backup = () => DB.exportFullData();

    it('rejects a permanently deleted event after same-space restore, but not another role or scope', async () => {
        await receive(row(1), scope, char, binding);
        await removeLineMemoryReceipt((await receipts(char))[0]);
        const current = await backup();
        const manifest = JSON.stringify(current.lineMemoryTombstones);
        expect(current.lineMemoryTombstones?.replay?.deleted).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)]);
        expect(manifest).not.toMatch(/synthetic|line-role/);
        await deleteLineReceiptDatabase(source);
        await restore(current);
        await restore({version: 3, timestamp: 1});
        expect(await receive({...row(1), id: 11}, scope, char, binding)).toMatchObject({inserted:false});
        expect(await receive(row(1), scope, 'other-role', binding)).toMatchObject({inserted:true});
        expect(await receive(row(1), 'b'.repeat(64), char, binding)).toMatchObject({inserted:true});
    });

    it('restores exclusion without importing text; cancellation survives an older restore', async () => {
        await receive(row(2), scope, char, binding);
        await excludeLineMemoryReceipt((await receipts(char))[0]);
        const beforeUndo = await backup();
        await deleteLineReceiptDatabase(source);
        await restore(beforeUndo);
        expect(await receipts(char)).toHaveLength(0);
        await receive(row(2), scope, char, binding);
        expect(await claim(scope, char, binding)).toBeUndefined();
        const [blocked] = await receipts(char);
        expect(blocked).toMatchObject({state: 'opted_out', original: row(2).content});
        await includeLineMemoryReceipt(blocked);
        const afterUndo = await backup();
        await deleteLineReceiptDatabase(source);
        await restore(afterUndo);
        await restore(beforeUndo);
        await receive(row(2), scope, char, binding);
        expect(await claim(scope, char, binding)).toMatchObject({eventId: row(2).eventId});
    });

    it('does not claim previously queued replay after portable decisions are restored', async () => {
        await receive(row(3), scope, char, binding);
        await removeLineMemoryReceipt((await receipts(char))[0]);
        await receive(row(4), scope, char, binding);
        await excludeLineMemoryReceipt((await receipts(char))[0]);
        const current = await backup();
        await deleteLineReceiptDatabase(source);
        for (const id of [3,4,5]) await receive(row(id), scope, char, binding);
        await restore(current);
        expect(await claim(scope, char, binding)).toMatchObject({eventId: row(5).eventId});
        expect((await receipts(char)).map(x=>[x.eventId,x.state])).toEqual([
            [row(4).eventId, 'opted_out'], [row(5).eventId, 'running']
        ]);
    });

    it('carries replay decisions in a multi-space backup, not into a remapped independent user', async () => {
        await receive(row(6), scope, char, binding);
        await removeLineMemoryReceipt((await receipts(char))[0]);
        const zip = await exportUserSpaces('full', 'all');
        await deleteLineReceiptDatabase(source);
        const target = await sourceZip(zip, true);
        expect(await exportLineMemoryTombstones(target[0].id)).toBeUndefined();
        await sourceZip(zip);
        expect(await receive(row(6), scope, char, binding)).toMatchObject({inserted:false});
    });

    it('rejects malformed replay data before applying backup records', async () => {
        await expect(restore({...getSample(), lineMemoryTombstones: {version:1,nodes:[],
            replay:{deleted:['literal raw event'],decisions:[]}}})).rejects.toThrow('事件防重播紀錄格式無效');
        expect((await idsIn()).nodes).toEqual([]);
    });
});

describe('portable decisions for verified LINE sources', () => {
    const char = 'line-role', binding = 'fixture';
    const first = 'a'.repeat(64), rebound = 'b'.repeat(64);
    const row = (id: number) => ({id, eventId: 'fixture-replay-event-' + id, role: 'user' as const,
        content: 'fixture text', decision: 'owner-text' as const, createdAt: id, lineUserId: null,
        replaySource: 'c'.repeat(64)});

    it('checks restored stable decisions before retrying an already committed receipt', async () => {
        await receive(row(1), first, char, binding);
        await removeLineMemoryReceipt((await receipts(char))[0]);
        await receive(row(2), first, char, binding);
        await excludeLineMemoryReceipt((await receipts(char))[0]);
        const backup = await DB.exportFullData();
        await deleteLineReceiptDatabase(source);
        for (const id of [1, 2, 3]) {
            await receive(row(id), rebound, char, binding);
            const job = await claim(rebound, char, binding);
            expect(job?.eventId).toBe(row(id).eventId);
            await settle(job!, 'lock');
        }
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
        try {
            await restore(backup);
            expect(await claim(rebound, char, binding)).toMatchObject({eventId: row(3).eventId});
            expect((await receipts(char)).map(job => [job.eventId, job.state])).toEqual([
                [row(2).eventId, 'opted_out'], [row(3).eventId, 'running'],
            ]);
        } finally { clock.mockRestore(); }
    });

    it('restores stable decisions from a text archive only for the original space', async () => {
        await receive(row(4), first, char, binding);
        await removeLineMemoryReceipt((await receipts(char))[0]);
        const replay = (await exportLineMemoryTombstones())!.replay!;
        const zip = await exportUserSpaces('text_only', 'all');
        await deleteLineReceiptDatabase(source);
        const remapped = await sourceZip(zip, true);
        for (const migrated of remapped) expect(await exportLineMemoryTombstones(migrated.id)).toBeUndefined();
        await sourceZip(zip);
        expect(await receive(row(4), rebound, char, binding)).toMatchObject({inserted: false});

        // Even if the opaque facts are placed in another inbox, its active space cannot claim them.
        await retainLineMemoryReplayBackup(replay, other);
        selectUserSpace(other);
        vi.resetModules();
        const otherInbox = await import('./lineReceipts');
        expect(await otherInbox.receive(row(4), rebound, char, binding)).toMatchObject({inserted: true});
        expect(await otherInbox.claim(rebound, char, binding)).toMatchObject({eventId: row(4).eventId});
    });
});
