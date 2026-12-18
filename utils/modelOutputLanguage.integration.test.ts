// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Character from '../apps/Character';
import { useChatAI } from '../hooks/useChatAI';
import type { APIConfig, CharacterProfile } from '../types';
import { testCompanionImage } from './companion/apiTests';
import { DB } from './db';
import { FAKE_LLM_API_KEY } from './fakeLlmSwitch';
import { MemoryNodeDB } from './memoryPalace/db';
import { detectPersonalityStyle } from './memoryPalace/digestion';
import { importExternalMemoryText, processMessageRange } from './memoryPalace/pipeline';

const state = vi.hoisted(() => ({
    current: {} as Record<string, unknown>,
    toast: vi.fn(),
}));

vi.mock('../context/OSContext', () => ({ useOS: () => state.current }));
vi.mock('../context/MusicContext', () => ({ loadMusicPlaybackSnapshot: () => null, loadMusicHooks: () => null }));
vi.mock('./keepAlive', () => ({ KeepAlive: { start: vi.fn(), stop: vi.fn() } }));
vi.mock('./companion/testMedia', async importOriginal => ({
    ...await importOriginal<typeof import('./companion/testMedia')>(),
    companionTestImage: () => 'data:image/png;base64,AA==',
}));

const baseUrl = 'http://127.0.0.1:8791/v1';
const api = { baseUrl, apiKey: FAKE_LLM_API_KEY, model: 'fake/basic', stream: false } as APIConfig;
const user = { name: '雾岚' } as Parameters<typeof useChatAI>[0]['userProfile'];
const locale = /[臺台]灣[^\n]*繁體中文/;
const date = '2026-07-16';
const timestamp = new Date(2026, 6, 16, 12).getTime();
const original = '我把软件打开了，请保留“软件”这段原话。';
const traditional = '我和雾岚搭捷運，回家後用軟體備份檔案。';
const simplified = '我和雾岚坐地铁，回家后用软件备份文件。';

type Outgoing = {
    model: string;
    stream?: boolean;
    messages?: { role: string; content: string | { type: string; text?: string; image_url?: { url: string } }[] }[];
    input?: string[];
};

const mounted: { host: HTMLDivElement; root: Root }[] = [];
let fetched: { url: string; body: Outgoing }[];
let replies: string[];
let unexpected: string[];
let char: CharacterProfile;
let chat: ReturnType<typeof useChatAI>;
let streamChat: boolean;

function completion(text: string) {
    return Response.json({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] });
}

beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    state.toast.mockClear();
    fetched = [];
    replies = [];
    unexpected = [];
    streamChat = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init: RequestInit) => {
        const address = String(url);
        const isModel = address === baseUrl + '/chat/completions';
        const isEmbedding = address === baseUrl + '/embeddings';
        if ((!isModel && !isEmbedding) || init?.method !== 'POST'
            || new Headers(init?.headers).get('authorization') !== 'Bearer ' + FAKE_LLM_API_KEY) {
            unexpected.push(address);
            throw new Error('Blocked an unexpected request in the offline model test');
        }
        const body: Outgoing = JSON.parse(String(init.body));
        fetched.push({ url: address, body });
        if (isEmbedding) {
            return Response.json({ data: (body.input || ['']).map((_, index) => ({ index, embedding: [1, 0, 0] })) });
        }
        const next = replies.shift();
        if (next === undefined) {
            unexpected.push(address);
            throw new Error('The fake model has no queued response');
        }
        if (!body.stream) return completion(next);
        const chunks = [
            { delta: { role: 'assistant', content: next.slice(0, 8) } },
            { delta: { content: next.slice(8) } },
            { delta: {}, finish_reason: 'stop' },
        ];
        const events = chunks.map(choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n');
        return new Response(events.join('') + 'data: [DONE]\n\n', {
            headers: { 'content-type': 'text/event-stream' },
        });
    }));
});

afterEach(async () => {
    try {
        await act(async () => {
            for (const { root, host } of mounted.splice(0)) {
                root.unmount();
                host.remove();
            }
        });
        expect(unexpected).toEqual([]);
        expect(replies).toEqual([]);
    } finally {
        vi.unstubAllGlobals();
        localStorage.clear();
    }
});

function modelMessages() {
    const calls = fetched.filter(call => call.url.endsWith('/chat/completions'));
    expect(calls).toHaveLength(1);
    expect(calls[0].body.model).toBe(api.model);
    const messages = calls[0].body.messages;
    if (!messages) throw new Error('The actual request has no messages');
    return messages;
}

