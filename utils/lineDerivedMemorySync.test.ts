import { describe, expect, it, vi } from 'vitest';
import { syncLineDerivedMemoryDeletion } from './lineDerivedMemorySync';

const origin = { workerUrl: 'https://worker.invalid', localBinding: 'original', characterId: 'character', scope: 'a'.repeat(64) };
const config = { workerUrl: origin.workerUrl, characterId: origin.characterId, enabled: true, token: 'fixture' };
const live = () => ({ config, localBinding: origin.localBinding });
const proof = () => Response.json({ ok: true, bindingVersion: 'b'.repeat(64), lineSourceScope: origin.scope });
const ids = ['line:exact', 'line:exact:summary'];
describe('T-53 App source-bound deletion transport', () => {
    it('sends only the proven IDs, never receipt text or a prefix expansion', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(proof())
            .mockResolvedValueOnce(Response.json({ ok: true, deleted: 1, skipped: 1, errors: [] }));
        expect(await syncLineDerivedMemoryDeletion(origin, [...ids, ids[0]], live, fetch)).toBe('synced');
        expect(new URL(String(fetch.mock.calls[0][0])).searchParams.get('lineSourceScope')).toBe(origin.scope);
        const post = fetch.mock.calls[1][1]!;
        expect(new Headers(post.headers).get('x-memory-binding')).toBe('b'.repeat(64));
        expect(post.redirect).toBe('error');
        expect(JSON.parse(String(post.body))).toEqual({
            lineSourceScope: origin.scope, items: ids.map(id => ({ id, status: 'deleted' })),
        });
    });
    it('never refreshes proof or resends after a 409', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(proof()).mockResolvedValueOnce(new Response(null, { status: 409 }));
        expect(await syncLineDerivedMemoryDeletion(origin, ids, live, fetch)).toBe('needs-confirmation');
        expect(fetch).toHaveBeenCalledTimes(2);
    });
    it('never sends a command after a local rebind or to an old Worker without the scope echo', async () => {
        const stale = vi.fn().mockReturnValueOnce(live()).mockReturnValueOnce({ config, localBinding: 'other' });
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(proof())
            .mockResolvedValueOnce(Response.json({ ok: true, bindingVersion: 'b'.repeat(64) }));
        expect(await syncLineDerivedMemoryDeletion(origin, ids, stale, fetch)).toBe('needs-confirmation');
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(await syncLineDerivedMemoryDeletion(origin, ids, live, fetch)).toBe('needs-confirmation');
        expect(fetch).toHaveBeenCalledTimes(2);
    });
    it('leaves offline work retryable without issuing a second request', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(new TypeError('offline'));
        expect(await syncLineDerivedMemoryDeletion(origin, ids, live, fetch)).toBe('retry');
        expect(fetch).toHaveBeenCalledOnce();
    });
});
