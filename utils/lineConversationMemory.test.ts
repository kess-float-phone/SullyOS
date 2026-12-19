import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CharacterProfile, MemoryFragment } from '../types';
import { DB, openDB } from './db';
import { MemoryNodeDB, MemoryVectorDB } from './memoryPalace/db';
import type { MemoryNode } from './memoryPalace/types';
import { claim, exportLineMemoryTombstones, receipts, receive, settle } from './lineReceipts';
import { lineImportLock, sealLineLegacyMirrors } from './lineLegacyMigration';
import { applyLinkedLineReceiverWithdrawal, deleteAllLineConversationMemories, deleteLineConversationMemories, deleteLineConversationMemory, discardPendingLineMemoryReceipts, excludeLineConversationMemories, groupLineConversationRuns, includeLineConversationMemories, listLineChatRecord, listLineConversationMemories, preflightLineReceiverWithdrawal, stageLinkedLineReceiverWithdrawal, type LineConversationMemoryRow } from './lineConversationMemory';
import { SESSION_SPACE_ID } from './userSpaces';
import { readLineReplayTombstones } from './lineSnapshot';
import { fetchRemoteByRoom, searchVectors } from './memoryPalace/supabaseVector';
import { loadLineChannel, saveLineChannel } from './lineChannel';
import { prepareLineDerivedEventOrigin } from './lineDerivedCommandQueue';
import { deleteNodeAndLinkedArchive } from './memoryPalace/linkedArchiveDeletion';

const scope = '1'.repeat(64), binding = 'fixture';
const row = (id: number, content = '合成 LINE 原文') =>
    ({ id, eventId: 'event-' + id, role: 'user' as const, content, decision: 'owner-text' as const, createdAt: 50 + id, lineUserId: 'fixture' });

function locks() {
    let queue = Promise.resolve();
    vi.stubGlobal('navigator', { locks: { request: (_name: string, callback: () => Promise<unknown>) => {
        const task = queue.then(callback);
        queue = task.then(() => undefined, () => undefined);
        return task;
    } } });
}
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

function node(id: string, charId: string): MemoryNode {
    return { id, charId, origin: 'extraction', content: '合成摘要 ' + id, room: 'living_room', tags: [], importance: 5, mood: '',
        embedded: true, createdAt: 100, lastAccessedAt: 100, accessCount: 0 };
}
const fragment = (id: string): MemoryFragment =>
    ({ id, date: '2020-01-01', summary: '合成快照', mood: 'palace', palaceMemoryId: id });
async function seed(charId: string, memories: MemoryFragment[] = []) {
    await DB.saveCharacter({ id: charId, name: '合成角色', memories } as CharacterProfile);
}

