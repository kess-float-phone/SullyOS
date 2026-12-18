import { describe, expect, it, vi } from 'vitest';
import { excludeLineMemoryReceipt, finishLineDerivedCommand, includeLineMemoryReceipt,
  pendingLineDerivedCommands, pinLineDerivedRevision, receipts, receive, removeLineMemoryReceipt } from './lineReceipts';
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
