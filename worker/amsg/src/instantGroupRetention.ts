import { decryptFromStorage, deriveUserEncryptionKey } from '@rei-standard/amsg-server/cloudflare';
import { INSTANT_GROUP_PROTOCOL_V1, INSTANT_GROUP_TASK_KIND } from '../../../utils/instantGroupProtocol';
import { digestInstantGroupInput, INSTANT_GROUP_TERMINAL_TTL_MS, instantGroupResultId } from './instantGroupInput';
import { INSTANT_GROUP_INPUT_NAMESPACE } from './instantGroupSchedule';
import { INSTANT_GROUP_STAGE_NAMESPACE } from './instantGroupStage';

const RETRY_MS = 60_000;
const MAX_ROUNDS_PER_TICK = 10;

interface Statement { bind(...args: unknown[]): Statement }
interface RetentionDb {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<{ results: unknown[] }[]>;
}

interface GroupScope { deployment: string; owner: string; groupId: string }
interface DueRound {
  round_id: string;
  base_version: string;
  expires_at: number;
  cancelled_at: number | null;
  completed_at: number | null;
  expired_at: number | null;
  lease_generation: number;
  lease_until: number | null;
  retention_due_at: number;
  scheduled_task_uuid: string | null;
  result_id: string | null;
  state_value_sha: string | null;
  state_metadata_sha: string | null;
  task_metadata_sha: string | null;
  outbox_payload_sha: string | null;
  outbox_metadata_sha: string | null;
  input_value: string | null;
  input_metadata: string | null;
  task_metadata: string | null;
  task_payload: string | null;
  task_status: string | null;
  task_lease_until: string | null;
  task_lease_token: string | null;
  outbox_payload: string | null;
  outbox_task_uuid: string | null;
  outbox_created_at: number | null;
  outbox_metadata: string | null;
  input_has_chunks: 0 | 1;
  stage_value_sha: string | null;
  stage_metadata_sha: string | null;
  stage_value: string | null;
  stage_metadata: string | null;
}

const inGroup = 'deployment_id = ? AND owner_id = ? AND group_id = ?';
const inRound = `${inGroup} AND round_id = ?`;
const terminalAt = (r: DueRound) => r.completed_at ?? r.cancelled_at ?? r.expired_at ?? r.expires_at;
const matchesDigest = async (value: string | null, digest: string | null) =>
  value === null || (digest !== null && await digestInstantGroupInput(value) === digest);

async function ownsInputAndResult(r: DueRound, scope: GroupScope) {
  if (r.input_has_chunks) return false; // This version only issued single-row inputs.
  if (r.result_id !== null && r.result_id !== instantGroupResultId(scope.deployment, scope.groupId, r.round_id)) return false;
  if (!await matchesDigest(r.input_value, r.state_value_sha)
    || !await matchesDigest(r.input_metadata, r.state_metadata_sha)
    || !await matchesDigest(r.stage_value, r.stage_value_sha)
    || !await matchesDigest(r.stage_metadata, r.stage_metadata_sha)
    || !await matchesDigest(r.outbox_payload, r.outbox_payload_sha)
    || !await matchesDigest(r.outbox_metadata, r.outbox_metadata_sha)) return false;

  return r.outbox_payload === null || (r.outbox_task_uuid === r.round_id && r.outbox_created_at === r.completed_at);
}

async function ownsTask(r: DueRound, scope: GroupScope, masterKey: string) {
  if (!await matchesDigest(r.task_metadata, r.task_metadata_sha)) return false;
  if (r.task_payload === null) return true;
  try {
    // Native failure handling can re-encrypt the task with lastError. Prove
    // the immutable group marker instead of requiring its original bytes.
    if (!r.task_metadata_sha) return false;
    const key = await deriveUserEncryptionKey(scope.owner, masterKey);
    const { metadata } = JSON.parse(await decryptFromStorage(r.task_payload, key));
    const group = metadata?.instantGroup;
    return metadata?.amsgKind === INSTANT_GROUP_TASK_KIND && group?.v === INSTANT_GROUP_PROTOCOL_V1
      && group.deployment === scope.deployment && group.groupId === scope.groupId && group.roundId === r.round_id
      && group.baseVersion === r.base_version && group.inputRef?.namespace === INSTANT_GROUP_INPUT_NAMESPACE
      && group.inputRef?.key === r.scheduled_task_uuid;
  } catch {
    return false;
  }
}

/** One bounded pass for the existing tick maintenance phase. Only the isolated
 * harness supplies a trusted scope. The live Worker does not initialize this schema. */
