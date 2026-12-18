import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActiveMsgClient } from './activeMsgClient';
import { ActiveMsgStore } from './activeMsgStore';
import { AMSG_BUNDLE_VERSION } from './amsgBundleVersion';
import worker from '../worker/amsg/src/index';

const { config } = vi.hoisted(() => ({ config: { current: {
  enabled: true, initializedAt: 100, userId: '9554af80-dc97-4deb-a08a-1fe8593d4d7a',
  workerUrl: 'https://fixture-worker.example', serverToken: 'fixture-token',
} } }));

vi.mock('./activeMsgStore', async importOriginal => ({
  ...await importOriginal<typeof import('./activeMsgStore')>(),
  ActiveMsgStore: {
    getGlobalConfig: async () => ({ ...config.current }),
    ensureUserId: async () => config.current.userId,
    saveGlobalConfig: vi.fn(),
  },
}));

const initial = { ...config.current };
const build = AMSG_BUNDLE_VERSION;
const ready = { protocolMin: 1, protocolMax: 2, supportedModes: ['director'], workerBuild: build, backgroundReady: true };
const data = { ok: true, instantChat: true, instantTick: true, instantBackground: true, workerVersion: build, instantGroup: ready };
const report = (dataOverride: unknown = data, status = 200) => Response.json({ success: true, data: dataOverride }, { status });
const probe = () => ActiveMsgClient.probeInstantGroupSupport();

beforeEach(() => {
  config.current = { ...initial };
  ActiveMsgClient.resetSessionCache();
  vi.clearAllMocks();
});

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('group handshake through the AMSg client and Worker', () => {
  it('only reads /config-check using the existing transport and reports this Worker as closed', async () => {
    const fetch = vi.fn((url: string, init: RequestInit) => worker.fetch(new Request(url, init), {} as never));
    vi.stubGlobal('fetch', fetch);
    expect(await probe()).toEqual({
      capability: { protocolMin: 1, protocolMax: 1, supportedModes: [], workerBuild: AMSG_BUNDLE_VERSION, backgroundReady: false },
      protocolVersion: null,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(`${initial.workerUrl}/config-check`);
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'GET', cache: 'no-store', redirect: 'error' });
    expect(new Headers(fetch.mock.calls[0][1].headers).get('X-Client-Token')).toBe(initial.serverToken);
    expect(new Headers(fetch.mock.calls[0][1].headers).get('X-User-Id')).toBe(initial.userId);
    expect(ActiveMsgStore.saveGlobalConfig).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy single-chat flags', { ...data, instantGroup: undefined }],
    ['unavailable tick', { ...data, instantTick: false }],
    ['missing background tick dispatch', { ...data, instantBackground: false }],
    ['incomplete configuration', { ...data, ok: false }],
    ['closed group background', { ...data, instantGroup: { ...ready, backgroundReady: false } }],
    ['no text modes verified', { ...data, instantGroup: { ...ready, supportedModes: [] } }],
    ['unknown mode', { ...data, instantGroup: { ...ready, supportedModes: ['unknown'] } }],
    ['incompatible protocol', { ...data, instantGroup: { ...ready, protocolMin: 2 } }],
    ['ambiguous build', { ...data, workerVersion: '2099-01-01' }],
  ])('fails closed for %s', async (_, reply) => {
    vi.stubGlobal('fetch', vi.fn(async () => report(reply)));
    const result = await probe();
    expect(result?.protocolVersion ?? null).toBeNull();
    expect(result?.capability.backgroundReady ?? false).toBe(false);
  });

  it('negotiates v1 for a compatible fixture and expires the in-memory answer at five minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fetch = vi.fn(async () => report());
    vi.stubGlobal('fetch', fetch);
    expect(await probe()).toMatchObject({ protocolVersion: 1, capability: { supportedModes: ['director'] } });
    const checkedAt = Date.now();
    vi.setSystemTime(checkedAt + 5 * 60_000 - 1);
    expect(await probe()).toMatchObject({ protocolVersion: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(checkedAt + 5 * 60_000);
    fetch.mockRejectedValueOnce(new TypeError('offline'));
    expect(await probe()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('invalidates for owner, Worker origin, connection generation and explicit reconnect', async () => {
    const fetch = vi.fn(async () => report());
    vi.stubGlobal('fetch', fetch);
    await probe();
    config.current.userId = 'd729af10-4b43-4a58-b0ec-999f507514af';
    await probe();
    config.current.workerUrl = 'https://fixture-other-worker.example';
    await probe();
    config.current.initializedAt++;
    await probe();
    ActiveMsgClient.resetSessionCache();
    await probe();
    expect(fetch).toHaveBeenCalledTimes(5);
    config.current.enabled = false;
    expect(await probe()).toBeNull();
    config.current = { ...initial };
    await probe();
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('replaces cached capability when Settings observes another build or an unsuccessful response', async () => {
    const fetch = vi.fn(async () => report());
    vi.stubGlobal('fetch', fetch);
    expect(await probe()).toMatchObject({ protocolVersion: 1 });
    const workerVersion = '2099-01-01';
    fetch.mockImplementationOnce(async () => report({ ...data, workerVersion,
      instantGroup: { ...ready, workerBuild: workerVersion, backgroundReady: false } }));
    await ActiveMsgClient.probeWorkerVersion();
    expect(await probe()).toMatchObject({ protocolVersion: null, capability: { workerBuild: workerVersion } });
    fetch.mockImplementationOnce(async () => report(data, 401));
    await ActiveMsgClient.probeWorkerVersion();
    expect(await probe()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('discards an in-flight result after a connection reset even when the address stays the same', async () => {
    let resolveOld!: (response: Response) => void;
    const fetch = vi.fn(async () => report({ ...data, instantGroup: undefined }))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { resolveOld = resolve; }));
    vi.stubGlobal('fetch', fetch);
    const stale = probe();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    ActiveMsgClient.resetSessionCache();
    expect(await probe()).toBeNull();
    resolveOld(report());
    expect(await stale).toBeNull();
    expect(await probe()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
