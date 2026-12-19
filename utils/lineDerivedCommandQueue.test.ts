import { describe, expect, it, vi } from 'vitest';
import { applyUnclaimedLineReceiverExclusion, applyUnclaimedLineReceiverWithdrawal, excludeLineMemoryReceipt, finishLineDerivedCommand, includeLineMemoryReceipt,
  pendingLineDerivedCommands, pinLineDerivedRevision, receipts, receive, removeLineMemoryReceipt,
  restoreUnclaimedLineReceiverExclusion, retainLineMemoryReplayBackup } from './lineReceipts';
import { spaceDatabaseName } from './userSpaces';
import { lineDerivedBindingDigest, prepareLineDerivedCommand } from './lineDerivedCommandQueue';
import { observeLineDerivedRevision } from './lineDerivedCommandTransport';
import type { LineChannelConfig } from './lineChannel';

const scope = '1'.repeat(64), binding = 'synthetic-binding-must-not-persist-in-queue';
const fixture = (n: number, role: 'user' | 'assistant' = 'user') => ({
  id: n, eventId: 'source-' + n, role, decision: 'owner-text' as const, content: 'synthetic private quote',
  createdAt: n, lineUserId: 'fixture', replaySource: 'a'.repeat(64),
});
const options = { stageDerivedCommand: true } as const;
const queued = async (charId: string) => (await pendingLineDerivedCommands()).filter(c => c.charId === charId);

