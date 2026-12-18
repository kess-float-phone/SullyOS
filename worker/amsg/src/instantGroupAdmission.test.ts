import 'fake-indexeddb/auto';
import { createRequire } from 'node:module';
import { createD1Adapter, decryptFromStorage, deriveUserEncryptionKey, encryptForStorage, runScheduledTick } from '@rei-standard/amsg-server/cloudflare';
import { expect, it, vi } from 'vitest';
import worker, { InstantTickDO } from './index';
import { createInstantGroupAdmission, INSTANT_GROUP_ADMISSION_SCHEMA, type GroupRoundRequest } from './instantGroupAdmission';
import { packInstantGroupContext } from '../../../utils/instantGroupContext';
import { dispatchIsolatedGroupOutbox } from '../../../utils/instantGroupOutboxReplay';
import { commitGroupChange, editGroupJournal, GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL } from '../../../utils/groupChat/groupLifecycle';
import { AMSG_BUNDLE_VERSION } from '../../../utils/amsgBundleVersion';
import { createInstantGroupInputCipher, digestInstantGroupInput } from './instantGroupInput';
import { INSTANT_GROUP_INPUT_NAMESPACE } from './instantGroupSchedule';
import { INSTANT_GROUP_STAGE_NAMESPACE } from './instantGroupStage';
import { maintainInstantGroupRetention } from './instantGroupRetention';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const owner = '9554af80-dc97-4deb-a08a-1fe8593d4d7a';
const otherOwner = 'd729af10-4b43-4a58-b0ec-999f507514af';
const groupId = 'synthetic-group';
const otherGroup = 'synthetic-other-group';
const deployment = 'fixture';
const otherDeployment = 'different-deployment';
const start = 1_800_000_000_000;
const minute = 60_000;
const day = 24 * 60 * minute;

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  let abortBatch = false;
  const statement = (sql: string, args: unknown[] = []): any => ({
    bind: (...values: unknown[]) => statement(sql, values),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...args) }),
    run: async () => ({ success: true, meta: sqlite.prepare(sql).run(...args) }),
    execute: () => {
      const results = sqlite.prepare(sql).all(...args);
      return { success: true, results, meta: sqlite.prepare('SELECT changes() AS changes').get() };
    },
  });
  const db = {
    prepare: statement,
    batch: async (statements: ReturnType<typeof statement>[]) => {
      sqlite.exec('BEGIN');
      try {
        const result = statements.map(stmt => {
          const row = stmt.execute();
          if (abortBatch) {
            abortBatch = false;
            throw new Error('fixture transaction aborted');
          }
          return row;
        });
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  sqlite.exec(INSTANT_GROUP_ADMISSION_SCHEMA);
  const seed = sqlite.prepare('INSERT INTO sully_instant_groups(deployment_id, owner_id, group_id, base_version) VALUES (?, ?, ?, ?)');
  seed.run(deployment, owner, groupId, 'base-1');
  seed.run(deployment, owner, otherGroup, 'base-1');
  seed.run(deployment, otherOwner, groupId, 'base-1');
  seed.run(otherDeployment, owner, groupId, 'base-1');

  let clock = start;
  const masterKey = 'a'.repeat(64);
  const createDevice = (deploymentId = deployment, instantTick?: Parameters<typeof createInstantGroupAdmission>[1]['instantTick']) => createInstantGroupAdmission(db, {
    deployment: deploymentId, masterKey, now: () => clock, instantTick,
  });
  const admission = createDevice();
  return {
    sqlite, db, admission, createDevice, masterKey,
    now: () => clock,
    abortNextBatch: () => { abortBatch = true; },
    advance: (ms: number) => { clock += ms; },
    setBase: (base: string) => sqlite.prepare('UPDATE sully_instant_groups SET base_version = ? WHERE deployment_id = ? AND owner_id = ? AND group_id = ?')
      .run(base, deployment, owner, groupId),
  };
}

const round = (changes?: Partial<GroupRoundRequest>): GroupRoundRequest => ({
  protocolVersion: 1, groupId, roundId: crypto.randomUUID(), digest: 'a'.repeat(64), baseVersion: 'base-1', ...changes,
});

const packedInput = 'fixture-only packed group text';

async function scheduleFixture(f: ReturnType<typeof fixture>, send?: (uuid: string) => Promise<Response>, input = packedInput) {
  const adapter = createD1Adapter(f.db);
  await adapter.initSchema();
  const wake = vi.fn(async (uuid: string) => send ? send(uuid) : new Response(null, { status: 204 }));
  const tick = { idFromName: (uuid: string) => uuid, get: (uuid: string) => ({
    fetch: (_url: string, init: RequestInit) => {
      expect(init).toEqual({ method: 'POST', body: uuid });
      return wake(uuid);
    },
  }) };
  const device = f.createDevice(deployment, tick);
  const request = round({ digest: await digestInstantGroupInput(input) });
  return { adapter, wake, device, tick, request, proof: await ticket(device, request) };
}

async function leasedContextFixture(f: ReturnType<typeof fixture>, mode: 'director' | 'round_robin' = 'director') {
  const scope = { deployment, owner, groupId, baseVersion: 'base-1' };
  const input = packInstantGroupContext({
    scope, group: { id: groupId, name: '合成群組' }, mode,
    members: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }, { id: 'c', name: '丙' }], historyLimit: 20,
    messages: [{ groupId, id: 1, timestamp: start, role: 'user', content: '合成群聊內容' }],
  }, scope);
  if (input.code !== 'packed') throw Error(input.code);
  const { device, request, proof } = await scheduleFixture(f, undefined, input.packed);
  expect(await device.submit(owner, request, proof, input.packed)).toMatchObject({ code: 'accepted' });
  const taskId: string = f.sqlite.prepare('SELECT scheduled_task_uuid FROM sully_instant_group_receipts')
    .get().scheduled_task_uuid;
  return { device, request, taskId };
}

it('opens the native encrypted group input only for the live scoped lease and its own task UUID', async () => {
  const f = fixture();
  try {
    const { device, request, taskId } = await leasedContextFixture(f);
    const read = (who = owner, group = groupId, token = taskId, generation = 1) =>
      device.readLeasedContext(who, group, request.roundId, generation, token);
    expect(await read()).toEqual({ code: 'unavailable' });
    expect(await device.claimLease(owner, groupId, request.roundId)).toMatchObject({ generation: 1 });
    expect(await read()).toMatchObject({ code: 'ready', context: { lines: [{ text: '合成群聊內容' }] } });
    expect(await read(otherOwner)).toEqual({ code: 'unavailable' });
    expect(await read(owner, otherGroup)).toEqual({ code: 'unavailable' });
    expect(await read(owner, groupId, crypto.randomUUID())).toEqual({ code: 'unavailable' });
    expect(await f.createDevice(otherDeployment).readLeasedContext(owner, groupId, request.roundId, 1, taskId))
      .toEqual({ code: 'unavailable' });
    f.advance(minute);
    expect(await read()).toEqual({ code: 'unavailable' });
    expect(await device.claimLease(owner, groupId, request.roundId)).toMatchObject({ generation: 2 });
    expect(await read()).toEqual({ code: 'unavailable' });
    expect(await read(owner, groupId, taskId, 2)).toMatchObject({ code: 'ready' });
    f.setBase('base-2');
    expect(await read(owner, groupId, taskId, 2)).toEqual({ code: 'unavailable' });
  } finally { f.sqlite.close(); }
});

it('rejects a changed native state value even under an otherwise valid lease', async () => {
  const f = fixture();
  try {
    const { device, request, taskId } = await leasedContextFixture(f);
    const lease = await device.claimLease(owner, groupId, request.roundId);
    f.sqlite.prepare('UPDATE client_state SET value = ? WHERE key = ?').run('fixture-tampered', taskId);
    expect(await device.readLeasedContext(owner, groupId, request.roundId, lease!.generation, taskId))
      .toEqual({ code: 'invalid_input' });
  } finally { f.sqlite.close(); }
});

it.each(['cancelled-between-reads', 'expired-after-final-sql'])('does not expose opened context for %s', async (race) => {
  const f = fixture();
  try {
    const { device, request, taskId } = await leasedContextFixture(f);
    const lease = await device.claimLease(owner, groupId, request.roundId);
    const prepare = f.db.prepare;
    let reads = 0;
    const spy = vi.spyOn(f.db, 'prepare').mockImplementation((sql, args) => {
      const statement = prepare(sql, args);
      if (!sql.includes('st.value AS value')) return statement;
      const bind = statement.bind;
      statement.bind = (...values: unknown[]) => {
        const bound = bind(...values);
        const first = bound.first;
        bound.first = async () => {
          const result = await first();
          reads++;
          if (reads === 1 && race === 'cancelled-between-reads') await device.cancelAccepted(owner, groupId, request.roundId);
          if (reads === 2 && race === 'expired-after-final-sql') f.advance(minute);
          return result;
        };
        return bound;
      };
      return statement;
    });
    try {
      expect(await device.readLeasedContext(owner, groupId, request.roundId, lease!.generation, taskId))
        .toEqual({ code: 'unavailable' });
      expect(reads).toBe(2);
    } finally { spy.mockRestore(); }
  } finally { f.sqlite.close(); }
});

