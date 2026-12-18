import { createRequire } from 'node:module';
import { createD1Adapter } from '@rei-standard/amsg-server/cloudflare';
import { expect, it } from 'vitest';
import worker from './index';
import { createInstantGroupAdmission, INSTANT_GROUP_ADMISSION_SCHEMA, type GroupRoundRequest } from './instantGroupAdmission';
import { AMSG_BUNDLE_VERSION } from '../../../utils/amsgBundleVersion';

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
    execute: () => ({ success: true, results: sqlite.prepare(sql).all(...args) }),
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
  const createDevice = (deploymentId = deployment) => createInstantGroupAdmission(db, {
    deployment: deploymentId, masterKey, now: () => clock,
  });
  const admission = createDevice();
  return {
    sqlite, db, admission, createDevice, masterKey,
    abortNextBatch: () => { abortBatch = true; },
    advance: (ms: number) => { clock += ms; },
    setBase: (base: string) => sqlite.prepare('UPDATE sully_instant_groups SET base_version = ? WHERE deployment_id = ? AND owner_id = ? AND group_id = ?')
      .run(base, deployment, owner, groupId),
  };
}

const round = (changes?: Partial<GroupRoundRequest>): GroupRoundRequest => ({
  protocolVersion: 1, groupId, roundId: crypto.randomUUID(), digest: 'a'.repeat(64), baseVersion: 'base-1', ...changes,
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