describe('T-53 local receipt command outbox', () => {
  it('persists only origin and intent, not text or raw local binding; ignores late ACKs', async () => {
    const id = 't53-command-outbox-1';
    await receive(fixture(1), scope, id, binding);
    const original = (await receipts(id))[0];
    await excludeLineMemoryReceipt(original, options);
    const [first] = await queued(id);
    expect(first).toMatchObject({ action: 'exclude', state: 'pending', eventId: 'source-1',
      bindingDigest: await lineDerivedBindingDigest(binding) });
    expect(JSON.stringify(first)).not.toContain(binding);
    expect(JSON.stringify(first)).not.toContain('synthetic private quote');
    const excluded = (await receipts(id))[0];
    await includeLineMemoryReceipt(excluded, options);
    const [latest] = await queued(id);
    expect(latest).toMatchObject({ action: 'restore', state: 'pending' });
    expect(latest.nonce).not.toBe(first.nonce);
    await finishLineDerivedCommand(first, 'synced');
    expect(await queued(id)).toEqual([latest]);
    await finishLineDerivedCommand(latest, 'retry');
    expect(await queued(id)).toEqual([latest]);
    await finishLineDerivedCommand(latest, 'synced');
    expect(await queued(id)).toEqual([]);
  });

  it('atomically stages the permanent intent, pauses on conflict, and leaves a different scope or space alone', async () => {
    const id = 't53-command-outbox-2', other = '2'.repeat(64);
    await receive(fixture(2), scope, id, binding);
    await receive(fixture(3), other, id, 'new-local-binding');
    const find = async () => (await receipts(id)).find(r => r.scope === scope)!;
    const before = await find();
    await excludeLineMemoryReceipt(before, options);
    const [old] = await queued(id);
    await expect(removeLineMemoryReceipt(before, options)).rejects.toThrow();
    expect(await queued(id)).toEqual([old]);
    await removeLineMemoryReceipt(await find(), options);
    const [gone] = await queued(id);
    expect(gone.action).toBe('delete');
    expect((await receipts(id)).map(r => r.scope)).toEqual([other]);
    await finishLineDerivedCommand(old, 'needs-confirmation');
    await finishLineDerivedCommand(gone, 'synced');
    expect(await queued(id)).toMatchObject([{ action: 'delete', scope, state: 'needs-confirmation' }]);
    expect(await pendingLineDerivedCommands('u_t53-unrelated-space')).toEqual([]);
  });

  it('persists the first revision under the exact nonce, without refreshing or leaking to a superseding intent', async () => {
    const id = 't53-pin-revision';
    await receive(fixture(6), scope, id, binding);
    await excludeLineMemoryReceipt((await receipts(id))[0], options);
    const [first] = await queued(id);
    expect(await pinLineDerivedRevision(first, -1)).toBeNull();
    expect(await pinLineDerivedRevision(first, 7, 'u_t53-wrong-origin')).toBeNull();
    const attempts = await Promise.all([pinLineDerivedRevision(first, 7), pinLineDerivedRevision(first, 8)]);
    expect(attempts).toEqual([{ ...first, expectedRevision: 7 }, null]);
    expect(await queued(id)).toEqual([{ ...first, expectedRevision: 7 }]);
    expect(await pinLineDerivedRevision(first, 7)).toEqual({ ...first, expectedRevision: 7 });
    await finishLineDerivedCommand(first, 'retry');
    expect(await queued(id)).toEqual([{ ...first, expectedRevision: 7 }]);
    await includeLineMemoryReceipt((await receipts(id))[0], options);
    const [latest] = await queued(id);
    expect(latest.expectedRevision).toBeUndefined();
    expect(await pinLineDerivedRevision(first, 7)).toBeNull();
    await finishLineDerivedCommand(latest, 'needs-confirmation');
    expect(await pinLineDerivedRevision(latest, 9)).toBeNull();
  });

  it('stages only the observed event and action revision atomically with the local receipt choice', async () => {
    const id = 't53-reviewed-revision';
    await receive(fixture(10), scope, id, binding);
    await receive(fixture(11), scope, id, binding);
    const current = await receipts(id);
    const target = current.find(r => r.eventId === 'source-10')!;
    const other = current.find(r => r.eventId === 'source-11')!;
    const intent = (await prepareLineDerivedCommand(target, 'exclude'))!;
    const protocol = 'line-derived-command-v1';
    const config = { enabled: true, workerUrl: 'https://fixture.invalid', characterId: id, token: 'fixture' } as LineChannelConfig;
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, lineDerivedCommandProtocol: protocol,
        lineSourceScope: scope, bindingVersion: 'b'.repeat(64) }))
      .mockResolvedValueOnce(Response.json({ ok: true, protocol, lineSourceScope: scope,
        eventId: intent.eventId, revision: 19, excluded: false }));
    const observation = await observeLineDerivedRevision(intent, () => ({ config, localBinding: binding }), async () => true, fetcher);
    expect(observation.status).toBe('observed');
    if (observation.status !== 'observed') throw Error('fixture must observe');
    const reviewed = { ...options, reviewedRevision: observation.review };
    await expect(excludeLineMemoryReceipt(other, reviewed)).rejects.toThrow();
    expect(await queued(id)).toEqual([]);
    expect(await receipts(id)).toEqual(current);
    await excludeLineMemoryReceipt(target, reviewed);
    expect(await queued(id)).toEqual([{ ...intent, expectedRevision: 19 }]);
    expect((await receipts(id)).find(r => r.eventId === 'source-10')?.state).toBe('opted_out');
    await expect(includeLineMemoryReceipt((await receipts(id)).find(r => r.eventId === 'source-10')!, reviewed)).rejects.toThrow();
    expect(await queued(id)).toEqual([{ ...intent, expectedRevision: 19 }]);
    await expect(excludeLineMemoryReceipt(target, reviewed)).rejects.toThrow();
    await includeLineMemoryReceipt((await receipts(id)).find(r => r.eventId === 'source-10')!);
    const cycled = (await receipts(id)).find(r => r.eventId === 'source-10')!;
    expect(cycled.state).toBe(target.state);
    await expect(excludeLineMemoryReceipt(cycled, reviewed)).rejects.toThrow();
    expect((await receipts(id)).find(r => r.eventId === 'source-10')).toEqual(cycled);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('upgrades a version-3 receipt database without dropping existing rows', async () => {
    const space = 'u_t53-v3-upgrade', name = spaceDatabaseName('SullyLineInbox', space);
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(name, 3);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('receipts', { keyPath: 'key' }).put({ key: 'old', state: 'stored' });
        for (const store of ['deletedReceiptIds', 'deletedMemoryNodeIds', 'lineReplayDecisions']) {
          req.result.createObjectStore(store);
        }
      };
      req.onsuccess = () => { req.result.close(); resolve(); };
      req.onerror = () => reject(req.error);
    });
    expect(await pendingLineDerivedCommands(space)).toEqual([]);
    const old = await new Promise((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const req = db.transaction('receipts').objectStore('receipts').get('old');
        req.onsuccess = () => { db.close(); resolve(req.result); };
        req.onerror = () => { db.close(); reject(req.error); };
      };
    });
    expect(old).toEqual({ key: 'old', state: 'stored' });
  });

  it('does not invent a remote command for assistant quotes or existing callers', async () => {
    const id = 't53-command-outbox-3';
    await receive(fixture(4, 'assistant'), scope, id, binding);
    await receive(fixture(5), scope, id, binding);
    const current = await receipts(id);
    await excludeLineMemoryReceipt(current.find(r => r.role === 'assistant')!, options);
    await removeLineMemoryReceipt(current.find(r => r.role !== 'assistant')!);
    expect(await queued(id)).toEqual([]);
  });
});