export async function maintainInstantGroupRetention(db: RetentionDb, scope: GroupScope, options: {
  masterKey: string; now: number; limit?: number;
}) {
  const { deployment, owner, groupId } = scope;
  const groupKeys = [deployment, owner, groupId];
  const at = options.now;
  const cutoff = at - INSTANT_GROUP_TERMINAL_TTL_MS;
  const iso = new Date(at).toISOString();
  const requested = options.limit ?? MAX_ROUNDS_PER_TICK;
  if (!Number.isSafeInteger(requested) || requested < 1) throw new RangeError('Invalid group retention batch size');
  const limit = Math.min(requested, MAX_ROUNDS_PER_TICK);
  const namespace = INSTANT_GROUP_INPUT_NAMESPACE;
  const chunkNamespace = `\u001famsg-chunks\u001f${namespace}`;
  const prepare = (sql: string) => db.prepare(sql);
  const [due] = await db.batch([prepare(`WITH due AS (
        SELECT * FROM sully_instant_group_receipts WHERE ${inGroup} AND retention_due_at <= ?
        ORDER BY retention_due_at, round_id LIMIT ?
      ) SELECT r.*, st.value AS stage_value, stm.encrypted_value AS stage_metadata, s.value AS input_value, sm.encrypted_value AS input_metadata, tm.encrypted_value AS task_metadata,
        t.encrypted_payload AS task_payload, t.status AS task_status, t.lease_until AS task_lease_until, t.lease_token AS task_lease_token,
        o.payload AS outbox_payload, o.task_uuid AS outbox_task_uuid, o.created_at AS outbox_created_at, om.encrypted_value AS outbox_metadata,
        EXISTS (SELECT 1 FROM client_state c WHERE c.user_id = r.owner_id AND c.namespace = ?
          AND c.key >= r.scheduled_task_uuid || char(31) AND c.key < r.scheduled_task_uuid || char(32)) AS input_has_chunks
      FROM due r
      LEFT JOIN client_state s ON s.user_id = r.owner_id AND s.namespace = ? AND s.key = r.scheduled_task_uuid
      LEFT JOIN client_state st ON st.user_id = r.owner_id AND st.namespace = ? AND st.key = r.scheduled_task_uuid
      LEFT JOIN cloud_resource_metadata stm ON stm.user_id = r.owner_id
        AND stm.resource_key = json_array('state', ?, r.scheduled_task_uuid)
      LEFT JOIN scheduled_messages t ON t.user_id = r.owner_id AND t.uuid = r.scheduled_task_uuid
      LEFT JOIN cloud_resource_metadata sm ON sm.user_id = r.owner_id AND sm.resource_key = json_array('state', ?, r.scheduled_task_uuid)
      LEFT JOIN cloud_resource_metadata tm ON tm.user_id = r.owner_id AND tm.resource_key = json_array('task', r.scheduled_task_uuid)
      LEFT JOIN message_outbox o ON o.user_id = r.owner_id AND o.message_id = r.result_id AND r.completed_at <= ?
      LEFT JOIN cloud_resource_metadata om ON om.user_id = r.owner_id AND om.resource_key = json_array('outbox', r.result_id)
        AND r.completed_at <= ?`).bind(...groupKeys, at, limit, chunkNamespace, namespace, INSTANT_GROUP_STAGE_NAMESPACE, INSTANT_GROUP_STAGE_NAMESPACE, namespace, cutoff, cutoff)]);

  let cleaned = 0;
  let deferred = 0;
  let failed = 0;
  for (const value of due.results) {
    const r = value as DueRound;
    const roundKeys = [...groupKeys, r.round_id];
    const taskUuid = r.scheduled_task_uuid;
    const purgeReceipt = terminalAt(r) <= cutoff;
    const mayFence = r.expires_at <= at;
    const expire = mayFence && r.cancelled_at === null && r.completed_at === null && r.expired_at === null;
    const currentRound = `${inRound} AND retention_due_at = ? AND lease_generation = ?
      AND cancelled_at IS ? AND completed_at IS ? AND expired_at IS ? AND lease_until IS ? AND scheduled_task_uuid IS ? AND result_id IS ?
      AND stage_value_sha IS ? AND stage_metadata_sha IS ?`;
    const roundSnapshot = () => [...roundKeys, r.retention_due_at, r.lease_generation,
      r.cancelled_at, r.completed_at, r.expired_at, r.lease_until, taskUuid, r.result_id, r.stage_value_sha, r.stage_metadata_sha];
    const assert = (condition: string, args: unknown[]) => prepare(`INSERT INTO cloud_guard_assertions(allowed)
      SELECT 0 WHERE NOT (${condition})`).bind(...args);
    const assertRound = () => assert(`EXISTS (SELECT 1 FROM sully_instant_group_receipts WHERE ${currentRound})`, roundSnapshot());
    const defer = () => db.batch([prepare(`UPDATE sully_instant_group_receipts SET retention_due_at = ?
      WHERE ${currentRound}`).bind(at + RETRY_MS, ...roundSnapshot())]);

    // A terminal group can still have an active native lease. Wait for it to
    // clear until the hard round deadline, then revoke it in the fence below.
    const liveNative = r.task_lease_until !== null && r.task_lease_until > iso;
    if (!mayFence && (liveNative || (r.lease_until ?? 0) > at || (r.cancelled_at === null && r.completed_at === null))) {
      await defer();
      deferred++;
      continue;
    }

    const taskWhere = 'user_id = ? AND uuid = ?';
    const taskAssertion = (status = r.task_status, until = r.task_lease_until, token = r.task_lease_token) => assert(
      `(SELECT json_array(encrypted_payload, status, lease_until, lease_token) FROM scheduled_messages WHERE ${taskWhere}) IS ?`,
      [owner, taskUuid, r.task_payload === null ? null : JSON.stringify([r.task_payload, status, until, token])],
    );
    const metadataAssertion = (key: string, value: string | null) => assert(
      '(SELECT encrypted_value FROM cloud_resource_metadata WHERE user_id = ? AND resource_key = ?) IS ?', [owner, key, value],
    );
    const stateMetaKey = JSON.stringify(['state', namespace, taskUuid]);
    const stageMetaKey = JSON.stringify(['state', INSTANT_GROUP_STAGE_NAMESPACE, taskUuid]);
    const taskMetaKey = JSON.stringify(['task', taskUuid]);
    const outboxMetaKey = JSON.stringify(['outbox', r.result_id]);
    // Native triggers usually remove these. An exact, proved sidecar can also
    // be reclaimed if an older native schema already removed its physical row.
    const deleteMetadata = (key: string) => prepare('DELETE FROM cloud_resource_metadata WHERE user_id = ? AND resource_key = ?').bind(owner, key);
    const provenTask = await ownsTask(r, scope, options.masterKey);
    const fenceTask = provenTask && r.task_payload !== null
      && (r.task_status === 'pending' || r.task_lease_until !== null || r.task_lease_token !== null);
    try {
      if (expire || fenceTask || (mayFence && r.lease_until !== null)) {
        const expired = expire ? r.expires_at : r.expired_at;
        const fencedStatus = r.task_status === 'pending' ? 'failed' : r.task_status;
        // Commit both fences before trying to delete input. If the later batch
        // fails or the isolate exits, this receipt remains due and immutable.
        await db.batch([
          assertRound(), ...(provenTask && taskUuid ? [taskAssertion(), metadataAssertion(taskMetaKey, r.task_metadata)] : []),
          prepare(`UPDATE sully_instant_group_receipts SET expired_at = ?, lease_until = NULL,
            lease_generation = lease_generation + 1 WHERE ${inRound}`).bind(expired, ...roundKeys),
          ...(fenceTask ? [prepare(`UPDATE scheduled_messages SET status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END,
            lease_until = NULL, lease_token = NULL, retry_after = NULL, updated_at = ? WHERE ${taskWhere}`).bind(iso, owner, taskUuid),
          taskAssertion(fencedStatus, null, null)] : []),
          assert(`EXISTS (SELECT 1 FROM sully_instant_group_receipts WHERE ${inRound}
            AND expired_at IS ? AND lease_until IS NULL AND lease_generation = ?)`, [...roundKeys, expired, r.lease_generation + 1]),
        ]);
        r.expired_at = expired;
        r.lease_generation++;
        r.lease_until = null;
        if (fenceTask) {
          r.task_status = fencedStatus;
          r.task_lease_until = r.task_lease_token = null;
        }
      }

      // Fence the provable parts at the deadline even if one asset was
      // replaced. Keep its receipt as the recovery locator until it is safe.
      if (!provenTask || !await ownsInputAndResult(r, scope)) {
        await defer();
        deferred++;
        continue;
      }

      const stateWhere = 'user_id = ? AND namespace = ? AND key = ?';
      const outboxWhere = 'user_id = ? AND message_id = ?';
      const stateKeys = [owner, namespace, taskUuid];
      const stageKeys = [owner, INSTANT_GROUP_STAGE_NAMESPACE, taskUuid];
    const outboxKeys = [owner, r.result_id];
      const removingResult = purgeReceipt && r.result_id !== null;
      await db.batch([
        assertRound(),
        ...(taskUuid ? [taskAssertion(), metadataAssertion(taskMetaKey, r.task_metadata),
          assert(`(SELECT value FROM client_state WHERE ${stateWhere}) IS ?`, [...stateKeys, r.input_value]),
          assert('NOT EXISTS (SELECT 1 FROM client_state WHERE user_id = ? AND namespace = ? AND key >= ? AND key < ?)',
            [owner, chunkNamespace, `${taskUuid}\u001f`, `${taskUuid}\u0020`]),
          metadataAssertion(stateMetaKey, r.input_metadata),
          assert(`(SELECT value FROM client_state WHERE ${stateWhere}) IS ?`, [...stageKeys, r.stage_value]),
          metadataAssertion(stageMetaKey, r.stage_metadata),
        ] : []),
        ...(removingResult ? [
          assert(`(SELECT json_array(payload, task_uuid, created_at) FROM message_outbox WHERE ${outboxWhere}) IS ?`,
            [...outboxKeys, r.outbox_payload === null ? null : JSON.stringify([r.outbox_payload, r.outbox_task_uuid, r.outbox_created_at])]),
          metadataAssertion(outboxMetaKey, r.outbox_metadata),
        ] : []),
        ...(taskUuid ? [prepare(`DELETE FROM scheduled_messages WHERE ${taskWhere}`).bind(owner, taskUuid),
          prepare(`DELETE FROM client_state WHERE ${stateWhere}`).bind(...stateKeys),
          prepare(`DELETE FROM client_state WHERE ${stateWhere}`).bind(...stageKeys),
          deleteMetadata(stateMetaKey), deleteMetadata(taskMetaKey), deleteMetadata(stageMetaKey),
          assert(`NOT EXISTS (SELECT 1 FROM scheduled_messages WHERE ${taskWhere})
            AND NOT EXISTS (SELECT 1 FROM client_state WHERE ${stateWhere})
            AND NOT EXISTS (SELECT 1 FROM client_state WHERE ${stateWhere})
            AND NOT EXISTS (SELECT 1 FROM cloud_resource_metadata WHERE user_id = ? AND resource_key IN (?, ?, ?))`,
          [owner, taskUuid, ...stateKeys, ...stageKeys, owner, stateMetaKey, taskMetaKey, stageMetaKey]),
        ] : []),
        ...(removingResult ? [prepare(`DELETE FROM message_outbox WHERE ${outboxWhere}`).bind(...outboxKeys), deleteMetadata(outboxMetaKey),
          assert(`NOT EXISTS (SELECT 1 FROM message_outbox WHERE ${outboxWhere})
            AND NOT EXISTS (SELECT 1 FROM cloud_resource_metadata WHERE user_id = ? AND resource_key = ?)`, [...outboxKeys, owner, outboxMetaKey]),
        ] : []),
        purgeReceipt ? prepare(`DELETE FROM sully_instant_group_receipts WHERE ${inRound}`).bind(...roundKeys)
          : prepare(`UPDATE sully_instant_group_receipts SET retention_due_at = ? WHERE ${inRound}`)
            .bind(terminalAt(r) + INSTANT_GROUP_TERMINAL_TTL_MS, ...roundKeys),
      ]);
      cleaned++;
    } catch (error) {
      // A changed snapshot or failed deletion must leave this round eligible
      // for a later tick. If storage is unavailable, the deferral itself fails
      // and the caller receives that error.
      if (!/cloud_owner_guard/.test(error instanceof Error ? error.message : '')) failed++;
      await defer();
      deferred++;
    }
  }

  const remaining = limit - due.results.length;
  const summary = { cleaned, deferred, ...(failed ? { failed } : {}) };
  if (!remaining) return { ...summary, tombstones: 0 };
  const [tombstones] = await db.batch([prepare(`DELETE FROM sully_instant_group_pre_cancels WHERE rowid IN (
    SELECT rowid FROM sully_instant_group_pre_cancels WHERE ${inGroup} AND cancelled_at <= ?
    ORDER BY cancelled_at, round_id LIMIT ?) RETURNING round_id`).bind(...groupKeys, cutoff, remaining)]);
  return { ...summary, tombstones: tombstones.results.length };
}