const stageTexts = (...texts: string[]) => ({ segments: texts.map((content, i) => [{ charId: ['a', 'b', 'c'][i], content }]) });

it('stages encrypted segments atomically, refuses rewind or side effects, and never uses the outbox', async () => {
  const f = fixture();
  try {
    const { device, request, taskId } = await leasedContextFixture(f, 'round_robin');
    const lease = await device.claimLease(owner, groupId, request.roundId);
    const leaseArgs = [owner, groupId, request.roundId, lease!.generation, taskId] as const;
    const save = (stage: unknown) => device.saveLeasedStage(...leaseArgs, stage);
    expect(await save(stageTexts('[[PRIVATE: 合成私訊]]'))).toEqual({ code: 'invalid_stage' });
    expect(await save({ segments: [[{ charId: 'b', content: '順序不對' }]] })).toEqual({ code: 'invalid_stage' });
    expect(await save(stageTexts('第一段', '跳過序號'))).toEqual({ code: 'stage_conflict' });
    f.abortNextBatch();
    await expect(save(stageTexts('第一段'))).rejects.toThrow('fixture transaction aborted');
    expect(await device.readLeasedStage(...leaseArgs)).toEqual({ code: 'unavailable' });
    expect(await save(stageTexts('第一段'))).toEqual({ code: 'staged', ordinal: 1 });
    const results = await Promise.all([save(stageTexts('第一段', '第二段甲')), save(stageTexts('第一段', '第二段乙'))]);
    expect(results.map(r => r.code).sort()).toEqual(['stage_conflict', 'staged']);
    const stage = await device.readLeasedStage(...leaseArgs);
    expect(stage).toMatchObject({ code: 'staged', stage: { segments: [[{ content: '第一段' }], [expect.anything()]] } });
    expect(await save(stageTexts('被竄改的首段', '第二段', '第三段'))).toEqual({ code: 'stage_conflict' });
    const row = f.sqlite.prepare('SELECT value FROM client_state WHERE namespace = ? AND key = ?')
      .get(INSTANT_GROUP_STAGE_NAMESPACE, taskId);
    expect(row.value).not.toContain('第一段');
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM message_outbox').get()).toEqual({ n: 0 });
  } finally { f.sqlite.close(); }
});

it('withholds prior-generation segments and physically releases cancelled staging through existing retention', async () => {
  const f = fixture();
  try {
    const { device, request, taskId } = await leasedContextFixture(f);
    const first = await device.claimLease(owner, groupId, request.roundId);
    expect(await device.saveLeasedStage(owner, groupId, request.roundId, first!.generation, taskId, stageTexts('過期內容')))
      .toEqual({ code: 'staged', ordinal: 1 });
    f.advance(minute);
    const second = await device.claimLease(owner, groupId, request.roundId);
    const nextArgs = [owner, groupId, request.roundId, second!.generation, taskId] as const;
    expect(await device.readLeasedStage(...nextArgs)).toEqual({ code: 'unavailable' });
    expect(await device.saveLeasedStage(...nextArgs, stageTexts('新租約'))).toEqual({ code: 'staged', ordinal: 1 });
    expect(await device.readLeasedStage(...nextArgs)).toEqual({ code: 'staged', stage: stageTexts('新租約') });
    await device.cancelAccepted(owner, groupId, request.roundId);
    expect(await device.readLeasedStage(...nextArgs)).toEqual({ code: 'unavailable' });
    expect(await device.saveLeasedStage(...nextArgs, stageTexts('不可回寫'))).toEqual({ code: 'unavailable' });
    expect(await maintainInstantGroupRetention(f.db, { deployment, owner, groupId }, { masterKey: f.masterKey, now: f.now() }))
      .toMatchObject({ cleaned: 1 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM client_state WHERE namespace = ?').get(INSTANT_GROUP_STAGE_NAMESPACE))
      .toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_resource_metadata WHERE resource_key = ?')
      .get(JSON.stringify(['state', INSTANT_GROUP_STAGE_NAMESPACE, taskId]))).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM message_outbox').get()).toEqual({ n: 0 });
  } finally { f.sqlite.close(); }
});

it('publishes all validated stages once through native outbox, with original order and stable ordinals', async () => {
  const f = fixture();
  try {
    const { device, request, taskId } = await leasedContextFixture(f, 'round_robin');
    const lease = (await device.claimLease(owner, groupId, request.roundId))!;
    const args = [owner, groupId, request.roundId, lease.generation, taskId] as const;
    const userKey = await deriveUserEncryptionKey(owner, f.masterKey);
    const cloudOwner = { type: 'character', id: 'fixture-other' };
    // The generic isolated fixture hook cannot bypass staging for an input-bearing round.
    expect(await device.completeWithOutbox(owner, groupId, request.roundId, lease.generation, {
      payload: { resultKind: 'fixture bypass' }, userKey,
      cloudGuard: { owner: cloudOwner, generation: 0 },
      encryptedCloudMetadata: await encryptForStorage(JSON.stringify({ owner: cloudOwner }), userKey),
    })).toEqual({ code: 'lost_lease_or_result_conflict' });
    expect(await device.completeStagedRound(...args)).toEqual({ code: 'incomplete_stage' });

    const parts = [
      [{ charId: 'a', content: '第一段 有空格\n第二行' }],
      [],
      [{ charId: 'c', content: '第三位' }],
    ];
    for (let i = 1; i <= parts.length; i++) {
      expect(await device.saveLeasedStage(...args, { segments: parts.slice(0, i) })).toEqual({ code: 'staged', ordinal: i });
      if (i < parts.length) expect(await device.completeStagedRound(...args)).toEqual({ code: 'incomplete_stage' });
    }

    f.abortNextBatch();
    await expect(device.completeStagedRound(...args)).rejects.toThrow('fixture transaction aborted');
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM message_outbox').get()).toEqual({ n: 0 });
    const results = await Promise.all([device.completeStagedRound(...args), device.completeStagedRound(...args)]);
    expect(results.map(r => r.code).sort()).toEqual(['already_completed', 'completed']);
    const row = f.sqlite.prepare('SELECT message_id, payload FROM message_outbox').get();
    const plaintext = JSON.parse(await decryptFromStorage(row.payload, userKey));
    expect(plaintext).toMatchObject({
      messageKind: 'result', resultKind: 'instant-group-text', protocolVersion: 1, messageId: row.message_id, roundId: request.roundId,
      groupId, deployment, groupSeq: 1, baseVersion: 'base-1', anchor: { id: 1, time: start,
        digest: await digestInstantGroupInput(JSON.stringify([1, start, 'user', null, '合成群聊內容'])),
      },
      messages: [{ charId: 'a', ordinal: 1, content: '第一段 有空格' }, { charId: 'a', ordinal: 2, content: '第二行' },
        { charId: 'c', ordinal: 3, content: '第三位' }],
    });
    expect(JSON.stringify(plaintext)).not.toContain('合成群聊內容');
    expect(await device.cancelAccepted(owner, groupId, request.roundId)).toBe('already_completed');
    expect(await device.completeStagedRound(...args)).toEqual({ code: 'already_completed', resultId: row.message_id });
    f.advance(7 * day);
    expect(await device.completeStagedRound(...args)).toEqual({ code: 'gone' });
  } finally { f.sqlite.close(); }
});

it('round-trips the actual encrypted Worker result into scoped IndexedDB before native ACK', async () => {
  const f = fixture();
  const idb = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('isolated-worker-group-replay-' + crypto.randomUUID());
    req.onupgradeneeded = () => {
      req.result.createObjectStore(GROUP_PROFILE_STORE, { keyPath: 'id' });
      req.result.createObjectStore(ISOLATED_GROUP_JOURNAL, { keyPath: 'key' });
      req.result.createObjectStore('messages', { keyPath: 'id', autoIncrement: true }).createIndex('groupId', 'groupId');
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    const { device, request, taskId } = await leasedContextFixture(f);
    const lease = (await device.claimLease(owner, groupId, request.roundId))!;
    const scope = { owner, spaceId: 'synthetic-app', workerUrl: 'https://fixture.invalid', generation: 1 };
    const group = { id: groupId, name: '合成群組', members: ['a', 'b', 'c'] };
    await commitGroupChange(idb, { kind: 'save', group }, scope);
    await editGroupJournal(idb, scope, groupId, entry => ({
      result: true, entry: { ...entry, baseVersion: 'base-1', syncedRevision: entry.localRevision },
    }));
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction('messages', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore('messages').add({ id: 1, groupId, timestamp: start, role: 'user', type: 'text', content: '合成群聊內容' });
    });
    const args = [owner, groupId, request.roundId, lease.generation, taskId] as const;
    expect(await device.saveLeasedStage(...args, stageTexts('合成群回覆'))).toEqual({ code: 'staged', ordinal: 1 });
    expect(await device.completeStagedRound(...args)).toMatchObject({ code: 'completed' });
    const row = f.sqlite.prepare('SELECT message_id, payload, created_at FROM message_outbox').get();
    const packet = { messageId: row.message_id, createdAt: row.created_at, taskUuid: request.roundId,
      messageIndex: 1, totalMessages: 1,
      push: JSON.parse(await decryptFromStorage(row.payload, await deriveUserEncryptionKey(owner, f.masterKey))) };
    const native = createD1Adapter(f.db);
    const ack = vi.fn(async (ids: string[]) => {
      const records = await new Promise<unknown[]>(resolve => {
        const req = idb.transaction('messages').objectStore('messages').getAll();
        req.onsuccess = () => resolve(req.result);
      });
      expect(records).toMatchObject([{ content: '合成群聊內容' }, { groupId, content: '合成群回覆', charId: 'a' }]);
      await native.ackOutboxMessages!(owner, ids, f.now());
      return { success: true };
    });
    const source = { db: idb, scope, deployment, epoch: 'scope-1', ackOutbox: ack };
    expect(await dispatchIsolatedGroupOutbox(packet, source, () => source)).toEqual({ code: 'applied', ack: 'confirmed' });
    expect(await dispatchIsolatedGroupOutbox(packet, source, () => source)).toEqual({ code: 'already_applied', ack: 'confirmed' });
    expect(f.sqlite.prepare('SELECT acked_at FROM message_outbox').get()).toEqual({ acked_at: f.now() });
  } finally { idb.close(); f.sqlite.close(); }
});