describe('receipt-scoped LINE memory management', () => {
    it('projects all states, deletes only proven nodes plus local vectors/archive, and tombstones replay', async () => {
        locks();
        const id = 'line-manager-stored';
        await seed(id, ['a','b','unrelated'].map(fragment));
        await MemoryNodeDB.saveVectorizedMany(['a','b','unrelated'].map(key => ({
            node: node(key, id), vector: { memoryId:key, charId:id, model:'fake', vector:new Float32Array([1,0]), dimensions:2 },
        })));
        await receive(row(1),scope,id,binding);
        await settle((await claim(scope,id,binding))!,'stored',['a','b']);
        await receive(row(2),scope,id,binding);
        await receive({...row(3),decision:'excluded',role:'assistant'},scope,id,binding);
        const list = await listLineConversationMemories(id);
        const stored = list.find(item => item.status === 'stored')!;
        expect(stored).toMatchObject({eventAt:51, summary:'合成摘要 a\n\n合成摘要 b', original:'【LINE 私訊・使用者引文】\n合成 LINE 原文'});
        expect(list.find(item => item.status === 'pending')?.original).toContain('合成 LINE 原文');
        expect(list.find(item => item.status === 'excluded')?.original).toBeNull();
        expect(await deleteLineConversationMemory(id,stored.id)).toBe(1);
        expect(await MemoryNodeDB.getById('a')).toBeUndefined();
        expect((await MemoryVectorDB.getAllByCharId(id)).map(v => v.memoryId)).toEqual(['unrelated']);
        expect(await MemoryNodeDB.getById('unrelated')).toBeDefined();
        expect((await DB.getCharacter(id))?.memories).toEqual([fragment('unrelated')]);
        expect(await receive(row(1,'內容變了也不重匯入'),scope,id,'rebound')).toMatchObject({inserted:false});
        expect((await receipts(id)).some(r => r.eventId === 'event-1')).toBe(false);
        const pretendRemote = ['a','b','unrelated'].map(memory_id => ({
            memory_id, char_id:id, content:'合成遠端資料', entities:[], model:'fake', similarity:1,
        })).concat([{memory_id:'foreign',char_id:'other-role',content:'不該顯示',entities:[],model:'fake',similarity:1}]);
        const remote = {supabaseUrl:'https://fixture.invalid', supabaseAnonKey:'fake', enabled:true, initialized:true};
        const request = vi.fn(async () => Response.json(pretendRemote));
        vi.stubGlobal('fetch', request);
        expect((await searchVectors(remote,[1,0],id)).map(x=>x.node.id)).toEqual(['unrelated']);
        expect((await fetchRemoteByRoom(remote,id,'living_room')).map(x=>x.id)).toEqual(['unrelated']);
        expect(request).toHaveBeenCalledTimes(2);

    });

    it('rejects stale delete-all preview, preserves the legacy cutover, and cannot replay deleted pending rows', async () => {
        locks();
        const id = 'line-manager-bulk';
        await seed(id);
        const legacyId = await DB.saveMessage({charId:id, type:'text', role:'user', content:'切換前測試', metadata:{source:'line'}});
        const cutover = {scope,cutoff:57,binding};
        await sealLineLegacyMirrors(id,cutover,()=>true);
        await receive(row(6),scope,id,binding);
        const preview = await listLineConversationMemories(id);
        await receive(row(7),scope,id,binding);
        await expect(deleteAllLineConversationMemories(id,preview.map(r=>r.id))).rejects.toThrow('清單已變更');
        const latest = await listLineConversationMemories(id);
        expect(latest.find(row => row.id === 'legacy:'+legacyId)).toMatchObject({original:'切換前測試'});
        expect(await deleteAllLineConversationMemories(id,latest.map(r=>r.id))).toBe(3);
        expect(await listLineConversationMemories(id)).toEqual([]);
        expect(await receive(row(6),scope,id,binding)).toMatchObject({inserted:false});
        expect(await claim(scope,id,binding)).toBeUndefined();
        const db = await openDB(), req=db.transaction('line_legacy_mirrors').objectStore('line_legacy_mirrors').get([id,0]);
        expect(await new Promise(resolve=>{req.onsuccess=()=>resolve(req.result);})).toMatchObject(cutover);
    });

    it('waits for the in-flight import lock and then clears all nodes written by the same receipt', async () => {
        locks();
        const id = 'line-manager-race';
        await seed(id,[fragment('race')]);
        await receive(row(8),scope,id,binding);
        const job = (await claim(scope,id,binding))!;
        const list = await listLineConversationMemories(id);
        let release!:()=>void;
        const blocker = new Promise<void>(resolve => {release=resolve;});
        const producer = navigator.locks.request(lineImportLock(SESSION_SPACE_ID,id), async () => {
            await blocker;
            await MemoryNodeDB.save(node('race',id));
            await settle(job,'stored',['race']);
        });
        const deletion = deleteLineConversationMemory(id,list[0].id);
        release();
        await producer;
        expect(await deletion).toBe(1);
        expect(await MemoryNodeDB.getById('race')).toBeUndefined();
        expect(await receive(row(8),scope,id,binding)).toMatchObject({inserted:false});
    });

    it('opts out queued rows across the current space, records raw-free receipts, and preserves a resume cutoff', async () => {
        const id = 'line-manager-opt-out';
        await receive(row(10),scope,id,binding);
        await receive(row(11),scope,id,binding,false);
        await discardPendingLineMemoryReceipts();
        const records = await receipts(id);
        expect(records).toHaveLength(2);
        expect(records.every(r=>r.state==='opted_out' && !r.text && !r.original && !r.digest)).toBe(true);
        expect(await receive(row(11),scope,id,binding,true)).toMatchObject({inserted:false});
        expect(await claim(scope,id,binding)).toBeUndefined();
        const cfg={enabled:true,workerUrl:'https://fixture.example',token:'fake',characterId:id};
        saveLineChannel({...cfg,memoryImportEnabled:false});
        saveLineChannel({...cfg,memoryImportEnabled:true});
        expect(loadLineChannel().memoryImportResumeAt).toBeGreaterThan(0);
    });

    it('excludes messages in one batch: keeps their quotes, drops their nodes, never imports them again', async () => {
        locks();
        const id = 'line-manager-exclude';
        await seed(id, ['x','kept'].map(fragment));
        await MemoryNodeDB.saveVectorizedMany(['x','kept'].map(key => ({
            node: node(key, id), vector: { memoryId:key, charId:id, model:'fake', vector:new Float32Array([1,0]), dimensions:2 },
        })));
        await receive(row(20),scope,id,binding);
        await settle((await claim(scope,id,binding))!,'stored',['x']);
        await receive(row(21,'還沒整理的原文'),scope,id,binding);
        const list = await listLineConversationMemories(id);
        const stored = list.find(r => r.status === 'stored')!, pending = list.find(r => r.status === 'pending')!;
        expect(await excludeLineConversationMemories(id, [stored.id, pending.id])).toBe(2);
        expect(await MemoryNodeDB.getById('x')).toBeUndefined();
        expect((await MemoryVectorDB.getAllByCharId(id)).map(v => v.memoryId)).toEqual(['kept']);
        expect((await DB.getCharacter(id))?.memories).toEqual([fragment('kept')]);
        const after = await listLineConversationMemories(id);
        expect(after.map(r => [r.id, r.status, r.summary])).toEqual([[pending.id,'opted_out',''],[stored.id,'opted_out','']]);
        expect(after.find(r => r.id === pending.id)?.original).toContain('還沒整理的原文');
        expect(after.find(r => r.id === stored.id)?.original).toContain('合成 LINE 原文');
        expect(await claim(scope,id,binding)).toBeUndefined();
        expect(await receive(row(21,'還沒整理的原文'),scope,id,binding)).toMatchObject({inserted:false});
        await expect(excludeLineConversationMemories(id, [stored.id])).rejects.toThrow('清單已變更');
    });

    it('undoes an exclusion: the kept quote goes back in the queue, other opted-out rows stay', async () => {
        locks();
        const id = 'line-manager-include';
        await seed(id);
        await receive(row(40,'改天再說'),scope,id,binding);
        await receive(row(41,'不想匯入的原文'),scope,id,binding,false);
        const [optedOut, pending] = (await listLineConversationMemories(id)).sort((a,b) => a.status.localeCompare(b.status));
        expect([optedOut.status, pending.status]).toEqual(['opted_out','pending']);
        await excludeLineConversationMemories(id, [pending.id]);
        expect(await claim(scope,id,binding)).toBeUndefined();
        // The row the import setting skipped has no quote, so nothing can be restored for it.
        await expect(includeLineConversationMemories(id, [optedOut.id])).rejects.toThrow('清單已變更');
        expect(await includeLineConversationMemories(id, [pending.id])).toBe(1);
        const after = await listLineConversationMemories(id);
        expect(after.find(r => r.id === pending.id)).toMatchObject({status:'pending'});
        expect(after.find(r => r.id === optedOut.id)).toMatchObject({status:'opted_out', original:null});
        const job = await claim(scope,id,binding);
        expect(job?.text).toBe('改天再說');
        await expect(includeLineConversationMemories(id, [pending.id])).rejects.toThrow('清單已變更');
    });

    it('deletes a chosen subset and leaves the rest', async () => {
        locks();
        const id = 'line-manager-subset';
        await seed(id);
        for (const n of [30,31,32]) await receive(row(n),scope,id,binding);
        const list = await listLineConversationMemories(id);
        expect(await deleteLineConversationMemories(id, [list[0].id, list[2].id])).toBe(2);
        expect((await listLineConversationMemories(id)).map(r => r.id)).toEqual([list[1].id]);
        await expect(deleteLineConversationMemories(id, [list[0].id])).rejects.toThrow('清單已變更');
    });

    it('scoped character replies: own receipt and label, and a deleted or excluded quote keeps its reply out of memory', async () => {
        locks();
        const id = 'line-manager-replies';
        await seed(id);
        const reply = (n: number) => ({ ...row(n, '角色回覆 ' + n), role: 'assistant' as const, createdAt: 60 + n });
        for (const n of [40, 41, 42]) { await receive(row(n), scope, id, binding); await receive(reply(n), scope, id, binding); }
        const list = await listLineConversationMemories(id);
        expect(list).toHaveLength(6);
        expect(list.filter(r => r.original?.startsWith('【LINE 私訊・角色回覆引文】')).map(r => r.original))
            .toEqual(expect.arrayContaining(['【LINE 私訊・角色回覆引文】\n角色回覆 40']));
        expect((await listLineChatRecord(id)).filter(r => r.speaker === 'assistant').map(r => r.text))
            .toEqual(['角色回覆 40', '角色回覆 41', '角色回覆 42']);
        const quote = (n: number) => list.find(r => r.original === '【LINE 私訊・使用者引文】\n合成 LINE 原文' && r.eventAt === 50 + n)!;
        await deleteLineConversationMemory(id, quote(40).id);
        await excludeLineConversationMemories(id, [quote(41).id]);
        const claimed: string[] = [];
        for (let job = await claim(scope, id, binding); job; job = await claim(scope, id, binding)) {
            claimed.push(job.text!); await settle(job, 'empty');
        }
        expect(claimed.sort()).toEqual(['合成 LINE 原文', '角色回覆 42'].sort());
        const states = (await receipts(id)).filter(r => r.role === 'assistant').map(r => [r.eventId, r.state]);
        expect(states).toEqual(expect.arrayContaining([['event-40', 'opted_out'], ['event-41', 'opted_out'], ['event-42', 'empty']]));
        // The replies are opted out only through their quotes, so the backup carries no exclusion of their own.
        const hash = async (key: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))]
            .map(b => b.toString(16).padStart(2, '0')).join('');
        const exported = (await exportLineMemoryTombstones())?.replay?.decisions.map(d => d[0]) ?? [];
        for (const n of [40, 41]) expect(exported).not.toContain(await hash(JSON.stringify([scope, id, 'reply', `event-${n}`])));
        expect(exported).toContain(await hash(JSON.stringify([scope, id, 'event', 'event-41'])));
    });
});

