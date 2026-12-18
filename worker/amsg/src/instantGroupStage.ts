import { decryptFromStorage, deriveUserEncryptionKey, encryptForStorage } from '@rei-standard/amsg-server/cloudflare';
import { INSTANT_GROUP_PROTOCOL_V1 } from '../../../utils/instantGroupProtocol';
import { digestInstantGroupInput, type InstantGroupInputScope } from './instantGroupInput';
import { INSTANT_GROUP_STATE_ROW_BYTES } from './instantGroupSchedule';
import { isInstantGroupPlainText } from './instantGroupText';

export const INSTANT_GROUP_STAGE_NAMESPACE = 'amsg:instant-group-stage';
const MAX_STAGE_BYTES = 48 * 1024;
const MAX_SEGMENTS = 32;
const MAX_MESSAGES = 128;

type Bubble = { charId: string; content: string };
export type GroupStageScope = InstantGroupInputScope & { taskId: string; generation: number };

export type GroupStage = { segments: Bubble[][] };
const exactFields = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export function validInstantGroupStage(value: unknown, allowedMembers: ReadonlySet<string>): value is GroupStage {
  if (!exactFields(value, ['segments']) || !Array.isArray(value.segments)
    || !value.segments.length || value.segments.length > MAX_SEGMENTS) return false;
  let count = 0;
  let chars = 0;
  for (const segment of value.segments) {
    if (!Array.isArray(segment) || (count += segment.length) > MAX_MESSAGES) return false;
    for (const bubble of segment) {
      if (!exactFields(bubble, ['charId', 'content']) || typeof bubble.charId !== 'string'
        || !allowedMembers.has(bubble.charId) || !isInstantGroupPlainText(bubble.content)
        || (chars += bubble.content.length) > MAX_STAGE_BYTES) return false;
    }
  }
  return true;
}

const utf8 = new TextEncoder();
const stageKey = (scope: GroupStageScope, masterKey: string) => deriveUserEncryptionKey(JSON.stringify([
  INSTANT_GROUP_STAGE_NAMESPACE, INSTANT_GROUP_PROTOCOL_V1, scope.deployment, scope.owner,
  scope.groupId, scope.roundId, scope.baseVersion, scope.digest, scope.taskId, scope.generation,
]), masterKey);

// Use native storage encryption and an extra scope-bound layer just like group input.
export async function sealInstantGroupStage(scope: GroupStageScope, masterKey: string, stage: unknown,
  members: ReadonlySet<string>) {
  if (!validInstantGroupStage(stage, members)) return null;
  const plaintext = JSON.stringify(stage);
  if (utf8.encode(plaintext).byteLength > MAX_STAGE_BYTES) return null;
  const ownerKey = await deriveUserEncryptionKey(scope.owner, masterKey);
  const groupOwnerId = await digestInstantGroupInput(JSON.stringify([scope.deployment, scope.groupId]));
  const [ciphertext, metadata] = await Promise.all([
    encryptForStorage(plaintext, await stageKey(scope, masterKey)).then(sealed => encryptForStorage(sealed, ownerKey)),
    encryptForStorage(JSON.stringify({
      owner: { type: 'group', id: groupOwnerId }, generation: 0, kind: 'instant-group-stage',
    }), ownerKey),
  ]);
  if (ciphertext.length > INSTANT_GROUP_STATE_ROW_BYTES) return null;
  const [valueSha, metadataSha] = await Promise.all([ciphertext, metadata].map(digestInstantGroupInput));
  return { ciphertext, metadata, valueSha, metadataSha, groupOwnerId };
}

export async function openInstantGroupStage(scope: GroupStageScope, masterKey: string, value: string,
  members: ReadonlySet<string>): Promise<GroupStage | null> {
  if (typeof value !== 'string' || value.length > INSTANT_GROUP_STATE_ROW_BYTES) return null;
  try {
    const scoped = await decryptFromStorage(value, await deriveUserEncryptionKey(scope.owner, masterKey));
    const plaintext = await decryptFromStorage(scoped, await stageKey(scope, masterKey));
    if (utf8.encode(plaintext).byteLength > MAX_STAGE_BYTES) return null;
    const decoded: unknown = JSON.parse(plaintext);
    return validInstantGroupStage(decoded, members) ? decoded : null;
  } catch {
    return null;
  }
}