describe('T-53 isolated receiver applies an unclaimed exclusion', () => {
  it('retains the exact quote, records the version once and never queues an outbound echo', async () => {
    const id = 't53-receiver-apply';
    await receive(fixture(30), scope, id, binding);
    await receive(fixture(31), scope, id, binding);
    const before = await receipts(id);
    const row = before.find(r => r.eventId === 'source-30')!;
    const other = before.find(r => r.eventId === 'source-31')!;
    const origin = (await prepareLineDerivedCommand(row, 'exclude'))!;
    const decision = { status: 'observed', originKey: origin.key, revision: 2, excluded: true } as const;
    expect(await applyUnclaimedLineReceiverExclusion(other, decision)).toBe('needs-reconciliation');
    expect(await applyUnclaimedLineReceiverExclusion(row, decision)).toBe('applied');
    const after = await receipts(id);
    expect(after.find(r => r.eventId === other.eventId)).toEqual(other);
    expect(after.find(r => r.eventId === row.eventId)).toMatchObject({
      state: 'opted_out', original: row.text, derivedReceiverExclusion: { revision: 2, localRevision: 1 },
    });
    expect(await applyUnclaimedLineReceiverExclusion(row, { ...decision, revision: 1 })).toBe('unchanged');
    await includeLineMemoryReceipt(after.find(r => r.eventId === row.eventId)!);
    const restored = (await receipts(id)).find(r => r.eventId === row.eventId)!;
    expect(await applyUnclaimedLineReceiverExclusion(restored, decision)).toBe('needs-reconciliation');
    expect((await receipts(id)).find(r => r.eventId === row.eventId)).toEqual(restored);
    expect(await queued(id)).toEqual([]);
  });

  it('cannot override a pending local decision or infer an exclusion from revision zero', async () => {
    const id = 't53-receiver-local-wins';
    await receive(fixture(32), scope, id, binding);
    const row = (await receipts(id))[0];
    const origin = (await prepareLineDerivedCommand(row, 'exclude'))!;
    const decision = { status: 'observed', originKey: origin.key, revision: 1, excluded: true } as const;
    expect(await applyUnclaimedLineReceiverExclusion(row, { ...decision, revision: 0 })).toBe('needs-reconciliation');
    await excludeLineMemoryReceipt(row, options);
    await includeLineMemoryReceipt((await receipts(id))[0], options);
    const [pending] = await queued(id);
    const fresh = (await receipts(id))[0];
    expect(await applyUnclaimedLineReceiverExclusion(fresh, decision)).toBe('needs-reconciliation');
    expect(await receipts(id)).toEqual([fresh]);
    expect(await queued(id)).toEqual([pending]);
  });
});