describe('LINE replay tombstones for the Worker', () => {
    it('a deleted or excluded quote uploads the hash the Worker computes; including it again takes the hash back', async () => {
        locks();
        const id = 'line-replay-tombstones';
        await seed(id);
        for (const n of [70, 71, 72]) await receive(row(n), scope, id, binding);
        const hash = async (eventId: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256',
            new TextEncoder().encode(JSON.stringify([scope, id, 'event', eventId]))))].map(b => b.toString(16).padStart(2, '0')).join('');
        const rowFor = async (n: number) => (await listLineConversationMemories(id)).find(r => r.eventAt === 50 + n)!;
        await deleteLineConversationMemory(id, (await rowFor(70)).id);
        await excludeLineConversationMemories(id, [(await rowFor(71)).id]);
        let tombstones = await readLineReplayTombstones();
        expect(tombstones).toEqual(expect.arrayContaining([await hash('event-70'), await hash('event-71')]));
        expect(tombstones).not.toContain(await hash('event-72'));
        expect(tombstones.every(t => /^[0-9a-f]{64}$/.test(t))).toBe(true);
        await includeLineConversationMemories(id, [(await rowFor(71)).id]);
        tombstones = await readLineReplayTombstones();
        expect(tombstones).toContain(await hash('event-70'));
        expect(tombstones).not.toContain(await hash('event-71'));
    });
});