it.each(['cancel', 'physical-stage-replacement'] as const)('rejects %s immediately before atomic final publish', async race => {
  const f = fixture();
  try {
    const { device, request, taskId } = await leasedContextFixture(f);
    const lease = (await device.claimLease(owner, groupId, request.roundId))!;
    const args = [owner, groupId, request.roundId, lease.generation, taskId] as const;
    expect(await device.saveLeasedStage(...args, stageTexts('要發布的段落'))).toEqual({ code: 'staged', ordinal: 1 });
    const prepare = f.db.prepare;
    const spy = vi.spyOn(f.db, 'prepare').mockImplementation((sql, params) => {
      if (sql.includes('SET completed_at = ?')) {
        if (race === 'cancel') f.sqlite.prepare(`UPDATE sully_instant_group_receipts
          SET cancelled_at = ?, lease_until = NULL, lease_generation = lease_generation + 1 WHERE round_id = ?`)
          .run(f.now(), request.roundId);
        else f.sqlite.prepare('UPDATE client_state SET value = ? WHERE namespace = ? AND key = ?')
          .run('synthetic different ciphertext', INSTANT_GROUP_STAGE_NAMESPACE, taskId);
      }
      return prepare(sql, params);
    });
    try {
      expect(await device.completeStagedRound(...args))
        .toEqual({ code: race === 'cancel' ? 'cancelled' : 'lost_lease_or_result_conflict' });
      expect(f.sqlite.prepare('SELECT completed_at FROM sully_instant_group_receipts').get()).toEqual({ completed_at: null });
      expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM message_outbox').get()).toEqual({ n: 0 });
    } finally { spy.mockRestore(); }
  } finally { f.sqlite.close(); }
});

