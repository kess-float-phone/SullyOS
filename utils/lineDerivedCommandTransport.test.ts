import { describe, expect, it, vi } from 'vitest';
import { lineDerivedBindingDigest, prepareLineDerivedEventOrigin, type LineDerivedPendingCommand } from './lineDerivedCommandQueue';
import { observeLineDerivedReceiverState, observeLineDerivedRevision, sendLineDerivedCommand } from './lineDerivedCommandTransport';
import type { LineChannelConfig } from './lineChannel';

const scope = 'a'.repeat(64), protocol = 'line-derived-command-v1';
const config = { enabled: true, workerUrl: 'https://worker.invalid', characterId: 'role', token: 'fixture' } as LineChannelConfig;
const localBinding = 'fixture-original-binding';
const live = () => ({ config, localBinding });
const yes = async () => true;
const body = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status });
const metadata = { ok: true, lineDerivedCommandProtocol: protocol, lineSourceScope: scope, bindingVersion: 'b'.repeat(64) };

async function intent(action: LineDerivedPendingCommand['action']): Promise<LineDerivedPendingCommand> {
  const bindingDigest = await lineDerivedBindingDigest(localBinding);
  return { key: JSON.stringify([scope, 'role', bindingDigest, 'event']), nonce: '01234567-89ab-4cde-8fab-0123456789ab',
    action, eventId: 'event', scope, bindingDigest, charId: 'role', state: 'pending' };
}
const ack = (c: LineDerivedPendingCommand, revision?: number) =>
  ({ ok: true, protocol, lineSourceScope: c.scope, eventId: c.eventId, action: c.action, nonce: c.nonce, revision });

describe('T-53 original-binding command transport', () => {
  it('requires the original reversible revision and accepts only its exact ACK', async () => {
    const c = await intent('exclude');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata)).mockResolvedValueOnce(body(200, ack(c, 8)));
    expect(await sendLineDerivedCommand(c, undefined, live, yes, fetcher)).toBe('needs-confirmation');
    expect(fetcher).not.toHaveBeenCalled();
    expect(await sendLineDerivedCommand(c, 7, live, yes, fetcher)).toBe('needs-confirmation');
    expect(await sendLineDerivedCommand({ ...c, expectedRevision: 7 }, 8, live, yes, fetcher)).toBe('needs-confirmation');
    expect(fetcher).not.toHaveBeenCalled();
    expect(await sendLineDerivedCommand({ ...c, expectedRevision: 7 }, 7, live, yes, fetcher)).toBe('synced');
    const req = fetcher.mock.calls[1]?.[1];
    expect(req?.redirect).toBe('error');
    expect(JSON.parse(String(req?.body))).toEqual({
      protocol, lineSourceScope: scope, eventId: c.eventId, action: 'exclude', nonce: c.nonce, expectedRevision: 7,
    });
    expect(req?.headers).toMatchObject({ 'X-Memory-Binding': metadata.bindingVersion });
  });

  it('will not dispatch on legacy workers, scope changes, or a superseding local decision', async () => {
    const c = await intent('delete');
    for (const probe of [{ ...metadata, lineDerivedCommandProtocol: undefined },
      { ...metadata, lineSourceScope: 'c'.repeat(64) }]) {
      const f = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, probe));
      expect(await sendLineDerivedCommand(c, undefined, live, yes, f)).toBe('needs-confirmation');
      expect(f).toHaveBeenCalledTimes(1);
    }
    const f = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata));
    const now = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await sendLineDerivedCommand(c, undefined, live, now, f)).toBe('superseded');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('stops on 409 without refreshing, preserves a retry on network error, and rejects a wrong ACK', async () => {
    const c = await intent('delete');
    const off = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('offline'));
    expect(await sendLineDerivedCommand(c, undefined, live, yes, off)).toBe('retry');
    const stale = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata)).mockResolvedValueOnce(body(409, {}));
    expect(await sendLineDerivedCommand(c, undefined, live, yes, stale)).toBe('needs-confirmation');
    expect(stale).toHaveBeenCalledTimes(2);
    const mismatch = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata))
      .mockResolvedValueOnce(body(200, { ...ack(c), eventId: 'different' }));
    expect(await sendLineDerivedCommand(c, undefined, live, yes, mismatch)).toBe('needs-confirmation');
    const f = vi.fn<typeof fetch>();
    expect(await sendLineDerivedCommand(c, undefined, () => ({ config, localBinding: 'new' }), yes, f)).toBe('needs-confirmation');
    expect(f).not.toHaveBeenCalled();
  });
});

