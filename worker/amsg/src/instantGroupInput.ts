import {
  decryptFromStorage, deriveUserEncryptionKey, encryptForStorage,
} from '@rei-standard/amsg-server/cloudflare';
import { INSTANT_GROUP_PROTOCOL_V1 } from '../../../utils/instantGroupProtocol';

export const INSTANT_GROUP_INPUT_HARD_TTL_MS = 24 * 60 * 60_000;
export const INSTANT_GROUP_UNACCEPTED_INPUT_TTL_MS = 60 * 60_000;
export const INSTANT_GROUP_TERMINAL_TTL_MS = 7 * 24 * 60 * 60_000;

export const instantGroupResultId = (deployment: string, groupId: string, roundId: string) =>
  `instant-group:v1:${JSON.stringify([deployment, groupId, roundId])}`;

// These fields come from the authenticated deployment binding and the stored
// ticket/receipt, never from a body used to load a row from another scope.
export interface InstantGroupInputScope {
  deployment: string;
  owner: string;
  groupId: string;
  roundId: string;
  baseVersion: string;
  digest: string;
}

const encoder = new TextEncoder();

export async function digestInstantGroupInput(packedInput: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(packedInput));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

const validTime = (value: unknown): value is number => typeof value === 'number'
  && Number.isSafeInteger(value) && value >= 0
  && value <= Number.MAX_SAFE_INTEGER - INSTANT_GROUP_INPUT_HARD_TTL_MS;
const validScope = (scope: InstantGroupInputScope): boolean =>
  [scope.deployment, scope.owner, scope.groupId, scope.baseVersion].every(s => typeof s === 'string' && s.length > 0 && s.length <= 128)
  && typeof scope.roundId === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(scope.roundId)
  && typeof scope.digest === 'string' && /^[\da-f]{64}$/.test(scope.digest);

// Pure preparation, with no persistence or scheduling. The caller must
// commit the ciphertext and the native scheduled task with the receipt,
// then check the live lease before opening the input. Do not pass credentials
// or a raw request here; use the validated, existing packed input representation.
export function createInstantGroupInputCipher(masterKey: string, now: () => number = Date.now) {
  const keyFor = (s: InstantGroupInputScope) => deriveUserEncryptionKey(JSON.stringify([
    'sully:instant-group:input', INSTANT_GROUP_PROTOCOL_V1, s.deployment,
    s.owner, s.groupId, s.roundId, s.baseVersion, s.digest,
  ]), masterKey);

  return {
    async seal(scope: InstantGroupInputScope, packedInput: string) {
      if (!validScope(scope) || typeof packedInput !== 'string' || !packedInput) {
        return { code: 'invalid_input' } as const;
      }
      if (await digestInstantGroupInput(packedInput) !== scope.digest) return { code: 'digest_mismatch' } as const;
      const createdAt = now();
      if (!validTime(createdAt)) throw new Error('Invalid instant group input clock');
      const ciphertext = await encryptForStorage(JSON.stringify({
        v: INSTANT_GROUP_PROTOCOL_V1, createdAt, packedInput,
      }), await keyFor(scope));
      return { code: 'sealed', ciphertext, createdAt } as const;
    },

    async open(scope: InstantGroupInputScope, ciphertext: string, state: 'accepted' | 'unaccepted') {
      if (!validScope(scope) || (state !== 'accepted' && state !== 'unaccepted')) return { code: 'invalid_input' } as const;
      const at = now();
      if (!validTime(at)) throw new Error('Invalid instant group input clock');
      try {
        const envelope = JSON.parse(await decryptFromStorage(ciphertext, await keyFor(scope)));
        if (!envelope || envelope.v !== INSTANT_GROUP_PROTOCOL_V1 || !validTime(envelope.createdAt)
          || envelope.createdAt > at || typeof envelope.packedInput !== 'string' || !envelope.packedInput) {
          return { code: 'invalid_input' } as const;
        }
        const ttl = state === 'unaccepted' ? INSTANT_GROUP_UNACCEPTED_INPUT_TTL_MS : INSTANT_GROUP_INPUT_HARD_TTL_MS;
        if (at >= envelope.createdAt + ttl) return { code: 'expired' } as const;
        if (await digestInstantGroupInput(envelope.packedInput) !== scope.digest) return { code: 'invalid_input' } as const;
        return { code: 'opened', packedInput: envelope.packedInput, createdAt: envelope.createdAt } as const;
      } catch {
        // Never log encrypted or decrypted input, key material, or plaintext.
        return { code: 'invalid_input' } as const;
      }
    },
  };
}