describe('LINE run folding', () => {
    const r = (id: string, eventAt: number | null, kind: 'memory' | 'legacy' = 'memory'): LineConversationMemoryRow =>
        ({id, kind, status: 'stored', summary: '', eventAt, original: null});
    it('folds adjacent same-kind rows within 30 minutes and leaves gaps, kind changes and missing times apart', () => {
        const min = 60_000;
        const runs = groupLineConversationRuns([
            r('a', 100 * min), r('b', 80 * min), r('c', 51 * min), r('d', 10 * min),
            r('e', 9 * min, 'legacy'), r('f', null), r('g', 5 * min),
        ]);
        expect(runs.map(run => run.map(x => x.id))).toEqual([['a','b','c'],['d'],['e'],['f'],['g']]);
        expect(groupLineConversationRuns([])).toEqual([]);
    });

    it('私聊折疊列讀到的 LINE 紀錄只有時間、發送者和保留的原文，依時間排序', async () => {
        const id = 'line-chat-record';
        await seed(id);
        await receive(row(2, '後到的使用者訊息'),scope,id,binding);
        await receive({...row(1),decision:'excluded',role:'assistant',content:''},scope,id,binding);
        expect(await listLineChatRecord(id)).toEqual([
            expect.objectContaining({ at: 51, speaker: null, text: null, eventId: 'event-1' }),
            expect.objectContaining({ at: 52, speaker: 'user', text: '後到的使用者訊息', eventId: 'event-2' }),
        ]);
        expect(await listLineChatRecord('someone-else')).toEqual([]);
    });

    it('新版 Worker 送來的唯讀原文：角色回覆顯示原文和發送者，記憶管理仍不當成引文', async () => {
        const id = 'line-chat-dual';
        await seed(id);
        await receive({...row(1),decision:'excluded',role:'assistant',content:'',displayText:'角色在 LINE 的回覆'},scope,id,binding);
        await receive({...row(2),decision:'excluded',role:'user',content:'',displayText:'沒進記憶的使用者訊息'},scope,id,binding);
        expect(await listLineChatRecord(id)).toEqual([
            expect.objectContaining({ at: 51, speaker: 'assistant', text: '角色在 LINE 的回覆' }),
            expect.objectContaining({ at: 52, speaker: 'user', text: '沒進記憶的使用者訊息' }),
        ]);
        expect((await receipts(id)).map(r => [r.state, r.due, r.text, r.digest])).toEqual([
            ['excluded', -1, undefined, undefined], ['excluded', -1, undefined, undefined],
        ]);
        expect((await listLineConversationMemories(id)).map(r => r.original)).toEqual([null, null]);
    });
});

