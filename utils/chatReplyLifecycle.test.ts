// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useChatAI } from '../hooks/useChatAI';
import { KeepAlive } from './keepAlive';
import { getChatSendProgress } from './chatSendProgress';

vi.mock('../context/MusicContext', () => ({ loadMusicPlaybackSnapshot: () => null, loadMusicHooks: () => null }));
vi.mock('./keepAlive', () => ({ KeepAlive: { start: vi.fn(), stop: vi.fn() } }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let current: ReturnType<typeof useChatAI>;
const container = document.createElement('div');
let root = createRoot(container);
function Probe({ charId = 'reply-test' }: { charId?: string }) {
    current = useChatAI({
        worldbookScene: 'chat.private',
        char: { id: charId, name: '甲' } as any, userProfile: { name: '用户' } as any,
        apiConfig: { baseUrl: 'https://example.test/v1' }, groups: [], emojis: [], categories: [],
        realtimeConfig: {} as any, addToast: vi.fn(), setMessages: vi.fn(), updateCharacter: vi.fn(), updateUserProfile: vi.fn(),
    });
    return null;
}
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks(); });

describe('useChatAI 请求生命周期', () => {
    it('连点/卸载再进入只保留一轮，初始化失败后释放占位可重试', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        let rejectStart!: (error: Error) => void;
        vi.mocked(KeepAlive.start).mockImplementation(() => new Promise((_, reject) => { rejectStart = reject; }));
        await act(async () => { root.render(createElement(Probe)); });
        const sameRenderTrigger = current!.triggerAI;
        let first!: Promise<void>;
        await act(async () => {
            first = sameRenderTrigger([]);
            await sameRenderTrigger([]);
        });
        expect(KeepAlive.start).toHaveBeenCalledTimes(1);
        expect(current!.isTyping).toBe(true);
        expect(getChatSendProgress('reply-test')?.phase).toBe('preparing');
        await act(async () => { root.render(createElement(Probe, { charId: 'other' })); });
        expect(current!.isTyping).toBe(true); // 同一实例的流式状态不能同时被两个角色写
        await act(async () => { await current!.triggerAI([]); });
        expect(KeepAlive.start).toHaveBeenCalledTimes(1);
        act(() => root.unmount());
        root = createRoot(container);
        await act(async () => { root.render(createElement(Probe)); });
        expect(current!.isTyping).toBe(true);
        expect(getChatSendProgress('reply-test')?.phase).toBe('preparing');
        await act(async () => { await current!.triggerAI([]); });
        expect(KeepAlive.start).toHaveBeenCalledTimes(1);
        await act(async () => { rejectStart(new Error('初始化失败')); await first; });
        expect(current!.isTyping).toBe(false);
        expect(getChatSendProgress('reply-test')?.phase).toBe('failed');
        vi.mocked(KeepAlive.start).mockRejectedValue(new Error('再次失败'));
        await act(async () => { await current!.triggerAI([]); });
        expect(KeepAlive.start).toHaveBeenCalledTimes(2);
        expect(current!.isTyping).toBe(false);
    });
});

it('停止正在等待的初始化会立即解除占位，不留下错误消息', async () => {
    const { stopReplyRuns } = await import('./chatReplyCancellation');
    const { DB } = await import('./db');
    root = createRoot(container);
    vi.mocked(KeepAlive.start).mockImplementation(() => new Promise(() => {}));
    await act(async () => { root.render(createElement(Probe, { charId: 'stop-lifecycle' })); });
    let pending!: Promise<void>;
    await act(async () => { pending = current.triggerAI([]); });
    expect(current.isTyping).toBe(true);
    await act(async () => { stopReplyRuns('stop-lifecycle'); await pending; });
    expect(current.isTyping).toBe(false);
    expect(getChatSendProgress('stop-lifecycle')?.phase).toBe('cancelled');
    expect(await DB.getRecentMessagesByCharId('stop-lifecycle', 20)).toEqual([]);
});

