import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIConfig, ApiPreset } from '../types';
import { slotFromPreset } from './apiSlots';
import { clearLineProviderSyncCache, resolveLineProvider, syncLineProvider } from './lineProvider';

const main = { baseUrl: 'https://global.example/v1', apiKey: 'fake-global', model: 'main' } as APIConfig;
const room = { baseUrl: 'https://room.example/v1/chat/completions', apiKey: 'fake-room', model: 'room' };
const channel = { workerUrl: 'https://worker.example', token: 'fake-worker', characterId: 'character', enabled: true };
const ok = (configured: boolean) => Response.json({ ok: true, configured });
const rejected = () => Response.json({ error: 'line_provider_not_allowed', unsafeEcho: 'fake-private-payload' }, { status: 403 });

beforeEach(() => clearLineProviderSyncCache());

describe('LINE credential selection via existing App resolver', () => {
  it('uses the latest bound preset and never combines role and global key or URL', () => {
    const preset = { id: 'role', name: 'Role', config: room } as ApiPreset;
    const inline = slotFromPreset(preset);
    const updated = { ...preset, config: { ...room, apiKey: 'fake-preset' } };
    const selection = resolveLineProvider(main, { dialogueApi: inline }, [updated]);
    expect(selection.provider).toEqual({ ...room, baseUrl: 'https://room.example/v1', apiKey: 'fake-preset' });
    expect(resolveLineProvider(main, { dialogueApi: { ...room, apiKey: '' } }).provider).toBeNull();
    expect(resolveLineProvider(main, {}).provider).toEqual(main);
    expect(resolveLineProvider({ ...main, apiKey: '' }, {}).provider).toBeNull();
  });

  it('fails closed for native Anthropic and rejected URLs without falling back to global credentials', () => {
    expect(resolveLineProvider(main, { dialogueApi: { ...room, apiType: 'anthropic' } })).toMatchObject({ provider: null, issue: expect.any(String) });
    expect(resolveLineProvider(main, { dialogueApi: { ...room, baseUrl: 'https://room.example/?key=private' } })).toMatchObject({ provider: null, issue: expect.any(String) });
  });
});

describe('separate LINE provider transport', () => {
  it('sends only strict data with Worker bearer auth, HTTPS, no redirect and no cache', async () => {
    const mocked = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(true));
    try {
      await syncLineProvider(channel, room);
      expect(mocked).toHaveBeenCalledWith('https://worker.example/line-provider', expect.objectContaining({
        headers: { Authorization: 'Bearer fake-worker', 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId: 'character', provider: room }), credentials: 'omit',
        cache: 'no-store', redirect: 'error', method: 'POST',
      }));
      await expect(syncLineProvider({ ...channel, workerUrl: 'http://worker.example' }, room)).rejects.toThrow('HTTPS');
      expect(mocked).toHaveBeenCalledTimes(1);
    } finally { mocked.mockRestore(); }
  });

  it('clears only a still-current, explicitly rejected replacement without showing response bodies', async () => {
    const mocked = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(rejected()).mockResolvedValueOnce(ok(false));
    try {
      await expect(syncLineProvider(channel, room)).rejects.toThrow('已撤下舊設定');
      expect(mocked.mock.calls.map(([_url, init]) => JSON.parse(String(init?.body)).provider)).toEqual([room, null]);
      let current = true;
      mocked.mockImplementationOnce(async () => { current = false; return rejected(); });
      await expect(syncLineProvider(channel, room, { isCurrent: () => current })).rejects.toThrow('許可清單');
      expect(mocked).toHaveBeenCalledTimes(3);
    } finally { mocked.mockRestore(); }
  });

  it('does not clear on auth, binding or network failures; diagnostics are fixed', async () => {
    const mocked = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ error: 'secret-echo' }, { status: 409 }))
      .mockRejectedValueOnce(new Error('secret-network'));
    try {
      await expect(syncLineProvider(channel, room)).rejects.toThrow('綁定不符');
      await expect(syncLineProvider(channel, room)).rejects.toThrow('無法連線');
      expect(mocked).toHaveBeenCalledTimes(2);
    } finally { mocked.mockRestore(); }
  });
});
