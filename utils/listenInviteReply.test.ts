// T-34：邀請後只自動觸發一次生成；節流放在本機記憶體提示詞層。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    LISTEN_INVITE_WINDOW_MS, __resetListenInviteReplies, noteListenInviteReply, shouldAutoReplyToListenInvite,
} from './listenInviteReply';
import { buildChatRequestPayload, deriveJustInvitedToListen } from './chatRequestPayload';
import { withChatContinuation } from './chatContinuation';

const NOW = 1_800_000_000_000;
const base = (over: Partial<Parameters<typeof shouldAutoReplyToListenInvite>[0]> = {}) => ({
    invite: { charId: 'c1', at: NOW - 1000 }, charId: 'c1',
    listeningTogether: true, foreground: true, typing: false, now: NOW, ...over,
});

beforeEach(() => __resetListenInviteReplies());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('shouldAutoReplyToListenInvite', () => {
    it('fires for a fresh invite in the foreground private chat with that character', () => {
        expect(shouldAutoReplyToListenInvite(base())).toBe(true);
    });

    it('guards: other character, not listening, background, typing, stale invite, no invite', () => {
        expect(shouldAutoReplyToListenInvite(base({ charId: 'c2' }))).toBe(false);
        expect(shouldAutoReplyToListenInvite(base({ listeningTogether: false }))).toBe(false);
        expect(shouldAutoReplyToListenInvite(base({ foreground: false }))).toBe(false);
        expect(shouldAutoReplyToListenInvite(base({ typing: true }))).toBe(false);
        expect(shouldAutoReplyToListenInvite(base({ invite: { charId: 'c1', at: NOW - LISTEN_INVITE_WINDOW_MS - 1 } }))).toBe(false);
        expect(shouldAutoReplyToListenInvite(base({ invite: null }))).toBe(false);
    });

    it('once per invite, and at most once per 10 minutes even after a track change and a new invite', () => {
        noteListenInviteReply('c1', '第一首', NOW);
        expect(shouldAutoReplyToListenInvite(base())).toBe(false);
        const reinvite = { charId: 'c1', at: NOW + 60_000 };
        expect(shouldAutoReplyToListenInvite(base({ invite: reinvite, now: NOW + 61_000 }))).toBe(false);
        const later = { charId: 'c1', at: NOW + LISTEN_INVITE_WINDOW_MS + 1000 };
        expect(shouldAutoReplyToListenInvite(base({ invite: later, now: later.at + 1000 }))).toBe(true);
    });
});

describe('prompt layer', () => {
    it('the hint stops after the turn that carried it; a new invite brings it back', () => {
        vi.useFakeTimers({ now: NOW });
        const invite = { charId: 'c1', at: NOW - 1000 };
        expect(deriveJustInvitedToListen(invite, 'c1', true)).toBe(true);
        noteListenInviteReply('c1', '此刻');
        expect(deriveJustInvitedToListen(invite, 'c1', true)).toBe(false);
        vi.setSystemTime(NOW + 5000);
        expect(deriveJustInvitedToListen({ charId: 'c1', at: NOW + 4000 }, 'c1', true)).toBe(true);
    });

    it('only the real ChatApp request marks the invite as answered', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
        const musicSnapshot: any = {
            current: { id: 1, name: '此刻', artists: '合成歌手', local: true, duration: 200 },
            playing: true, lyric: [], listeningTogetherWith: ['c1'], cfg: {}, progress: 10, duration: 200,
            listeningSession: null, recentUserInvite: { charId: 'c1', at: Date.now() - 1000 },
        };
        const build = (recallEntryPoint?: string) => buildChatRequestPayload({
            scene: 'chat.private', char: { id: 'c1', name: '測試角色' } as never, userProfile: { name: '測試者' } as never,
            groups: [], emojis: [], categories: [], contextLimit: 10, historyMsgs: [], musicSnapshot,
            ...(recallEntryPoint ? { recallEntryPoint } : {}),
        } as never);
        const hint = '剛邀請你一起聽這首歌';
        expect(JSON.stringify((await build()).fullMessages)).toContain(hint);
        expect(JSON.stringify((await build('chat_app')).fullMessages)).toContain(hint);
        expect(JSON.stringify((await build('chat_app')).fullMessages)).not.toContain(hint);
    });

    it('上一句是角色說的：最後一條提示要他回應邀請和這首歌，不是接著講舊話題；下一輪恢復續說', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
        const musicSnapshot: any = {
            current: { id: 1, name: '死磕到底', artists: '張齊山DanieL', local: true, duration: 200 },
            playing: true, lyric: [], listeningTogetherWith: ['c1'], cfg: {}, progress: 10, duration: 200,
            listeningSession: null, recentUserInvite: { charId: 'c1', at: Date.now() - 1000 },
        };
        const last = async () => {
            const payload = await buildChatRequestPayload({
                scene: 'chat.private', char: { id: 'c1', name: '測試角色' } as never, userProfile: { name: '測試者' } as never,
                groups: [], emojis: [], categories: [], contextLimit: 10, musicSnapshot, recallEntryPoint: 'chat_app',
                historyMsgs: [
                    { id: 1, charId: 'c1', role: 'user', type: 'text', content: '我的鑰匙不見了', timestamp: Date.now() - 60_000 },
                    { id: 2, charId: 'c1', role: 'assistant', type: 'text', content: '找找看外套口袋', timestamp: Date.now() - 50_000 },
                ],
            } as never);
            const messages = withChatContinuation(payload.fullMessages, '測試者', { listenInviteSong: payload.listenInviteSong });
            expect(JSON.stringify(payload.fullMessages)).toContain('別像沒有這首歌一樣');
            return messages[messages.length - 1];
        };
        const invited = await last();
        expect(invited.role).toBe('user');
        expect(invited.content).toContain('《死磕到底》');
        expect(invited.content).not.toContain('顺着刚才的话自然继续');
        expect((await last()).content).toContain('顺着刚才的话自然继续');
    });
});
