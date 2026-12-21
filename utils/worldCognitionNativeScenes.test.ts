import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { CharacterProfile, UserProfile } from '../types';
import { DatePrompts } from './datePrompts';
import { buildWorldCognitionPrompt, normalizeWorldCognition, type WorldCognitionRule } from './worldCognition';

const user = { name: '訪客' } as UserProfile;
const rule = (name: string, channels: WorldCognitionRule['channels']): WorldCognitionRule => ({
    id: name, name, world: 'original', knownFacts: '', understanding: '', channels, shareLimit: 'private', sourceNote: '',
});
const makeChar = (id: string, enabled?: boolean): CharacterProfile => ({
    id, name: `角色-${id}`, avatar: '', description: '', systemPrompt: '角色背景', dateTimeAwarenessEnabled: false,
    worldCognition: {
        version: 1, enabled, relation: id === 'A' ? 'parallel' : 'same',
        positioning: { phone: `PHONE-${id}`, originalWorld: '', realWorld: '', link: '' },
        rules: [
            rule(`GLOBAL-${id}`, []),
            rule('PRIVATE-CHAT-ONLY', ['app-private']),
            rule('GROUP-ONLY', ['app-group']),
            // 模擬外部／手動資料：現版不能把未知限制當成全場景規則。
            rule('UNKNOWN-ONLY', ['app-call' as WorldCognitionRule['channels'][number]]),
            rule('MIXED-SCOPE', ['app-private', 'app-journal' as WorldCognitionRule['channels'][number]]),
        ],
    },
} as CharacterProfile);

function expectWorldPrompt(prompt: string, id: 'A' | 'B') {
    const other = id === 'A' ? 'B' : 'A';
    expect(prompt.match(/【世界認知】/g) ?? []).toHaveLength(1);
    expect(prompt).toContain(id === 'A' ? '世界關係：平行世界' : '世界關係：同一世界');
    expect(prompt).toContain(`PHONE-${id}`);
    expect(prompt).not.toContain(`PHONE-${other}`);
    expect(prompt).not.toMatch(/GLOBAL-|PRIVATE-CHAT-ONLY|GROUP-ONLY|UNKNOWN-ONLY|MIXED-SCOPE/);
}

function normalizedChar(char: CharacterProfile): CharacterProfile {
    return { ...char, worldCognition: normalizeWorldCognition(char.worldCognition) };
}

const dateEntries = [
    { label: '使用者靠近', build: (char: CharacterProfile) => DatePrompts.buildPeekPayload({ char, userProfile: user, allMsgs: [], emojis: [], openingMode: 'approach' }) },
    { label: '角色赴約', build: (char: CharacterProfile) => DatePrompts.buildPeekPayload({ char, userProfile: user, allMsgs: [], emojis: [], openingMode: 'invite' }) },
    ...(['send', 'reroll'] as const).map(variant => ({
        label: variant, build: (char: CharacterProfile) => DatePrompts.buildSessionPayload({ char, userProfile: user, allMsgs: [], emojis: [], userText: '你好', variant }),
    })),
];

describe('見面生成的世界認知', () => {
    it.each(dateEntries)('$label 使用當輪角色的關係與定位，不加入任何進階規則', async ({ build }) => {
        for (const id of ['A', 'B'] as const) {
            const raw = makeChar(id, true);
            for (const char of [raw, normalizedChar(raw)]) {
                const before = structuredClone(char.worldCognition);
                const { messages } = await build(char);
                expectWorldPrompt(messages.map(({ content }) => content).join('\n'), id);
                expectWorldPrompt(messages.filter(({ role }) => role === 'system').map(({ content }) => content).join('\n'), id);
                expect(char.worldCognition).toEqual(before);
            }
        }
    });

    it.each(dateEntries)('$label 在同一世界只帶關係標籤與定位，不覆寫面對面想像場景', async ({ build }) => {
        const { messages } = await build(makeChar('B', true));
        const prompt = messages.map(({ content }) => content).join('\n');
        expectWorldPrompt(prompt, 'B');
        expect(prompt).not.toMatch(/相隔兩地|靠小手機聯繫/);
        expect(prompt).toContain('世界背景');
        expect(prompt).toContain('不覆寫目前的面對面想像場景');
        expect(prompt).toContain('不代表現實中真的跨世界見面');
    });

    it.each(dateEntries)('$label 在開關缺省、關閉、啟用但空白時均不加入片段', async ({ build }) => {
        const empty = { ...makeChar('A', true), worldCognition: { version: 1 as const, enabled: true, rules: [] } };
        for (const char of [makeChar('A'), makeChar('B', false), empty]) {
            const { messages } = await build(char);
            expect(JSON.stringify(messages)).not.toMatch(/【世界認知】|PHONE-|GLOBAL-/);
        }
    });
});