function expectLanguageSystem() {
    const messages = modelMessages();
    expect(messages.filter(message => message.role === 'system').map(message => message.content).join('\n')).toMatch(locale);
    expect(messages.map(message => message.content).join('\n')).toContain(original);
    return messages;
}

function makeCharacter(id: string): CharacterProfile {
    return { id, name: '晓晓', avatar: '', memories: [], timeAwarenessEnabled: false } as CharacterProfile;
}

async function seedMessage(charId: string) {
    return DB.saveMessage({ charId, role: 'user', type: 'text', content: original, timestamp });
}

async function mount(component: () => ReturnType<typeof createElement> | null) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    mounted.push({ host, root });
    await act(async () => { root.render(createElement(component)); });
    return host;
}

async function click(host: ParentNode, selector: string, label: string | RegExp, waitForSave = false) {
    const controls = Array.from(host.querySelectorAll<HTMLElement>(selector));
    const target = controls.find(node => {
        const text = node.textContent?.trim() || '';
        return typeof label === 'string' ? text === label : label.test(text);
    });
    if (!target) throw new Error('Control missing: ' + label);
    await act(async () => {
        target.click();
        if (waitForSave) await vi.waitFor(() => expect(state.toast).toHaveBeenCalledWith(expect.any(String), 'success'));
    });
}

function CharacterApp() {
    const [characters, setCharacters] = useState([char]);
    state.current = {
        characters, activeCharacterId: char.id, worldbooks: [], characterGroups: [], apiPresets: [],
        apiConfig: api, userProfile: user, registerBackHandler: () => () => {}, addToast: state.toast,
        updateCharacter: (id: string, patch: Partial<CharacterProfile>) => {
            setCharacters(previous => previous.map(entry => entry.id === id ? { ...entry, ...patch } : entry));
        },
    };
    return createElement(Character);
}

function ChatEntry() {
    chat = useChatAI({
        worldbookScene: 'chat.private', char, userProfile: user, apiConfig: { ...api, stream: streamChat },
        groups: [], emojis: [], categories: [], realtimeConfig: { weatherEnabled: false, newsEnabled: false } as Parameters<typeof useChatAI>[0]['realtimeConfig'],
        addToast: state.toast, setMessages: vi.fn(), updateCharacter: vi.fn(), updateUserProfile: vi.fn(),
    });
    return null;
}

