import { afterEach, expect, it, vi } from 'vitest';
import type { CharacterProfile } from '../types';
import { DB } from './db';
import { isVisibleChatMessage } from './chatMessageVisibility';
import { buildLineSnapshot, syncLineMessages } from './lineSnapshot';
import { buildChatRequestPayload } from './chatRequestPayload';
import { MemoryNodeDB, MemoryVectorDB } from './memoryPalace/db';
import { getReliableMemoryPalaceHighWaterMark } from './memoryPalace/highWaterMark';

const marker = 'CANARY-AUDIT-73：樣本鑰匙的測試收納處是紫色鐵盒。';
const charId = 'audit-synthetic-line-recipient';
const storeConfig = { workerUrl: 'https://line-fixture.invalid', token: 'synthetic-fixture', characterId: charId, enabled: true };
const emb = { baseUrl:'https://embedding-fixture.invalid/v1', model:'fixture-vector', apiKey:'synthetic-fixture', dimensions: 3 };
const llm = { baseUrl:'https://model-fixture.invalid/v1', model:'fixture-model', apiKey:'synthetic-fixture' };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

it('only the real LINE sync triggers native archiving and recall while App UI and snapshot omit raw imported text', async () => {
    const char = {id: charId, name: '測試角色', avatar: '', description: '', systemPrompt: '', memories: [],
        memoryPalaceEnabled: true, autoArchiveEnabled: true, contextRangeMode: 'adaptive',
        memoryPalaceWaterline: {preset:'custom', hotZoneSize:20, bufferThreshold:10},
    } as CharacterProfile;
    await DB.saveCharacter(char);
    let extractionCalls = 0, embeddingCalls = 0;
    const inputHasMarker: boolean[] = [];
    // 模擬 Worker 的 ACK 語意：ACK 過的 outbox 列不再回傳（合併後的
    // syncLineMessages 用游標＋ACK 迴圈，不再用 since 水位去重）。
    const acked = new Set<number>();
    const outbox = [
        { role:'user', content: marker, source:'line', lineEventId:'fixture-turn-1', lineUserId:'fixture-sender', createdAt:Date.now() - 60_000, outboxId: 1 },
        { role:'assistant', content:'我收到你的測試訊息。', source:'line', lineEventId:'fixture-turn-1', lineUserId:'fixture-sender', createdAt:Date.now() - 59_999, outboxId: 2 },
    ];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === 'line-fixture.invalid' && url.pathname === '/line-sync/ack') {
            const { ids } = JSON.parse(String(init?.body)) as { ids: number[] };
            for (const id of ids) acked.add(id);
            return Response.json({ ok: true });
        }
        if (url.hostname === 'line-fixture.invalid' && url.pathname === '/line-sync') {
            const since = Number(url.searchParams.get('since') || 0);
            const rows = outbox.filter(row => !acked.has(row.outboxId) && row.createdAt > since);
            return Response.json({ ok: true, messages: rows, nextCursor: null });
        }
        if (url.hostname === 'model-fixture.invalid' && url.pathname.endsWith('/chat/completions')) {
            const payload = JSON.parse(String(init?.body));
            const containsMarker = JSON.stringify(payload.messages).includes(marker);
            inputHasMarker.push(containsMarker);
            extractionCalls++;
            const items = containsMarker ? [{content:marker, room:'living_room', importance:9, mood:'neutral', valence:0, arousal:0,
                tags:['樣本鑰匙','測試收納'], date:new Date().toISOString().slice(0,10)}] : [];
            return Response.json({ choices:[{ finish_reason:'stop', message:{ content: JSON.stringify(items) } }] });
        }
        if (url.hostname === 'embedding-fixture.invalid' && url.pathname.endsWith('/embeddings')) {
            embeddingCalls++;
            const payload = JSON.parse(String(init?.body));
            return Response.json({data:payload.input.map((_: unknown,index: number) => ({index,embedding:[1,0,0]}))});
        }
        throw new Error('unexpected endpoint in isolated fixture');
    });
    vi.stubGlobal('fetch', mockFetch);
    await syncLineMessages(storeConfig, charId);
    await syncLineMessages(storeConfig, charId, 0);
    const raw = await DB.getMessagesByCharId(charId, true);
    expect(raw).toHaveLength(2);
    const originalId = raw.find(m=>m.role==='user')!.id;
    expect(raw.find(m=>m.id===originalId)?.metadata?.source).toBe('line');
    expect(await MemoryNodeDB.getByCharId(charId)).toHaveLength(0);
    expect(await getReliableMemoryPalaceHighWaterMark(charId)).toBe(0);
    expect(extractionCalls).toBe(0);
    expect(embeddingCalls).toBe(0);
    const snapshot = await buildLineSnapshot(char, { name: '測試使用者' } as never, llm as never);
    expect(snapshot.recentMessages).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toContain(marker);
    expect((await DB.getRecentMessagesWithCount(charId, 30, isVisibleChatMessage)).messages).toEqual([]);
    for (let i = 0; i < 28; i++) {
        await DB.saveMessage({charId, role:'user', type:'text', content:'純測試熱區填充 '+i, timestamp:Date.now()+i});
    }
    localStorage.setItem('os_memory_palace_config', JSON.stringify({embedding: emb, lightLLM: llm}));
    // No explicit memory wrapper call: successful delta (even empty) checks previously
    // imported native records under normal hot-zone/buffer rules.
    expect(await syncLineMessages(storeConfig, charId)).toEqual({ pulled: 0, saved: 0 });
    await vi.waitFor(async () => {
        const live = await DB.getCharacter(charId);
        expect(live?.memories.some(fragment => fragment.palaceMemoryId)).toBe(true);
    });
    expect(inputHasMarker[0]).toBe(true);
    expect(extractionCalls).toBeGreaterThanOrEqual(1);
    const nodes = await MemoryNodeDB.getByCharId(charId);
    const found = nodes.find(node=>node.content.includes(marker))!;
    expect(found.embedded).toBe(true);
    expect((await MemoryVectorDB.getAllByCharId(charId)).some(v=>v.memoryId===found.id)).toBe(true);
    expect(embeddingCalls).toBeGreaterThan(0);
    const live = (await DB.getAllCharacters()).find(c=>c.id===charId)!;
    expect(live.memories.some(fragment=>fragment.palaceMemoryId===found.id)).toBe(true);
    const watermark = await getReliableMemoryPalaceHighWaterMark(charId);
    expect(watermark).toBeGreaterThanOrEqual(originalId);
    const question = {charId, role:'user', type:'text', content:'樣本鑰匙的測試收納處是哪裡？', timestamp:Date.now()+100} as const;
    const questionId = await DB.saveMessage(question);
    const receipt = vi.fn();
    // The only history input is a fresh question. No old transcript, summary fallback, pinned
    // entries, mounted worldbooks, remote store or already-computed injection is provided.
    const input = {
        char: {...live, memories: [], refinedMemories: [], activeMemoryMonths: [], mountedWorldbooks: [], memoryPalaceInjection:''},
        scene: 'chat.private' as const, recallEntryPoint:'chat_app' as const,
        userProfile:{name:'測試使用者'} as never, groups:[], emojis:[], categories:[],
        contextLimit:20, historyMsgs:[{...question, id:questionId}],
        realtimeConfig:{weatherEnabled:false, newsEnabled:false} as never,
        contextHighWaterMark:watermark, onRecallReceipt:receipt,
    };
    const payload = await buildChatRequestPayload(input);
    expect(JSON.stringify(payload.cleanedApiMessages)).not.toContain(marker);
    expect(receipt.mock.calls.flatMap(([ids])=>ids)).toContain(found.id);
    expect(payload.palaceRecall?.memoryPalaceInjection).toContain(marker);
    expect(JSON.stringify(payload.fullMessages)).toContain(marker);
    const disabled = await buildChatRequestPayload({...input, char:{...input.char, memoryPalaceEnabled:false}});
    expect(JSON.stringify(disabled.fullMessages)).not.toContain(marker);
});