// 不掛載整個 App（音訊／鏡頭／模型供應商），直接執行原始碼裡真正的處理函式。
function loadHandler(file: string, from: string, to: string, name: string, deps: Record<string, unknown>) {
    const source = readFileSync(file, 'utf8');
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + from.length);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const js = ts.transpile(`${source.slice(start, end)}\nreturn ${name};`, { target: ts.ScriptTarget.ES2022 });
    return new Function(...Object.keys(deps), js)(...Object.values(deps));
}

async function runCall(char: CharacterProfile, snapshot = '') {
    const requests: string[] = [];
    const safeFetchJson = vi.fn(async (_url: string, init: { body: string }) => {
        requests.push(JSON.parse(init.body).messages[0].content);
        if (snapshot && requests.length === 1) throw new Error('vision unsupported');
        return { choices: [{ message: { content: '喂' } }] };
    });
    const history = [{ role: 'user', content: '你好' }];
    const requestAssistantReply = loadHandler('apps/CallApp.tsx', '  const requestAssistantReply = async (', '\n  const ', 'requestAssistantReply', {
        buildWorldCognitionPrompt, safeFetchJson, selectedChar: char, userProfile: user, apiConfig: {},
        callTextAbortRef: { current: null }, resolveDialogueApi: () => ({ baseUrl: 'http://mock', model: 'mock' }),
        loadCharacterContextMessages: async () => [], injectMemoryPalace: async () => {},
        buildPendingAvatarTouchContext: () => '', buildHistoryMessages: async () => history,
        buildThinkingChainPrompt: () => '', getThinkingChainSettings: () => ({}), getAllowedModelActions: () => [],
        callMode: snapshot ? 'video' : 'voice', roleCamera: { view: 'chibi' }, userCameraMode: snapshot ? 'snapshot' : 'off',
        captureUserCameraSnapshotContext: () => snapshot, addToast: vi.fn(),
        prepareUserCameraSnapshot: (messages: unknown[]) => ({ messages, restoreTextMessages: (next: unknown[]) => next }),
        ContextBuilder: { buildCharacterContext: async () => ({ coreContext: '通話底稿', history }) },
        buildCallPrompt: () => '', resolveCharTimeZone: () => undefined, voiceLang: '',
        buildAvatarPerformancePrompt: () => '', roleCameraReplyFormat: () => '',
        USER_CAMERA_SNAPSHOT_SYSTEM_NOTE: 'SNAPSHOT-NOTE', TAIWAN_TRADITIONAL_CHINESE_OUTPUT: 'TW',
        activeTtsProvider: 'none', incrementalVoice: false, callPreferences: {}, canSpeakVoice: () => false,
        isVisionInputUnsupportedError: () => true, parseCallAssistantMessage: () => ({ text: '喂' }),
        prepareCallAssistantReply: (reply: unknown) => reply, prefetchCallAudio: () => {},
    });
    await requestAssistantReply('你好', undefined, [], Boolean(snapshot));
    return requests;
}

