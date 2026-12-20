import type { APIConfig, CharacterProfile, Message, UserProfile } from '../../types';
import { resolveDialogueApi } from '../characterApi';
import { ContextBuilder } from '../context';
import { TAIWAN_CHAT_REPLY_RULE, TAIWAN_TRADITIONAL_CHINESE_OUTPUT } from '../modelOutputLanguage';
import { buildDirectorInstruction, buildRoundRobinInstruction, type GroupHistoryBlock } from './prompts';

export function selectGroupMembers(characters: CharacterProfile[], memberIds: string[]): CharacterProfile[] {
    return characters.filter(character => memberIds.includes(character.id));
}

export function selectGroupTurnHistory(messages: Message[], archivedThroughMessageId: number | undefined, limit: number): Message[] {
    return messages.filter(message => message.id > (archivedThroughMessageId || 0)).slice(-limit);
}

export async function buildGroupTurnContext<Scene>(
    messages: Message[],
    roster: CharacterProfile[],
    speaker: CharacterProfile | undefined,
    buildHeader: (messages: Message[], members: CharacterProfile[]) => { header: string; sharedScene: Scene },
    buildMemberBlock: (member: CharacterProfile, messages: Message[], scene: Scene) => Promise<string>,
) {
    const { header, sharedScene } = buildHeader(messages, roster);
    const members = speaker ? [speaker] : roster;
    let text = header;
    for (const member of members) text += await buildMemberBlock(member, messages, sharedScene);
    return { text, members };
}

interface GroupTurnInput {
    context: Awaited<ReturnType<typeof buildGroupTurnContext>>;
    user: UserProfile;
    history: GroupHistoryBlock;
    emojiContext: string;
    htmlPromptExt: string;
}

function buildGroupRequestMessages(input: GroupTurnInput, instruction: string, replyRule = '') {
    const { context, user, history, htmlPromptExt } = input;
    const prompt = `${context.text}\n\n${instruction}${htmlPromptExt}\n`;
    const leadIn = '请按以上规则继续本轮群聊。';
    // 附图时才使用结构化 content，以兼容纯文本模型端点。
    const userContent = history.attachedImages.length > 0
        ? [
            { type: 'text', text: leadIn },
            ...history.attachedImages.map(img => ({ type: 'image_url', image_url: { url: img.url } })),
        ]
        : leadIn;
    return ContextBuilder.buildGroupWorldbookRequest<{ role: string; content: string | typeof userContent }>({
        scene: 'group.groupChat',
        members: context.members, user, history: history.messages || [],
        render: (slots, messages) => [
            { role: 'system', content: slots.before + prompt + slots.after + '\n\n' + TAIWAN_TRADITIONAL_CHINESE_OUTPUT + replyRule },
            ...messages,
            { role: 'user', content: userContent },
        ],
    });
}

function completionEndpoint(api: APIConfig, apiKey: string) {
    return {
        url: `${api.baseUrl.replace(/\/+$/, '')}/chat/completions`,
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    };
}

export function buildDirectorRequest(api: APIConfig, input: GroupTurnInput) {
    const instruction = buildDirectorInstruction({ ...input.history, text: '（见下方独立消息历史）' }, input.emojiContext);
    return {
        ...completionEndpoint(api, api.apiKey),
        body: {
            model: api.model,
            messages: buildGroupRequestMessages(input, instruction),
            temperature: 0.9,
            max_tokens: 8000,
        },
    };
}

export function resolveGroupMemberApi(globalApi: APIConfig, member: CharacterProfile): APIConfig {
    const api = resolveDialogueApi(globalApi, member);
    if (!api.baseUrl || !api.model) throw new Error('请配置该角色或设置中的 API');
    return api;
}

export function buildRoundRobinRequest(api: APIConfig, member: CharacterProfile, input: GroupTurnInput) {
    const instruction = buildRoundRobinInstruction(member.name, { ...input.history, text: '（见下方独立消息历史）' }, input.emojiContext);
    // 成員輪流發言是純文字；導演模式回 JSON、HTML 卡片另有語言約定，都不追加。
    const replyRule = input.htmlPromptExt ? '' : `\n\n${TAIWAN_CHAT_REPLY_RULE}`;
    return {
        ...completionEndpoint(api, api.apiKey || 'sk-none'),
        body: {
            model: api.model,
            messages: buildGroupRequestMessages(input, instruction, replyRule),
            temperature: api.temperature ?? 0.9,
            stream: api.stream ?? false,
            max_tokens: 2000,
        },
    };
}

export async function runGroupMemberTurns(
    members: CharacterProfile[],
    signal: AbortSignal,
    runMember: (member: CharacterProfile) => Promise<void>,
    onMemberError: (member: CharacterProfile, error: unknown) => void,
): Promise<'complete' | 'cancelled'> {
    for (const member of members) {
        if (signal.aborted) return 'cancelled';
        try {
            await runMember(member);
        } catch (error) {
            if ((error as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
            onMemberError(member, error);
        }
    }
    return signal.aborted ? 'cancelled' : 'complete';
}
