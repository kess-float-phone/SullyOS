import { createD1Adapter, decryptFromStorage, decryptPayload, deriveUserEncryptionKey, encryptForStorage, encryptPayload, kickInstantTick } from '@rei-standard/amsg-server/cloudflare';
import { INSTANT_GROUP_PROTOCOL_V1, instantGroupAnchorMaterial } from '../../../utils/instantGroupProtocol';
import { splitGroupPlainText } from '../../../utils/groupChat/parse';
import { unpackInstantGroupContext } from '../../../utils/instantGroupContext';
import { INSTANT_GROUP_INPUT_NAMESPACE, INSTANT_GROUP_STATE_ROW_BYTES, instantGroupScheduleStatements, prepareInstantGroupSchedule } from './instantGroupSchedule';
import { createInstantGroupInputCipher, digestInstantGroupInput, instantGroupResultId, INSTANT_GROUP_TERMINAL_TTL_MS as TERMINAL_RECEIPT_MS } from './instantGroupInput';
import { INSTANT_GROUP_STAGE_NAMESPACE, openInstantGroupStage, sealInstantGroupStage, validInstantGroupStage } from './instantGroupStage';
import type { GroupDirectoryCommand, GroupDirectoryResult } from '../../../utils/groupChat/groupDirectoryProtocol';

const TICKET_MS = 10 * 60_000;
const ROUND_MS = 30 * 60_000;

interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
}

interface AdmissionDb {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<{ results: unknown[] }[]>;
}

// Only the isolated harness initializes this schema.
export const INSTANT_GROUP_ADMISSION_SCHEMA = `
  CREATE TABLE sully_instant_groups (
    deployment_id TEXT NOT NULL, owner_id TEXT NOT NULL, group_id TEXT NOT NULL,
    base_version TEXT NOT NULL, group_seq INTEGER NOT NULL DEFAULT 0, retired_at INTEGER,
    last_operation_id TEXT, last_operation_command TEXT,
    PRIMARY KEY (deployment_id, owner_id, group_id)
  );
  CREATE TABLE sully_instant_group_receipts (
    deployment_id TEXT NOT NULL, owner_id TEXT NOT NULL, group_id TEXT NOT NULL, round_id TEXT NOT NULL,
    digest TEXT NOT NULL, base_version TEXT NOT NULL, group_seq INTEGER NOT NULL, accepted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    cancelled_at INTEGER, completed_at INTEGER, result_id TEXT, lease_generation INTEGER NOT NULL DEFAULT 0, lease_until INTEGER,
    scheduled_task_uuid TEXT UNIQUE,
    expired_at INTEGER, retention_due_at INTEGER NOT NULL, input_deadline INTEGER,
    state_value_sha TEXT, state_metadata_sha TEXT, task_metadata_sha TEXT,
    stage_generation INTEGER, stage_value_sha TEXT, stage_metadata_sha TEXT,
    outbox_payload_sha TEXT, outbox_metadata_sha TEXT,
    PRIMARY KEY (deployment_id, owner_id, group_id, round_id),
    UNIQUE (deployment_id, owner_id, group_id, group_seq)
  );
  CREATE TABLE sully_instant_group_pre_cancels (
    deployment_id TEXT NOT NULL, owner_id TEXT NOT NULL, group_id TEXT NOT NULL, round_id TEXT NOT NULL,
    digest TEXT NOT NULL, cancelled_at INTEGER NOT NULL,
    PRIMARY KEY (deployment_id, owner_id, group_id, round_id)
  );
  CREATE TABLE sully_instant_group_completion_assertions (
    ok INTEGER NOT NULL CONSTRAINT sully_group_completion_fence CHECK (ok = 1),
    published INTEGER CONSTRAINT sully_group_completion_publish CHECK (published = 1)
  );
  CREATE INDEX sully_instant_group_expiry ON sully_instant_group_receipts(deployment_id, owner_id, group_id, expires_at);
  CREATE INDEX sully_instant_group_retention ON sully_instant_group_receipts(deployment_id, owner_id, group_id, retention_due_at);
  CREATE INDEX sully_instant_group_pre_cancel_retention ON sully_instant_group_pre_cancels(deployment_id, owner_id, group_id, cancelled_at);
  CREATE TRIGGER sully_instant_group_advance_seq AFTER INSERT ON sully_instant_group_receipts
  BEGIN
    UPDATE sully_instant_groups SET group_seq = NEW.group_seq
    WHERE deployment_id = NEW.deployment_id AND owner_id = NEW.owner_id AND group_id = NEW.group_id;
  END;
`;

export interface GroupRoundRequest {
  protocolVersion: number;
  groupId: string;
  roundId: string;
  digest: string;
  baseVersion: string;
}

type Ticket = Awaited<ReturnType<typeof encryptPayload>>;

type Rejection = 'unsupported_protocol' | 'invalid_round' | 'invalid_ticket' | 'group_not_found'
  | 'stale_group_base' | 'round_id_conflict' | 'group_retired' | 'gone';

type Admission = { code: Rejection | 'cancelled' | 'invalid_input' | 'digest_mismatch' | 'input_too_large' | 'tick_unavailable' }
  | { code: 'group_busy'; groupSeq: number } | {
  code: 'accepted'; replay: boolean; receipt: {
    roundId: string; groupSeq: number; status: 'accepted' | 'cancelled' | 'completed' | 'expired'; acceptedAt: number; expiresAt: number; resultId?: string;
  };
  dispatch?: 'kicked' | 'kick_failed';
};

interface ReceiptRow {
  digest: string;
  group_seq: number;
  accepted_at: number;
  expires_at: number;
  cancelled_at: number | null;
  completed_at: number | null;
  result_id: string | null;
}

const validScopeId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128;

export type GroupDirectoryMutation = GroupDirectoryCommand;
interface GroupDirectoryRow { base_version: string; retired_at: number | null }