it.each(['accepted', 'failed', 'unknown'] as const)('上下文组装完成不等于云端接收（回执：%s）', async outcome => {
    const { DB } = await import('./db');
    const instant = await import('./amsgInstantChat');
    const runtime = await import('./activeMsgRuntime');
    const payload = await import('./chatRequestPayload');
    const local = vi.spyOn(await import('./safeApi'), 'safeFetchJson');
    const charId = `handoff-${outcome}`;
    const userMessage = { charId, role: 'user' as const, type: 'text' as const, content: '等会儿见。', timestamp: Date.now() };
    const id = await DB.saveMessage(userMessage);
    const messages = [{ ...userMessage, id }];
    vi.mocked(KeepAlive.start).mockResolvedValue(undefined);
    vi.spyOn(runtime, 'prepareInboxBeforeChat').mockResolvedValue('ready' as any);
    vi.spyOn(instant, 'resolveInstantChatReadiness').mockResolvedValue({ ready: true });
    let finishPreparation!: (value: any) => void;
    const build = vi.spyOn(payload, 'buildChatRequestPayload').mockImplementation(() => new Promise(resolve => { finishPreparation = resolve; }));
    let acknowledge!: (value: any) => void;
    const send = vi.spyOn(instant, 'sendInstantChatTurn').mockImplementation(() => new Promise(resolve => { acknowledge = resolve; }));
    root = createRoot(container);
    await act(async () => { root.render(createElement(Probe, { charId })); });
    let request!: Promise<void>;
    await act(async () => { request = current.triggerAI(messages); });
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    expect(getChatSendProgress(charId)).toMatchObject({ messageId: id, phase: 'preparing' });
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
        finishPreparation({ systemPrompt: '', cleanedApiMessages: [], fullMessages: [{ role: 'user', content: userMessage.content }], flags: { promptBuildSkipped: true }, volatileTailIndex: 0 });
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(getChatSendProgress(charId)?.phase).toBe('sending');
    await act(async () => {
        acknowledge(outcome === 'accepted' ? { ok: true, uuid: 'confirmed-task' }
            : outcome === 'unknown' ? { ok: false, uuid: 'known-round', acceptanceUnknown: true, error: '等待對帳' }
            : { ok: false, error: '模拟上传失败' });
        await request;
    });
    if (outcome === 'unknown') {
        expect(getChatSendProgress(charId)).toBeNull();
        expect((await DB.getRecentMessagesByCharId(charId, 20)).map(message => message.role)).toEqual(['user']);
    } else {
        expect(getChatSendProgress(charId)?.phase).toBe(outcome);
    }
    expect(local).not.toHaveBeenCalled();
    expect(current.isTyping).toBe(false);
});

it.each(['ready', 'unavailable', 'timeout'])('keeps actual Instant Chat handoff when the LINE activity read is %s', async availability => {
    const { DB } = await import('./db');
    const instant = await import('./amsgInstantChat');
    const runtime = await import('./activeMsgRuntime');
    const payload = await import('./chatRequestPayload');
    const activity = await import('./lineActivityBridge');
    const { loadLineChannel, saveLineChannel } = await import('./lineChannel');
    const original = loadLineChannel();
    const charId = `handoff-activity-${availability}`;
    let timedOut = false;
    const now = Date.now();
    const userMessage = { charId, role: 'user' as const, type: 'text' as const, content: '測試一句。', timestamp: now };
    const id = await DB.saveMessage(userMessage);
    saveLineChannel({ enabled: true, characterId: charId, workerUrl: 'https://activity.example', token: 'synthetic-fixture-token' });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        if (!String(url).startsWith('https://activity.example/line-activity?')) throw new Error('unexpected local generation/network');
        if (availability === 'timeout') {
            return new Promise<Response>((_, reject) => {
                if (!init?.signal) return reject(new Error('missing timeout signal'));
                init.signal.addEventListener('abort', () => {
                    timedOut = true;
                    reject(new DOMException('Timed out', 'AbortError'));
                }, { once: true });
            });
        }
        return availability === 'ready'
            ? Response.json({ ok: true, facts: [{ kind: 'shower', origin: 'line_dm', at: now - 1_234 }] })
            : new Response('', { status: 503 });
    });
    vi.mocked(KeepAlive.start).mockResolvedValue(undefined);
    vi.spyOn(runtime, 'prepareInboxBeforeChat').mockResolvedValue('ready' as any);
    vi.spyOn(instant, 'resolveInstantChatReadiness').mockResolvedValue({ ready: true });
    vi.spyOn(payload, 'buildChatRequestPayload').mockResolvedValue({
        systemPrompt: '', cleanedApiMessages: [], fullMessages: [{ role: 'user', content: userMessage.content }],
        flags: { promptBuildSkipped: true }, volatileTailIndex: 0,
    } as any);
    const localGuard = vi.spyOn(activity, 'installLocalActivityGuard');
    const send = vi.spyOn(instant, 'sendInstantChatTurn').mockResolvedValue({ ok: true, uuid: 'activity-fixture-task' });
    root = createRoot(container);
    try {
        await act(async () => { root.render(createElement(Probe, { charId })); });
        await act(async () => { await current.triggerAI([{ ...userMessage, id }]); });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(localGuard).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledTimes(1);
        const params = send.mock.calls[0][0];
        const blocks = params.chatMessages.filter(row => row.role === 'system' && String(row.content).includes('【角色活動時間線'));
        const unavailable = params.chatMessages.filter(row => row.role === 'system' && String(row.content).includes('【活動狀態未同步】'));
        if (availability === 'ready') {
            expect(blocks).toHaveLength(1);
            expect(unavailable).toHaveLength(0);
            expect(params.activityFacts).toEqual([{ kind: 'shower', origin: 'line_dm', at: now - 1_234 }]);
        } else {
            expect(blocks).toHaveLength(0);
            expect(unavailable).toHaveLength(1);
            expect(params).not.toHaveProperty('activityFacts');
        }
        expect(timedOut).toBe(availability === 'timeout');
        expect(JSON.stringify(params)).not.toContain('synthetic-fixture-token');
        expect(getChatSendProgress(charId)?.phase).toBe('accepted');
    } finally { saveLineChannel(original); }
});
