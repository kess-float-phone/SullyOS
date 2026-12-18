import 'fake-indexeddb/auto';
import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
import { ReiClient } from '@rei-standard/amsg-client';
import { DB } from '../db';
import type { GroupProfile } from '../../types';
import { createInstantGroupAdmission, INSTANT_GROUP_ADMISSION_SCHEMA } from '../../worker/amsg/src/instantGroupAdmission';
import workerFetch from '../../worker/amsg/src/index';
import { groupDirectoryScope, type GroupDirectoryScope } from './groupDirectoryProtocol';
import { syncGroupDirectory, type GroupDirectorySession } from './groupDirectorySync';
import { commitGroupChange, editGroupJournal, GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL, ISOLATED_GROUP_PENDING, pendingGroupDirectoryIds } from './groupLifecycle';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const scope = groupDirectoryScope('default', { userId: 'fixture-owner', workerUrl: 'https://fixture.example', initializedAt: 8 })!;
const makeGroup = (id: string): GroupProfile => ({ id, name: 'Local fixture name', members: ['synthetic-character'], createdAt: 1 });
type Send = GroupDirectorySession['send'];

function isolatedDb(uniqueDesired = false): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(`group-directory-fixture-${crypto.randomUUID()}`);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(GROUP_PROFILE_STORE, { keyPath: 'id' });
      const journal = req.result.createObjectStore(ISOLATED_GROUP_JOURNAL, { keyPath: 'key' });
      journal.createIndex(ISOLATED_GROUP_PENDING, ['scopeKey', 'needsSync']);
      if (uniqueDesired) journal.createIndex('fixture-limit', 'desired', { unique: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function authority() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(INSTANT_GROUP_ADMISSION_SCHEMA);
  const prepare = (sql: string, args: unknown[] = []): any => ({
    bind: (...values: unknown[]) => prepare(sql, values),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    batchResult: () => ({ results: sqlite.prepare(sql).all(...args) }),
  });
  const db = { prepare, batch: async (statements: ReturnType<typeof prepare>[]) => {
    sqlite.exec('BEGIN');
    try {
      const results = statements.map(stmt => stmt.batchResult());
      sqlite.exec('COMMIT');
      return results;
    } catch (e) {
      sqlite.exec('ROLLBACK');
      throw e;
    }
  } };
  return {
    sqlite, db,
    authenticate(binding: GroupDirectoryScope): GroupDirectorySession {
      const server = createInstantGroupAdmission(db, { deployment: binding.workerUrl, masterKey: 'f'.repeat(64) });
      return {
        scope: { ...binding },
        send: vi.fn(async ({ groupId, operationId, command }) => ({
          scope: { ...binding }, groupId, operationId,
          result: await server.mutateGroupDirectory(binding.owner, groupId, command, operationId),
        })),
      };
    },
    record(groupId: string, binding = scope) {
      return sqlite.prepare(`SELECT base_version, retired_at, last_operation_id FROM sully_instant_groups
        WHERE deployment_id = ? AND owner_id = ? AND group_id = ?`).get(binding.workerUrl, binding.owner, groupId);
    },
  };
}

const readJournal = (db: IDBDatabase, groupId: string, binding = scope) =>
  editGroupJournal(db, binding, groupId, (entry, group) => ({ result: { entry, group } }));

it('commits native foreground IndexedDB patches to the latest row and cannot recreate a deleted group with a late edit', async () => {
  const group = makeGroup(`native-group-${crypto.randomUUID()}`);
  await DB.saveGroup(group);
  await Promise.all([DB.updateGroup(group.id, { name: 'new name' }), DB.updateGroup(group.id, { members: ['new member'] })]);
  expect((await DB.getGroups()).find(g => g.id === group.id)).toMatchObject({ name: 'new name', members: ['new member'] });
  const deleting = DB.deleteGroup(group.id);
  const lateEdit = DB.updateGroup(group.id, { name: 'late' });
  await deleting;
  expect((await lateEdit).after).toBeUndefined();
  expect((await DB.getGroups()).some(g => g.id === group.id)).toBe(false);
});

it('finds a durable pending revocation after reopen even though the native group was deleted', async () => {
  const db = await isolatedDb();
  const worker = authority();
  try {
    const group = makeGroup('reopen-retire');
    const session = worker.authenticate(scope);
    await commitGroupChange(db, { kind: 'save', group }, scope);
    expect(await pendingGroupDirectoryIds(db, scope)).toEqual([group.id]);
    expect(await syncGroupDirectory(db, group.id, () => session)).toBe('synced');
    expect(await pendingGroupDirectoryIds(db, scope)).toEqual([]);
    await commitGroupChange(db, { kind: 'delete', id: group.id }, scope);
    const opening = indexedDB.open(db.name);
    db.close();
    const reopened = await new Promise<IDBDatabase>((resolve, reject) => {
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    try {
      expect(await pendingGroupDirectoryIds(reopened, { ...scope, generation: scope.generation + 1 })).toEqual([]);
      const pending = await pendingGroupDirectoryIds(reopened, scope);
      expect(pending).toEqual([group.id]);
      expect((await readJournal(reopened, group.id))?.group).toBeUndefined();
      expect(await syncGroupDirectory(reopened, pending[0], () => session)).toBe('synced');
      expect(worker.record(group.id).retired_at).not.toBeNull();
      expect(await pendingGroupDirectoryIds(reopened, scope)).toEqual([]);
    } finally { reopened.close(); }
  } finally { db.close(); worker.sqlite.close(); }
});

it('rolls the local group back if its isolated journal cannot commit, with no intent to send', async () => {
  const db = await isolatedDb(true);
  try {
    await commitGroupChange(db, { kind: 'save', group: makeGroup('first') }, scope);
    const group = makeGroup('blocked');
    await expect(commitGroupChange(db, { kind: 'save', group }, scope)).rejects.toThrow();
    const get = db.transaction(GROUP_PROFILE_STORE).objectStore(GROUP_PROFILE_STORE).get(group.id);
    const stored = await new Promise((resolve, reject) => {
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    expect(stored).toBeUndefined();
    expect(await readJournal(db, group.id)).toBeUndefined();
    const session = { scope, send: vi.fn() };
    expect(await syncGroupDirectory(db, group.id, () => session)).toBe('idle');
    expect(session.send).not.toHaveBeenCalled();
  } finally { db.close(); }
});

it('installs the fixture transport only after the existing Worker key handshake authenticates the owner', async () => {
  const db = await isolatedDb();
  const worker = authority();
  const owner = crypto.randomUUID();
  const binding = { ...scope, owner };
  const env = { DB: worker.db, AMSG_MASTER_KEY: 'f'.repeat(64), AMSG_SERVER_TOKEN: 'synthetic-shared-token' };
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(url.origin).toBe(binding.workerUrl);
    expect(url.pathname).toBe('/get-user-key');
    return workerFetch.fetch(request, env as never);
  });
  try {
    const group = makeGroup('authenticated-boundary');
    await commitGroupChange(db, { kind: 'save', group }, binding);
    const bind = async (serverToken: string) => {
      await new ReiClient({ baseUrl: binding.workerUrl, userId: owner, serverToken }).init();
      return worker.authenticate(binding);
    };
    await expect(bind('wrong-synthetic-token')).rejects.toThrow();
    expect(worker.record(group.id, binding)).toBeUndefined();
    const session = await bind(env.AMSG_SERVER_TOKEN);
    expect(await syncGroupDirectory(db, group.id, () => session)).toBe('synced');
    expect(worker.record(group.id, binding)).toMatchObject({ retired_at: null });
    expect(worker.record(group.id)).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { fetch.mockRestore(); db.close(); worker.sqlite.close(); }
});

it('retains an offline change across reopen and retries the same authenticated operation after the reply was lost', async () => {
  const db = await isolatedDb();
  const worker = authority();
  try {
    const group = makeGroup('offline');
    await commitGroupChange(db, { kind: 'save', group }, scope);
    const connected = worker.authenticate(scope);
    const offline: GroupDirectorySession = { scope, send: vi.fn(async () => { throw new Error('offline'); }) };
    expect(await syncGroupDirectory(db, group.id, () => offline)).toBe('pending');
    const original = (await readJournal(db, group.id))!.entry.pending!;
    const opening = indexedDB.open(db.name);
    db.close();
    const reopened = await new Promise<IDBDatabase>((resolve, reject) => {
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    try {
      const lost: GroupDirectorySession = { scope, send: vi.fn(async request => {
        expect((await readJournal(reopened, group.id))?.entry.pending?.id).toBe(request.operationId);
        await connected.send(request);
        throw new Error('lost response after commit');
      }) };
      expect(await syncGroupDirectory(reopened, group.id, () => lost)).toBe('pending');
      const committed = worker.record(group.id);
      expect(committed.last_operation_id).toBe(original.id);
      expect(await syncGroupDirectory(reopened, group.id, () => connected)).toBe('synced');
      expect(worker.record(group.id)).toEqual(committed);
      expect(await readJournal(reopened, group.id)).toMatchObject({ group, entry: {
        baseVersion: committed.base_version, syncedRevision: original.localRevision, pending: undefined,
      } });
      expect(connected.send).toHaveBeenLastCalledWith({ groupId: group.id, operationId: original.id, command: { kind: 'register' } });
    } finally { reopened.close(); }
  } finally { db.close(); worker.sqlite.close(); }
});

it('keeps newer local edits pending when an earlier revision lands and stops a competing device at the stale CAS', async () => {
  const a = await isolatedDb();
  const b = await isolatedDb();
  const worker = authority();
  try {
    const group = makeGroup('same-group');
    const connection = worker.authenticate(scope);
    // Seed two copies with the same committed base and no unproved adoption of an existing group.
    for (const db of [a, b]) await commitGroupChange(db, { kind: 'save', group }, scope);
    const first = (await readJournal(a, group.id))!.entry;
    const shared = await connection.send({ groupId: group.id, operationId: 'previous-authorized-registration', command: { kind: 'register' } });
    if (shared.result.code !== 'registered') throw new Error('fixture registration');
    const version = shared.result.baseVersion;
    for (const db of [a, b]) await editGroupJournal(db, scope, group.id, entry => ({
      entry: { ...entry, baseVersion: version, syncedRevision: entry.localRevision }, result: undefined,
    }));
    await commitGroupChange<GroupProfile>(a, { kind: 'update', id: group.id, updates: { members: ['a'] } }, scope);
    await commitGroupChange<GroupProfile>(b, { kind: 'update', id: group.id, updates: { members: ['b'] } }, scope);
    const editing: GroupDirectorySession = { scope, send: async request => {
      const reply = await connection.send(request);
      await commitGroupChange<GroupProfile>(a, { kind: 'update', id: group.id, updates: { name: 'A latest' } }, scope);
      return reply;
    } };
    expect(await syncGroupDirectory(a, group.id, () => editing)).toBe('synced');
    const landed = await readJournal(a, group.id);
    expect(landed?.group).toMatchObject({ name: 'A latest', members: ['a'] });
    expect(landed?.entry.syncedRevision).not.toBe(landed?.entry.localRevision);
    expect(landed?.entry.localRevision).not.toBe(first.localRevision);
    expect(await syncGroupDirectory(b, group.id, () => connection)).toBe('conflict');
    expect(await readJournal(b, group.id)).toMatchObject({ group: { members: ['b'] }, entry: { baseVersion: version, conflict: true } });
    const calls = vi.mocked(connection.send).mock.calls.length;
    expect(await syncGroupDirectory(b, group.id, () => connection)).toBe('conflict');
    expect(vi.mocked(connection.send)).toHaveBeenCalledTimes(calls);
    expect(await syncGroupDirectory(a, group.id, () => connection)).toBe('synced');
  } finally { a.close(); b.close(); worker.sqlite.close(); }
});

it.each([false, true])('fences a late registration after local deletion (remote already committed: %s)', async alreadyCommitted => {
  const db = await isolatedDb();
  const worker = authority();
  try {
    const group = makeGroup('retire-while-registering');
    const connection = worker.authenticate(scope);
    await commitGroupChange(db, { kind: 'save', group }, scope);
    const uncertain: GroupDirectorySession = { scope, send: async request => {
      if (alreadyCommitted) await connection.send(request);
      throw new Error('ambiguous register');
    } };
    expect(await syncGroupDirectory(db, group.id, () => uncertain)).toBe('pending');
    const register = (await readJournal(db, group.id))!.entry.pending!;
    await commitGroupChange(db, { kind: 'delete', id: group.id }, scope);
    expect(await syncGroupDirectory(db, group.id, () => connection)).toBe('synced');
    expect(worker.record(group.id).retired_at).not.toBeNull();
    expect((await connection.send({ groupId: group.id, operationId: register.id, command: register.command })).result)
      .toEqual({ code: 'group_retired' });
    expect(await readJournal(db, group.id)).toMatchObject({ group: undefined, entry: { terminal: true } });
    expect(await syncGroupDirectory(db, group.id, () => connection)).toBe('idle');
  } finally { db.close(); worker.sqlite.close(); }
});

it('does not use a pending-registration revoke against a different device’s committed registration', async () => {
  const db = await isolatedDb();
  const worker = authority();
  try {
    const group = makeGroup('registered-by-other-device');
    const session = worker.authenticate(scope);
    await commitGroupChange(db, { kind: 'save', group }, scope);
    const otherOperation = await session.send({ groupId: group.id, operationId: 'other-device-operation', command: { kind: 'register' } });
    expect(otherOperation.result.code).toBe('registered');
    const offline: GroupDirectorySession = { scope, send: async () => { throw new Error('offline'); } };
    expect(await syncGroupDirectory(db, group.id, () => offline)).toBe('pending');
    await commitGroupChange(db, { kind: 'delete', id: group.id }, scope);
    expect(await syncGroupDirectory(db, group.id, () => session)).toBe('conflict');
    expect(worker.record(group.id)).toMatchObject({ last_operation_id: 'other-device-operation', retired_at: null });
    expect((await readJournal(db, group.id))?.group).toBeUndefined();
  } finally { db.close(); worker.sqlite.close(); }
});

it('does not apply a duplicate late reply after another tab has already committed a newer base', async () => {
  const db = await isolatedDb();
  const worker = authority();
  try {
    const group = makeGroup('duplicate-reply');
    await commitGroupChange(db, { kind: 'save', group }, scope);
    const session = worker.authenticate(scope);
    let release: () => void = () => {};
    let posted: () => void = () => {};
    const inFlight = new Promise<void>(resolve => { posted = resolve; });
    const delayed: GroupDirectorySession = { scope, send: async request => {
      const receipt = await session.send(request);
      return new Promise(resolve => { release = () => resolve(receipt); posted(); });
    } };
    const older = syncGroupDirectory(db, group.id, () => delayed);
    await inFlight;
    expect(await syncGroupDirectory(db, group.id, () => session)).toBe('synced');
    await commitGroupChange<GroupProfile>(db, { kind: 'update', id: group.id, updates: { name: 'newer' } }, scope);
    expect(await syncGroupDirectory(db, group.id, () => session)).toBe('synced');
    const newer = await readJournal(db, group.id);
    release();
    expect(await older).toBe('stale_session');
    expect(await readJournal(db, group.id)).toEqual(newer);
    expect(newer?.entry.baseVersion).toBe(worker.record(group.id).base_version);
  } finally { db.close(); worker.sqlite.close(); }
});

it.each([
  { owner: 'new-owner' }, { workerUrl: 'https://other-fixture.example' }, { generation: 9 }, { spaceId: 'u_other' },
])('ignores a prior response and keeps its durable intent in its original scope after switching %j', async change => {
  const db = await isolatedDb();
  const worker = authority();
  try {
    const group = makeGroup('cross-scope');
    await commitGroupChange(db, { kind: 'save', group }, scope);
    const other = { ...scope, ...change };
    const newSession = worker.authenticate(other);
    const original = worker.authenticate(scope);
    let current: GroupDirectorySession = { scope, send: async request => {
      current = newSession;
      return original.send(request);
    } };
    expect(await syncGroupDirectory(db, group.id, () => current)).toBe('stale_session');
    expect(await readJournal(db, group.id, other)).toBeUndefined();
    expect(await syncGroupDirectory(db, group.id, () => current)).toBe('idle');
    expect(newSession.send).not.toHaveBeenCalled();
    expect((await readJournal(db, group.id))!.entry.baseVersion).toBeUndefined();
    current = original;
    expect(await syncGroupDirectory(db, group.id, () => current)).toBe('synced');
    expect((await readJournal(db, group.id))?.group).toEqual(group);
  } finally { db.close(); worker.sqlite.close(); }
});