const validRound = ({ groupId, roundId, digest, baseVersion }: GroupRoundRequest): boolean =>
  validScopeId(groupId)
  && typeof roundId === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(roundId)
  && typeof digest === 'string' && /^[\da-f]{64}$/.test(digest)
  && typeof baseVersion === 'string' && baseVersion.length > 0 && baseVersion.length <= 128;

/** Isolated admission for an already authenticated AMSg owner. No production POST calls this. */
export function createInstantGroupAdmission(db: AdmissionDb, options: {
  deployment: string;
  masterKey: string;
  now?: () => number;
  instantTick?: Parameters<typeof kickInstantTick>[0];
}) {
  const now = options.now ?? Date.now;
  const { deployment, instantTick } = options;
  // Use a server-only purpose and deployment context, distinct from the AMSg client key.
  const ticketKey = (owner: string) => deriveUserEncryptionKey(
    JSON.stringify(['sully:instant-group:ticket:v1', deployment, owner]), options.masterKey,
  );

  const scope = (owner: string, groupId: string, roundId: string): [string, string, string, string] =>
    [deployment, owner, groupId, roundId];
  const whereScope = 'deployment_id = ? AND owner_id = ? AND group_id = ? AND round_id = ?';
  // No ticket assertion or per-character fire_pack can act as the directory.
  // The adapter must feed a non-reusing revision from the authorized group
  // lifecycle. Match that revision again at lease claim and atomic publication.
  const currentGroupRevision = `EXISTS (
    SELECT 1 FROM sully_instant_groups AS g
    WHERE g.deployment_id = sully_instant_group_receipts.deployment_id
      AND g.owner_id = sully_instant_group_receipts.owner_id
      AND g.group_id = sully_instant_group_receipts.group_id
      AND g.retired_at IS NULL AND g.base_version = sully_instant_group_receipts.base_version
  )`;

  async function readTicket(owner: string, round: GroupRoundRequest, ticket: Ticket) {
    try {
      const claims: GroupRoundRequest & { owner: string; expiresAt: number } = await decryptPayload(ticket, await ticketKey(owner));
      return claims?.owner === owner && claims.groupId === round.groupId && claims.roundId === round.roundId
        && claims.digest === round.digest && claims.baseVersion === round.baseVersion
        && claims.protocolVersion === round.protocolVersion && Number.isSafeInteger(claims.expiresAt) ? claims : null;
    } catch {
      return null;
    }
  }

  const groupScope = 'deployment_id = ? AND owner_id = ? AND group_id = ?';
  const readGroup = (owner: string, groupId: string) => db.prepare(
    `SELECT base_version, retired_at, last_operation_id, last_operation_command FROM sully_instant_groups WHERE ${groupScope}`,
  ).bind(deployment, owner, groupId);

  // Native state and its accepted receipt must share the authenticated owner
  // and worker-generated task UUID. Caller data cannot select a storage key.
  const leasedInput = (owner: string, groupId: string, roundId: string, generation: number, taskId: string, at: number) =>
    db.prepare(`SELECT digest, base_version, state_value_sha, st.value AS value,
      lease_until, expires_at, input_deadline, stage_value_sha
      FROM sully_instant_group_receipts
      JOIN client_state AS st ON st.user_id = sully_instant_group_receipts.owner_id
        AND st.namespace = ? AND st.key = sully_instant_group_receipts.scheduled_task_uuid
      WHERE ${whereScope} AND scheduled_task_uuid = ? AND lease_generation = ?
        AND lease_until > ? AND expires_at > ? AND input_deadline > ?
        AND cancelled_at IS NULL AND completed_at IS NULL AND expired_at IS NULL AND ${currentGroupRevision}`)
      .bind(INSTANT_GROUP_INPUT_NAMESPACE, ...scope(owner, groupId, roundId), taskId, generation, at, at, at);

  type StageRow = { digest: string; group_seq: number; generation: number | null; value_sha: string | null; metadata_sha: string | null;
    value: string | null; metadata: string | null };
  const readStageRow = (owner: string, groupId: string, roundId: string, taskId: string) =>
    db.prepare(`SELECT digest, group_seq, stage_generation AS generation, stage_value_sha AS value_sha,
        stage_metadata_sha AS metadata_sha, st.value, m.encrypted_value AS metadata
      FROM sully_instant_group_receipts
      LEFT JOIN client_state AS st ON st.user_id = owner_id AND st.namespace = ? AND st.key = scheduled_task_uuid
      LEFT JOIN cloud_resource_metadata AS m ON m.user_id = owner_id AND m.resource_key = json_array('state', ?, scheduled_task_uuid)
      WHERE ${whereScope} AND scheduled_task_uuid = ?`)
      .bind(INSTANT_GROUP_STAGE_NAMESPACE, INSTANT_GROUP_STAGE_NAMESPACE, ...scope(owner, groupId, roundId), taskId)
      .first<StageRow>();
  const proveStage = async (r: StageRow) => r.generation === null
    ? r.value === null && r.metadata === null && r.value_sha === null && r.metadata_sha === null
    : typeof r.value === 'string' && r.value.length <= INSTANT_GROUP_STATE_ROW_BYTES && typeof r.metadata === 'string'
      && await digestInstantGroupInput(r.value) === r.value_sha && await digestInstantGroupInput(r.metadata) === r.metadata_sha;

    // Isolated scheduled-execution read. The eventual provider and completion
    // paths must still perform their own live-lease/cancellation checks.
  async function readLeasedContext(owner: string, groupId: string, roundId: string, generation: number, taskId: string) {
      if (!validScopeId(owner) || !validScopeId(groupId) || !validScopeId(roundId) || !validScopeId(taskId)
        || !Number.isSafeInteger(generation) || generation < 1) return { code: 'unavailable' } as const;
      type Stored = { digest: string; base_version: string; state_value_sha: string; value: string;
        lease_until: number; expires_at: number; input_deadline: number };
      const read = () => leasedInput(owner, groupId, roundId, generation, taskId, now()).first<Stored>();
      const row = await read();
      if (!row) return { code: 'unavailable' } as const;
      const inputScope = { deployment, owner, groupId, roundId, baseVersion: row.base_version, digest: row.digest };
      let result: ReturnType<typeof unpackInstantGroupContext>;
      try {
        if (typeof row.value !== 'string' || row.value.length > INSTANT_GROUP_STATE_ROW_BYTES
          || await digestInstantGroupInput(row.value) !== row.state_value_sha) return { code: 'invalid_input' } as const;
        const sealed = await decryptFromStorage(row.value, await deriveUserEncryptionKey(owner, options.masterKey));
        const packed = await createInstantGroupInputCipher(options.masterKey, now).open(inputScope, sealed, 'accepted');
        if (packed.code !== 'opened') return { code: 'invalid_input' } as const;
        result = unpackInstantGroupContext(packed.packedInput, inputScope);
      } catch {
        // Do not expose ciphertext, plaintext, or provider credentials.
        return { code: 'invalid_input' } as const;
      }
      if (result.code !== 'accepted') return { code: 'invalid_input' } as const;
      const current = await read();
      if (!current || current.state_value_sha !== row.state_value_sha || current.value !== row.value
        || current.base_version !== row.base_version || current.digest !== row.digest
        || Math.min(current.lease_until, current.expires_at, current.input_deadline) <= now()) {
        return { code: 'unavailable' } as const;
      }
      return { code: 'ready', context: result.context } as const;
  }

  type CompletionInput = {
    payload: Readonly<Record<string, unknown>>;
    userKey: Parameters<typeof encryptForStorage>[1];
    cloudGuard: { owner: { type: string; id: string }; generation: number };
    encryptedCloudMetadata: string;
  };
  async function completeOutbox(owner: string, groupId: string, roundId: string, generation: number,
    result: CompletionInput, staged?: { taskId: string; proof: StageRow }) {
      if (!Number.isSafeInteger(generation) || generation < 1 || !result.encryptedCloudMetadata
        || !result.cloudGuard?.owner?.id) throw new Error('Missing group completion fence or ownership');
      const resultId = instantGroupResultId(deployment, groupId, roundId);
      const keys = scope(owner, groupId, roundId);
      const payload = await encryptForStorage(JSON.stringify({
        ...result.payload, messageId: resultId, taskUuid: roundId, messageIndex: 1, totalMessages: 1,
      }), result.userKey);
      const resultMetadata = result.encryptedCloudMetadata;
      const [payloadSha, metadataSha] = await Promise.all([payload, resultMetadata].map(digestInstantGroupInput));
      const at = now();
      const stageFence = staged ? `scheduled_task_uuid = ? AND input_deadline > ? AND expired_at IS NULL
        AND stage_generation = ? AND stage_value_sha = ? AND stage_metadata_sha = ?
        AND digest = ? AND group_seq = ?
        AND (SELECT value FROM client_state WHERE user_id = ? AND namespace = ? AND key = ?) IS ?
        AND (SELECT encrypted_value FROM cloud_resource_metadata WHERE user_id = ? AND resource_key = ?) IS ?`
        : 'scheduled_task_uuid IS NULL';
      const stageParams = staged ? [
        staged.taskId, at, generation, staged.proof.value_sha, staged.proof.metadata_sha,
        staged.proof.digest, staged.proof.group_seq,
        owner, INSTANT_GROUP_STAGE_NAMESPACE, staged.taskId, staged.proof.value, owner,
        JSON.stringify(['state', INSTANT_GROUP_STAGE_NAMESPACE, staged.taskId]), staged.proof.metadata,
      ] : [];

      // Reuse native append so its guard, encrypted ownership, dedupe and ACK
      // behavior remain authoritative. Prepend the group CAS to that D1 batch,
      // fail closed if the lease lost or if its reserved message ID already exists.
      let ranBatch = false;
      const binding = {
        prepare: (sql: string) => db.prepare(sql),
        batch: async (statements: Statement[]) => {
          if (ranBatch) throw new Error('Group completion must use one native batch');
          ranBatch = true;
          const result = await db.batch([
            db.prepare(`UPDATE sully_instant_group_receipts
              SET completed_at = ?, result_id = ?, lease_until = NULL, retention_due_at = ?,
                outbox_payload_sha = ?, outbox_metadata_sha = ?
              WHERE ${whereScope} AND cancelled_at IS NULL AND completed_at IS NULL AND expires_at > ?
                AND lease_generation = ? AND lease_until > ? AND ${currentGroupRevision} AND ${stageFence}
                AND NOT EXISTS (SELECT 1 FROM message_outbox WHERE user_id = ? AND message_id = ?)`)
              .bind(at, resultId, at, payloadSha, metadataSha, ...keys, at, generation, at, ...stageParams, owner, resultId),
            db.prepare(`INSERT INTO sully_instant_group_completion_assertions(ok)
              SELECT 0 WHERE changes() <> 1`),
            ...statements,
            db.prepare(`INSERT INTO sully_instant_group_completion_assertions(ok, published)
              SELECT 1, 0 WHERE NOT EXISTS (
                SELECT 1 FROM message_outbox AS o JOIN cloud_resource_metadata AS m
                  ON m.user_id = o.user_id AND m.resource_key = ?
                WHERE o.user_id = ? AND o.message_id = ? AND o.payload = ?
                  AND o.acked_at IS NULL AND m.encrypted_value = ?
              )`).bind(JSON.stringify(['outbox', resultId]), owner, resultId, payload, resultMetadata),
          ]);
          return result.slice(2, -1);
        },
      };
      const adapter = createD1Adapter(binding);
      try {
        const written = await adapter.appendOutboxMessages!(owner, [{
          message_id: resultId, task_uuid: roundId, message_index: 1, total_messages: 1,
          payload, created_at: at, encryptedCloudMetadata: resultMetadata,
          expectedCloudMetadata: null, cloudGuard: result.cloudGuard,
        }]);
        if (!ranBatch || written !== 1) throw new Error('Native outbox completion was not confirmed');
        return { code: 'completed', resultId } as const;
      } catch (error) {
        if (!/sully_group_completion_fence/.test(error instanceof Error ? error.message : '')) throw error;
        const row = await db.prepare(`SELECT cancelled_at, completed_at, result_id, expires_at,
            ${currentGroupRevision} AS revision_matches
          FROM sully_instant_group_receipts WHERE ${whereScope}`)
          .bind(...keys).first<ReceiptRow & { revision_matches: 0 | 1 }>();
        if (!row || at >= (row.completed_at ?? row.cancelled_at ?? row.expires_at) + TERMINAL_RECEIPT_MS) {
          return { code: 'gone' } as const;
        }
        if (row.completed_at !== null) return { code: 'already_completed', resultId: row.result_id! } as const;
        if (row.cancelled_at !== null) return { code: 'cancelled' } as const;
        if (row.expires_at <= at) return { code: 'expired' } as const;
        if (!row.revision_matches) return { code: 'stale_group_base' } as const;
        return { code: 'lost_lease_or_result_conflict' } as const;
      }
  }

  // These methods are internal to the isolated lifecycle harness. An authenticated
  // worker adapter must supply the owner; never derive it from the request body.
  return {
    // Only the authenticated group lifecycle adapter may call this. Neither
    // ticket issuance nor submission may register or mutate a directory row.
    // The owner is from AMSg auth, not a request field; no route is wired here.
    async mutateGroupDirectory(owner: string, groupId: string, command: GroupDirectoryMutation, operationId?: string): Promise<GroupDirectoryResult> {
      if (!validScopeId(owner) || !validScopeId(groupId)) return { code: 'invalid_group' } as const;
      if (operationId !== undefined && !validScopeId(operationId)) return { code: 'invalid_group' };
      const operation = operationId ?? null;
      const version = crypto.randomUUID();
      const at = now();
      let mutation: Statement;
      let commandKey: string;
      let success: 'registered' | 'revised' | 'retired';
      if (command.kind === 'register') {
        commandKey = JSON.stringify(['register']);
        success = 'registered';
        mutation = db.prepare(`INSERT INTO sully_instant_groups
            (deployment_id, owner_id, group_id, base_version, last_operation_id, last_operation_command)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING base_version`)
          .bind(deployment, owner, groupId, version, operation, operation ? commandKey : null);
      } else if (command.kind === 'retireRegistration') {
        if (!operation || !validScopeId(command.registrationId) || operation === command.registrationId) return { code: 'invalid_group' };
        commandKey = JSON.stringify(['retireRegistration', command.registrationId]);
        success = 'retired';
        // Order deletion against an uncertain registration. A late register
        // finds the tombstone. Another device's registration cannot be revoked.
        mutation = db.prepare(`INSERT INTO sully_instant_groups
            (deployment_id, owner_id, group_id, base_version, retired_at, last_operation_id, last_operation_command)
            VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(deployment_id, owner_id, group_id) DO UPDATE SET
              base_version = excluded.base_version, retired_at = excluded.retired_at,
              last_operation_id = excluded.last_operation_id, last_operation_command = excluded.last_operation_command
            WHERE retired_at IS NULL AND last_operation_id = ? AND last_operation_command = ? RETURNING base_version`)
          .bind(deployment, owner, groupId, version, at, operation, commandKey, command.registrationId, JSON.stringify(['register']));
      } else if (command.kind === 'revise' || command.kind === 'retire') {
        if (!validScopeId(command.expectedVersion)) return { code: 'invalid_group' };
        commandKey = JSON.stringify([command.kind, command.expectedVersion]);
        success = command.kind === 'retire' ? 'retired' : 'revised';
        mutation = db.prepare(`UPDATE sully_instant_groups
            SET base_version = ?, retired_at = ?, last_operation_id = ?, last_operation_command = ?
            WHERE ${groupScope} AND base_version = ? AND retired_at IS NULL
              AND (? IS NULL OR last_operation_id IS NOT ?) RETURNING base_version`)
          .bind(version, command.kind === 'retire' ? at : null, operation, operation ? commandKey : null,
            deployment, owner, groupId, command.expectedVersion, operation, operation);
      } else {
        return { code: 'invalid_group' };
      }
      const [change, state] = await db.batch([mutation, readGroup(owner, groupId)]);
      const row = state.results[0] as (GroupDirectoryRow & { last_operation_id: string | null; last_operation_command: string | null }) | undefined;
      if (change.results.length) return { code: success, baseVersion: version };
      if (!row) return { code: 'group_not_found' } as const;
      if (operation && row.last_operation_id === operation) return row.last_operation_command === commandKey
        ? { code: 'already_applied', baseVersion: row.base_version } : { code: 'operation_conflict' };
      if (row.retired_at !== null) return { code: 'group_retired' } as const;
      // An old editor can inspect the latest version, but gets no silent retry.
      return { code: command.kind === 'register' ? 'group_exists' : 'stale_group_base', baseVersion: row.base_version } as const;
    },

    async claimLease(owner: string, groupId: string, roundId: string) {
      const at = now();
      return db.prepare(`UPDATE sully_instant_group_receipts
        SET lease_generation = lease_generation + 1, lease_until = MIN(expires_at, ?)
        WHERE ${whereScope} AND cancelled_at IS NULL AND completed_at IS NULL AND expires_at > ?
          AND (lease_until IS NULL OR lease_until <= ?) AND ${currentGroupRevision}
        RETURNING lease_generation AS generation, lease_until AS expiresAt`)
        .bind(at + 60_000, ...scope(owner, groupId, roundId), at, at)
        .first<{ generation: number; expiresAt: number }>();
    },

    readLeasedContext,

    // Isolated append-only snapshot. A reclaimed lease can restart at ordinal
    // one; it may not read or publish the prior lease's unpublished segments.
    async saveLeasedStage(owner: string, groupId: string, roundId: string, generation: number, taskId: string, next: unknown) {
      const authorized = await readLeasedContext(owner, groupId, roundId, generation, taskId);
      if (authorized.code !== 'ready') return authorized;
      const members = new Set(authorized.context.members.map(member => member.id));
      if (!validInstantGroupStage(next, members)
        || (authorized.context.mode === 'director' ? next.segments.length !== 1
          : next.segments.length > members.size || next.segments.some((segment, i) =>
            segment.some(bubble => bubble.charId !== authorized.context.members[i].id)))) {
        return { code: 'invalid_stage' } as const;
      }
      const snapshot = await readStageRow(owner, groupId, roundId, taskId);
      if (!snapshot) return { code: 'unavailable' } as const;
      if (!await proveStage(snapshot)) return { code: 'invalid_stage' } as const;
      const inputScope = { ...authorized.context.scope, roundId, digest: snapshot.digest, generation, taskId };
      if (snapshot.generation === generation && snapshot.value === null) return { code: 'invalid_stage' } as const;
      const previous = snapshot.generation === generation && snapshot.value !== null
        ? await openInstantGroupStage(inputScope, options.masterKey, snapshot.value, members) : null;
      if (snapshot.generation === generation && !previous) return { code: 'invalid_stage' } as const;
      const older = previous?.segments ?? [];
      const same = older.every((segment, i) => next.segments[i]?.length === segment.length
        && segment.every((line, j) => next.segments[i][j].charId === line.charId && next.segments[i][j].content === line.content));
      if (!same || next.segments.length !== older.length + 1) return { code: 'stage_conflict' } as const;
      const sealed = await sealInstantGroupStage(inputScope, options.masterKey, next, members);
      if (!sealed) return { code: 'invalid_stage' } as const;
      const at = now();
      const keys = scope(owner, groupId, roundId);
      const rowKeys = [owner, INSTANT_GROUP_STAGE_NAMESPACE, taskId];
      const metadataKey = JSON.stringify(['state', INSTANT_GROUP_STAGE_NAMESPACE, taskId]);
      const selected = `EXISTS (SELECT 1 FROM sully_instant_group_receipts WHERE ${whereScope}
        AND scheduled_task_uuid = ? AND stage_generation = ? AND stage_value_sha = ? AND stage_metadata_sha = ?)`;
      // An encrypted value has a fresh randomized digest. That exact digest
      // elects both native rows only if the receipt CAS won this transaction.
      const election = [...keys, taskId, generation, sealed.valueSha, sealed.metadataSha];
      const stateWhere = 'user_id = ? AND namespace = ? AND key = ?';
      const [moved] = await db.batch([
        db.prepare(`UPDATE sully_instant_group_receipts SET stage_generation = ?, stage_value_sha = ?, stage_metadata_sha = ?
          WHERE ${whereScope} AND scheduled_task_uuid = ? AND digest = ? AND base_version = ?
            AND lease_generation = ? AND lease_until > ? AND expires_at > ? AND input_deadline > ?
            AND cancelled_at IS NULL AND completed_at IS NULL AND expired_at IS NULL AND ${currentGroupRevision}
            AND COALESCE((SELECT active = 1 AND generation = 0 FROM cloud_data_owners
              WHERE user_id = ? AND owner_type = 'group' AND owner_id = ?), 1)
            AND stage_generation IS ? AND stage_value_sha IS ? AND stage_metadata_sha IS ?
            AND (SELECT value FROM client_state WHERE ${stateWhere}) IS ?
            AND (SELECT encrypted_value FROM cloud_resource_metadata WHERE user_id = ? AND resource_key = ?) IS ?
          RETURNING stage_generation`)
          .bind(generation, sealed.valueSha, sealed.metadataSha, ...keys, taskId, snapshot.digest, inputScope.baseVersion,
            generation, at, at, at, owner, sealed.groupOwnerId, snapshot.generation, snapshot.value_sha, snapshot.metadata_sha,
            ...rowKeys, snapshot.value, owner, metadataKey, snapshot.metadata),
        db.prepare(`INSERT INTO client_state (user_id, namespace, key, value, updated_at)
          SELECT ?, ?, ?, ?, ? WHERE ${selected}
          ON CONFLICT(user_id, namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
          .bind(...rowKeys, sealed.ciphertext, at, ...election),
        db.prepare(`INSERT INTO cloud_resource_metadata (user_id, resource_key, encrypted_value)
          SELECT ?, ?, ? WHERE ${selected}
          ON CONFLICT(user_id, resource_key) DO UPDATE SET encrypted_value = excluded.encrypted_value`)
          .bind(owner, metadataKey, sealed.metadata, ...election),
        db.prepare(`INSERT INTO cloud_guard_assertions(allowed) SELECT 0 WHERE ${selected} AND NOT (
          EXISTS (SELECT 1 FROM client_state WHERE ${stateWhere} AND value = ?)
          AND EXISTS (SELECT 1 FROM cloud_resource_metadata WHERE user_id = ? AND resource_key = ? AND encrypted_value = ?))`)
          .bind(...election, ...rowKeys, sealed.ciphertext, owner, metadataKey, sealed.metadata),
      ]);
      return moved.results.length === 1 ? { code: 'staged', ordinal: next.segments.length } as const : { code: 'stage_conflict' } as const;
    },

    async readLeasedStage(owner: string, groupId: string, roundId: string, generation: number, taskId: string) {
      const authorized = await readLeasedContext(owner, groupId, roundId, generation, taskId);
      if (authorized.code !== 'ready') return authorized;
      const snapshot = await readStageRow(owner, groupId, roundId, taskId);
      if (!snapshot || snapshot.generation !== generation) return { code: 'unavailable' } as const;
      if (!snapshot.value || !await proveStage(snapshot)) return { code: 'invalid_stage' } as const;
      const stage = await openInstantGroupStage(
        { ...authorized.context.scope, roundId, digest: snapshot.digest, generation, taskId }, options.masterKey,
        snapshot.value, new Set(authorized.context.members.map(member => member.id)),
      );
      if (!stage) return { code: 'invalid_stage' } as const;
      const at = now();
      const current = await leasedInput(owner, groupId, roundId, generation, taskId, at)
        .first<{ lease_until: number; expires_at: number; input_deadline: number; stage_value_sha: string }>();
      if (!current || current.stage_value_sha !== snapshot.value_sha || Math.min(current.lease_until, current.expires_at, current.input_deadline) <= now()) {
        return { code: 'unavailable' } as const;
      }
      return { code: 'staged', stage } as const;
    },

    // Legacy metadata-only fixture hook. Input-bearing rounds must publish
    // through completeStagedRound, under the same native outbox transaction.
    completeWithOutbox(owner: string, groupId: string, roundId: string, generation: number, result: CompletionInput) {
      return completeOutbox(owner, groupId, roundId, generation, result);
    },

    async completeStagedRound(owner: string, groupId: string, roundId: string, generation: number, taskId: string) {
      const terminal = await db.prepare(`SELECT completed_at, cancelled_at, result_id, expires_at
        FROM sully_instant_group_receipts WHERE ${whereScope} AND scheduled_task_uuid = ?`)
        .bind(...scope(owner, groupId, roundId), taskId)
        .first<Pick<ReceiptRow, 'completed_at' | 'cancelled_at' | 'result_id' | 'expires_at'>>();
      if (!terminal || now() >= (terminal.completed_at ?? terminal.cancelled_at ?? terminal.expires_at) + TERMINAL_RECEIPT_MS) {
        return { code: 'gone' } as const;
      }
      if (terminal.completed_at != null) return { code: 'already_completed', resultId: terminal.result_id! } as const;
      if (terminal.cancelled_at != null) return { code: 'cancelled' } as const;
      if (terminal.expires_at <= now()) return { code: 'expired' } as const;
      const source = await readLeasedContext(owner, groupId, roundId, generation, taskId);
      if (source.code !== 'ready') return source;
      const proof = await readStageRow(owner, groupId, roundId, taskId);
      if (!proof?.value || proof.generation !== generation || !await proveStage(proof)) {
        return { code: 'incomplete_stage' } as const;
      }
      const { context } = source;
      const stage = await openInstantGroupStage(
        { ...context.scope, roundId, digest: proof.digest, generation, taskId }, options.masterKey,
        proof.value, new Set(context.members.map(member => member.id)),
      );
      const segmentCount = context.mode === 'director' ? 1 : context.members.length;
      const anchor = context.lines.at(-1);
      if (!stage || stage.segments.length !== segmentCount || !anchor) return { code: 'incomplete_stage' } as const;

      const bubbles = stage.segments.flat().flatMap(({ charId, content }) =>
        splitGroupPlainText(content).map(text => ({ charId, content: text })));
      if (bubbles.length > 128) return { code: 'invalid_stage' } as const;
      const messages = bubbles.map((bubble, index) => ({ ...bubble, ordinal: index + 1 }));
      const anchorDigest = await digestInstantGroupInput(instantGroupAnchorMaterial(anchor.id, anchor.time, anchor.role, anchor.charId, anchor.text));
      const userKey = await deriveUserEncryptionKey(owner, options.masterKey);
      const cloudOwner = { type: 'group', id: await digestInstantGroupInput(JSON.stringify([deployment, groupId])) };
      const encryptedCloudMetadata = await encryptForStorage(JSON.stringify({
        owner: cloudOwner, generation: 0, kind: 'instant-group-text',
      }), userKey);

      return completeOutbox(owner, groupId, roundId, generation, {
        payload: { messageKind: 'result', resultKind: 'instant-group-text', protocolVersion: INSTANT_GROUP_PROTOCOL_V1,
          groupId, roundId, deployment, baseVersion: context.scope.baseVersion,
          groupSeq: proof.group_seq, anchor: { id: anchor.id, time: anchor.time, digest: anchorDigest }, messages },
        userKey, cloudGuard: { owner: cloudOwner, generation: 0 }, encryptedCloudMetadata,
      }, { taskId, proof });
    },

    async cancelAccepted(owner: string, groupId: string, roundId: string) {
      const at = now();
      const [change, state] = await db.batch([
        db.prepare(`UPDATE sully_instant_group_receipts
          SET cancelled_at = ?, lease_until = NULL, lease_generation = lease_generation + 1, retention_due_at = ?
          WHERE ${whereScope} AND cancelled_at IS NULL AND completed_at IS NULL AND expires_at > ?
          RETURNING round_id`)
          .bind(at, at, ...scope(owner, groupId, roundId), at),
        db.prepare(`SELECT cancelled_at, completed_at, expires_at FROM sully_instant_group_receipts WHERE ${whereScope}`)
          .bind(...scope(owner, groupId, roundId)),
      ]);
      const row = state.results[0] as Pick<ReceiptRow, 'cancelled_at' | 'completed_at' | 'expires_at'> | undefined;
      if (!row || at >= (row.completed_at ?? row.cancelled_at ?? row.expires_at) + TERMINAL_RECEIPT_MS) return 'gone' as const;
      if (row.completed_at !== null) return 'already_completed' as const;
      if (row.cancelled_at !== null) {
        return change.results.length ? 'cancelled' as const : 'already_cancelled' as const;
      }
      return 'expired' as const;
    },

    // One transaction orders a ticket-bound cancel against submit on the same round.
    // A pre-cancel does not allocate a sequence, consume a slot, or store any input.
    async cancelWithTicket(owner: string, round: GroupRoundRequest, ticket: Ticket) {
      if (round.protocolVersion !== INSTANT_GROUP_PROTOCOL_V1) return 'unsupported_protocol' as const;
      if (!validRound(round)) return 'invalid_round' as const;
      const claims = await readTicket(owner, round, ticket);
      if (!claims) return 'invalid_ticket' as const;
      const at = now();
      const { groupId, roundId, digest } = round;
      const keys = scope(owner, groupId, roundId);
      const [acceptedChange, preChange, accepted, pre] = await db.batch([
        db.prepare(`UPDATE sully_instant_group_receipts
          SET cancelled_at = ?, lease_until = NULL, lease_generation = lease_generation + 1, retention_due_at = ?
          WHERE ${whereScope} AND digest = ? AND cancelled_at IS NULL AND completed_at IS NULL AND expires_at > ?
          RETURNING round_id`).bind(at, at, ...keys, digest, at),
        db.prepare(`INSERT INTO sully_instant_group_pre_cancels
          (deployment_id, owner_id, group_id, round_id, digest, cancelled_at)
          SELECT deployment_id, owner_id, group_id, ?, ?, ? FROM sully_instant_groups
          WHERE deployment_id = ? AND owner_id = ? AND group_id = ? AND retired_at IS NULL AND ? < ?
            AND NOT EXISTS (SELECT 1 FROM sully_instant_group_receipts WHERE ${whereScope})
          ON CONFLICT DO NOTHING RETURNING round_id`)
          .bind(roundId, digest, at, deployment, owner, groupId, at, claims.expiresAt, ...keys),
        db.prepare(`SELECT digest, cancelled_at, completed_at, expires_at FROM sully_instant_group_receipts WHERE ${whereScope}`).bind(...keys),
        db.prepare(`SELECT digest, cancelled_at FROM sully_instant_group_pre_cancels WHERE ${whereScope}`).bind(...keys),
      ]);
      const receipt = accepted.results[0] as Pick<ReceiptRow, 'digest' | 'cancelled_at' | 'completed_at' | 'expires_at'> | undefined;
      const tombstone = pre.results[0] as { digest: string; cancelled_at: number } | undefined;
      if (receipt) {
        if (at >= (receipt.completed_at ?? receipt.cancelled_at ?? receipt.expires_at) + TERMINAL_RECEIPT_MS) return 'gone' as const;
        if (receipt.digest !== digest) return 'round_id_conflict' as const;
        if (receipt.completed_at !== null) return 'already_completed' as const;
        if (receipt.cancelled_at === null) return 'expired' as const;
        return acceptedChange.results.length ? 'cancelled' as const : 'already_cancelled' as const;
      }
      if (!tombstone || at >= tombstone.cancelled_at + TERMINAL_RECEIPT_MS) return 'gone' as const;
      if (tombstone.digest !== digest) return 'round_id_conflict' as const;
      return preChange.results.length ? 'cancelled' as const : 'already_cancelled' as const;
    },

    async issueTicket(owner: string, round: GroupRoundRequest): Promise<
      { code: Rejection } | { code: 'ticket'; ticket: Ticket; expiresAt: number }
    > {
      if (round.protocolVersion !== INSTANT_GROUP_PROTOCOL_V1) return { code: 'unsupported_protocol' };
      if (!validRound(round)) return { code: 'invalid_round' };
      const { groupId, roundId, digest, baseVersion, protocolVersion } = round;
      const group = await db.prepare(`SELECT g.base_version, g.retired_at,
          COALESCE(r.completed_at, r.cancelled_at, r.expired_at, r.expires_at, p.cancelled_at) AS retain_from
        FROM sully_instant_groups g LEFT JOIN sully_instant_group_receipts r
          ON r.deployment_id = g.deployment_id AND r.owner_id = g.owner_id AND r.group_id = g.group_id AND r.round_id = ?
        LEFT JOIN sully_instant_group_pre_cancels p
          ON p.deployment_id = g.deployment_id AND p.owner_id = g.owner_id AND p.group_id = g.group_id AND p.round_id = ?
        WHERE g.deployment_id = ? AND g.owner_id = ? AND g.group_id = ?`)
        .bind(roundId, roundId, deployment, owner, groupId).first<GroupDirectoryRow & { retain_from: number | null }>();
      if (!group) return { code: 'group_not_found' };
      if (group.retired_at !== null) return { code: 'group_retired' };
      if (group.base_version !== baseVersion) return { code: 'stale_group_base' };

      const key = await ticketKey(owner);
      const at = now();
      const expiresAt = Math.min(at + TICKET_MS, group.retain_from === null ? Infinity : group.retain_from + TERMINAL_RECEIPT_MS);
      if (expiresAt <= at) return { code: 'gone' };
      const ticket = await encryptPayload({ protocolVersion, owner, groupId, roundId, digest, baseVersion, expiresAt }, key);
      return { code: 'ticket', ticket, expiresAt };
    },

    async submit(owner: string, round: GroupRoundRequest, ticket: Ticket, packedInput?: string): Promise<Admission> {
      if (round.protocolVersion !== INSTANT_GROUP_PROTOCOL_V1) return { code: 'unsupported_protocol' };
      if (!validRound(round)) return { code: 'invalid_round' };
      const { groupId, roundId, digest, baseVersion, protocolVersion } = round;

      const claims = await readTicket(owner, round, ticket);
      if (!claims) return { code: 'invalid_ticket' };

      // The metadata-only path serves the existing isolated lifecycle fixtures.
      // Any input-bearing submission must have both a native row and a tick binding.
      let schedule: Extract<Awaited<ReturnType<typeof prepareInstantGroupSchedule>>, { code: 'prepared' }> | undefined;
      if (packedInput !== undefined) {
        if (typeof instantTick?.get !== 'function' || typeof instantTick.idFromName !== 'function') return { code: 'tick_unavailable' };
        const prepared = await prepareInstantGroupSchedule(options.masterKey, { deployment, owner, groupId, roundId, baseVersion, digest }, packedInput, now);
        if (prepared.code !== 'prepared') return { code: prepared.code };
        schedule = prepared;
      } else if (instantTick) {
        return { code: 'invalid_input' };
      }

      const acceptedAt = now();
      const deadline = Math.min(acceptedAt + ROUND_MS, schedule?.inputDeadline ?? Infinity);
      // D1 batch runs in a single transaction. The conditional INSERT takes the slot,
      // persists the receipt and advances the group's sequence via the trigger together.
      const [insert, state, pre] = await db.batch([
        db.prepare(`INSERT INTO sully_instant_group_receipts
          (deployment_id, owner_id, group_id, round_id, digest, base_version, group_seq, accepted_at, expires_at, scheduled_task_uuid,
           retention_due_at, input_deadline, state_value_sha, state_metadata_sha, task_metadata_sha)
          SELECT deployment_id, owner_id, group_id, ?, ?, base_version, group_seq + 1, ?, ?, ?, ?, ?, ?, ?, ? FROM sully_instant_groups AS g
          WHERE deployment_id = ? AND owner_id = ? AND group_id = ? AND base_version = ? AND retired_at IS NULL AND ? < ?
            AND NOT EXISTS (SELECT 1 FROM sully_instant_group_receipts AS r
              WHERE r.deployment_id = g.deployment_id AND r.owner_id = g.owner_id AND r.group_id = g.group_id
                AND (r.round_id = ? OR (r.cancelled_at IS NULL AND r.completed_at IS NULL AND r.expires_at > ?)))
            AND NOT EXISTS (SELECT 1 FROM sully_instant_group_pre_cancels WHERE ${whereScope})
          RETURNING round_id`)
          .bind(roundId, digest, acceptedAt, deadline, schedule?.uuid ?? null, deadline, schedule?.inputDeadline ?? null,
            schedule?.stateValueSha ?? null, schedule?.stateMetaSha ?? null, schedule?.taskMetaSha ?? null, deployment, owner, groupId, baseVersion, acceptedAt,
            claims.expiresAt, roundId, acceptedAt, ...scope(owner, groupId, roundId)),
        db.prepare(`SELECT g.base_version, g.retired_at, r.digest, r.group_seq, r.accepted_at, r.expires_at, r.cancelled_at, r.completed_at, r.result_id,
            (SELECT group_seq FROM sully_instant_group_receipts
              WHERE deployment_id = g.deployment_id AND owner_id = g.owner_id AND group_id = g.group_id
                AND cancelled_at IS NULL AND completed_at IS NULL AND expires_at > ?) AS active_seq
          FROM sully_instant_groups AS g LEFT JOIN sully_instant_group_receipts AS r
            ON r.deployment_id = g.deployment_id AND r.owner_id = g.owner_id AND r.group_id = g.group_id AND r.round_id = ?
          WHERE g.deployment_id = ? AND g.owner_id = ? AND g.group_id = ?`)
          .bind(acceptedAt, roundId, deployment, owner, groupId),
        db.prepare(`SELECT digest, cancelled_at FROM sully_instant_group_pre_cancels WHERE ${whereScope}`)
          .bind(...scope(owner, groupId, roundId)),
        ...(schedule ? instantGroupScheduleStatements(sql => db.prepare(sql), scope(owner, groupId, roundId), schedule, acceptedAt) : []),
      ]);
      const tombstone = pre.results[0] as { digest: string; cancelled_at: number } | undefined;
      if (tombstone) {
        if (acceptedAt >= tombstone.cancelled_at + TERMINAL_RECEIPT_MS) return { code: 'gone' };
        return { code: tombstone.digest === digest ? 'cancelled' : 'round_id_conflict' };
      }
      const inserted = insert.results.length > 0;
      const group = state.results[0] as (GroupDirectoryRow & { active_seq: number | null } & (
        ReceiptRow | { expires_at: null }
      )) | undefined;
      if (!group) return { code: 'group_not_found' };
      if (group.expires_at !== null) {
        if (acceptedAt >= (group.completed_at ?? group.cancelled_at ?? group.expires_at) + TERMINAL_RECEIPT_MS) return { code: 'gone' };
        if (group.digest !== digest) return { code: 'round_id_conflict' };
        let dispatch: 'kicked' | 'kick_failed' | undefined;
        if (inserted && schedule && instantTick) {
          // The native cron can see the committed row even when this wake-up
          // fails. Preserve the receipt and do not reinsert or wake on replay.
          try {
            await kickInstantTick(instantTick, schedule.uuid);
            dispatch = 'kicked';
          } catch {
            dispatch = 'kick_failed';
          }
        }
        return { code: 'accepted', replay: !inserted, receipt: {
          roundId, groupSeq: group.group_seq, status: group.completed_at !== null ? 'completed' : group.cancelled_at !== null ? 'cancelled' : acceptedAt < group.expires_at ? 'accepted' : 'expired',
          ...(group.result_id === null ? {} : { resultId: group.result_id }),
          acceptedAt: group.accepted_at, expiresAt: group.expires_at,
        }, ...(dispatch ? { dispatch } : {}) };
      }
      if (acceptedAt >= claims.expiresAt) return { code: 'gone' };
      if (group.retired_at !== null) return { code: 'group_retired' };
      if (group.base_version !== baseVersion) return { code: 'stale_group_base' };
      if (group.active_seq !== null) return { code: 'group_busy', groupSeq: group.active_seq };
      throw new Error('Group admission transaction returned no decision');
    },
  };
}