describe('Taiwan Traditional Chinese model requests', () => {
    it.each([traditional, simplified])('keeps the legacy extraction schema and stores the model text verbatim (%s)', async text => {
        const id = 'zh-tw-extraction-' + text;
        const messageId = await seedMessage(id);
        replies.push(JSON.stringify([
            { content: text, room: 'study', tags: ['軟體備份'], importance: 7, mood: 'neutral', date },
        ]));
        const result = await processMessageRange(id, '晓晓', api, api, messageId, messageId, user.name);
        const messages = expectLanguageSystem();
        expect(messages[0].content).toContain('"room": "living_room"');
        expect(messages[0].content).toContain('嚴格 JSON 陣列');
        expect(result).toMatchObject({ stored: 1, memories: [{ content: text, room: 'study', mood: 'neutral' }] });
        expect(await MemoryNodeDB.getByCharId(id)).toEqual([
            expect.objectContaining({ content: text, room: 'study', mood: 'neutral', embedded: true }),
        ]);
        expect(localStorage.getItem('mp_lastMsgId_' + id)).toBeNull();
    });

    it.each([traditional, simplified])('renders the daily summary in the real character archive (%s)', async text => {
        char = { ...makeCharacter('zh-tw-summary-' + text), memories: [{ id: 'old-daily', date, summary: '之前的記錄', mood: 'archive' }] };
        await seedMessage(char.id);
        replies.push('- ' + text);
        const host = await mount(CharacterApp);
        await click(host, 'h3', char.name);
        await click(host, 'button', /^(?:記憶|记忆) \(1\)$/);
        await click(host, 'h3', '2026');
        await click(host, 'span', '7月');
        await click(host, 'button', /^(?:重新總結|重新总结)$/);
        await click(document, 'button', /^(?:開始總結|开始总结)$/, true);
        expect(host.textContent).toContain(text);
        const messages = expectLanguageSystem();
        expect(messages.map(message => message.content).join('\n')).toContain('Markdown 無序列表');
        expect(host.textContent).not.toContain('之前的記錄');
    });

    it.each([traditional, simplified])('renders personality analysis with the legacy JSON fields and MBTI enum (%s)', async text => {
        char = makeCharacter('zh-tw-impression-' + text);
        await seedMessage(char.id);
        replies.push(JSON.stringify({
            version: 3.0, lastUpdated: timestamp,
            value_map: { likes: [], dislikes: [], core_values: text },
            behavior_profile: { tone_style: '沉穩', emotion_summary: '', response_patterns: '' },
            emotion_schema: { triggers: { positive: [], negative: [] }, comfort_zone: '', stress_signals: [] },
            personality_core: { observed_traits: [], interaction_style: '有耐心', summary: text },
            mbti_analysis: { type: 'INTJ', reasoning: '', dimensions: { e_i: 50, s_n: 50, t_f: 50, j_p: 50 } },
            observed_changes: [],
        }));
        const host = await mount(CharacterApp);
        await click(host, 'h3', char.name);
        await click(host, 'button', '印象');
        await click(host, 'button', /^(?:開始|开始)深度分析$/, true);
        expect(host.textContent).toContain(text);
        const messages = expectLanguageSystem();
        expect(messages.map(message => message.content).join('\n')).toContain('"mbti_analysis"');
        expect(host.textContent).toContain('INTJ');
        expect(host.textContent).toContain('核心印象');
    });

    it.each([traditional, simplified])('stores the Palace personality reasoning with its existing self-room identifiers (%s)', async text => {
        const id = 'zh-tw-palace-personality-' + text;
        const expected = { style: 'narrative', ruminationTendency: 0.6, reasoning: text };
        replies.push(JSON.stringify({ ...expected, ruminationTendency: '0.60' }));
        expect(await detectPersonalityStyle(id, '晓晓', original, api)).toEqual(expected);
        const [system] = expectLanguageSystem();
        expect(system.content).toContain('"ruminationTendency": 0.3');
        expect(await MemoryNodeDB.getByCharId(id)).toEqual([expect.objectContaining({
            room: 'self_room', boxId: 'system_personality_detect', boxTopic: '人格风格自我认知',
            content: expect.stringContaining(text),
        })]);
    });

    it('writes the native external import with verbatim source and separately generated tags', async () => {
        const id = 'zh-tw-external-import';
        const row = { date: '2026年7月16日', content: original, room: 'study', importance: 7,
            mood: 'neutral', valence: 0, arousal: 0, tags: ['軟體備份'] };
        replies.push(JSON.stringify([row]));
        const result = await importExternalMemoryText(original, id, '晓晓', api, api, user.name);
        const [system] = expectLanguageSystem();
        expect(system.content).toContain('只適用於新撰寫的 tags');
        expect(result).toMatchObject({ stored: 1, archiveFragments: [{ summary: '- ' + original }] });
        expect(await MemoryNodeDB.getByCharId(id)).toEqual([expect.objectContaining({
            content: original, tags: ['軟體備份'], room: 'study', embedded: true,
        })]);
        expect(localStorage.getItem('mp_lastMsgId_' + id)).toBeNull();
    });

    it.each([false, true])('sends the normal chat request and persists the reply (stream=%s)', async stream => {
        streamChat = stream;
        char = { ...makeCharacter('zh-tw-chat-' + stream), memoryPalaceEnabled: false, autoArchiveEnabled: false };
        await DB.saveCharacter(char);
        await seedMessage(char.id);
        replies.push(traditional);
        await mount(ChatEntry);
        const history = await DB.getMessagesByCharId(char.id, true);
        await act(async () => { await chat.triggerAI(history); });
        expectLanguageSystem();
        const call = fetched.find(request => request.url.endsWith('/chat/completions'));
        expect(Boolean(call?.body.stream)).toBe(stream);
        expect(await DB.getMessagesByCharId(char.id, true)).toEqual(
            expect.arrayContaining([expect.objectContaining({ role: 'assistant', content: traditional })]),
        );
    });

    it('keeps the diagnostic image request and its literal protocol independent of the writing rule', async () => {
        replies.push('白底，中央有一个红色圆形。');
        await expect(testCompanionImage(api, new AbortController().signal)).resolves.toMatchObject({
            detail: '白底，中央有一个红色圆形。',
        });
        const messages = modelMessages();
        expect(messages).toEqual([{ role: 'user', content: [
            { type: 'text', text: '請簡短描述圖片中的形狀和顏色。' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
        ] }]);
        expect(JSON.stringify(messages)).not.toMatch(locale);
    });
});
