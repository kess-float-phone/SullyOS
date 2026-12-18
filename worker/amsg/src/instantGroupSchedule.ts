import { deriveUserEncryptionKey, encryptForStorage } from '@rei-standard/amsg-server/cloudflare';
import { AMSG_BACKGROUND_JOB_SUBTYPE, AMSG_TASK_KIND_KEY } from '../../../utils/amsgTaskKinds';
import { INSTANT_GROUP_PROTOCOL_V1, INSTANT_GROUP_TASK_KIND } from '../../../utils/instantGroupProtocol';
import { createInstantGroupInputCipher, digestInstantGroupInput, INSTANT_GROUP_INPUT_HARD_TTL_MS, type InstantGroupInputScope } from './instantGroupInput';

export const INSTANT_GROUP_INPUT_NAMESPACE = 'amsg:instant-group-input';
// This isolated adapter uses one native state row. Keep its final, twice encrypted
// value within the upstream single-state slice size until chunking is wired.
export const INSTANT_GROUP_STATE_ROW_BYTES = 200 * 1024;

export async function prepareInstantGroupSchedule(
  masterKey: string, scope: InstantGroupInputScope, packedInput: string, now: () => number,
) {
  if (typeof packedInput !== 'string') return { code: 'invalid_input' } as const;
  if (packedInput.length > INSTANT_GROUP_STATE_ROW_BYTES) return { code: 'input_too_large' } as const;
  const sealed = await createInstantGroupInputCipher(masterKey, now).seal(scope, packedInput);
  if (sealed.code !== 'sealed') return sealed;

  const userKey = await deriveUserEncryptionKey(scope.owner, masterKey);
  // Native readState unwraps the storage envelope. A group consumer must then
  // verify its lease and open the inner scope-bound envelope.
  const value = await encryptForStorage(sealed.ciphertext, userKey);
  if (value.length > INSTANT_GROUP_STATE_ROW_BYTES) return { code: 'input_too_large' } as const;

  // Native task UUIDs are global within the database. roundId is scoped, so
  // use a worker-generated UUID for the native row and persist its mapping.
  const uuid = crypto.randomUUID();
  const groupOwner = { type: 'group', id: await digestInstantGroupInput(JSON.stringify([scope.deployment, scope.groupId])) };
  const generation = 0;
  const [task, stateMeta, taskMeta] = await Promise.all([
    encryptForStorage(JSON.stringify({
      messageType: 'instant', messageSubtype: AMSG_BACKGROUND_JOB_SUBTYPE, recurrenceType: 'none',
      __cloudOwnerGuard: { owner: groupOwner, generation },
      metadata: {
        [AMSG_TASK_KIND_KEY]: INSTANT_GROUP_TASK_KIND,
        instantGroup: {
          v: INSTANT_GROUP_PROTOCOL_V1, deployment: scope.deployment, groupId: scope.groupId,
          roundId: scope.roundId, baseVersion: scope.baseVersion,
          inputRef: { namespace: INSTANT_GROUP_INPUT_NAMESPACE, key: uuid },
        },
      },
    }), userKey),
    encryptForStorage(JSON.stringify({ owner: groupOwner, generation, kind: 'instant-group-input' }), userKey),
    encryptForStorage(JSON.stringify({ owner: groupOwner, generation, kind: INSTANT_GROUP_TASK_KIND }), userKey),
  ]);
  const [stateValueSha, stateMetaSha, taskMetaSha] = await Promise.all([value, stateMeta, taskMeta].map(digestInstantGroupInput));
  return {
    code: 'prepared', uuid, value, createdAt: sealed.createdAt, task, stateMeta, taskMeta, groupOwner, generation,
    stateValueSha, stateMetaSha, taskMetaSha, inputDeadline: sealed.createdAt + INSTANT_GROUP_INPUT_HARD_TTL_MS,
  } as const;
}

type Schedule = Extract<Awaited<ReturnType<typeof prepareInstantGroupSchedule>>, { code: 'prepared' }>;

// The receipt INSERT immediately before these writes elects one attempt. The
// receipt's fresh native UUID gates every write, even on replay at the same ms.
export function instantGroupScheduleStatements<S extends { bind(...values: unknown[]): S }>(
  prepare: (sql: string) => S, keys: [string, string, string, string], schedule: Schedule, acceptedAt: number,
) {
  const { uuid, value, createdAt, task, stateMeta, taskMeta, groupOwner, generation } = schedule;
  const userId = keys[1];
  const due = new Date(acceptedAt).toISOString();
  const namespace = INSTANT_GROUP_INPUT_NAMESPACE;
  const elected = `EXISTS (SELECT 1 FROM sully_instant_group_receipts
    WHERE deployment_id = ? AND owner_id = ? AND group_id = ? AND round_id = ? AND scheduled_task_uuid = ?)`;
  const receiptKey = [...keys, uuid];
  const stateMetaKey = JSON.stringify(['state', namespace, uuid]);
  const taskMetaKey = JSON.stringify(['task', uuid]);

  // Same assertion and ownership keys as the AMSg D1 adapter. State and task
  // inserts are create-only here because the group input is immutable.
  return [
    prepare(`INSERT INTO cloud_guard_assertions(allowed) SELECT 0 WHERE ${elected}
      AND NOT COALESCE((SELECT active = 1 AND generation = ? FROM cloud_data_owners
        WHERE user_id = ? AND owner_type = ? AND owner_id = ?), ? = 0)`)
      .bind(...receiptKey, generation, userId, groupOwner.type, groupOwner.id, generation),
    prepare(`INSERT INTO client_state (user_id, namespace, key, value, updated_at)
      SELECT ?, ?, ?, ?, ? WHERE ${elected}`).bind(userId, namespace, uuid, value, createdAt, ...receiptKey),
    prepare(`INSERT INTO scheduled_messages
      (user_id, uuid, encrypted_payload, next_send_at, message_type, status, retry_count, created_at, updated_at)
      SELECT ?, ?, ?, ?, 'instant', 'pending', 0, ?, ? WHERE ${elected}`)
      .bind(userId, uuid, task, due, due, due, ...receiptKey),
    prepare(`INSERT INTO cloud_resource_metadata (user_id, resource_key, encrypted_value)
      SELECT ?, ?, ? WHERE ${elected} UNION ALL SELECT ?, ?, ? WHERE ${elected}`)
      .bind(userId, stateMetaKey, stateMeta, ...receiptKey, userId, taskMetaKey, taskMeta, ...receiptKey),
    prepare(`INSERT INTO cloud_guard_assertions(allowed) SELECT 0 WHERE ${elected} AND NOT (
        EXISTS (SELECT 1 FROM client_state WHERE user_id = ? AND namespace = ? AND key = ? AND value = ?)
        AND EXISTS (SELECT 1 FROM scheduled_messages WHERE user_id = ? AND uuid = ? AND encrypted_payload = ?)
        AND EXISTS (SELECT 1 FROM cloud_resource_metadata WHERE user_id = ? AND resource_key = ? AND encrypted_value = ?)
        AND EXISTS (SELECT 1 FROM cloud_resource_metadata WHERE user_id = ? AND resource_key = ? AND encrypted_value = ?))`)
      .bind(...receiptKey, userId, namespace, uuid, value, userId, uuid, task,
        userId, stateMetaKey, stateMeta, userId, taskMetaKey, taskMeta),
  ];
}