describe('T-53 guarded receiver restore', () => {
  async function isolate(n: number) {
    const id = 't53-guarded-restore-' + n;
    await receive(fixture(n), scope, id, binding);
    const before = (await receipts(id))[0];
    const origin = (await prepareLineDerivedCommand(before, 'exclude'))!;
    const decision = { status: 'observed', originKey: origin.key, revision: 4, excluded: true } as const;
    expect(await applyUnclaimedLineReceiverExclusion(before, decision)).toBe('applied');
    return { id, row: (await receipts(id))[0], restore: { ...decision, revision: 5, excluded: false as const } };
  }

  it('restores only a newer exact remote decision to the normal pending queue, with no echo', async () => {
    const { id, row, restore } = await isolate(33);
    expect(await restoreUnclaimedLineReceiverExclusion(row, { ...restore, revision: 4 })).toBe('unchanged');
    expect(await restoreUnclaimedLineReceiverExclusion(row, { ...restore, originKey: 'different' })).toBe('needs-reconciliation');
    expect(await receipts(id)).toEqual([row]);
    expect(await restoreUnclaimedLineReceiverExclusion(row, restore)).toBe('applied');
    const [restored] = await receipts(id);
    expect(restored).toMatchObject({ state: 'pending', text: row.original, attempts: 0, due: 0 });
    expect(restored.nodes).toBeUndefined();
    expect(await restoreUnclaimedLineReceiverExclusion(row, restore)).toBe('needs-reconciliation');
    expect(await receipts(id)).toEqual([restored]);
    expect(await queued(id)).toEqual([]);
  });

  it('never clears a newer backup exclusion or a permanent tombstone', async () => {
    const backup = await isolate(34);
    const removed = await isolate(35);
    const hash = backup.row.replayFingerprint!;
    await retainLineMemoryReplayBackup({ deleted: [removed.row.replayFingerprint!],
      decisions: [[hash, backup.row.derivedReceiverExclusion!.replayRevisions![1] + 1, true]] });
    for (const { id, row, restore } of [backup, removed]) {
      expect(await restoreUnclaimedLineReceiverExclusion(row, restore)).toBe('needs-reconciliation');
      expect(await receipts(id)).toEqual([row]);
      expect(await queued(id)).toEqual([]);
    }
  });

  it('never undoes newer local choices that return the same quote to opted out', async () => {
    const { id, row, restore } = await isolate(36);
    await includeLineMemoryReceipt(row);
    await excludeLineMemoryReceipt((await receipts(id))[0], options);
    const [local] = await receipts(id);
    expect(await restoreUnclaimedLineReceiverExclusion(local, restore)).toBe('needs-reconciliation');
    expect(await receipts(id)).toEqual([local]);
    expect(await queued(id)).toMatchObject([{ action: 'exclude' }]);
  });
});

describe('T-53 guarded unclaimed receiver withdrawal', () => {
  const otherScope = '3'.repeat(64);
  it('records both existing tombstones, blocks replay and does not queue an outbound command', async () => {
    const id = 't53-receiver-withdraw-1';
    await receive(fixture(40), scope, id, binding);
    await receive(fixture(41), scope, id, binding);
    const [row, neighbor] = await receipts(id);
    const origin = (await prepareLineDerivedCommand(row, 'delete'))!;
    const withdrawal = { status: 'deleted', originKey: origin.key } as const;
    expect(await applyUnclaimedLineReceiverWithdrawal(neighbor, withdrawal)).toBe('needs-reconciliation');
    expect(await applyUnclaimedLineReceiverWithdrawal(row, withdrawal)).toBe('applied');
    expect(await applyUnclaimedLineReceiverWithdrawal(row, withdrawal)).toBe('unchanged');
    expect(await receive(fixture(40), scope, id, binding)).toMatchObject({ deleted: true });
    expect(await receive(fixture(40), otherScope, id, 'fixture-rebinding')).toMatchObject({ deleted: true });
    expect(await receipts(id)).toEqual([neighbor]);
    expect(await queued(id)).toEqual([]);
  });

  it('defers an existing replay and does not overwrite a pending local choice', async () => {
    const id = 't53-receiver-withdraw-2';
    await receive(fixture(42), scope, id, binding);
    await receive(fixture(42), otherScope, id, 'fixture-rebinding');
    const before = await receipts(id);
    const row = before.find(item => item.scope === scope)!;
    const origin = (await prepareLineDerivedCommand(row, 'delete'))!;
    expect(await applyUnclaimedLineReceiverWithdrawal(row, { status: 'deleted', originKey: origin.key }))
      .toBe('needs-reconciliation');
    expect(await receipts(id)).toEqual(before);
    const local = 't53-receiver-withdraw-3';
    await receive(fixture(43), scope, local, binding);
    const [initial] = await receipts(local);
    await excludeLineMemoryReceipt(initial, options);
    await includeLineMemoryReceipt((await receipts(local))[0], options);
    const [pending] = await queued(local);
    const [fresh] = await receipts(local);
    expect(await applyUnclaimedLineReceiverWithdrawal(fresh, { status: 'deleted', originKey: pending.key }))
      .toBe('needs-reconciliation');
    expect(await receipts(local)).toEqual([fresh]);
    expect(await queued(local)).toEqual([pending]);
  });
});