describe('T-53 linked withdrawal ownership preflight', () => {
    const verified = (i: number) => ({ ...row(i), replaySource: 'a'.repeat(64) });
    const formEvidence = async (job: NonNullable<Awaited<ReturnType<typeof claim>>>) =>
        ({ status: 'deleted', originKey: (await prepareLineDerivedEventOrigin(job))!.key } as const);
    it('checks exact stored receipts and their cross-scope replay links without changing memory', async () => {
        locks();
        const id = 't53-linked-preflight-good', another = '3'.repeat(64);
        await seed(id);
        await receive(verified(340), scope, id, binding);
        const first = (await claim(scope, id, binding))!;
        await MemoryNodeDB.save(node('t53-exact-340', id));
        await settle(first, 'stored', ['t53-exact-340']);
        await receive(verified(340), another, id, 'fixture-2');
        const replay = (await claim(another, id, 'fixture-2'))!;
        await MemoryNodeDB.save(node('t53-replay-340', id));
        await settle(replay, 'stored', ['t53-replay-340']);
        const before = await receipts(id);
        const job = before.find(receipt => receipt.key === first.key)!;
        const evidence = await formEvidence(job);
        expect(await preflightLineReceiverWithdrawal(job, { ...evidence, originKey: 'unverified' })).toBe('needs-reconciliation');
        expect(await preflightLineReceiverWithdrawal(job, evidence)).toBe('linked-receipts-verified');
        expect(await receipts(id)).toEqual(before);
        expect(await MemoryNodeDB.getById('t53-exact-340')).toBeDefined();
        expect(await MemoryNodeDB.getById('t53-replay-340')).toBeDefined();
    });

    it('does not authorize ambiguous or missing native ownership', async () => {
        locks();
        const id = 't53-linked-preflight-ambiguous';
        await seed(id);
        await MemoryNodeDB.save(node('t53-shared-341', id));
        for (const number of [341, 342]) {
            await receive(verified(number), scope, id, binding);
            await settle((await claim(scope, id, binding))!, 'stored', ['t53-shared-341']);
        }
        await receive(verified(343), scope, id, binding);
        await settle((await claim(scope, id, binding))!, 'stored', ['t53-missing-343']);
        const before = await receipts(id);
        for (const job of before) expect(await preflightLineReceiverWithdrawal(job, await formEvidence(job))).toBe('needs-reconciliation');
        expect(await receipts(id)).toEqual(before);
        expect(await MemoryNodeDB.getById('t53-shared-341')).toBeDefined();
    });
});

