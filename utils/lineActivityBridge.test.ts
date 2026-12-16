import { describe, expect, it, vi } from 'vitest';
import { createLineActivityBridge, installLocalActivityGuard } from './lineActivityBridge';
import type { ReplyRun } from './chatReplyCancellation';

const config = { enabled: true, token: 'fixture', characterId: 'charA', workerUrl: 'https://worker.example' };
const now = 1_800_000_000_000;
describe('foreground App activity connector', () => {
    it('requires bound role, enabled setting, and HTTPS destination', () => {
        const stub = vi.fn();
        expect(createLineActivityBridge(config, 'charB', stub)).toBeNull();
        expect(createLineActivityBridge({...config, enabled:false}, 'charA', stub)).toBeNull();
        expect(createLineActivityBridge({...config, workerUrl:'http://worker.example'}, 'charA', stub)).toBeNull();
        expect(stub).not.toHaveBeenCalled();
    });
    it('reads only typed metadata and discards transcript fields, expired and malformed facts', async () => {
        const stub = vi.fn(async () => Response.json({ok:true, facts:[
            {kind:'shower', origin:'line_dm', at:now - 1, content:'SYNTHETIC-MUST-NOT-SURVIVE'},
            {kind:'meeting', origin:'invalid', at:now - 1},
            {kind:'exercise', origin:'line_group', at:0},
        ]}));
        expect(await createLineActivityBridge(config,'charA',stub)?.read(now)).toEqual([{kind:'shower', origin:'line_dm', at:now-1}]);
        expect(stub).toHaveBeenCalledWith(new URL('https://worker.example/line-activity?characterId=charA'), expect.objectContaining({redirect:'error', headers:{Authorization:'Bearer fixture'}}));
    });
    it('posts a stable hashed opaque id and enums only after receiving durable id', async () => {
        const stub = vi.fn(async (_url: URL, _opts: RequestInit) => Response.json({ok:true}));
        const bridge = createLineActivityBridge(config,'charA',stub)!;
        expect(await bridge.commit('secret-space',0,['shower'])).toBe(false);
        expect(await bridge.commit('secret-space',12,['shower','shower'])).toBe(true);
        expect(await bridge.commit('secret-space',12,['shower'])).toBe(true);
        const bodies = stub.mock.calls.map(call => JSON.parse(String(call[1].body)));
        expect(bodies).toEqual(Array(2).fill({characterId:'charA', emissionId:expect.stringMatching(/^app-[0-9a-f]{64}$/), kinds:['shower']}));
        expect(bodies[0]).toEqual(bodies[1]);
        expect(JSON.stringify(bodies)).not.toContain('secret-space');
    });
    it('treats a 404 Worker as unsupported without failing the turn', async () => {
        const stub = vi.fn(async () => new Response('', {status:404}));
        expect(await createLineActivityBridge(config,'charA',stub)?.read(now)).toBeNull();
    });
});


it('uses fresh typed facts before the durable bubble and posts only later confirmed local activity', async () => {
    const controller = new AbortController();
    const save = vi.fn(async () => 42);
    const run = { signal: controller.signal, saveMessage: save } as unknown as ReplyRun;
    const calls = vi.fn(async (_url: URL, init: RequestInit) => {
        if (init.method === 'POST') return Response.json({ ok: true });
        return Response.json({ok:true, facts:[{kind:'shower',origin:'line_group',at:Date.now() - 120_000}]});
    });
    const bridge = createLineActivityBridge(config, 'charA', calls)!;
    const flush = installLocalActivityGuard(run, bridge, []);
    await run.saveMessage({charId:'charA', role:'assistant', type:'text', content:'剛洗完澡。你慢慢說。'});
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ content:'你慢慢說。' }));
    await run.saveMessage({charId:'charA', role:'assistant', type:'text', content:'復測報告看完了。'});
    expect(calls).toHaveBeenCalledTimes(1);
    await flush('fixture-space');
    expect(calls).toHaveBeenCalledTimes(2);
    const posted = JSON.parse(String(calls.mock.calls[1][1].body));
    expect(posted).toEqual({ characterId:'charA', emissionId:expect.stringMatching(/^app-/), kinds:['retest_report'] });
});
