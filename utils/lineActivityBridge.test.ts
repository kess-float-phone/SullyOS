import { describe, expect, it, vi } from 'vitest';
import { createLineActivityBridge, installLocalActivityGuard, readInstantActivityReceiptKinds, syncInstantActivityReceipt } from './lineActivityBridge';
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
        const bridge = createLineActivityBridge(config,'charA',stub as unknown as typeof fetch)!;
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
    const bridge = createLineActivityBridge(config, 'charA', calls as unknown as typeof fetch)!;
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

it('reports only a recent cloud-attested completion confirmed by the durable visible bubble', async () => {
    const fetcher = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ok:true}));
    const bridge = createLineActivityBridge(config, 'charA', fetcher as unknown as typeof fetch)!;
    const durable = (id: number, content: string, messageId = 'reply-fixture') => ({
        id, charId: 'charA', role: 'assistant' as const, type: 'text' as const, content,
        timestamp: Date.now(), metadata: {activeMsg2: {messageId} as any},
    });
    const rows = new Map([
        [1, durable(1, '洗完澡了。', 'wrong-delivery')],
        [2, durable(2, '你慢慢說。%%BILINGUAL%%剛洗完澡。')],
        [3, durable(3, '復測報告看完了。')],
        [4, durable(4, '剛洗完澡。')],
    ]);
    const now = Date.now();
    const args = {
        characterId: 'charA', messageId: 'reply-fixture', sentAt: now - 3_000,
        attestedKinds: ['shower', 'wrong'], durableIds: [1, 2, 3, 4],
        readMessage: async (id: number) => rows.get(id), bridge, isCurrent: () => true,
    };
    expect(readInstantActivityReceiptKinds(['shower'], now - 121_000, now)).toEqual([]);
    await syncInstantActivityReceipt({...args, sentAt: now - 121_000});
    await syncInstantActivityReceipt({...args, attestedKinds: undefined});
    await syncInstantActivityReceipt({...args, isCurrent: () => false});
    expect(fetcher).not.toHaveBeenCalled();
    await syncInstantActivityReceipt(args);
    // The same server delivery may materialize to another local row on replay.
    rows.set(5, durable(5, '剛洗完澡。'));
    await syncInstantActivityReceipt({...args, durableIds: [5]});
    const bodies = fetcher.mock.calls.map(call => JSON.parse(String(call[1].body)));
    expect(bodies).toEqual(Array(2).fill({characterId:'charA', emissionId:expect.stringMatching(/^app-[0-9a-f]{64}$/), kinds:['shower']}));
    expect(bodies[0]).toEqual(bodies[1]);
    expect(JSON.stringify(bodies)).not.toContain('reply-fixture');
});

describe('T-56 in-progress activity reaches App private chat', () => {
    it('keeps a sane starting phase from the Worker and drops a bogus one', async () => {
        const { sanitizeLineActivityFacts } = await import('./lineActivityBridge');
        expect(sanitizeLineActivityFacts([
            { kind: 'shower', origin: 'line_dm', at: now - 60_000, phase: 'starting', until: now + 20 * 60_000 },
            { kind: 'meal', origin: 'line_dm', at: now - 120_000, phase: 'starting', until: now + 9e9 },
        ], now)).toEqual([
            { kind: 'shower', origin: 'line_dm', at: now - 60_000, phase: 'starting', until: now + 20 * 60_000 },
            { kind: 'meal', origin: 'line_dm', at: now - 120_000 },
        ]);
    });
});