describe('T-53 verified read-only revision observation', () => {
  it('checks the exact binding and returns only the exact event state, without a POST', async () => {
    const c = await intent('restore');
    const state = { ...ack(c, 12), excluded: true };
    const f = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata)).mockResolvedValueOnce(body(200, state));
    expect(await observeLineDerivedRevision(c, live, yes, f)).toEqual({
      status: 'observed', revision: 12, excluded: true,
      review: { key: c.key, nonce: c.nonce, action: 'restore', revision: 12, localReceiptRevision: 0 },
    });
    expect(f).toHaveBeenCalledTimes(2);
    const [url, init] = f.mock.calls[1];
    expect(new URL(String(url)).searchParams.get('lineSourceScope')).toBe(scope);
    expect(new URL(String(url)).searchParams.get('eventId')).toBe(c.eventId);
    expect(init).toMatchObject({ cache: 'no-store', redirect: 'error', headers: { 'X-Memory-Binding': metadata.bindingVersion } });
    expect(init?.method).toBeUndefined();
    expect(init?.body).toBeUndefined();
  });

  it('does not contact the Worker without credentials or reuse an observation invalidated in flight', async () => {
    const c = await intent('exclude');
    const f = vi.fn<typeof fetch>();
    expect(await observeLineDerivedRevision(c, () => ({ config: { ...config, token: '' }, localBinding }), yes, f))
      .toEqual({ status: 'needs-confirmation' });
    expect(f).not.toHaveBeenCalled();
    f.mockResolvedValueOnce(body(200, metadata)).mockResolvedValueOnce(body(200, { ...ack(c, 0), excluded: false }));
    const current = vi.fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await observeLineDerivedRevision(c, live, current, f)).toEqual({ status: 'superseded' });
  });

  it('never offers a reversible choice for an explicit permanent tombstone', async () => {
    const c = await intent('restore');
    const f = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata))
      .mockResolvedValueOnce(body(200, { ...ack(c, 12), excluded: true, deleted: true }));
    expect(await observeLineDerivedRevision(c, live, yes, f)).toEqual({ status: 'needs-confirmation' });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('ignores mismatched replies, already-pinned intents and binding changes during the read', async () => {
    const c = await intent('exclude');
    const wrong = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata))
      .mockResolvedValueOnce(body(200, { ...ack(c, 0), eventId: 'wrong-event', excluded: false }));
    expect(await observeLineDerivedRevision(c, live, yes, wrong)).toEqual({ status: 'needs-confirmation' });
    const f = vi.fn<typeof fetch>();
    expect(await observeLineDerivedRevision({ ...c, expectedRevision: 0 }, live, yes, f)).toEqual({ status: 'needs-confirmation' });
    expect(f).not.toHaveBeenCalled();
    let rotated = false;
    f.mockResolvedValueOnce(body(200, metadata)).mockImplementationOnce(async () => {
      rotated = true;
      return body(200, { ...ack(c, 0), excluded: false });
    });
    expect(await observeLineDerivedRevision(c, () => rotated ? { config, localBinding: 'new-binding' } : live(), yes, f))
      .toEqual({ status: 'needs-confirmation' });
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe('T-53 receiver-only transport', () => {
  it('uses the positively verified receipt origin without creating or sending a command', async () => {
    const receipt = { key: JSON.stringify([scope, 'role', 'event', 'event']), scope, charId: 'role',
      state: 'stored', due: -1, attempts: 0, outboxId: 1, role: 'user', eventId: 'event',
      binding: localBinding, replayFingerprint: 'c'.repeat(64), original: 'private synthetic text' } as const;
    const origin = await prepareLineDerivedEventOrigin(receipt);
    expect(origin).toEqual({ key: (await intent('restore')).key, scope, charId: 'role',
      bindingDigest: await lineDerivedBindingDigest(localBinding), eventId: 'event' });
    expect(await prepareLineDerivedEventOrigin({ ...receipt, role: 'assistant' })).toBeUndefined();
    expect(await prepareLineDerivedEventOrigin({ ...receipt, replayFingerprint: undefined })).toBeUndefined();
    const f = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata))
      .mockResolvedValueOnce(body(200, { ok: true, protocol, lineSourceScope: scope, eventId: 'event', deleted: true }));
    expect(await observeLineDerivedReceiverState(origin!, live, yes, f)).toEqual({ status: 'deleted', originKey: origin!.key });
    expect(f.mock.calls.every(([, request]) => !request?.method && !request?.body)).toBe(true);
    expect(f.mock.calls.map(([url]) => String(url)).join(' ')).not.toContain(receipt.original);
  });

  it('separates reversible state from an unknown, ambiguous, or wrong-source tombstone', async () => {
    const c = await intent('restore');
    const event = { ok: true, protocol, lineSourceScope: scope, eventId: c.eventId };
    const get = async (code: number, payload: unknown) => {
      const f = vi.fn<typeof fetch>().mockResolvedValueOnce(body(200, metadata)).mockResolvedValueOnce(body(code, payload));
      return observeLineDerivedReceiverState(c, live, yes, f);
    };
    expect(await get(200, { ...event, revision: 7, excluded: true })).toEqual({ status: 'observed', originKey: c.key, revision: 7, excluded: true });
    expect(await get(200, { ...event, revision: 8, excluded: false })).toEqual({ status: 'observed', originKey: c.key, revision: 8, excluded: false });
    expect(await get(409, { ...event, deleted: true })).toEqual({ status: 'needs-confirmation' });
    expect(await get(200, { ...event, lineSourceScope: 'd'.repeat(64), deleted: true })).toEqual({ status: 'needs-confirmation' });
    expect(await get(200, { ...event, deleted: true, revision: 8 })).toEqual({ status: 'needs-confirmation' });
    expect(await get(503, {})).toEqual({ status: 'retry' });
  });
});
