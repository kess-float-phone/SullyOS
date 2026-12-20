import { afterEach, describe, expect, it, vi } from 'vitest';
import type { APIConfig, CharacterProfile, Message, UserProfile } from '../../types';
import { DB } from '../db';
import { TAIWAN_CHAT_REPLY_RULE, TAIWAN_TRADITIONAL_CHINESE_OUTPUT } from '../modelOutputLanguage';
import { dispatchMemberActions } from './dispatch';
import { completeGroupChatWithMcp } from './mcp';
import { parseDirectorActions, stripSkipMarker, type DirectorAction } from './parse';
import { buildGroupHistoryBlock } from './prompts';
import { buildMemberTimeline } from './timeline';
import {
    buildDirectorRequest,
    buildGroupTurnContext,
    buildRoundRobinRequest,
    resolveGroupMemberApi,
    runGroupMemberTurns,
    selectGroupMembers,
    selectGroupTurnHistory,
} from './turn';

const groupId = 'test-only-group';
const user: UserProfile = { name: '測試者', avatar: '', bio: '' };
const globalApi: APIConfig = {
    baseUrl: 'https://global.invalid/v1//', apiKey: 'synthetic-global', model: 'global-model', temperature: 0.31, stream: false,
};

const character = (id: string, name: string): CharacterProfile => ({
    id, name, avatar: '', description: '', systemPrompt: '', memories: [],
    mountedWorldbooks: [{ id: `book-${id}`, title: `book-${id}`, content: `WORLD_${id}`, constant: true, position: 0 }],
});
const characters = [
    { ...character('first', '甲'), dialogueApi: {
        baseUrl: 'https://member.invalid/v1/', apiKey: 'synthetic-first', model: 'member-model', temperature: 0.42, stream: true,
    } },
    character('skip', '乙'), character('outside', '路人'), character('fail', '丙'), character('last', '丁'),
];
const memberIds = ['last', 'fail', 'skip', 'first'];
const historicalMessage = (id: number, content: string): Message => ({
    id, charId: 'user', groupId, role: 'user', type: 'text', content, timestamp: 1_770_000_000_000 + id,
});
const seed = [historicalMessage(1, 'ARCHIVED'), historicalMessage(2, 'LIVE_OLDER'), historicalMessage(3, 'LIVE_LATEST')];
const speakerText = (messages: Message[]) => messages.map(message => [message.charId, message.content]);
const firstBubbles = [['first', '第一句 mixed text'], ['first', '第二句']];

interface CapturedRequest {
    url: string;
    authorization: string | null;
    body: ReturnType<typeof buildDirectorRequest>['body'] & { stream?: boolean };
    visible: ReturnType<typeof speakerText>;
}