describe('T-53 stages recoverable linked withdrawal', () => {
    it('stages both kinds of existing tombstones, retains cleanup links and exposes no marker in backups', async () => {
        locks();
        const id = 't53-recoverable-stage', original = { ...row(350), replaySource: 'b'.repeat(64) };
        const linked = 't53-recoverable-stage-node';
        await seed(id, [fragment(linked)]);
        await receive(original, scope, id, binding);
        await MemoryNodeDB.save(node(linked, id));
        await settle((await claim(scope, id, binding))!, 'stored', [linked]);
        const [before] = await receipts(id);
        const origin = (await prepareLineDerivedEventOrigin(before))!;
        const evidence = { status: 'deleted', originKey: origin.key } as const;
        expect(await stageLinkedLineReceiverWithdrawal(before, evidence)).toBe('staged');
        const [staged] = await receipts(id);
        expect(staged).toMatchObject({ nodes: [linked], derivedWithdrawalOrigin: origin.key });
        expect(await stageLinkedLineReceiverWithdrawal(staged, evidence)).toBe('staged');
        expect(await receive(original, '7'.repeat(64), id, 'fixture-renewed')).toMatchObject({ deleted: true });
        expect(await MemoryNodeDB.getById(linked)).toBeDefined();
        const backup = await exportLineMemoryTombstones();
        expect(backup?.nodes).toContainEqual([id, linked]);
        expect(backup?.replay?.deleted).toContain(before.replayFingerprint);
        expect(JSON.stringify(backup)).not.toContain(origin.key);
        expect((await DB.getCharacter(id))?.memories).toContainEqual(fragment(linked));
    });

    it('rejects changed binding evidence without writing tombstones or touching native memory', async () => {
        locks();
        const id = 't53-recoverable-stale', original = { ...row(351), replaySource: 'b'.repeat(64) };
        const linked = 't53-recoverable-stale-node';
        await seed(id);
        await receive(original, scope, id, binding);
        await MemoryNodeDB.save(node(linked, id));
        await settle((await claim(scope, id, binding))!, 'stored', [linked]);
        const [current] = await receipts(id);
        const old = { ...current, binding: 'stale' };
        const evidence = { status: 'deleted', originKey: (await prepareLineDerivedEventOrigin(old))!.key } as const;
        expect(await stageLinkedLineReceiverWithdrawal(old, evidence)).toBe('needs-reconciliation');
        expect(await receipts(id)).toEqual([current]);
        const backup = await exportLineMemoryTombstones();
        expect(backup?.nodes ?? []).not.toContainEqual([id, linked]);
        expect(backup?.replay?.deleted ?? []).not.toContain(current.replayFingerprint);
        expect(await MemoryNodeDB.getById(linked)).toBeDefined();
    });
});

