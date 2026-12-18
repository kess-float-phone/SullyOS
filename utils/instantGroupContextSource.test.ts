import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { unpackInstantGroupContext } from './instantGroupContext';
import { prepareInstantGroupContextFromDb } from './instantGroupContextSource';
import {
  commitGroupChange, editGroupJournal, GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL,
} from './groupChat/groupLifecycle';

const group = {
  id: 'g', name: '群聊', members: ['a', 'b'], createdAt: 1, replyMode: 'roundRobin', archivedThroughMessageId: 1,
};
const scope = { owner: 'o', workerUrl: 'https://fixture.invalid', generation: 8, spaceId: 'local-a' };
const options = { groupId: 'g', baseVersion: 'v1', rosterOrder: ['b', 'a'], historyLimit: 30 };

async function fixture() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('group-source-' + crypto.randomUUID());
    req.onupgradeneeded = () => {
      req.result.createObjectStore(GROUP_PROFILE_STORE, { keyPath: 'id' });
      req.result.createObjectStore(ISOLATED_GROUP_JOURNAL, { keyPath: 'key' });
      req.result.createObjectStore('characters', { keyPath: 'id' });
      req.result.createObjectStore('messages', { keyPath: 'id' }).createIndex('groupId', 'groupId');
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  await commitGroupChange(db, { kind: 'save', group }, scope);
  const sync = () => editGroupJournal(db, scope, 'g', current => ({
    entry: { ...current, syncedRevision: current.localRevision, baseVersion: 'v1' }, result: true,
  }));
  await sync();
  const write = (groupId: string | undefined, id: number, content: string, type = 'text') =>
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction('messages', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore('messages').put({ id, groupId, role: 'user', timestamp: id, content, type, metadata: { raw: 'NO_METADATA' } });
    });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('characters', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.objectStore('characters').put({ id: 'a', name: '甲', apiKey: 'NO_SECRET' });
    tx.objectStore('characters').put({ id: 'b', name: '乙', memories: 'NO_MEMORY' });
  });
  await Promise.all([write('g', 1, 'ARCHIVE'), write('g', 2, '群內早安'), write('g', 3, '下一句'),
    write('g-other', 4, 'OTHER_GROUP'), write(undefined, 5, 'PRIVATE_LINE')]);
  const binding = { db, scope, deployment: 'd', epoch: 'fresh' };
  return { db, binding, current: () => binding, sync, write };
}

describe('T-12 scoped group context source reads', () => {
  it('reads indexed group history, archive boundary and persisted reply mode without private rows', async () => {
    const f = await fixture();
    try {
      const result = await prepareInstantGroupContextFromDb(f.current, options);
      if (result.code !== 'packed') throw Error(result.code);
      expect(result.localRevision).toBeTruthy();
      expect(result.packed).not.toMatch(/ARCHIVE|OTHER_GROUP|PRIVATE_LINE|NO_SECRET|NO_MEMORY|NO_METADATA/);
      expect(unpackInstantGroupContext(result.packed, { deployment: 'd', owner: 'o', groupId: 'g', baseVersion: 'v1' }))
        .toMatchObject({ code: 'accepted', context: {
          mode: 'round_robin', members: [{ id: 'b', name: '乙' }, { id: 'a', name: '甲' }],
          lines: [{ id: 2, text: '群內早安' }, { id: 3, text: '下一句' }],
        } });
    } finally { f.db.close(); }
  });
  it('fails closed for stale revisions, changed roster, and unsynchronized local mutation', async () => {
    const f = await fixture();
    try {
      expect(await prepareInstantGroupContextFromDb(f.current, { ...options, baseVersion: 'old' })).toEqual({ code: 'stale' });
      expect(await prepareInstantGroupContextFromDb(f.current, { ...options, rosterOrder: ['b', 'c'] })).toEqual({ code: 'stale' });
      await commitGroupChange<typeof group & { htmlModeEnabled?: boolean }>(f.db, { kind: 'update', id: 'g', updates: { name: '更新' } }, scope);
      expect(await prepareInstantGroupContextFromDb(f.current, options)).toEqual({ code: 'stale' });
      await commitGroupChange(f.db, { kind: 'delete', id: 'g' }, scope);
      expect(await prepareInstantGroupContextFromDb(f.current, options)).toEqual({ code: 'stale' });
    } finally { f.db.close(); }
  });
  it('drops an in-flight result on user, deployment, or round-trip session replacement', async () => {
    const f = await fixture();
    try {
      for (const replacement of [
        { ...f.binding, scope: { ...scope, spaceId: 'local-b' } },
        { ...f.binding, deployment: 'different' },
        { ...f.binding, epoch: 'A-B-A' },
      ]) {
        let current = f.binding;
        const pending = prepareInstantGroupContextFromDb(() => current, options);
        current = replacement;
        expect(await pending).toEqual({ code: 'stale' });
      }
    } finally { f.db.close(); }
  });
  it('does not silently downgrade an HTML-mode group or a media turn to text', async () => {
    const f = await fixture();
    try {
      await f.write('g', 6, 'IMAGE', 'image');
      expect(await prepareInstantGroupContextFromDb(f.current, options)).toEqual({ code: 'unsupported' });
      await commitGroupChange<typeof group & { htmlModeEnabled?: boolean }>(f.db, { kind: 'update', id: 'g', updates: { htmlModeEnabled: true } }, scope);
      await f.sync();
      expect(await prepareInstantGroupContextFromDb(f.current, options)).toEqual({ code: 'unsupported' });
    } finally { f.db.close(); }
  });
  it('takes the native latest window without reading another group; refuses oversized windows', async () => {
    const f = await fixture();
    try {
      const latest = await prepareInstantGroupContextFromDb(f.current, { ...options, historyLimit: 1 });
      if (latest.code !== 'packed') throw Error(latest.code);
      expect(JSON.parse(latest.packed).lines).toEqual([{ id: 3, time: 3, role: 'user', charId: null, text: '下一句' }]);
      await Promise.all(Array.from({ length: 121 }, (_, i) => f.write('g', i + 20, '文字')));
      expect(await prepareInstantGroupContextFromDb(f.current, { ...options, historyLimit: 5000 })).toEqual({ code: 'too_large' });
    } finally { f.db.close(); }
  });
});
