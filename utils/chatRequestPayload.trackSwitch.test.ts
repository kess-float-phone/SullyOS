import { describe, it, expect } from 'vitest';
import { deriveJustInvitedToListen, deriveRecentTrackSwitchForChar } from './chatRequestPayload';
import type { RecentTrackChange, RecentUserInvite } from '../context/MusicContext';

const record = (overrides: Partial<RecentTrackChange> = {}): RecentTrackChange => ({
    previousSong: { id: 1, name: '起风了', artists: '买辣椒也用券' },
    charIds: ['char-1'],
    at: Date.now(),
    ...overrides,
});

describe('deriveRecentTrackSwitchForChar 换歌察觉判定', () => {
    it('换歌那刻在一起听名单里、未重新加入、刚发生 → 命中，返回上一首信息', () => {
        expect(deriveRecentTrackSwitchForChar(record(), 'char-1', false)).toEqual({
            songName: '起风了',
            artists: '买辣椒也用券',
        });
    });

    it('没有换歌记录 → null', () => {
        expect(deriveRecentTrackSwitchForChar(null, 'char-1', false)).toBeNull();
        expect(deriveRecentTrackSwitchForChar(undefined, 'char-1', false)).toBeNull();
    });

    it('char 已重新加入一起听 → 不再提示', () => {
        expect(deriveRecentTrackSwitchForChar(record(), 'char-1', true)).toBeNull();
    });

    it('换歌那刻 char 不在一起听名单里 → 与它无关，不提示', () => {
        expect(deriveRecentTrackSwitchForChar(record(), 'char-2', false)).toBeNull();
    });

    it('换歌已过去太久（超过新鲜窗口）→ 不再提示', () => {
        const stale = record({ at: Date.now() - 11 * 60 * 1000 });
        expect(deriveRecentTrackSwitchForChar(stale, 'char-1', false)).toBeNull();
    });
});

describe('deriveJustInvitedToListen 刚被邀请判定', () => {
    const invite = (overrides: Partial<RecentUserInvite> = {}): RecentUserInvite => ({
        charId: 'char-1',
        at: Date.now(),
        ...overrides,
    });

    it('user 刚邀请本 char、正在一起听 → 命中', () => {
        expect(deriveJustInvitedToListen(invite(), 'char-1', true)).toBe(true);
    });

    it('没有邀请记录 → 不提示', () => {
        expect(deriveJustInvitedToListen(null, 'char-1', true)).toBe(false);
        expect(deriveJustInvitedToListen(undefined, 'char-1', true)).toBe(false);
    });

    it('邀请的是别的 char → 与它无关，不提示', () => {
        expect(deriveJustInvitedToListen(invite(), 'char-2', true)).toBe(false);
    });

    it('char 没在和 user 一起听（被踢出 / 切歌）→ 不提示', () => {
        expect(deriveJustInvitedToListen(invite(), 'char-1', false)).toBe(false);
    });

    it('邀请已过去太久（超过新鲜窗口）→ 不再提示', () => {
        const stale = invite({ at: Date.now() - 11 * 60 * 1000 });
        expect(deriveJustInvitedToListen(stale, 'char-1', true)).toBe(false);
    });
});