describe('T-53 resumes isolated native withdrawal', () => {
    async function prepare(n: number) {
        locks();
        const id = 't53-resume-native-' + n, another = '3'.repeat(64);
        const event = { ...row(n), replaySource: 'c'.repeat(64) };
        const keys = ['first', 'second', 'unrelated'].map(label => id + '-' + label);
        await seed(id, keys.map(fragment));
        await MemoryNodeDB.saveVectorizedMany(keys.map(key => ({
            node: node(key, id), vector: { memoryId:key, charId:id, model:'fake', vector:new Float32Array([1,0]), dimensions:2 },
        })));
        await receive(event, scope, id, binding);
        await settle((await claim(scope, id, binding))!, 'stored', keys.slice(0, 2));
        await receive(event, another, id, 'other-binding');
        const job = (await receipts(id)).find(receipt => receipt.scope === scope)!;
        const evidence = { status: 'deleted', originKey: (await prepareLineDerivedEventOrigin(job))!.key } as const;
        return { id, another, job, evidence, event, keys };
    }

    it('resumes after a native deletion committed, preserves the sibling until finish and leaves unrelated data', async () => {
        const { id, another, job, evidence, event, keys } = await prepare(360);
        const [first, second, unrelated] = keys;
        expect(await stageLinkedLineReceiverWithdrawal(job, evidence)).toBe('staged');
        await deleteNodeAndLinkedArchive((await MemoryNodeDB.getById(first))!, 'delete', { lineLocalVector: true });
        expect(await claim(another, id, 'other-binding')).toBeUndefined();
        const staged = await receipts(id);
        expect(staged).toHaveLength(2);
        expect(staged.every(source => source.derivedWithdrawalOrigin === evidence.originKey)).toBe(true);
        await expect(deleteLineConversationMemory(id, 'receipt:' + job.key)).rejects.toThrow('撤回尚未完成');
        expect(await MemoryNodeDB.getById(second)).toBeDefined();
        expect(await applyLinkedLineReceiverWithdrawal(job, evidence)).toBe('applied');
        expect(await receipts(id)).toEqual([]);
        expect(await MemoryNodeDB.getById(second)).toBeUndefined();
        expect(await MemoryVectorDB.getByMemoryId(second)).toBeUndefined();
        expect(await MemoryNodeDB.getById(unrelated)).toBeDefined();
        expect((await DB.getCharacter(id))?.memories).toEqual([fragment(unrelated)]);
        expect(await receive(event, another, id, 'other-binding')).toMatchObject({ deleted: true });
    });

    it('does not infer success from a missing node if the native vector or archive remains', async () => {
        const { id, job, evidence, keys } = await prepare(361);
        expect(await stageLinkedLineReceiverWithdrawal(job, evidence)).toBe('staged');
        const db = await openDB();
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction('memory_nodes', 'readwrite');
            tx.objectStore('memory_nodes').delete(keys[0]);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
        expect(await applyLinkedLineReceiverWithdrawal(job, evidence)).toBe('needs-reconciliation');
        expect(await MemoryNodeDB.getById(keys[1])).toBeDefined();
        expect(await MemoryVectorDB.getByMemoryId(keys[0])).toBeDefined();
        expect((await receipts(id)).find(receipt => receipt.key === job.key)?.nodes).toEqual(keys.slice(0, 2));
    });
});