function expectNoScheduledWrites(f: ReturnType<typeof fixture>) {
  for (const table of ['sully_instant_group_receipts', 'client_state', 'scheduled_messages', 'cloud_resource_metadata']) {
    expect(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  }
  expect(f.sqlite.prepare('SELECT MAX(group_seq) AS seq FROM sully_instant_groups').get()).toEqual({ seq: 0 });
}

it('commits a scoped receipt, native encrypted input and native task before waking the existing Durable Object', async () => {
  const f = fixture();
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Fixture forbids outgoing requests'));
  const storage = new Map<string, unknown>();
  const setAlarm = vi.fn(async () => {});
  const state = { storage: {
    get: async (key: string) => storage.get(key), put: async (key: string, value: unknown) => { storage.set(key, value); },
    delete: async (key: string) => { storage.delete(key); }, deleteAll: async () => { storage.clear(); },
    getAlarm: async () => null, setAlarm,
  } };
  const env = { DB: f.db, AMSG_MASTER_KEY: f.masterKey };
  const object = new InstantTickDO(state, env);
  try {
    f.advance(Date.now() - start - 1_000);
    const admitted = await scheduleFixture(f, async uuid => {
      expect(f.sqlite.isTransaction).toBe(false);
      expect(f.sqlite.prepare('SELECT scheduled_task_uuid FROM sully_instant_group_receipts').get()).toEqual({ scheduled_task_uuid: uuid });
      expect(f.sqlite.prepare('SELECT key FROM client_state').get()).toEqual({ key: uuid });
      expect(f.sqlite.prepare('SELECT uuid, status FROM scheduled_messages').get()).toEqual({ uuid, status: 'pending' });
      return object.fetch(new Request('https://amsg-instant-tick/kick', { method: 'POST', body: uuid }));
    });
    const { device, request, proof, wake, tick, adapter } = admitted;
    const secondDevice = f.createDevice(deployment, tick);
    const [first, other] = await Promise.all([
      device.submit(owner, request, proof, packedInput), secondDevice.submit(owner, request, proof, packedInput),
    ]);
    expect([first, other]).toContainEqual(expect.objectContaining({ code: 'accepted', replay: false, dispatch: 'kicked' }));
    expect([first, other]).toContainEqual(expect.objectContaining({ code: 'accepted', replay: true }));
    expect(wake).toHaveBeenCalledTimes(1);
    expect(setAlarm).toHaveBeenCalledTimes(1);
    const [[uuid]] = wake.mock.calls;
    const userKey = await deriveUserEncryptionKey(owner, f.masterKey);
    const [input] = await adapter.getClientState!(owner, INSTANT_GROUP_INPUT_NAMESPACE, { key: uuid });
    expect(input.value).not.toContain(packedInput);
    const cipher = createInstantGroupInputCipher(f.masterKey);
    expect(await cipher.open({ deployment, owner, ...request }, await decryptFromStorage(input.value, userKey), 'accepted'))
      .toMatchObject({ code: 'opened', packedInput });
    const row = f.sqlite.prepare('SELECT encrypted_payload FROM scheduled_messages').get();
    const task = JSON.parse(await decryptFromStorage(row.encrypted_payload, userKey));
    expect(task).toMatchObject({ messageSubtype: 'job', metadata: { amsgKind: 'instant-group', instantGroup: {
      roundId: request.roundId, groupId, inputRef: { namespace: INSTANT_GROUP_INPUT_NAMESPACE, key: uuid },
    } } });
    expect(task.metadata.charId).toBeUndefined();
    expect(task.apiKey).toBeUndefined();
    expect(task.userMessage).toBeUndefined();
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_resource_metadata').get()).toEqual({ n: 2 });

    await object.alarm();
    expect(outbound).not.toHaveBeenCalled();
    expect(f.sqlite.prepare('SELECT uuid FROM scheduled_messages WHERE status = ?').all('pending')).toEqual([]);
    expect(f.sqlite.prepare('SELECT message_id FROM message_outbox').all()).toEqual([]);
  } finally {
    outbound.mockRestore();
    f.sqlite.close();
  }
});

it.each(['sully_instant_group_receipts', 'client_state', 'scheduled_messages', 'cloud_resource_metadata'])
  ('rolls all writes back and leaves the tick silent when %s fails', async table => {
    const f = fixture();
    try {
      const { device, request, proof, wake } = await scheduleFixture(f);
      f.sqlite.exec(`CREATE TRIGGER reject_writes BEFORE INSERT ON ${table}
        BEGIN SELECT RAISE(ABORT, 'synthetic admission write failed'); END`);
      await expect(device.submit(owner, request, proof, packedInput)).rejects.toThrow('synthetic admission write failed');
      expectNoScheduledWrites(f);
      expect(wake).not.toHaveBeenCalled();
      f.sqlite.exec('DROP TRIGGER reject_writes');
      expect(await device.submit(owner, request, proof, packedInput)).toMatchObject({
        code: 'accepted', replay: false, dispatch: 'kicked', receipt: { groupSeq: 1 },
      });
    } finally {
      f.sqlite.close();
    }
  });

it.each(['revise', 'retire'] as const)('leaves all native rows untouched when a ticket group is later changed by %s', async kind => {
  const f = fixture();
  try {
    const { device, request, proof, wake } = await scheduleFixture(f);
    await device.mutateGroupDirectory(owner, groupId, { kind, expectedVersion: request.baseVersion });
    expect(await device.submit(owner, request, proof, packedInput))
      .toEqual({ code: kind === 'revise' ? 'stale_group_base' : 'group_retired' });
    expectNoScheduledWrites(f);
    expect(wake).not.toHaveBeenCalled();
  } finally {
    f.sqlite.close();
  }
});

it('never wakes the tick when a deferred constraint fails at COMMIT', async () => {
  const f = fixture();
  try {
    const { device, request, proof, wake } = await scheduleFixture(f);
    f.sqlite.exec(`PRAGMA foreign_keys = ON;
      CREATE TABLE required_fixture_row (id INTEGER PRIMARY KEY);
      CREATE TABLE deferred_fixture_check (id INTEGER REFERENCES required_fixture_row(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER defer_task_failure AFTER INSERT ON scheduled_messages
      BEGIN INSERT INTO deferred_fixture_check(id) VALUES (1); END;`);
    await expect(device.submit(owner, request, proof, packedInput)).rejects.toThrow('FOREIGN KEY constraint failed');
    expectNoScheduledWrites(f);
    expect(wake).not.toHaveBeenCalled();
  } finally {
    f.sqlite.close();
  }
});

it('rolls admission back when the native owner is revoked or a state insert is silently skipped', async () => {
  const f = fixture();
  try {
    const { device, request, proof, wake } = await scheduleFixture(f);
    const ownerId = await digestInstantGroupInput(JSON.stringify([deployment, groupId]));
    f.sqlite.prepare(`INSERT INTO cloud_data_owners(user_id, owner_type, owner_id, active, generation, updated_at)
      VALUES (?, 'group', ?, 0, 1, ?)`).run(owner, ownerId, start);
    await expect(device.submit(owner, request, proof, packedInput)).rejects.toThrow('cloud_owner_guard');
    expectNoScheduledWrites(f);
    f.sqlite.prepare('DELETE FROM cloud_data_owners WHERE user_id = ? AND owner_id = ?').run(owner, ownerId);

    f.sqlite.exec('CREATE TRIGGER ignore_input BEFORE INSERT ON client_state BEGIN SELECT RAISE(IGNORE); END');
    await expect(device.submit(owner, request, proof, packedInput)).rejects.toThrow('cloud_owner_guard');
    expectNoScheduledWrites(f);
    expect(wake).not.toHaveBeenCalled();
  } finally {
    f.sqlite.close();
  }
});

it('keeps identical logical round IDs in different scopes independent in the native scheduler', async () => {
  const f = fixture();
  try {
    const { device, request, proof, wake, tick } = await scheduleFixture(f);
    const otherDevice = f.createDevice(otherDeployment, tick);
    const otherProof = await ticket(otherDevice, request);
    expect(await f.admission.submit(owner, request, proof, packedInput)).toEqual({ code: 'tick_unavailable' });
    expect(await device.submit(owner, request, proof, `${packedInput}!`)).toEqual({ code: 'digest_mismatch' });
    expect(await otherDevice.submit(owner, request, proof, packedInput)).toEqual({ code: 'invalid_ticket' });
    expectNoScheduledWrites(f);
    for (const result of await Promise.all([
      device.submit(owner, request, proof, packedInput), otherDevice.submit(owner, request, otherProof, packedInput),
    ])) {
      expect(result).toMatchObject({ code: 'accepted', replay: false, receipt: { roundId: request.roundId, groupSeq: 1 } });
    }
    expect(wake).toHaveBeenCalledTimes(2);
    expect(wake.mock.calls[0][0]).not.toEqual(wake.mock.calls[1][0]);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM client_state').get()).toEqual({ n: 2 });
  } finally {
    f.sqlite.close();
  }
});

it('preserves the committed round on wake failure, with no new rows or wakes on replay or group busy', async () => {
  const f = fixture();
  try {
    const { device, request, proof, wake, tick } = await scheduleFixture(f, async () => new Response(null, { status: 503 }));
    const competing = { ...request, roundId: crypto.randomUUID() };
    const otherDevice = f.createDevice(deployment, tick);
    const otherProof = await ticket(otherDevice, competing);
    const decisions = await Promise.all([
      device.submit(owner, request, proof, packedInput), otherDevice.submit(owner, competing, otherProof, packedInput),
    ]);
    expect(decisions).toContainEqual({ code: 'group_busy', groupSeq: 1 });
    expect(decisions).toContainEqual(expect.objectContaining({ code: 'accepted', replay: false, dispatch: 'kick_failed' }));
    const [winner, winnerProof] = decisions[0].code === 'accepted' ? [request, proof] : [competing, otherProof];
    expect(await otherDevice.submit(owner, winner, winnerProof, packedInput)).toMatchObject({ code: 'accepted', replay: true });
    expect(wake).toHaveBeenCalledTimes(1);
    expect(f.sqlite.prepare('SELECT status FROM scheduled_messages').all()).toEqual([{ status: 'pending' }]);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM client_state').get()).toEqual({ n: 1 });
  } finally {
    f.sqlite.close();
  }
});

it('keeps the slot and sequence atomic on a failed batch and a simultaneous replay', async () => {
  const f = fixture();
  try {
    const request = round();
    const original = await ticket(f.admission, request);
    f.abortNextBatch();
    await expect(f.admission.submit(owner, request, original)).rejects.toThrow('fixture transaction aborted');
    expect(f.sqlite.prepare('SELECT round_id FROM sully_instant_group_receipts').all()).toEqual([]);

    const duplicate = await ticket(f.createDevice(), request);
    const results = await Promise.all([
      f.admission.submit(owner, request, original), f.createDevice().submit(owner, request, duplicate),
    ]);
    expect(results).toContainEqual(expect.objectContaining({ code: 'accepted', replay: false }));
    expect(results).toContainEqual(expect.objectContaining({ code: 'accepted', replay: true }));
    expect(f.sqlite.prepare('SELECT round_id, group_seq FROM sully_instant_group_receipts').all())
      .toEqual([{ round_id: request.roundId, group_seq: 1 }]);
  } finally {
    f.sqlite.close();
  }
});

async function ticket(admission: ReturnType<typeof createInstantGroupAdmission>, request: GroupRoundRequest, user = owner) {
  const result = await admission.issueTicket(user, request);
  if (result.code !== 'ticket') throw new Error(`Expected a fixture ticket, got ${result.code}`);
  return result.ticket;
}

it('admits exactly one of two devices, replays its receipt and advances the sequence after hard expiry', async () => {
  const f = fixture();
  try {
    const first = round();
    const second = round();
    const device = f.createDevice();
    const firstTicket = await ticket(f.admission, first);
    const secondTicket = await ticket(device, second);
    const results = await Promise.all([
      f.admission.submit(owner, first, firstTicket), device.submit(owner, second, secondTicket),
    ]);
    expect(results.map(result => result.code).sort()).toEqual(['accepted', 'group_busy']);
    expect(results.find(result => result.code === 'group_busy')).toEqual({ code: 'group_busy', groupSeq: 1 });
    const [accepted, acceptedTicket] = results[0].code === 'accepted' ? [first, firstTicket] : [second, secondTicket];
    const [busy, busyTicket] = results[0].code === 'group_busy' ? [first, firstTicket] : [second, secondTicket];
    const receipt = { roundId: accepted.roundId, groupSeq: 1, status: 'accepted', acceptedAt: start, expiresAt: start + 30 * minute };
    expect(results).toContainEqual({ code: 'accepted', replay: false, receipt });
    expect(await f.createDevice().submit(owner, accepted, acceptedTicket)).toEqual({ code: 'accepted', replay: true, receipt });
    f.advance(30 * minute);
    expect(await device.submit(owner, accepted, acceptedTicket)).toEqual({
      code: 'accepted', replay: true, receipt: { ...receipt, status: 'expired' },
    });
    expect(await device.submit(owner, busy, busyTicket)).toEqual({ code: 'gone' });
    const next = round();
    expect(await device.submit(owner, next, await ticket(device, next))).toMatchObject({
      code: 'accepted', replay: false, receipt: { groupSeq: 2 },
    });
    f.advance(7 * day);
    expect(await device.submit(owner, accepted, acceptedTicket)).toEqual({ code: 'gone' });
    f.sqlite.prepare('DELETE FROM sully_instant_group_receipts WHERE round_id = ?').run(accepted.roundId);
    expect(await device.submit(owner, accepted, acceptedTicket)).toEqual({ code: 'gone' });
  } finally {
    f.sqlite.close();
  }
});

it('uses the Worker clock for the exact ticket boundary and rejects stale base or changed digest', async () => {
  const f = fixture();
  try {
    const request = round();
    const expired = await f.admission.issueTicket(owner, request);
    expect(expired).toMatchObject({ code: 'ticket', expiresAt: start + 10 * minute });
    if (expired.code !== 'ticket') throw new Error('Fixture ticket missing');
    f.advance(10 * minute);
    expect(await f.admission.submit(owner, request, expired.ticket)).toEqual({ code: 'gone' });

    const oldTicket = await ticket(f.admission, request);
    f.setBase('base-2');
    expect(await f.admission.submit(owner, request, oldTicket)).toEqual({ code: 'stale_group_base' });
    expect(await f.admission.issueTicket(owner, request)).toEqual({ code: 'stale_group_base' });
    const current = { ...request, baseVersion: 'base-2' };
    const currentTicket = await ticket(f.admission, current);
    expect(await f.admission.submit(owner, current, currentTicket)).toMatchObject({ code: 'accepted', replay: false });
    const changed = { ...current, digest: 'b'.repeat(64) };
    expect(await f.admission.submit(owner, changed, currentTicket)).toEqual({ code: 'invalid_ticket' });
    expect(await f.admission.submit(owner, changed, await ticket(f.admission, changed))).toEqual({ code: 'round_id_conflict' });
    f.setBase('base-3');
    expect(await f.admission.submit(owner, current, currentTicket)).toMatchObject({ code: 'accepted', replay: true });
    expect(f.sqlite.prepare('SELECT round_id, group_seq FROM sully_instant_group_receipts').all())
      .toEqual([{ round_id: current.roundId, group_seq: 1 }]);
  } finally {
    f.sqlite.close();
  }
});

it('scopes tickets and independently admits colliding IDs across deployments, groups and owners', async () => {
  const f = fixture();
  try {
    const request = round();
    const firstTicket = await ticket(f.admission, request);
    const other = { ...request, groupId: otherGroup };
    expect(await f.admission.issueTicket(otherOwner, other)).toEqual({ code: 'group_not_found' });
    expect(await f.admission.submit(otherOwner, request, firstTicket)).toEqual({ code: 'invalid_ticket' });
    expect(await f.admission.submit(owner, other, firstTicket)).toEqual({ code: 'invalid_ticket' });
    expect(await f.admission.submit(owner, { ...request, roundId: crypto.randomUUID() }, firstTicket)).toEqual({ code: 'invalid_ticket' });
    expect(await f.admission.submit(owner, { ...request, baseVersion: 'forged' }, firstTicket)).toEqual({ code: 'invalid_ticket' });
    const otherWorker = f.createDevice(otherDeployment);
    expect(await otherWorker.submit(owner, request, firstTicket)).toEqual({ code: 'invalid_ticket' });
    expect(await f.admission.submit(owner, { ...request, protocolVersion: 2 }, firstTicket)).toEqual({ code: 'unsupported_protocol' });
    for (const [user, scopedRound] of [[owner, request], [owner, other], [otherOwner, request]] as const) {
      expect(await f.admission.submit(user, scopedRound, await ticket(f.admission, scopedRound, user)))
        .toMatchObject({ code: 'accepted', replay: false, receipt: { groupSeq: 1 } });
    }
    expect(await otherWorker.submit(owner, request, await ticket(otherWorker, request)))
      .toMatchObject({ code: 'accepted', replay: false, receipt: { groupSeq: 1 } });
  } finally {
    f.sqlite.close();
  }
});

it('reports the bundled capability closed with and without schema or tick, and exposes no admission route', async () => {
  const f = fixture();
  try {
    const base = 'https://fixture-worker.example';
    const tick = { idFromName: () => { throw new Error('Handshake must not start a tick'); } };
    const env = { DB: f.db, INSTANT_TICK: tick, AMSG_MASTER_KEY: f.masterKey };
    await createD1Adapter(f.db as never).initSchema();
    for (const bindings of [env, { ...env, DB: undefined }, { ...env, INSTANT_TICK: undefined }]) {
      const response = await worker.fetch(new Request(`${base}/config-check`), bindings as never);
      expect(response.status).toBe(200);
      expect((await response.json()).data).toMatchObject({
        instantGroup: { protocolMin: 1, protocolMax: 1, supportedModes: [], workerBuild: AMSG_BUNDLE_VERSION, backgroundReady: false },
        instantChat: true, instantBackground: true, instantTick: Boolean(bindings.INSTANT_TICK),
      });
    }
    for (const path of ['/instant-group', '/instant-group/ticket']) {
      const response = await worker.fetch(new Request(`${base}${path}`, { method: 'POST', headers: { 'X-User-Id': owner } }), env as never);
      expect(response.status).toBe(404);
    }
    expect(f.sqlite.prepare('SELECT round_id FROM sully_instant_group_receipts').all()).toEqual([]);
    expect(f.sqlite.prepare('SELECT uuid FROM scheduled_messages').all()).toEqual([]);
  } finally {
    f.sqlite.close();
  }
});

it('cancels accepted rounds idempotently, revokes the lease and frees the group without sequence reuse', async () => {
  const f = fixture();
  try {
    const request = round();
    const claim = await ticket(f.admission, request);
    await f.admission.submit(owner, request, claim);
    const leases = await Promise.all([
      f.admission.claimLease(owner, groupId, request.roundId),
      f.createDevice().claimLease(owner, groupId, request.roundId),
    ]);
    expect(leases.filter(Boolean)).toEqual([{ generation: 1, expiresAt: start + minute }]);
    expect(await f.admission.cancelAccepted(otherOwner, groupId, request.roundId)).toBe('gone');
    expect(await f.createDevice(otherDeployment).cancelAccepted(owner, groupId, request.roundId)).toBe('gone');
    f.abortNextBatch();
    await expect(f.admission.cancelAccepted(owner, groupId, request.roundId)).rejects.toThrow('fixture transaction aborted');
    expect(await f.admission.submit(owner, request, claim)).toMatchObject({ receipt: { status: 'accepted' } });
    expect(await f.admission.cancelAccepted(owner, groupId, request.roundId)).toBe('cancelled');
    expect(await f.admission.cancelAccepted(owner, groupId, request.roundId)).toBe('already_cancelled');
    expect(await f.admission.claimLease(owner, groupId, request.roundId)).toBeNull();
    expect(await f.admission.submit(owner, request, claim)).toMatchObject({
      code: 'accepted', replay: true, receipt: { status: 'cancelled', groupSeq: 1 },
    });
    const next = round();
    expect(await f.admission.submit(owner, next, await ticket(f.admission, next))).toMatchObject({ receipt: { groupSeq: 2 } });
    f.advance(7 * day);
    expect(await f.admission.submit(owner, request, claim)).toEqual({ code: 'gone' });
  } finally {
    f.sqlite.close();
  }
});

it('rotates lease generations on reclaim and never leases or cancels past the hard deadline', async () => {
  const f = fixture();
  try {
    const request = round();
    await f.admission.submit(owner, request, await ticket(f.admission, request));
    expect(await f.admission.claimLease(owner, groupId, request.roundId)).toMatchObject({ generation: 1 });
    f.advance(minute);
    expect(await f.admission.claimLease(owner, groupId, request.roundId)).toMatchObject({ generation: 2 });
    f.advance(29 * minute - 1);
    expect(await f.admission.claimLease(owner, groupId, request.roundId)).toEqual({ generation: 3, expiresAt: start + 30 * minute });
    f.advance(1);
    expect(await f.admission.claimLease(owner, groupId, request.roundId)).toBeNull();
    expect(await f.admission.cancelAccepted(owner, groupId, request.roundId)).toBe('expired');
  } finally {
    f.sqlite.close();
  }
});

it('orders ticket-bound pre-cancel before submit without consuming a group slot or sequence', async () => {
  const f = fixture();
  try {
    const request = round();
    const claim = await ticket(f.admission, request);
    expect(await f.admission.cancelWithTicket(otherOwner, request, claim)).toBe('invalid_ticket');
    expect(await f.createDevice(otherDeployment).cancelWithTicket(owner, request, claim)).toBe('invalid_ticket');
    f.abortNextBatch();
    await expect(f.admission.cancelWithTicket(owner, request, claim)).rejects.toThrow('fixture transaction aborted');
    expect(f.sqlite.prepare('SELECT round_id FROM sully_instant_group_pre_cancels').all()).toEqual([]);
    expect(await f.admission.cancelWithTicket(owner, request, claim)).toBe('cancelled');
    expect(await f.admission.cancelWithTicket(owner, request, claim)).toBe('already_cancelled');
    expect(await f.admission.submit(owner, request, claim)).toEqual({ code: 'cancelled' });
    const changed = { ...request, digest: 'b'.repeat(64) };
    expect(await f.admission.submit(owner, changed, await ticket(f.admission, changed))).toEqual({ code: 'round_id_conflict' });
    expect(await f.admission.claimLease(owner, groupId, request.roundId)).toBeNull();
    const next = round();
    expect(await f.admission.submit(owner, next, await ticket(f.admission, next))).toMatchObject({ receipt: { groupSeq: 1 } });
    f.advance(7 * day);
    expect(await f.admission.submit(owner, request, claim)).toEqual({ code: 'gone' });
  } finally {
    f.sqlite.close();
  }
});

it('uses a single cancellation path when submit wins and refuses a new pre-cancel after ticket expiry', async () => {
  const f = fixture();
  try {
    const request = round();
    const claim = await ticket(f.admission, request);
    const neverSubmitted = round();
    const unusedTicket = await ticket(f.admission, neverSubmitted);
    await f.admission.submit(owner, request, claim);
    f.advance(10 * minute);
    expect(await f.admission.cancelWithTicket(owner, neverSubmitted, unusedTicket)).toBe('gone');
    expect(await f.admission.cancelWithTicket(owner, request, claim)).toBe('cancelled');
    expect(await f.admission.submit(owner, request, claim)).toMatchObject({ receipt: { status: 'cancelled' } });
    expect(f.sqlite.prepare('SELECT round_id FROM sully_instant_group_pre_cancels').all()).toEqual([]);
  } finally {
    f.sqlite.close();
  }
});

async function completionFixture(f: ReturnType<typeof fixture>, request: GroupRoundRequest) {
  const adapter = createD1Adapter(f.db);
  await adapter.initSchema();
  const proof = await ticket(f.admission, request);
  expect(await f.admission.submit(owner, request, proof)).toMatchObject({ code: 'accepted' });
  const lease = (await f.admission.claimLease(owner, request.groupId, request.roundId))!;
  const userKey = await deriveUserEncryptionKey(owner, f.masterKey);
  const cloudOwner = { type: 'character', id: 'synthetic-character' };
  const output = {
    payload: { resultKind: 'fixture', body: 'synthetic text only' },
    userKey,
    cloudGuard: { owner: cloudOwner, generation: 0 },
    encryptedCloudMetadata: await encryptForStorage(JSON.stringify({ owner: cloudOwner }), userKey),
  };
  return { adapter, proof, lease, output };
}

it('publishes completion once through the native guarded outbox and never reopens ACKed results', async () => {
  const f = fixture();
  try {
    const r = round();
    const { adapter, proof, lease, output } = await completionFixture(f, r);
    const complete = () => f.admission.completeWithOutbox(owner, groupId, r.roundId, lease.generation, output);
    const pair = await Promise.all([complete(), complete()]);
    expect(pair.map(item => item.code).sort()).toEqual(['already_completed', 'completed']);
    const first = pair.find(item => item.code === 'completed')!;
    if (first.code !== 'completed') throw new Error('Missing result');
    const row = f.sqlite.prepare('SELECT payload FROM message_outbox WHERE user_id=? AND message_id=?')
      .get(owner, first.resultId) as { payload: string };
    expect(row.payload).not.toContain('synthetic text only');
    expect(JSON.parse(await decryptFromStorage(row.payload, output.userKey))).toMatchObject({
      body: 'synthetic text only', messageId: first.resultId, taskUuid: r.roundId,
    });
    expect(f.sqlite.prepare('SELECT encrypted_value FROM cloud_resource_metadata').get())
      .toEqual({ encrypted_value: output.encryptedCloudMetadata });
    expect(await f.admission.cancelAccepted(owner, groupId, r.roundId)).toBe('already_completed');
    expect(await f.admission.cancelWithTicket(owner, r, proof)).toBe('already_completed');
    expect(await f.admission.claimLease(owner, groupId, r.roundId)).toBeNull();
    expect(await f.admission.submit(owner, r, proof)).toMatchObject({
      code: 'accepted', replay: true, receipt: { status: 'completed', resultId: first.resultId },
    });
    expect(await adapter.ackOutboxMessages!(owner, [first.resultId], start + 1)).toBe(1);
    expect(await adapter.ackOutboxMessages!(owner, [first.resultId], start + 2)).toBe(0);
    expect(await complete()).toEqual({ code: 'already_completed', resultId: first.resultId });
    expect(f.sqlite.prepare('SELECT acked_at FROM message_outbox').all()).toEqual([{ acked_at: start + 1 }]);
    expect(await adapter.listUnackedOutbox!(owner, 0, 50)).toEqual([]);
  } finally {
    f.sqlite.close();
  }
});

it('cannot publish after cancelled, stale generation, or cross-scope completion', async () => {
  const f = fixture();
  try {
    const r = round();
    const { lease, output } = await completionFixture(f, r);
    const complete = (actor: string, group: string, generation: number) =>
      f.admission.completeWithOutbox(actor, group, r.roundId, generation, output);
    expect(await complete(otherOwner, groupId, lease.generation)).toEqual({ code: 'gone' });
    expect(await complete(owner, otherGroup, lease.generation)).toEqual({ code: 'gone' });
    expect(await f.createDevice(otherDeployment).completeWithOutbox(owner, groupId, r.roundId, lease.generation, output))
      .toEqual({ code: 'gone' });
    f.advance(minute);
    const renewed = (await f.admission.claimLease(owner, groupId, r.roundId))!;
    expect(await complete(owner, groupId, lease.generation)).toEqual({ code: 'lost_lease_or_result_conflict' });
    expect(await f.admission.cancelAccepted(owner, groupId, r.roundId)).toBe('cancelled');
    expect(await complete(owner, groupId, renewed.generation)).toEqual({ code: 'cancelled' });
    expect(f.sqlite.prepare('SELECT id FROM message_outbox').all()).toEqual([]);
  } finally {
    f.sqlite.close();
  }
});

it('rolls completion back when the native cloud guard rejects or the outbox write fails', async () => {
  const f = fixture();
  try {
    const r = round();
    const { lease, output } = await completionFixture(f, r);
    const complete = (value = output) => f.admission.completeWithOutbox(owner, groupId, r.roundId, lease.generation, value);
    await expect(complete({ ...output, cloudGuard: { ...output.cloudGuard, generation: 1 } }))
      .rejects.toMatchObject({ code: 'CLOUD_OWNER_RETIRED' });
    f.sqlite.exec("CREATE TRIGGER reject_outbox BEFORE INSERT ON message_outbox BEGIN SELECT RAISE(ABORT, 'fixture outbox failure'); END");
    await expect(complete()).rejects.toThrow('fixture outbox failure');
    expect(f.sqlite.prepare('SELECT completed_at, lease_generation FROM sully_instant_group_receipts').get())
      .toEqual({ completed_at: null, lease_generation: lease.generation });
    expect(f.sqlite.prepare('SELECT encrypted_value FROM cloud_resource_metadata').all()).toEqual([]);
    f.sqlite.exec('DROP TRIGGER reject_outbox');
    f.sqlite.exec('CREATE TRIGGER ignore_outbox BEFORE INSERT ON message_outbox BEGIN SELECT RAISE(IGNORE); END');
    await expect(complete()).rejects.toThrow('sully_group_completion_publish');
    expect(f.sqlite.prepare('SELECT completed_at FROM sully_instant_group_receipts').get())
      .toEqual({ completed_at: null });
    f.sqlite.exec('DROP TRIGGER ignore_outbox');
    expect(await complete()).toMatchObject({ code: 'completed' });
  } finally {
    f.sqlite.close();
  }
});

it('fences an admitted round against a later authoritative revision without losing its receipt', async () => {
  const f = fixture();
  try {
    const request = round();
    const { lease, output, proof } = await completionFixture(f, request);
    f.setBase('base-2');
    expect(await f.admission.completeWithOutbox(owner, groupId, request.roundId, lease.generation, output))
      .toEqual({ code: 'stale_group_base' });
    f.advance(minute);
    expect(await f.admission.claimLease(owner, groupId, request.roundId)).toBeNull();
    expect(f.sqlite.prepare('SELECT id FROM message_outbox').all()).toEqual([]);
    expect(await f.admission.submit(owner, request, proof)).toMatchObject({ code: 'accepted', replay: true });
    expect(await f.admission.cancelWithTicket(owner, request, proof)).toBe('cancelled');
    const fresh = round({ baseVersion: 'base-2' });
    expect(await f.admission.submit(owner, fresh, await ticket(f.admission, fresh)))
      .toMatchObject({ code: 'accepted', replay: false, receipt: { groupSeq: 2 } });
  } finally {
    f.sqlite.close();
  }
});

it('preserves a completed receipt if the authoritative group version later changes', async () => {
  const f = fixture();
  try {
    const request = round();
    const { lease, output, proof } = await completionFixture(f, request);
    const result = await f.admission.completeWithOutbox(owner, groupId, request.roundId, lease.generation, output);
    f.setBase('base-2');
    expect(result.code).toBe('completed');
    expect(await f.admission.cancelWithTicket(owner, request, proof)).toBe('already_completed');
    expect(await f.admission.submit(owner, request, proof)).toMatchObject({
      code: 'accepted', replay: true, receipt: { status: 'completed' },
    });
    expect(f.sqlite.prepare('SELECT id FROM message_outbox').all()).toHaveLength(1);
  } finally {
    f.sqlite.close();
  }
});

it('registers and revises the scoped group exactly once without trusting the submit payload', async () => {
  const f = fixture();
  try {
    const group = 'group-not-yet-projected';
    const request = round({ groupId: group });
    expect(await f.admission.issueTicket(owner, request)).toEqual({ code: 'group_not_found' });
    const registrations = await Promise.all([
      f.admission.mutateGroupDirectory(owner, group, { kind: 'register' }),
      f.createDevice().mutateGroupDirectory(owner, group, { kind: 'register' }),
    ]);
    expect(registrations.map(r => r.code).sort()).toEqual(['group_exists', 'registered']);
    const created = registrations.find(r => r.code === 'registered');
    if (!created || !('baseVersion' in created)) throw new Error('No directory revision');
    const expectedVersion = created.baseVersion;
    expect(await f.admission.issueTicket(owner, request)).toEqual({ code: 'stale_group_base' });
    expect(await f.admission.mutateGroupDirectory(otherOwner, group, { kind: 'revise', expectedVersion }))
      .toEqual({ code: 'group_not_found' });
    expect(await f.createDevice(otherDeployment).mutateGroupDirectory(owner, group, { kind: 'retire', expectedVersion }))
      .toEqual({ code: 'group_not_found' });
    const revisions = await Promise.all([
      f.admission.mutateGroupDirectory(owner, group, { kind: 'revise', expectedVersion }),
      f.createDevice().mutateGroupDirectory(owner, group, { kind: 'revise', expectedVersion }),
    ]);
    expect(revisions.map(r => r.code).sort()).toEqual(['revised', 'stale_group_base']);
    const newer = revisions.find(r => r.code === 'revised');
    expect(newer).toMatchObject({ baseVersion: expect.not.stringMatching(expectedVersion) });
  } finally {
    f.sqlite.close();
  }
});

it('retires a group without recreating its directory or erasing previous receipts', async () => {
  const f = fixture();
  try {
    const first = round();
    const { lease, output, proof } = await completionFixture(f, first);
    const later = round();
    const laterProof = await ticket(f.admission, later);
    expect(await f.admission.mutateGroupDirectory(owner, groupId, { kind: 'retire', expectedVersion: 'base-1' }))
      .toMatchObject({ code: 'retired' });
    expect(await f.admission.mutateGroupDirectory(owner, groupId, { kind: 'register' }))
      .toEqual({ code: 'group_retired' });
    expect(await f.admission.issueTicket(owner, later)).toEqual({ code: 'group_retired' });
    expect(await f.admission.submit(owner, later, laterProof)).toEqual({ code: 'group_retired' });
    expect(await f.admission.completeWithOutbox(owner, groupId, first.roundId, lease.generation, output))
      .toEqual({ code: 'stale_group_base' });
    expect(await f.admission.submit(owner, first, proof)).toMatchObject({ code: 'accepted', replay: true });
    expect(await f.admission.cancelWithTicket(owner, first, proof)).toBe('cancelled');
    expect(f.sqlite.prepare('SELECT id FROM message_outbox').all()).toEqual([]);
  } finally {
    f.sqlite.close();
  }
});

function sweep(f: ReturnType<typeof fixture>, scope = { deployment, owner, groupId }, limit?: number) {
  return maintainInstantGroupRetention(f.db, scope, { masterKey: f.masterKey, now: f.now(), limit });
}

it('keeps an active round through its deadline and commits both lease fences before a retried input deletion', async () => {
  const f = fixture();
  try {
    const { device, request, proof, wake } = await scheduleFixture(f);
    await device.submit(owner, request, proof, packedInput);
    const uuid = wake.mock.calls[0][0];
    f.advance(30 * minute - 1);
    expect(await device.claimLease(owner, groupId, request.roundId)).toEqual({ generation: 1, expiresAt: start + 30 * minute });
    f.sqlite.prepare('UPDATE scheduled_messages SET lease_until = ?, lease_token = ? WHERE uuid = ?')
      .run(new Date(start + day + minute).toISOString(), 'synthetic-native-lease', uuid);
    expect(await sweep(f)).toEqual({ cleaned: 0, deferred: 0, tombstones: 0 });
    expect(f.sqlite.prepare('SELECT key FROM client_state').all()).toEqual([{ key: uuid }]);

    f.advance(1);
    f.sqlite.exec(`CREATE TRIGGER fail_retention BEFORE DELETE ON client_state
      BEGIN SELECT RAISE(ABORT, 'synthetic deletion failure'); END;`);
    expect(await sweep(f)).toEqual({ cleaned: 0, deferred: 1, failed: 1, tombstones: 0 });
    expect(f.sqlite.prepare('SELECT expired_at, lease_until, lease_generation FROM sully_instant_group_receipts').get())
      .toEqual({ expired_at: start + 30 * minute, lease_until: null, lease_generation: 2 });
    expect(f.sqlite.prepare('SELECT status, lease_until, lease_token FROM scheduled_messages').get())
      .toEqual({ status: 'failed', lease_until: null, lease_token: null });
    expect(f.sqlite.prepare('SELECT key FROM client_state').all()).toEqual([{ key: uuid }]);
    expect(await device.claimLease(owner, groupId, request.roundId)).toBeNull();

    f.sqlite.exec('DROP TRIGGER fail_retention');
    expect(await sweep(f)).toMatchObject({ cleaned: 0 });
    f.advance(minute);
    const restarted = f.createDevice();
    expect(await sweep(f)).toEqual({ cleaned: 1, deferred: 0, tombstones: 0 });
    expect(await sweep(f)).toEqual({ cleaned: 0, deferred: 0, tombstones: 0 });
    expect(await restarted.submit(owner, request, proof)).toMatchObject({ code: 'accepted', replay: true, receipt: { status: 'expired' } });
    expect(wake).toHaveBeenCalledTimes(1);
    for (const table of ['client_state', 'scheduled_messages', 'cloud_resource_metadata', 'message_outbox']) {
      expect(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
    f.advance(7 * day);
    expect(await sweep(f)).toMatchObject({ cleaned: 1 });
    expect(await device.submit(owner, request, proof, packedInput)).toEqual({ code: 'gone' });
    expect(wake).toHaveBeenCalledTimes(1);
    expect(f.sqlite.prepare('SELECT uuid FROM scheduled_messages').all()).toEqual([]);
  } finally {
    f.sqlite.close();
  }
});

it('uses the stored deadline even if a native input is touched and ticks resume at the 24-hour cutoff', async () => {
  const f = fixture();
  try {
    const { device, request, proof, wake } = await scheduleFixture(f);
    await device.submit(owner, request, proof, packedInput);
    const uuid = wake.mock.calls[0][0];
    f.advance(day);
    f.sqlite.prepare('UPDATE client_state SET updated_at = ? WHERE key = ?').run(f.now(), uuid);
    expect(await sweep(f)).toMatchObject({ cleaned: 1 });
    expect(f.sqlite.prepare('SELECT key FROM client_state').all()).toEqual([]);
    expect(f.sqlite.prepare('SELECT expired_at, input_deadline FROM sully_instant_group_receipts').get())
      .toEqual({ expired_at: start + 30 * minute, input_deadline: start + day });
  } finally {
    f.sqlite.close();
  }
});

it('disposes of cancelled input while preserving a completed result and its native ACK until the exact seven-day cutoff', async () => {
  const f = fixture();
  try {
    const { adapter, device, wake, request, proof } = await scheduleFixture(f);
    await device.submit(owner, request, proof, packedInput);
    const uuid = wake.mock.calls[0][0];
    expect(await device.cancelAccepted(owner, groupId, request.roundId)).toBe('cancelled');
    f.sqlite.prepare('UPDATE scheduled_messages SET lease_until = ?, lease_token = ? WHERE uuid = ?')
      .run(new Date(start + minute).toISOString(), 'finishing-lease', uuid);
    expect(await sweep(f)).toMatchObject({ cleaned: 0, deferred: 1 });
    expect(f.sqlite.prepare('SELECT key FROM client_state').all()).toEqual([{ key: uuid }]);
    f.advance(minute);
    expect(await sweep(f)).toMatchObject({ cleaned: 1 });
    expect(f.sqlite.prepare('SELECT key FROM client_state').all()).toEqual([]);
    const next = round();
    const { lease, output, proof: acceptedProof } = await completionFixture(f, next);
    const completed = await f.admission.completeWithOutbox(owner, groupId, next.roundId, lease.generation, output);
    if (completed.code !== 'completed') throw new Error('Fixture completion failed');
    const { resultId } = completed;
    const completedAt = f.now();
    expect(await adapter.ackOutboxMessages!(owner, [resultId], completedAt + 1)).toBe(1);
    expect(await sweep(f)).toMatchObject({ cleaned: 1 });
    f.advance(7 * day - 1);
    expect(await sweep(f)).toMatchObject({ cleaned: 1 }); // Earlier cancellation aged out first.
    expect(f.sqlite.prepare('SELECT acked_at FROM message_outbox WHERE message_id = ?').get(resultId)).toEqual({ acked_at: completedAt + 1 });
    expect(await f.admission.submit(owner, next, acceptedProof)).toMatchObject({ receipt: { status: 'completed', resultId } });
    const renewed = await f.admission.issueTicket(owner, next);
    if (renewed.code !== 'ticket') throw new Error('Fixture ticket missing');
    expect(renewed.expiresAt).toBe(completedAt + 7 * day);
    f.advance(1);
    expect(await sweep(f)).toMatchObject({ cleaned: 1 });
    expect(f.sqlite.prepare('SELECT message_id FROM message_outbox').all()).toEqual([]);
    expect(f.sqlite.prepare('SELECT resource_key FROM cloud_resource_metadata').all()).toEqual([]);
    expect(await f.admission.submit(owner, next, acceptedProof)).toEqual({ code: 'gone' });
    expect(await f.admission.submit(owner, next, renewed.ticket)).toEqual({ code: 'gone' });
    expect(await adapter.ackOutboxMessages!(owner, [resultId], f.now())).toBe(0);
  } finally {
    f.sqlite.close();
  }
});

it('bounds each pass, disposes of a pre-cancel tombstone, and never reopens its expired ticket', async () => {
  const f = fixture();
  try {
    await createD1Adapter(f.db).initSchema();
    const cancelled = round();
    const proof = await ticket(f.admission, cancelled);
    await f.admission.cancelWithTicket(owner, cancelled, proof);
    for (let i = 0; i < 11; i++) {
      const request = round();
      await f.admission.submit(owner, request, await ticket(f.admission, request));
      await f.admission.cancelAccepted(owner, groupId, request.roundId);
    }
    f.advance(7 * day - 1);
    const renewal = await f.admission.issueTicket(owner, cancelled);
    if (renewal.code !== 'ticket') throw new Error('Fixture ticket missing');
    expect(renewal.expiresAt - f.now()).toBe(1);
    expect(await sweep(f, { deployment, owner, groupId }, 100)).toEqual({ cleaned: 10, deferred: 0, tombstones: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sully_instant_group_receipts').get()).toEqual({ n: 11 });
    f.advance(1);
    expect(await sweep(f, { deployment, owner, groupId }, 10)).toEqual({ cleaned: 10, deferred: 0, tombstones: 0 });
    expect(await sweep(f, { deployment, owner, groupId }, 2)).toEqual({ cleaned: 1, deferred: 0, tombstones: 1 });
    expect(await f.admission.submit(owner, cancelled, renewal.ticket)).toEqual({ code: 'gone' });
    expect(f.sqlite.prepare('SELECT group_seq FROM sully_instant_groups WHERE deployment_id = ? AND owner_id = ? AND group_id = ?')
      .get(deployment, owner, groupId)).toEqual({ group_seq: 11 });
  } finally {
    f.sqlite.close();
  }
});

it('runs in the native tick maintenance phase and only cleans the trusted deployment, owner and group', async () => {
  const f = fixture();
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Fixture forbids outgoing requests'));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(start - minute);
  try {
    const { adapter, request, tick, device, proof } = await scheduleFixture(f);
    await device.submit(owner, request, proof, packedInput);
    const other = { ...request, groupId: otherGroup };
    await device.submit(owner, other, await ticket(device, other), packedInput);
    await device.submit(otherOwner, request, await ticket(device, request, otherOwner), packedInput);
    const anotherWorker = f.createDevice(otherDeployment, tick);
    await anotherWorker.submit(owner, request, await ticket(anotherWorker, request), packedInput);
    const expiry = new Date(start + day).toISOString();
    f.sqlite.prepare(`INSERT INTO scheduled_messages (user_id, uuid, encrypted_payload, message_type, next_send_at, status, created_at, updated_at)
      VALUES (?, 'single-task', 'single-task-ciphertext', 'instant', ?, 'pending', ?, ?)`).run(owner, expiry, expiry, expiry);
    f.sqlite.prepare(`INSERT INTO client_state(user_id, namespace, key, value, updated_at)
      VALUES (?, 'amsg:instant-input', 'single-state', 'single-state-ciphertext', ?)`).run(owner, start);
    f.sqlite.prepare(`INSERT INTO message_outbox(user_id, message_id, task_uuid, message_index, total_messages, payload, created_at)
      VALUES (?, 'single-outbox', 'single-task', 1, 1, 'single-outbox-ciphertext', ?)`).run(owner, start);
    f.advance(day);
    const nativeCleanup = adapter.cleanupClientState!.bind(adapter);
    const groupMaintenance = vi.fn(async () => sweep(f));
    vi.spyOn(adapter, 'cleanupClientState').mockImplementation(async targets => {
      const cleaned = await nativeCleanup(targets);
      await groupMaintenance();
      return cleaned;
    });
    await runScheduledTick({ db: adapter, masterKey: f.masterKey });
    expect(groupMaintenance).toHaveBeenCalledOnce();
    expect(await groupMaintenance.mock.results[0].value).toMatchObject({ cleaned: 1 });
    expect(outbound).not.toHaveBeenCalled();
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM client_state WHERE namespace = ?').get(INSTANT_GROUP_INPUT_NAMESPACE)).toEqual({ n: 3 });
    expect(f.sqlite.prepare('SELECT value FROM client_state WHERE key = ?').get('single-state')).toEqual({ value: 'single-state-ciphertext' });
    expect(f.sqlite.prepare('SELECT status FROM scheduled_messages WHERE uuid = ?').get('single-task')).toEqual({ status: 'pending' });
    expect(f.sqlite.prepare('SELECT payload FROM message_outbox WHERE message_id = ?').get('single-outbox')).toEqual({ payload: 'single-outbox-ciphertext' });
  } finally {
    vi.useRealTimers();
    outbound.mockRestore();
    f.sqlite.close();
  }
});

it('keeps an unproven replacement and does not erase its receipt or other native rows', async () => {
  const f = fixture();
  try {
    const { device, request, proof, wake } = await scheduleFixture(f);
    await device.submit(owner, request, proof, packedInput);
    const uuid = wake.mock.calls[0][0];
    f.sqlite.prepare('UPDATE client_state SET value = ? WHERE key = ?').run('unproven-state', uuid);
    f.advance(8 * day);
    expect(await sweep(f)).toEqual({ cleaned: 0, deferred: 1, tombstones: 0 });
    expect(f.sqlite.prepare('SELECT value FROM client_state WHERE key = ?').get(uuid)).toEqual({ value: 'unproven-state' });
    expect(f.sqlite.prepare('SELECT uuid, status FROM scheduled_messages').all()).toEqual([{ uuid, status: 'failed' }]);
    expect(f.sqlite.prepare('SELECT round_id, expired_at FROM sully_instant_group_receipts').all())
      .toEqual([{ round_id: request.roundId, expired_at: start + 30 * minute }]);
  } finally {
    f.sqlite.close();
  }
});

it.each(['present', 'native deletion', 'orphaned metadata'] as const)('applies the unacked output cap with %s', async mode => {
  const f = fixture();
  try {
    const request = round();
    const { adapter, lease, output, proof } = await completionFixture(f, request);
    const completed = await f.admission.completeWithOutbox(owner, groupId, request.roundId, lease.generation, output);
    if (completed.code !== 'completed') throw new Error('Fixture completion failed');
    const { resultId } = completed;
    if (mode === 'orphaned metadata') f.sqlite.exec('DROP TRIGGER trg_cloud_metadata_outbox_delete');
    if (mode !== 'present') expect(await adapter.deleteOutboxMessages!(owner, [resultId])).toBe(1);
    f.advance(7 * day - 1);
    expect(await sweep(f)).toMatchObject({ cleaned: 1 });
    expect(await f.admission.submit(owner, request, proof)).toMatchObject({ receipt: { status: 'completed', resultId } });
    expect(f.sqlite.prepare('SELECT message_id FROM message_outbox').all()).toEqual(mode === 'present' ? [{ message_id: resultId }] : []);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_resource_metadata').get()).toEqual({ n: mode === 'native deletion' ? 0 : 1 });
    f.advance(1);
    expect(await sweep(f)).toMatchObject({ cleaned: 1 });
    expect(f.sqlite.prepare('SELECT message_id FROM message_outbox').all()).toEqual([]);
    expect(f.sqlite.prepare('SELECT resource_key FROM cloud_resource_metadata').all()).toEqual([]);
    expect(await f.admission.submit(owner, request, proof)).toEqual({ code: 'gone' });
  } finally {
    f.sqlite.close();
  }
});

it('keeps an unexpected native chunk and its root instead of bypassing the native sidecar trigger', async () => {
  const f = fixture();
  try {
    const { device, request, proof, wake } = await scheduleFixture(f);
    await device.submit(owner, request, proof, packedInput);
    const uuid = wake.mock.calls[0][0];
    f.sqlite.prepare('INSERT INTO client_state(user_id, namespace, key, value, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(owner, `\u001famsg-chunks\u001f${INSTANT_GROUP_INPUT_NAMESPACE}`, `${uuid}\u001f0`, 'unproven chunk', start);
    f.advance(day);
    expect(await sweep(f)).toMatchObject({ cleaned: 0, deferred: 1 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM client_state').get()).toEqual({ n: 2 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_resource_metadata').get()).toEqual({ n: 2 });
    expect(f.sqlite.prepare('SELECT status FROM scheduled_messages').get()).toEqual({ status: 'failed' });
  } finally {
    f.sqlite.close();
  }
});
