import { describe, expect, it } from 'vitest';
import { packInstantGroupContext, unpackInstantGroupContext } from './instantGroupContext';
import { createInstantGroupInputCipher, digestInstantGroupInput } from '../worker/amsg/src/instantGroupInput';

const scope = { owner: 'o1', deployment: 'd1', groupId: 'g1', baseVersion: 'v2' };
const make = () => ({
  scope: { ...scope, apiKey: 'DO_NOT_COPY' },
  group: { id: 'g1', name: '測試群', archivedThroughMessageId: 1, systemPrompt: 'PRIVATE_TIMELINE' },
  mode: 'director' as const,
  historyLimit: 30,
  members: [{ id: 'b', name: '乙', memoryPalace: 'PRIVATE_RECALL' }, { id: 'a', name: '甲', apiConfig: 'PRIVATE_API' }],
  messages: [
    { groupId: 'g1', id: 1, timestamp: 10, role: 'user', type: 'text', content: 'ARCHIVED' },
    { groupId: 'g1', id: 2, timestamp: 20, role: 'user', type: 'text', content: '大家早安' },
    { groupId: 'g1', id: 3, timestamp: 30, role: 'assistant', charId: 'a', type: 'text', content: '早啊', metadata: 'PRIVATE_META' },
  ],
});

describe('T-12 group context projection', () => {
  it('pack/unpack preserves native ordering and text, not private fields or archived content', () => {
    const result = packInstantGroupContext(make(), scope);
    expect(result.code).toBe('packed');
    if (result.code !== 'packed') throw Error('failed to pack');
    expect(result.packed).not.toMatch(/PRIVATE|ARCHIVED|DO_NOT_COPY/);
    expect(unpackInstantGroupContext(result.packed, scope)).toMatchObject({
      code: 'accepted', context: {
        members: [{ id: 'b', name: '乙' }, { id: 'a', name: '甲' }],
        lines: [{ id: 2, role: 'user', text: '大家早安', charId: null }, { id: 3, role: 'assistant', text: '早啊', charId: 'a' }],
      },
    });
    for (const key of ['owner', 'deployment', 'groupId', 'baseVersion'] as const) {
      expect(unpackInstantGroupContext(result.packed, { ...scope, [key]: 'different' })).toEqual({ code: 'scope_mismatch' });
    }
  });
  it('refuses rows from private chat, other groups, and removed roles', () => {
    for (const groupId of [undefined, 'different']) {
      const data = make();
      expect(packInstantGroupContext({ ...data, messages: [...data.messages, { ...data.messages[1], groupId }] }, scope))
        .toEqual({ code: 'scope_mismatch' });
    }
    const data = make();
    data.messages[2].charId = 'removed';
    expect(packInstantGroupContext(data, scope)).toEqual({ code: 'invalid' });
  });
  it('refuses non-text history and impossible ordering rather than partial send', () => {
    const media = make();
    media.messages[1].type = 'image';
    expect(packInstantGroupContext(media, scope)).toEqual({ code: 'unsupported' });
    const duplicate = make();
    duplicate.messages[1].id = 3;
    expect(packInstantGroupContext(duplicate, scope)).toEqual({ code: 'invalid' });
  });
  it('refuses fields not in the wire contract, even if expected keys are present', () => {
    const result = packInstantGroupContext(make(), scope);
    if (result.code !== 'packed') throw Error('failed to pack');
    const wire = JSON.parse(result.packed);
    wire.lines[0].privateMessage = 'not for this group';
    expect(unpackInstantGroupContext(JSON.stringify(wire), scope)).toEqual({ code: 'invalid' });
  });
  it('checks byte size for Chinese, not UTF-16 string length', () => {
    const data = make();
    const messages = Array.from({ length: 10 }, (_, i) => ({
      ...data.messages[1], id: i + 2, content: '字'.repeat(3000),
    }));
    expect(packInstantGroupContext({ ...data, messages }, scope)).toEqual({ code: 'too_large' });
    expect(unpackInstantGroupContext('字'.repeat(30000), scope)).toEqual({ code: 'too_large' });
  });
  it('takes exactly the native window or refuses an oversized native window', () => {
    const data = make();
    const tail = packInstantGroupContext({ ...data, historyLimit: 1 }, scope);
    if (tail.code !== 'packed') throw Error('failed to pack');
    expect(JSON.parse(tail.packed).lines).toHaveLength(1);
    expect(JSON.parse(tail.packed).lines[0].id).toBe(3);
    const messages = Array.from({ length: 121 }, (_, i) => ({ ...data.messages[1], id: i + 2 }));
    expect(packInstantGroupContext({ ...data, historyLimit: 5000, messages }, scope)).toEqual({ code: 'too_large' });
  });
  it('round-trips the projected input through the existing encrypted transport', async () => {
    const result = packInstantGroupContext(make(), scope);
    if (result.code !== 'packed') throw Error('failed to pack');
    const receipt = { ...scope, roundId: crypto.randomUUID(), digest: await digestInstantGroupInput(result.packed) };
    const cipher = createInstantGroupInputCipher('a'.repeat(64), () => 1_800_000_000_000);
    const sealed = await cipher.seal(receipt, result.packed);
    if (sealed.code !== 'sealed') throw Error('failed to seal');
    expect(sealed.ciphertext).not.toContain('大家早安');
    const opened = await cipher.open(receipt, sealed.ciphertext, 'accepted');
    if (opened.code !== 'opened') throw Error('failed to open');
    expect(unpackInstantGroupContext(opened.packedInput, receipt)).toMatchObject({ code: 'accepted' });
    expect(await cipher.open({ ...receipt, groupId: 'g2' }, sealed.ciphertext, 'accepted')).toEqual({ code: 'invalid_input' });
  });

});
