import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { dispatchIsolatedGroupOutbox, replayInstantGroupOutbox } from './instantGroupOutboxReplay';
import { commitGroupChange, editGroupJournal, GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL } from './groupChat/groupLifecycle';

const group = { id: 'g', name: '群', members: ['a', 'b'], createdAt: 100 };
const sourceScope = { owner: 'o', spaceId: 's', workerUrl: 'https://fixture.invalid', generation: 1 };

async function anchorDigest(text = '合成使用者訊息') {
  const bytes = new TextEncoder().encode(JSON.stringify([1, 100, 'user', null, text]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
}

async function delivery(seq = 1, messages = [
  { charId: 'a', content: '甲說話', ordinal: 1 },
  { charId: 'b', content: '乙說話', ordinal: 2 },
]) {
  const roundId = crypto.randomUUID();
  const deployment = 'd';
  const id = `instant-group:v1:${JSON.stringify([deployment, 'g', roundId])}`;
  return { id, createdAt: 200, payload: {
    resultKind: 'instant-group-text', protocolVersion: 1, groupId: 'g', roundId, deployment, baseVersion: 'v',
    groupSeq: seq, anchor: { id: 1, time: 100, digest: await anchorDigest() },
    messages, messageId: id, taskUuid: roundId, messageIndex: 1, totalMessages: 1,
  } };
}

async function fixture() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('instant-group-replay-' + crypto.randomUUID());
    req.onupgradeneeded = () => {
      req.result.createObjectStore(GROUP_PROFILE_STORE, { keyPath: 'id' });
      req.result.createObjectStore(ISOLATED_GROUP_JOURNAL, { keyPath: 'key' });
      req.result.createObjectStore('messages', { keyPath: 'id', autoIncrement: true }).createIndex('groupId', 'groupId');
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  await commitGroupChange(db, { kind: 'save', group }, sourceScope);
  await editGroupJournal(db, sourceScope, 'g', entry => ({
    result: true, entry: { ...entry, syncedRevision: entry.localRevision, baseVersion: 'v' },
  }));
  const write = (msg: Record<string, unknown>) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction('messages', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.objectStore('messages').add(msg);
  });
  await write({ id: 1, groupId: 'g', content: '合成使用者訊息', role: 'user', timestamp: 100, type: 'text' });
  await write({ id: 2, charId: 'a', content: 'private control', role: 'assistant', timestamp: 105, type: 'text' });
  const read = (store = 'messages') => new Promise<any[]>((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const binding = { db, scope: { ...sourceScope }, deployment: 'd', epoch: 'one' };
  return { db, read, write, binding, current: () => binding };
}

describe('T-12 isolated App replay and native ACK boundary', () => {
  it('sends ACK only after every scoped bubble is committed, and failed ACK retries without new messages', async () => {
    const f = await fixture();
    try {
      const packet = await delivery();
      const ack = vi.fn(async () => {
        expect((await f.read()).map(x => x.content)).toEqual(['合成使用者訊息', 'private control', '甲說話', '乙說話']);
        if (ack.mock.calls.length === 1) throw Error('synthetic ACK transport error');
      });
      expect(await replayInstantGroupOutbox(f.current, packet, ack)).toEqual({ code: 'applied', ack: 'pending' });
      const wrapped = { ...packet, payload: { ...packet.payload, messageKind: 'result' } };
      expect(await replayInstantGroupOutbox(f.current, wrapped, ack)).toEqual({ code: 'already_applied', ack: 'confirmed' });
      expect(ack).toHaveBeenCalledTimes(2);
      expect(ack).toHaveBeenCalledWith([packet.id], f.binding);
      const corrupt = { ...packet, payload: { ...packet.payload, messages: [{ charId: 'a', content: '更換原有結果', ordinal: 1 }] } };
      expect(await replayInstantGroupOutbox(f.current, corrupt, ack)).toEqual({ code: 'conflict' });
      expect(ack).toHaveBeenCalledTimes(2);
    } finally { f.db.close(); }
  });

  it('retains an ACKable marker even for a silent round and de-dupes concurrent device callbacks', async () => {
    const f = await fixture();
    try {
      const packet = await delivery(1, []);
      const ack = vi.fn(async () => {});
      const both = await Promise.all([
        replayInstantGroupOutbox(f.current, packet, ack), replayInstantGroupOutbox(f.current, packet, ack),
      ]);
      expect(both.map(x => x.code).sort()).toEqual(['already_applied', 'applied']);
      expect(await f.read()).toHaveLength(2);
      const older = await delivery(1);
      expect(await replayInstantGroupOutbox(f.current, older, ack)).toEqual({ code: 'conflict' });
    } finally { f.db.close(); }
  });

  it('rejects stale group scope, forged anchors, unsupported output and intervening foreground messages', async () => {
    const f = await fixture();
    try {
      const ack = vi.fn(async () => {});
      const packet = await delivery();
      const forged = { ...packet, payload: { ...packet.payload, anchor: { ...packet.payload.anchor, digest: '0'.repeat(64) } } };
      expect(await replayInstantGroupOutbox(f.current, forged, ack)).toEqual({ code: 'conflict' });
      const misrouted = { ...packet, payload: { ...packet.payload, messageKind: 'content' } };
      expect(await replayInstantGroupOutbox(f.current, misrouted, ack)).toEqual({ code: 'invalid' });
      expect(await replayInstantGroupOutbox(() => ({ ...f.binding, deployment: 'foreign' }), packet, ack)).toEqual({ code: 'invalid' });
      const unsupported = await delivery(1, [{ charId: 'a', content: '[[PRIVATE: private]]', ordinal: 1 }]);
      expect(await replayInstantGroupOutbox(f.current, unsupported, ack)).toEqual({ code: 'invalid' });
      await f.write({ groupId: 'g', role: 'user', type: 'text', timestamp: 201, content: '前景已有新發言' });
      expect(await replayInstantGroupOutbox(f.current, packet, ack)).toEqual({ code: 'conflict' });
      expect(ack).not.toHaveBeenCalled();
      expect(await f.read()).toHaveLength(3);
    } finally { f.db.close(); }
  });

  it('rolls back both stage markers and bubbles on a failed local transaction, with no ACK', async () => {
    const f = await fixture();
    try {
      const packet = await delivery();
      const ack = vi.fn(async () => {});
      const add = IDBObjectStore.prototype.add;
      const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) {
        const request = add.call(this, value, key);
        if (this.name === 'messages' && value?.metadata?.ordinal === 2) {
          request.addEventListener('success', () => this.transaction.abort());
        }
        return request;
      });
      try {
        expect(await replayInstantGroupOutbox(f.current, packet, ack)).toEqual({ code: 'failed' });
      } finally { spy.mockRestore(); }
      expect(ack).not.toHaveBeenCalled();
      expect(await f.read()).toHaveLength(2);
      expect(await f.read(ISOLATED_GROUP_JOURNAL)).toHaveLength(1);
      expect(await replayInstantGroupOutbox(f.current, packet, ack)).toEqual({ code: 'applied', ack: 'confirmed' });
    } finally { f.db.close(); }
  });

  it('ignores an outbox callback whose session epoch changed while awaiting IndexedDB', async () => {
    const f = await fixture();
    try {
      const packet = await delivery();
      const ack = vi.fn(async () => {});
      const running = replayInstantGroupOutbox(f.current, packet, ack);
      f.binding.epoch = 'other';
      expect(await running).toEqual({ code: 'unavailable' });
      expect(ack).not.toHaveBeenCalled();
      expect(await f.read()).toHaveLength(2);
    } finally { f.db.close(); }
  });
});


async function nativeEntry() {
  const packet = await delivery();
  return {
    messageId: packet.id, createdAt: packet.createdAt, taskUuid: packet.payload.roundId,
    messageIndex: 1, totalMessages: 1, push: { ...packet.payload, messageKind: 'result' },
  };
}

describe('native group pull stays bound to the authenticated source', () => {
  it('uses the original client after commit and retries a negative ACK without duplicating bubbles', async () => {
    const f = await fixture();
    try {
      const packet = await nativeEntry();
      const ackOutbox = vi.fn(async () => {
        expect(await f.read()).toHaveLength(4);
        return { success: ackOutbox.mock.calls.length > 1 };
      });
      const source = { ...f.binding, ackOutbox };
      expect(await dispatchIsolatedGroupOutbox(packet, source, () => source)).toEqual({ code: 'applied', ack: 'pending' });
      expect(await dispatchIsolatedGroupOutbox(packet, source, () => source)).toEqual({ code: 'already_applied', ack: 'confirmed' });
      expect(ackOutbox).toHaveBeenNthCalledWith(2, [packet.messageId]);
    } finally { f.db.close(); }
  });

  it.each(['account', 'worker', 'epoch'] as const)('cannot ACK a result after a %s switch at transaction completion', async switchKind => {
    const f = await fixture();
    try {
      const packet = await nativeEntry();
      const oldAck = vi.fn(async () => ({ success: true }));
      const newAck = vi.fn(async () => ({ success: true }));
      const source = { ...f.binding, ackOutbox: oldAck };
      const other = {
        ...source, ackOutbox: newAck, epoch: switchKind === 'epoch' ? 'new-epoch' : source.epoch,
        scope: { ...source.scope, ...(switchKind === 'account' ? { owner: 'another' } : {}),
          ...(switchKind === 'worker' ? { workerUrl: 'https://other.invalid' } : {}) },
      };
      let active = source;
      const transaction = f.db.transaction.bind(f.db);
      const spy = vi.spyOn(f.db, 'transaction').mockImplementation((storeNames, mode, options) => {
        const tx = transaction(storeNames, mode, options);
        if (mode === 'readwrite') tx.addEventListener('complete', () => { active = other; });
        return tx;
      });
      try {
        expect(await dispatchIsolatedGroupOutbox(packet, source, () => active)).toEqual({ code: 'applied', ack: 'pending' });
      } finally { spy.mockRestore(); }
      expect(oldAck).not.toHaveBeenCalled();
      expect(newAck).not.toHaveBeenCalled();
      expect(await dispatchIsolatedGroupOutbox(packet, source, () => active)).toEqual({ code: 'unavailable' });
      expect(await f.read()).toHaveLength(4);
    } finally { f.db.close(); }
  });

  it('leaves other routes untouched and rejects inconsistent native metadata before any writes', async () => {
    const f = await fixture();
    try {
      const packet = await nativeEntry();
      const ackOutbox = vi.fn(async () => ({ success: true }));
      const source = { ...f.binding, ackOutbox };
      for (const push of [{ messageKind: 'content' }, { messageKind: 'result', resultKind: 'other' }]) {
        expect(await dispatchIsolatedGroupOutbox({ ...packet, push }, source, () => source)).toEqual({ code: 'not_group' });
      }
      expect(await dispatchIsolatedGroupOutbox({ ...packet, taskUuid: 'wrong' }, source, () => source)).toEqual({ code: 'invalid' });
      expect(ackOutbox).not.toHaveBeenCalled();
      expect(await f.read()).toHaveLength(2);
    } finally { f.db.close(); }
  });
});
