// T-34：邀請後只自動觸發一次生成；節流放在本機記憶體提示詞層。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    LISTEN_INVITE_WINDOW_MS, __resetListenInviteReplies, noteListenInviteReply, shouldAutoReplyToListenInvite,
} from './listenInviteReply';
import { buildChatRequestPayload, deriveJustInvitedToListen } from './chatRequestPayload';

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
});