describe('T-57 App private starting upload', () => {
    it('posts startingKinds (completed wins) and falls back for an old Worker', async () => {
        const stub = vi.fn(async (_url: URL, _opts: RequestInit) => Response.json({ok:true}));
        const bridge = createLineActivityBridge(config,'charA',stub as unknown as typeof fetch)!;
        expect(await bridge.commit('space', 7, [], ['shower','shower'])).toBe(true);
        expect(await bridge.commit('space', 8, ['meal'], ['meal','exercise'])).toBe(true);
        const bodies = stub.mock.calls.map(call => JSON.parse(String(call[1].body)));
        expect(bodies[0]).toEqual({characterId:'charA', emissionId:expect.stringMatching(/^app-/), kinds:[], startingKinds:['shower']});
        expect(bodies[1]).toEqual({characterId:'charA', emissionId:expect.stringMatching(/^app-/), kinds:['meal'], startingKinds:['exercise']});

        // Old Worker rejects the unknown field wholesale; completed must still land.
        const oldWorker = vi.fn(async (_url: URL, opts: RequestInit) =>
            String(opts.body).includes('startingKinds')
                ? Response.json({error:'typed activity only'}, {status:400})
                : Response.json({ok:true}));
        const oldBridge = createLineActivityBridge(config,'charA',oldWorker as unknown as typeof fetch)!;
        expect(await oldBridge.commit('space', 9, ['meal'], ['exercise'])).toBe(true);
        expect(oldWorker).toHaveBeenCalledTimes(2);
        expect(JSON.parse(String(oldWorker.mock.calls[1][1].body)))
            .toEqual({characterId:'charA', emissionId:expect.stringMatching(/^app-/), kinds:['meal']});
        // Starting-only against an old Worker simply does not land.
        expect(await oldBridge.commit('space', 10, [], ['shower'])).toBe(false);
    });

    it('local private guard uploads a starting claim only after the bubble lands; user text never does', async () => {
        const controller = new AbortController();
        const save = vi.fn(async () => 43);
        const run = { signal: controller.signal, saveMessage: save } as unknown as ReplyRun;
        const calls = vi.fn(async (_url: URL, init: RequestInit) =>
            init.method === 'POST' ? Response.json({ok:true}) : Response.json({ok:true, facts:[]}));
        const bridge = createLineActivityBridge(config, 'charA', calls as unknown as typeof fetch)!;
        const flush = installLocalActivityGuard(run, bridge, []);
        // 使用者自己說要去洗澡，不是角色活動。
        await run.saveMessage({charId:'charA', role:'user', type:'text', content:'我先去洗澡。'} as any);
        await run.saveMessage({charId:'charA', role:'assistant', type:'text', content:'好，我先去洗澡。你慢慢說。'});
        // 同輪再說一次要去：被本輪進行中事實擋下，不重複上傳。
        await run.saveMessage({charId:'charA', role:'assistant', type:'text', content:'我先去洗個澡。等我一下。'});
        expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ content:'等我一下。' }));
        expect(calls.mock.calls.filter(c => c[1].method === 'POST')).toHaveLength(0);
        await flush('fixture-space');
        const posts = calls.mock.calls.filter(c => c[1].method === 'POST');
        expect(posts).toHaveLength(1);
        expect(JSON.parse(String(posts[0][1].body))).toEqual({
            characterId:'charA', emissionId:expect.stringMatching(/^app-/), kinds:[], startingKinds:['shower'],
        });
    });

    it('instant receipt uploads an attested starting claim confirmed by the visible bubble', async () => {
        const fetcher = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ok:true}));
        const bridge = createLineActivityBridge(config, 'charA', fetcher as unknown as typeof fetch)!;
        const row = {
            id: 1, charId: 'charA', role: 'assistant' as const, type: 'text' as const,
            content: '我先去吃飯。', timestamp: Date.now(),
            metadata: {activeMsg2: {messageId: 'reply-starting'} as any},
        };
        await syncInstantActivityReceipt({
            characterId: 'charA', messageId: 'reply-starting', sentAt: Date.now() - 1_000,
            attestedKinds: [], attestedStartingKinds: ['meal', 'wrong'], durableIds: [1],
            readMessage: async () => row, bridge, isCurrent: () => true,
        });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toEqual({
            characterId:'charA', emissionId:expect.stringMatching(/^app-/), kinds:[], startingKinds:['meal'],
        });
        expect(JSON.stringify(fetcher.mock.calls[0][1].body)).not.toContain('reply-starting');
    });
});