async function runFixture(
    mode: 'director' | 'round-robin',
    visibility: 'incremental' | 'staged',
    reply: (index: number, cancel: () => void) => string,
) {
    vi.useFakeTimers();
    vi.setSystemTime(1_770_000_001_000);
    const abort = new AbortController();
    const roster = selectGroupMembers(characters, memberIds);
    const history = [...seed];
    const visible: Message[] = [];
    const staged: Message[] = [];
    const published: ReturnType<typeof speakerText>[] = [];
    const calls: CapturedRequest[] = [];
    const failed: string[] = [];
    const privateReads: string[] = [];
    const unexpectedWrites: unknown[] = [];
    let nextId = seed.length + 1;

    const save = vi.spyOn(DB, 'saveMessage').mockImplementation(async message => {
        if (message.groupId !== groupId || message.type !== 'text' || message.replyTo || message.metadata) {
            unexpectedWrites.push(message);
            throw new Error('Fixture only accepts plain group bubbles');
        }
        const saved = { ...message, id: nextId++, timestamp: Date.now() };
        history.push(saved);
        if (visibility === 'incremental') visible.push(saved);
        else staged.push(saved);
        return saved.id;
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string, request: RequestInit) => {
        calls.push({
            url, authorization: new Headers(request.headers).get('Authorization'),
            body: JSON.parse(String(request.body)), visible: speakerText(visible),
        });
        return new Response(JSON.stringify({
            choices: [{ message: { content: reply(calls.length - 1, () => abort.abort()) } }],
        }));
    }));

    const send = (request: ReturnType<typeof buildDirectorRequest> | ReturnType<typeof buildRoundRobinRequest>) =>
        completeGroupChatWithMcp({ ...request, groupId, userName: user.name, signal: abort.signal });
    const dispatch = (actions: DirectorAction[]) => dispatchMemberActions(actions, {
        groupId, characters, memberIds, emojis: [], categories: [], userName: user.name, signal: abort.signal,
        refresh: async () => {}, addToast: () => {},
    });
    const turnInput = async (speaker?: CharacterProfile) => {
        const snapshot = [...history];
        const context = await buildGroupTurnContext(snapshot, roster, speaker, (_messages, members) => ({
            header: `場景名單 ${members.map(member => member.name).join('、')}\n`, sharedScene: undefined,
        }), async member => {
            privateReads.push(member.id);
            const timeline = buildMemberTimeline({
                cap: 1, groupMsgs: [], resolveSpeaker: () => member.name,
                privateMsgs: [{ ...historicalMessage(1, `PRIVATE_${member.id}`), groupId: undefined }],
            });
            return `角色 ${member.name}\n${timeline}\n`;
        });
        return {
            context, user, emojiContext: '无', htmlPromptExt: '',
            history: buildGroupHistoryBlock(selectGroupTurnHistory(snapshot, 1, 2), characters, [], user.name),
        };
    };

    const run = async () => {
        if (mode === 'director') {
            const data = await send(buildDirectorRequest(globalApi, await turnInput()));
            await dispatch(parseDirectorActions(data.choices[0].message.content, roster));
            return abort.signal.aborted ? 'cancelled' : 'complete';
        }
        return runGroupMemberTurns(roster, abort.signal, async member => {
            const data = await send(buildRoundRobinRequest(resolveGroupMemberApi(globalApi, member), member, await turnInput(member)));
            const { skipped, content } = stripSkipMarker(data.choices[0].message.content, member.name);
            if (!skipped) await dispatch([{ charId: member.id, content }]);
        }, member => failed.push(member.id));
    };
    const round = run();
    // Register the rejection handler before driving timers.
    const settled = expect(round).resolves.toMatch(/^(complete|cancelled)$/);
    await vi.runAllTimersAsync();
    await settled;
    const status = await round;
    expect(unexpectedWrites).toEqual([]);
    if (visibility === 'staged' && status === 'complete' && staged.length) {
        published.push(speakerText(staged));
        visible.push(...staged);
    }
    save.mockRestore();
    return { status, calls, visible: speakerText(visible), staged: speakerText(staged), published, failed, privateReads };
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('native group plain-text turns', () => {
    it('applies the archive cutoff before limiting the retained window', () => {
        expect(selectGroupTurnHistory([seed[1], seed[2], seed[0]], 1, 2)).toEqual(seed.slice(1));
        expect(selectGroupTurnHistory(seed, undefined, 2)).toEqual(seed.slice(1));
    });

    it('uses one global director request in native roster order and drops unknown speakers', async () => {
        const reply = () => JSON.stringify([
            { charId: 'outside', content: 'UNKNOWN' },
            { charId: 'last', content: '  導演安排丁先講\r\n第二行  ' },
            { charId: 'first', content: '甲再講' },
        ]);
        const foreground = await runFixture('director', 'incremental', reply);
        const cloud = await runFixture('director', 'staged', reply);
        const bubbles = [['last', '導演安排丁先講'], ['last', '第二行'], ['first', '甲再講']];
        expect(cloud.calls).toEqual(foreground.calls);
        expect(cloud.published).toEqual([bubbles]);
        expect(foreground.visible).toEqual(bubbles);
        expect(cloud.privateReads).toEqual(['first', 'skip', 'fail', 'last']);
        expect(cloud.calls).toHaveLength(1);
        const [{ url, authorization, body }] = cloud.calls;
        expect({ url, authorization }).toEqual({ url: 'https://global.invalid/v1/chat/completions', authorization: 'Bearer synthetic-global' });
        expect(body).toMatchObject({ model: 'global-model', temperature: 0.9, max_tokens: 8000 });
        expect(body).not.toHaveProperty('stream');
        const system = String(body.messages[0].content);
        expect(system).toContain('場景名單 甲、乙、丙、丁');
        expect(system).toContain('AI 導演任務指示 (Director Mode)');
        expect(system.match(/PRIVATE_\w+/g)).toEqual(['PRIVATE_first', 'PRIVATE_skip', 'PRIVATE_fail', 'PRIVATE_last']);
        expect(system.match(/WORLD_\w+/g)).toEqual(['WORLD_first', 'WORLD_skip', 'WORLD_fail', 'WORLD_last']);
        expect(system.endsWith(TAIWAN_TRADITIONAL_CHINESE_OUTPUT)).toBe(true);
        expect(JSON.stringify(body.messages)).not.toContain(TAIWAN_CHAT_REPLY_RULE);
        expect(body.messages.slice(1).map(message => message.role)).toEqual(['user', 'user', 'user']);
        const requestText = JSON.stringify(body.messages);
        expect(requestText).toContain('LIVE_OLDER');
        expect(requestText).toContain('LIVE_LATEST');
        expect(requestText).not.toMatch(/ARCHIVED|UNKNOWN|PRIVATE_outside|WORLD_outside/);
    });

    it('runs per-member BYOK sequentially and stages SKIP, errors and in-round history correctly', async () => {
        const reply = (index: number) => {
            if (index === 2) throw new Error('synthetic member failure');
            return ['甲：第一句 mixed text\n 第二句', '乙：[[SKIP]]', '', '丁：讀到前兩句'][index];
        };
        const foreground = await runFixture('round-robin', 'incremental', reply);
        const cloud = await runFixture('round-robin', 'staged', reply);
        const bubbles = [...firstBubbles, ['last', '讀到前兩句']];
        expect(cloud.status).toBe('complete');
        expect(cloud.failed).toEqual(['fail']);
        expect(foreground.failed).toEqual(cloud.failed);
        expect(foreground.visible).toEqual(bubbles);
        expect(cloud.published).toEqual([bubbles]);
        expect(cloud.privateReads).toEqual(['first', 'skip', 'fail', 'last']);
        expect(cloud.calls.map(call => call.body)).toEqual(foreground.calls.map(call => call.body));
        expect(cloud.calls.map(call => call.visible)).toEqual([[], [], [], []]);
        expect(foreground.calls.map(call => call.visible)).toEqual([[], firstBubbles, firstBubbles, firstBubbles]);
        const [first, ...otherCalls] = cloud.calls;
        expect(first).toMatchObject({ url: 'https://member.invalid/v1/chat/completions', authorization: 'Bearer synthetic-first',
            body: { model: 'member-model', temperature: 0.42, stream: true, max_tokens: 2000 } });
        for (const call of otherCalls) {
            expect(call).toMatchObject({ url: 'https://global.invalid/v1/chat/completions', authorization: 'Bearer synthetic-global',
                body: { model: 'global-model', temperature: 0.31, stream: false, max_tokens: 2000 } });
            const input = JSON.stringify(call.body.messages.slice(1));
            expect(input).toContain('第一句 mixed text');
            expect(input).toContain('第二句');
            expect(input).not.toMatch(/LIVE_|ARCHIVED|SKIP/);
        }
        cloud.calls.forEach(({ body }, index) => {
            const system = String(body.messages[0].content);
            expect(system).toContain('場景名單 甲、乙、丙、丁');
            expect(system.endsWith(`${TAIWAN_TRADITIONAL_CHINESE_OUTPUT}\n\n${TAIWAN_CHAT_REPLY_RULE}`)).toBe(true);
            expect(system).toContain(`本輪任務：以「${['甲', '乙', '丙', '丁'][index]}」的身分在群組發言`);
            expect(system.match(/PRIVATE_\w+/g)).toEqual([`PRIVATE_${cloud.privateReads[index]}`]);
            expect(system.match(/WORLD_\w+/g)).toEqual([`WORLD_${cloud.privateReads[index]}`]);
        });
    });

    it.each(['AbortError', 'late model reply'] as const)('stops on %s without publishing earlier staged bubbles', async how => {
        const reply = (index: number, cancel: () => void) => {
            if (index === 0) return '甲：第一句 mixed text\n 第二句';
            if (how === 'AbortError') throw new DOMException('synthetic abort', 'AbortError');
            cancel();
            return '乙：已取消後才回來';
        };
        const foreground = await runFixture('round-robin', 'incremental', reply);
        const cloud = await runFixture('round-robin', 'staged', reply);
        expect(cloud.status).toBe('cancelled');
        expect(cloud.calls).toHaveLength(2);
        expect(cloud.failed).toEqual([]);
        expect(cloud.staged).toEqual(firstBubbles);
        expect(cloud.visible).toEqual([]);
        expect(cloud.published).toEqual([]);
        expect(foreground.visible).toEqual(firstBubbles);
    });
});
