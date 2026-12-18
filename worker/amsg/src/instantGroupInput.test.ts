import { describe, expect, it } from 'vitest';
import {
  createInstantGroupInputCipher, digestInstantGroupInput, INSTANT_GROUP_INPUT_HARD_TTL_MS,
  INSTANT_GROUP_UNACCEPTED_INPUT_TTL_MS, type InstantGroupInputScope,
} from './instantGroupInput';

const masterKey = 'a'.repeat(64);
const input = '{"text":"合成驗收內容 🎵","turn":1}';
const start = 1_800_000_000_000;

async function fixture() {
  let at = start;
  const cipher = createInstantGroupInputCipher(masterKey, () => at);
  const scope: InstantGroupInputScope = {
    deployment: 'fixture', owner: 'fixture-owner', groupId: 'fixture-group', roundId: crypto.randomUUID(),
    baseVersion: crypto.randomUUID(), digest: await digestInstantGroupInput(input),
  };
  const prepared = await cipher.seal(scope, input);
  if (prepared.code !== 'sealed') throw new Error('Fixture input did not seal');
  return { cipher, scope, prepared, at: (offset: number) => { at = start + offset; } };
}

describe('instant group input envelope; no production routes or storage', () => {
  it('seals exact UTF-8 input with the existing native storage envelope and rejects content drift', async () => {
    const { cipher, scope, prepared } = await fixture();
    expect(prepared.ciphertext).not.toContain('合成驗收內容');
    expect(prepared.ciphertext).not.toContain(masterKey);
    expect(await cipher.open(scope, prepared.ciphertext, 'accepted'))
      .toEqual({ code: 'opened', packedInput: input, createdAt: start });
    expect(await cipher.seal(scope, input + ' ')).toEqual({ code: 'digest_mismatch' });
    const repeated = await cipher.seal(scope, input);
    expect(repeated).toMatchObject({ code: 'sealed' });
    if (repeated.code === 'sealed') expect(repeated.ciphertext).not.toBe(prepared.ciphertext);
  });

  it('rejects cross-deployment, owner, group, round, version and digest substitution', async () => {
    const { cipher, scope, prepared } = await fixture();
    const substitutions: Partial<InstantGroupInputScope>[] = [
      { deployment: 'other-deployment' }, { owner: 'different-owner' }, { groupId: 'other-group' },
      { roundId: crypto.randomUUID() }, { baseVersion: crypto.randomUUID() }, { digest: '0'.repeat(64) },
    ];
    for (const different of substitutions) {
      expect(await cipher.open({ ...scope, ...different }, prepared.ciphertext, 'accepted')).toEqual({ code: 'invalid_input' });
    }
    const otherKey = createInstantGroupInputCipher('b'.repeat(64), () => start);
    expect(await otherKey.open(scope, prepared.ciphertext, 'accepted')).toEqual({ code: 'invalid_input' });
    expect(await cipher.open(scope, prepared.ciphertext.slice(2), 'accepted')).toEqual({ code: 'invalid_input' });
  });

  it('enforces exact staging and hard-expiry boundaries and rejects future timestamps', async () => {
    const { cipher, scope, prepared, at } = await fixture();
    at(-1);
    expect(await cipher.open(scope, prepared.ciphertext, 'accepted')).toEqual({ code: 'invalid_input' });
    at(INSTANT_GROUP_UNACCEPTED_INPUT_TTL_MS - 1);
    expect(await cipher.open(scope, prepared.ciphertext, 'unaccepted')).toMatchObject({ code: 'opened' });
    at(INSTANT_GROUP_UNACCEPTED_INPUT_TTL_MS);
    expect(await cipher.open(scope, prepared.ciphertext, 'unaccepted')).toEqual({ code: 'expired' });
    expect(await cipher.open(scope, prepared.ciphertext, 'accepted')).toMatchObject({ code: 'opened' });
    at(INSTANT_GROUP_INPUT_HARD_TTL_MS - 1);
    expect(await cipher.open(scope, prepared.ciphertext, 'accepted')).toMatchObject({ code: 'opened' });
    at(INSTANT_GROUP_INPUT_HARD_TTL_MS);
    expect(await cipher.open(scope, prepared.ciphertext, 'accepted')).toEqual({ code: 'expired' });
  });
});