function journal(char: CharacterProfile, { rewrite = false, entryCharId = char.id } = {}) {
    const requests: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const page = { text: '今天很好', paperStyle: 'grid', stickers: [] };
    const entry = { id: `diary-${entryCharId}`, charId: entryCharId, date: '2026-01-01', userPage: page, ...(rewrite ? { charPage: page } : {}) };
    const state = {
        current: entry as any,
        selectedCharIdRef: { current: char.id as string | undefined },
        currentEntryIdRef: { current: entry.id as string | undefined },
    };
    // 回信寫進日記目前那一份（exchange.commit）；這裡記下寫進去的結果。
    const saved = vi.fn();
    const commit = vi.fn(async (patch: object) => {
        const diary = { ...entry, ...patch, exchangeOperationId: 'op' };
        saved(diary);
        return { diary, edited: false };
    });
    const deps = {
        buildWorldCognitionPrompt, currentEntry: entry, selectedChar: char, userProfile: user,
        selectedCharIdRef: state.selectedCharIdRef, currentEntryIdRef: state.currentEntryIdRef,
        apiConfig: { apiKey: 'mock', baseUrl: 'http://mock', model: 'mock' }, addToast: vi.fn(),
        requestConfirm: vi.fn(async () => true), setIsThinking: vi.fn(), trackEvent: vi.fn(), saveEntry: vi.fn(async () => {}),
        injectMemoryPalace: vi.fn(async () => {}), PAPER_STYLES: [{ id: 'plain' }], DEFAULT_STICKERS: [], customStickers: [],
        loadCharacterContextMessages: vi.fn(async () => []), normalizeMessageContent: () => '',
        ContextBuilder: { buildCharacterRequest: vi.fn(async (_input: unknown, messages: unknown[]) => messages) },
        fetch: vi.fn(async (_url: string, init: { body: string }) => {
            requests.push(JSON.parse(init.body).messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n'));
            await gate;
            return { ok: true };
        }),
        safeResponseJson: async () => ({ choices: [{ message: { content: '{"text":"回信"}' } }] }),
        extractJson: JSON.parse, salvageDiaryText: (text: string) => text,
        syncDiaryCardToChat: vi.fn(async (next: unknown) => next), DB: { saveDiary: vi.fn(async () => {}) },
        setCurrentEntry: vi.fn((next: any) => { state.current = typeof next === 'function' ? next(state.current) : next; }),
        loadDiaries: vi.fn(async () => {}), setActiveTab: vi.fn(),
        beginJournalExchange: vi.fn(async () => ({
            state: 'open', id: 'op', relayInit: {}, markMalformed: vi.fn(), release: vi.fn(), close: vi.fn(),
            latest: vi.fn(async () => entry), commit,
        })),
    };
    const run: () => Promise<void> = loadHandler('apps/JournalApp.tsx', '    const handleExchange = async () => {', '    // 手动归档', 'handleExchange', deps);
    return { deps, state, requests, release, run, saved };
}

// 原始碼裡真正的 loadDiaries，只把資料庫讀取卡住，模擬讀到一半切換畫面。
function delayedDiaryList(selectedCharIdRef: { current: string | undefined }) {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const getDiariesByCharId = vi.fn(async () => { await gate; return []; });
    const setDiaries = vi.fn();
    const loadDiaries = vi.fn(loadHandler('apps/JournalApp.tsx', '    const loadDiaries = async', '    const handleCharSelect', 'loadDiaries', {
        DB: { getDiariesByCharId }, setDiaries, selectedCharIdRef,
    }) as (charId: string, isCurrent?: () => boolean) => Promise<void>);
    return { loadDiaries, getDiariesByCharId, setDiaries, release };
}

describe('交換日記的遲到回信', () => {
    it('同角色切到另一篇後，回信只更新原篇，不切頁籤', async () => {
        const f = journal(makeChar('A', true));
        const pending = f.run();
        await vi.waitFor(() => expect(f.requests).toHaveLength(1));
        const other = { id: 'diary-other', charId: 'A' };
        f.state.current = other;
        f.state.currentEntryIdRef.current = other.id;
        f.release();
        await pending;
        expect(f.saved).toHaveBeenCalledOnce();
        expect(f.saved).toHaveBeenCalledWith(expect.objectContaining({ id: 'diary-A', charId: 'A' }));
        expect(f.deps.syncDiaryCardToChat).toHaveBeenCalledOnce();
        expect(f.state.current).toBe(other);
        expect(f.deps.loadDiaries).toHaveBeenCalledOnce(); // 同角色的列表仍要更新
        expect(f.deps.setActiveTab).not.toHaveBeenCalled();
    });

    it.each([
        { label: '沒有切換', charId: 'A', entryId: 'diary-A', listUpdates: 1, tabUpdates: 1 },
        { label: '切到同角色另一篇', charId: 'A', entryId: 'diary-other', listUpdates: 1, tabUpdates: 0 },
        { label: '切到別的角色', charId: 'B', entryId: 'diary-B', listUpdates: 0, tabUpdates: 0 },
    ])('日記列表讀取途中$label，只更新仍屬於目前畫面的部分', async ({ charId, entryId, listUpdates, tabUpdates }) => {
        const f = journal(makeChar('A', true));
        const list = delayedDiaryList(f.state.selectedCharIdRef);
        f.deps.loadDiaries = list.loadDiaries;
        const run: () => Promise<void> = loadHandler('apps/JournalApp.tsx', '    const handleExchange = async () => {', '    // 手动归档', 'handleExchange', f.deps);
        f.release();
        const pending = run();
        await vi.waitFor(() => expect(list.getDiariesByCharId).toHaveBeenCalledOnce());
        f.state.selectedCharIdRef.current = charId;
        f.state.currentEntryIdRef.current = entryId;
        list.release();
        await pending;
        expect(list.setDiaries).toHaveBeenCalledTimes(listUpdates);
        expect(f.deps.setActiveTab).toHaveBeenCalledTimes(tabUpdates);
    });

    it('送出前的草稿保存途中換角色，不蓋掉目前畫面與列表', async () => {
        const selectedCharIdRef = { current: 'A' as string | undefined };
        const page = { text: '今天很好', paperStyle: 'grid', stickers: [] };
        const entry = { id: 'diary-A', charId: 'A', userPage: page, charPage: page, chatCardMessageId: 1 };
        const list = delayedDiaryList(selectedCharIdRef);
        let current: any = entry;
        const saveEntry: (options: { silent: boolean }) => Promise<void> = loadHandler('apps/JournalApp.tsx', '    const saveEntry = async', '    const handleDeleteDiary', 'saveEntry', {
            currentEntry: entry, selectedChar: makeChar('A'), selectedCharIdRef, addToast: vi.fn(),
            syncDiaryCardToChat: async () => ({ ...entry, chatCardMessageId: 2 }),
            DB: { saveDiary: vi.fn(async () => {}) }, loadDiaries: list.loadDiaries,
            setCurrentEntry: (next: any) => { current = typeof next === 'function' ? next(current) : next; },
        });
        const other = { id: 'diary-B', charId: 'B' };
        const pending = saveEntry({ silent: true });
        // 在任何非同步步驟完成前切走。
        current = other;
        selectedCharIdRef.current = 'B';
        list.release();
        await pending;
        expect(current).toBe(other);
        expect(list.setDiaries).not.toHaveBeenCalled();
    });
});

describe('交換日記的世界認知', () => {
    it.each([false, true])('首次／重寫使用日記角色當輪的設定，不寫回日記（重寫=%s）', async rewrite => {
        for (const id of ['A', 'B'] as const) {
            const char = makeChar(id, true);
            const before = structuredClone(char.worldCognition);
            const f = journal(char, { rewrite });
            f.release();
            await f.run();
            expect(f.requests).toHaveLength(1);
            expectWorldPrompt(f.requests[0], id);
            expect(char.worldCognition).toEqual(before);
            expect(f.saved).toHaveBeenCalledOnce();
            expect(JSON.stringify(f.saved.mock.calls)).not.toMatch(/世界認知|PHONE-/);
        }
    });

    it('切到別的角色後，遲到回信仍存回原日記，但不蓋掉目前畫面', async () => {
        const f = journal(makeChar('A', true));
        const pending = f.run();
        await vi.waitFor(() => expect(f.requests).toHaveLength(1));
        const other = { id: 'diary-B', charId: 'B' };
        f.state.current = other;
        f.state.selectedCharIdRef.current = 'B';
        f.release();
        await pending;
        expect(f.saved).toHaveBeenCalledWith(expect.objectContaining({ id: 'diary-A', charId: 'A' }));
        expect(f.state.current).toBe(other);
        expect(f.deps.loadDiaries).not.toHaveBeenCalled();
        expect(f.deps.setActiveTab).not.toHaveBeenCalled();
    });

    it.each([false, true])('日記角色 ID 不符時立即提示返回，保存／召回／請求／卡片全部不動（重寫=%s）', async rewrite => {
        const f = journal(makeChar('A', true), { rewrite, entryCharId: 'B' });
        f.release();
        await f.run();
        expect(f.requests).toHaveLength(0);
        for (const effect of [
            f.deps.fetch, f.deps.saveEntry, f.deps.injectMemoryPalace, f.deps.loadCharacterContextMessages,
            f.deps.ContextBuilder.buildCharacterRequest, f.deps.syncDiaryCardToChat, f.saved,
            f.deps.requestConfirm, f.deps.setIsThinking, f.deps.trackEvent, f.deps.setCurrentEntry,
            f.deps.loadDiaries, f.deps.setActiveTab,
        ]) expect(effect).not.toHaveBeenCalled();
        expect(f.deps.addToast.mock.calls).toEqual([['這篇日記不屬於目前的角色，請回日記列表重新打開', 'error']]);
    });

    it('開關缺省或關閉時不加入片段', async () => {
        for (const f of [journal(makeChar('A')), journal(makeChar('B', false))]) {
            f.release();
            await f.run();
            expect(f.requests).toHaveLength(1);
            expect(f.requests[0]).not.toMatch(/【世界認知】|PHONE-/);
        }
    });
});

describe('電話主對話的世界認知', () => {
    it.each(['', 'data:image/jpeg;base64,AA'])('一般請求與圖片被拒後的文字降級帶同一片段（快照=%s）', async snapshot => {
        for (const id of ['A', 'B'] as const) {
            const char = makeChar(id, true);
            const before = structuredClone(char.worldCognition);
            const requests = await runCall(char, snapshot);
            expect(requests).toHaveLength(snapshot ? 2 : 1);
            requests.forEach(prompt => expectWorldPrompt(prompt, id));
            expect(char.worldCognition).toEqual(before);
        }
    });

    it('開關缺省或關閉時不加入片段', async () => {
        for (const char of [makeChar('A'), makeChar('B', false)]) {
            expect((await runCall(char)).join()).not.toMatch(/【世界認知】|PHONE-/);
        }
    });
});
