// @vitest-environment jsdom
/**
 * T-34 擴充（一起聽）：
 * - 沒在放歌／看不到歌名時，前景私聊也告訴角色怎麼一起聽（不會說成已經在放）
 * - 角色這一輪「加入一起聽」沒做成，下一輪提示讓它自己更正（④ 回覆對得上播放狀態）
 * - 已經在一起聽，不再刷第二張「一起聽」卡；用工具加入也留卡
 * - 沒在放歌時按「一起聽」：選好歌才邀請
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    MUSIC_ACTION_MISS_TTL_MS, PENDING_LISTEN_INVITE_TTL_MS,
    __resetMusicActionMisses, buildListenTogetherHint, clearMusicActionMiss,
    asksToListenTogether, instantReplyMusicTurn, listenInviteCardMessage, noteMusicActionMiss, peekMusicActionMiss, pendingListenInviteStep,
} from './listenTogether';
import { listenOfferCardState } from '../components/chat/ListenOfferCard';
import { ChatParser, type MusicTurnContext } from './chatParser';
import { buildChatRequestPayload } from './chatRequestPayload';
import { listenPickCardState } from '../components/chat/ListenPickCard';
import { ContextBuilder } from './context';
import { DB } from './db';
import { normalizeMessageContent } from './messageFormat';

const song = (songId: number, videoId: string) => ({
    songId, name: `歌${songId}`, artists: '歌手', album: '', albumPic: '',
    duration: 200, fee: 0, source: 'youtube' as const, videoId,
});
const tool = (body: object) => ['```music-tool', JSON.stringify(body), '```'].join('\n');
const turn = (currentSong: ReturnType<typeof song> | null): MusicTurnContext => ({ allowSearchPlaylist: true, currentSong });
const cards = async (cid: string) => (await DB.getMessagesByCharId(cid, true)).filter(m => m.type === 'music_card');

beforeEach(() => __resetMusicActionMisses());
afterEach(() => vi.restoreAllMocks());

describe('buildListenTogetherHint', () => {
    it('沒有歌：請她選歌，不說成已經在放', () => {
        const hint = buildListenTogetherHint({ hasTrack: false, visible: false, together: false });
        expect(hint).toContain('現在播放器裡沒有歌');
        expect(hint).toContain('music_search_and_play');
        expect(hint).toContain('music_offer_pick');
        expect(hint).toContain('別說成已經在放');
        expect(hint).not.toContain('MUSIC_ACTION');
    });
    it('沒有歌＋角色有歌單：列出可以直接放的歌（videoId），不是隨機', () => {
        const hint = buildListenTogetherHint({
            hasTrack: false, visible: false, together: false, provider: 'youtube',
            playlists: [{ id: 'p1', title: '下雨天', mood: '安靜', description: '', songs: [
                { source: 'youtube', videoId: 'abcdefghijk', name: '雨聲', artists: '某人' },
                { source: 'youtube', videoId: 'bad', name: '壞資料', artists: 'x' },
            ] } as never],
        });
        expect(hint).toContain('music_play');
        expect(hint).toContain('《下雨天｜安靜');
        expect(hint).toContain('"videoId":"abcdefghijk"');
        expect(hint).not.toContain('壞資料');
    });
    it('沒有歌＋Apple Music：只能請她挑，不教角色放歌', () => {
        const hint = buildListenTogetherHint({ hasTrack: false, visible: false, together: false, provider: 'apple-music' });
        expect(hint).toContain('music_offer_pick');
        expect(hint).toContain('你不能替她放歌');
        expect(hint).not.toContain('music_search_and_play');
    });
    it('有歌但看不到歌名：被邀請時可以 join，接著進度聽', () => {
        const hint = buildListenTogetherHint({ hasTrack: true, visible: false, together: false });
        expect(hint).toContain('[[MUSIC_ACTION:join]]');
        expect(hint).toContain('不會從頭放');
        expect(hint).toContain('別猜歌名');
    });
    it('看得到、或已經一起聽：沒有額外提示（交給既有的音樂引導）', () => {
        expect(buildListenTogetherHint({ hasTrack: true, visible: true, together: false })).toBe('');
        expect(buildListenTogetherHint({ hasTrack: true, visible: true, together: true })).toBe('');
    });
    it('上一輪沒做成：要求更正', () => {
        const hint = buildListenTogetherHint({ hasTrack: true, visible: true, together: true, miss: { action: '加入一起聽', reason: '她換了歌' } });
        expect(hint).toContain('你上一輪想「加入一起聽」，但沒做成：她換了歌');
    });
});

describe('角色挑歌卡與邀請判斷', () => {
    it('只看字面判斷她在邀一起聽', () => {
        for (const t of ['一起聽歌', '陪我听', '要不要一起聽', '想聽歌']) expect(asksToListenTogether(t)).toBe(true);
        for (const t of ['', '你聽到了嗎', '今天好累', undefined]) expect(asksToListenTogether(t)).toBe(false);
    });
    it('卡片狀態：播著這首且角色在一起聽＝一起聽中；按過不要＝沒選；其他都等她按', () => {
        expect(listenOfferCardState('c', 'v1', false, 'v1', ['c'])).toBe('together');
        expect(listenOfferCardState('c', 'v1', true, 'v1', ['c'])).toBe('together');
        expect(listenOfferCardState('c', 'v1', true, undefined, [])).toBe('declined');
        expect(listenOfferCardState('c', 'v1', false, 'v2', ['c'])).toBe('open');
        expect(listenOfferCardState('c', 'v1', false, 'v1', ['other'])).toBe('open');
    });
});

describe('沒做成的音樂動作', () => {
    it('按角色分開記，10 分鐘後過期，清掉後不再出現', () => {
        noteMusicActionMiss('a', '放歌', '播放失敗', 1000);
        expect(peekMusicActionMiss('b', 1000)).toBeNull();
        expect(peekMusicActionMiss('a', 1000 + MUSIC_ACTION_MISS_TTL_MS)).toMatchObject({ action: '放歌' });
        expect(peekMusicActionMiss('a', 1001 + MUSIC_ACTION_MISS_TTL_MS)).toBeNull();
        noteMusicActionMiss('a', '放歌', '播放失敗');
        clearMusicActionMiss('a');
        expect(peekMusicActionMiss('a')).toBeNull();
    });
});

describe('pendingListenInviteStep：沒歌時按一起聽', () => {
    const pending = { charId: 'c', at: 0, fromSongId: null, by: 'user' as const };
    it('還沒選歌就等；選好歌就邀；超過 10 分鐘作廢', () => {
        expect(pendingListenInviteStep(pending, null, 10)).toBe('wait');
        expect(pendingListenInviteStep(pending, 5, 10)).toBe('fire');
        expect(pendingListenInviteStep(pending, 5, PENDING_LISTEN_INVITE_TTL_MS + 1)).toBe('drop');
        expect(pendingListenInviteStep({ ...pending, fromSongId: 5 }, 5, 10)).toBe('wait');
        expect(pendingListenInviteStep(null, 5, 10)).toBe('wait');
    });
    it('角色放的那首：只在那首成為目前歌曲時才加入', () => {
        const p = { charId: 'c', at: 0, fromSongId: 1, by: 'character' as const, targetSongId: 7 };
        expect(pendingListenInviteStep(p, 1, 10)).toBe('wait');
        expect(pendingListenInviteStep(p, 3, 10)).toBe('wait');
        expect(pendingListenInviteStep(p, 7, 10)).toBe('fire');
    });
});

describe('chatParser：卡片與提示對得上播放器', () => {
    it('回覆寫了 join，但她已經換歌：不加入、不出卡，下一輪要更正', async () => {
        const cid = 'lt-changed';
        const join = vi.fn();
        const hooks = { getListeningSnapshot: () => song(2, 'bbbbbbbbbbb'), joinListeningTogether: join, addSongToCharPlaylist: vi.fn() };
        await ChatParser.parseAndExecuteActions('一起聽！[[MUSIC_ACTION:join]]', cid, '角色', vi.fn(), hooks,
            undefined, undefined, undefined, undefined, undefined, turn(song(1, 'aaaaaaaaaaa')));
        expect(join).not.toHaveBeenCalled();
        expect(await cards(cid)).toHaveLength(0);
        expect(peekMusicActionMiss(cid)).toMatchObject({ action: '加入一起聽' });
    });

    it('已經在一起聽：再寫 join 不刷第二張卡、不跳提示', async () => {
        const cid = 'lt-already';
        const toast = vi.fn();
        const hooks = {
            getListeningSnapshot: () => song(1, 'aaaaaaaaaaa'), joinListeningTogether: vi.fn(),
            addSongToCharPlaylist: vi.fn(), isListeningWith: () => true,
        };
        await ChatParser.parseAndExecuteActions('[[MUSIC_ACTION:join]]', cid, '角色', toast, hooks,
            undefined, undefined, undefined, undefined, undefined, turn(song(1, 'aaaaaaaaaaa')));
        expect(await cards(cid)).toHaveLength(0);
        expect(toast).not.toHaveBeenCalled();
        expect(peekMusicActionMiss(cid)).toBeNull();
    });

    it('還沒一起聽時 join：照舊出一張「一起聽」卡', async () => {
        const cid = 'lt-join';
        const hooks = { getListeningSnapshot: () => song(1, 'aaaaaaaaaaa'), joinListeningTogether: vi.fn(), addSongToCharPlaylist: vi.fn(), isListeningWith: () => false };
        await ChatParser.parseAndExecuteActions('[[MUSIC_ACTION:join]]', cid, '角色', vi.fn(), hooks,
            undefined, undefined, undefined, undefined, undefined, turn(song(1, 'aaaaaaaaaaa')));
        expect((await cards(cid)).map(c => c.metadata?.intent)).toEqual(['join']);
    });

    it('她剛發了同一首的邀請卡：角色加入就標在那張卡上，不再多一張（標籤和工具都一樣）', async () => {
        const current = song(1, 'aaaaaaaaaaa');
        for (const [cid, reply] of [['lt-invited-tag', '好啊[[MUSIC_ACTION:join]]'], ['lt-invited-tool', '好啊\n' + tool({ tool: 'music_invite_listening' })]]) {
            await DB.saveMessage(listenInviteCardMessage(cid, { ...current, id: 1 } as never));
            const join = vi.fn();
            const hooks = {
                getListeningSnapshot: () => current, joinListeningTogether: join, addSongToCharPlaylist: vi.fn(), isListeningWith: () => false,
                getCurrentTrack: () => ({ id: 'yt:aaaaaaaaaaa', source: 'youtube' as const, title: '歌1', artist: '歌手', videoId: 'aaaaaaaaaaa' }),
            };
            await ChatParser.parseAndExecuteActions(reply, cid, '角色', vi.fn(), hooks,
                undefined, undefined, undefined, undefined, undefined, turn(current));
            expect(join).toHaveBeenCalledWith(cid);
            const all = await cards(cid);
            expect(all.map(c => [c.metadata?.intent, c.metadata?.status])).toEqual([['invite', 'accepted']]);
            expect(normalizeMessageContent(all[0], '角色', '她')).toContain('（角色已加入）');
        }
    });

    it('邀請卡是另一首、或已經答應過：照舊出新的「一起聽」卡', async () => {
        const hooks = { getListeningSnapshot: () => song(1, 'aaaaaaaaaaa'), joinListeningTogether: vi.fn(), addSongToCharPlaylist: vi.fn(), isListeningWith: () => false };
        const cid = 'lt-invited-other';
        await DB.saveMessage(listenInviteCardMessage(cid, { ...song(2, 'bbbbbbbbbbb'), id: 2 } as never));
        await ChatParser.parseAndExecuteActions('[[MUSIC_ACTION:join]]', cid, '角色', vi.fn(), hooks,
            undefined, undefined, undefined, undefined, undefined, turn(song(1, 'aaaaaaaaaaa')));
        expect((await cards(cid)).map(c => c.metadata?.intent)).toEqual(['invite', 'join']);
    });

    it('用工具加入一起聽：留一張「一起聽」卡，和標籤那條路一樣', async () => {
        const cid = 'lt-tool';
        const join = vi.fn(), toast = vi.fn();
        const current = song(1, 'aaaaaaaaaaa');
        const hooks = {
            getListeningSnapshot: () => current, joinListeningTogether: join, addSongToCharPlaylist: vi.fn(),
            getCurrentTrack: () => ({ id: 'yt:aaaaaaaaaaa', source: 'youtube' as const, title: '歌1', artist: '歌手', videoId: 'aaaaaaaaaaa' }),
            isListeningWith: () => false,
        };
        const cleaned = await ChatParser.parseAndExecuteActions('我來了\n' + tool({ tool: 'music_invite_listening' }), cid, '角色', toast, hooks,
            undefined, undefined, undefined, undefined, undefined, turn(current));
        expect(cleaned).toBe('我來了');
        expect(join).toHaveBeenCalledWith(cid);
        expect((await cards(cid))[0]?.metadata).toMatchObject({ intent: 'join', song: { videoId: 'aaaaaaaaaaa' } });
        expect(toast).toHaveBeenCalledWith('角色 和你一起听', 'info');
    });

    it('角色自己挑歌：出「他挑了這首」卡，不自己放、不先加入（等她按一起聽）', async () => {
        const cid = 'lt-pick';
        const toast = vi.fn(), together = vi.fn(), queue = vi.fn(async () => true);
        const hooks = {
            getListeningSnapshot: () => null, joinListeningTogether: vi.fn(), addSongToCharPlaylist: vi.fn(), getCurrentTrack: () => null,
            searchYoutube: vi.fn(async () => [{ videoId: 'ccccccccccc', title: '雨天', channelTitle: '某人', coverUrl: '' }]),
            queueYoutubeTrack: queue, listenTogetherOnTrack: together,
        };
        const cleaned = await ChatParser.parseAndExecuteActions('放一首下雨天聽的給你\n' + tool({ tool: 'music_search_and_play', query: '下雨天 安靜' }),
            cid, '角色', toast, hooks, undefined, undefined, undefined, undefined, undefined, turn(null));
        expect(cleaned).toBe('放一首下雨天聽的給你');
        expect(queue).not.toHaveBeenCalled();
        expect(together).not.toHaveBeenCalled();
        expect((await cards(cid))[0]?.metadata).toMatchObject({
            intent: 'offer', track: { videoId: 'ccccccccccc', title: '雨天' }, song: { videoId: 'ccccccccccc', name: '雨天' },
        });
        expect(toast).toHaveBeenCalledWith('角色 挑了《雨天》，按「一起聽」就開始', 'info');
        expect(peekMusicActionMiss(cid)).toBeNull();
    });

    it('角色想挑歌但搜不到：不出卡，下一輪要更正', async () => {
        const cid = 'lt-pick-fail';
        const hooks = {
            getListeningSnapshot: () => null, joinListeningTogether: vi.fn(), addSongToCharPlaylist: vi.fn(), getCurrentTrack: () => null,
            searchYoutube: vi.fn(async () => []), queueYoutubeTrack: vi.fn(async () => true), listenTogetherOnTrack: vi.fn(),
        };
        await ChatParser.parseAndExecuteActions(tool({ tool: 'music_search_and_play', query: '雨天' }), cid, '角色', vi.fn(), hooks,
            undefined, undefined, undefined, undefined, undefined, turn(null));
        expect(await cards(cid)).toHaveLength(0);
        expect(peekMusicActionMiss(cid)).toMatchObject({ action: '放歌一起聽' });
    });

    it('請她挑歌：記下等她選，提示她選好就會一起聽', async () => {
        const cid = 'lt-offer';
        const toast = vi.fn(), offer = vi.fn(() => 12345);
        const hooks = { getListeningSnapshot: () => null, joinListeningTogether: vi.fn(), addSongToCharPlaylist: vi.fn(), getCurrentTrack: () => null, offerListenPick: offer };
        await ChatParser.parseAndExecuteActions('你挑一首吧\n' + tool({ tool: 'music_offer_pick' }), cid, '角色', toast, hooks,
            undefined, undefined, undefined, undefined, undefined, turn(null));
        expect(offer).toHaveBeenCalledWith(cid);
        expect(toast).toHaveBeenCalledWith('選好歌，角色 就會和你一起聽', 'info');
        // Kess 實機：請她挑歌要有卡片入口，不只一句話
        const pick = await cards(cid);
        expect(pick).toHaveLength(1);
        expect(pick[0].metadata?.intent).toBe('pick');
        expect(pick[0].metadata?.inviteAt).toBe(12345);
        expect(pick[0].role).toBe('assistant');
    });

    it('挑歌沒做成（不在私聊）：不落卡片', async () => {
        const cid = 'lt-offer-fail';
        const hooks = { getListeningSnapshot: () => null, joinListeningTogether: vi.fn(), addSongToCharPlaylist: vi.fn(), getCurrentTrack: () => null, offerListenPick: vi.fn() };
        await ChatParser.parseAndExecuteActions(tool({ tool: 'music_offer_pick' }), cid, '角色', vi.fn(), hooks);
        expect(await cards(cid)).toHaveLength(0);
    });

    it('工具加入但沒有歌在放：失敗提示，下一輪要更正', async () => {
        const cid = 'lt-tool-fail';
        const hooks = { getListeningSnapshot: () => null, joinListeningTogether: vi.fn(), addSongToCharPlaylist: vi.fn(), getCurrentTrack: () => null };
        await ChatParser.parseAndExecuteActions(tool({ tool: 'music_invite_listening' }), cid, '角色', vi.fn(), hooks,
            undefined, undefined, undefined, undefined, undefined, turn(null));
        expect(await cards(cid)).toHaveLength(0);
        expect(peekMusicActionMiss(cid)).toMatchObject({ action: '加入一起聽', reason: '当前没有在放的歌' });
    });
});

describe('前景私聊提示詞', () => {
    const input = (musicSnapshot: any) => ({
        scene: 'chat.private' as const, char: { id: 'lt-prompt', name: '測試角色' } as never,
        userProfile: { name: '測試者' } as never, groups: [], emojis: [], categories: [],
        contextLimit: 10, historyMsgs: [], musicSnapshot, enableMusicSearchPlaylist: true, recallEntryPoint: 'chat_app' as const,
    });
    const sent = async (musicSnapshot: any) => (await buildChatRequestPayload(input(musicSnapshot))).fullMessages
        .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');

    it('沒有歌：帶上「請她選歌」，並把上一輪沒做成的更正提示送出一次', async () => {
        noteMusicActionMiss('lt-prompt', '加入一起聽', '當時播放器裡沒有歌');
        const first = await sent(null);
        expect(first).toContain('現在播放器裡沒有歌');
        expect(first).toContain('你上一輪想「加入一起聽」');
        expect(await sent(null)).not.toContain('你上一輪想');
    });
    it('Kess 實機：停掉歌後說「一起聽歌」，提示要角色真的出指令或婉拒，並說明是隔著手機線上聽', async () => {
        const ask = (content: string, role: 'user' | 'assistant' = 'user', id = 1) =>
            ({ id, charId: 'lt-prompt', role, type: 'text', content, timestamp: 1_765_800_000_000 + id }) as never;
        const text = async (historyMsgs: never[]) => (await buildChatRequestPayload({ ...input(null), historyMsgs })).fullMessages
            .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
        const asked = await text([ask('一起聽歌')]);
        expect(asked).toContain('她這一輪在邀你一起聽歌');
        expect(asked).toContain('不要寫塞耳機');
        // 角色已經回過那句，就不是這一輪的邀請
        expect(await text([ask('一起聽歌'), ask('好啊', 'assistant', 2)])).not.toContain('她這一輪在邀你一起聽歌');
        expect(await text([ask('今天好累')])).not.toContain('她這一輪在邀你一起聽歌');
    });
    it('雲端即時對話（timelyByWorker）也帶一起聽提示：自然語言邀請接得上工具', async () => {
        const payload = await buildChatRequestPayload({ ...input(null), timelyByWorker: true } as never);
        const text = payload.fullMessages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
        expect(text).toContain('music_search_and_play');
        expect(text).toContain('music_offer_pick');
    });
});

describe('即時對話回覆的音樂回合', () => {
    it('有搜尋能力就開放搜歌放歌，帶上此刻的歌與來源', () => {
        const now = song(1, 'abcdefghijk');
        expect(instantReplyMusicTurn({ searchYoutube: () => null, getListeningSnapshot: () => now as never }))
            .toEqual({ allowSearchPlaylist: true, provider: 'youtube', currentSong: now });
        expect(instantReplyMusicTurn({ getListeningSnapshot: () => null, roleMusicProvider: () => 'apple-music' }))
            .toEqual({ allowSearchPlaylist: false, provider: 'apple-music', currentSong: null });
        expect(instantReplyMusicTurn(null)).toBeUndefined();
    });
});

describe('音樂引導：明確被邀請時用 join，不重排同一首', () => {
    it('沒一起聽時的引導寫明被邀請就 join、接著進度', () => {
        const guide = ContextBuilder.buildMusicActionGuide(false, true);
        expect(guide).toContain('明确邀你一起听');
        expect(guide).toContain('不会从头放');
    });
});

describe('挑歌卡片只認自己那筆有效邀請', () => {
    const invite = (charId: string, at: number) => ({ charId, at, fromSongId: null, by: 'character' as const });
    it('新卡：同角色、同一筆、10 分鐘內 → 承諾一起聽', () => {
        expect(listenPickCardState('a', 1000, invite('a', 1000), [], 1000 + PENDING_LISTEN_INVITE_TTL_MS)).toBe('active');
    });
    it('過期：超過 10 分鐘就不再承諾', () => {
        expect(listenPickCardState('a', 1000, invite('a', 1000), [], 1001 + PENDING_LISTEN_INVITE_TTL_MS)).toBe('ended');
    });
    it('App 重開（邀請沒了）或舊卡沒記邀請時間 → 不承諾', () => {
        expect(listenPickCardState('a', 1000, null, [], 1500)).toBe('ended');
        expect(listenPickCardState('a', undefined, invite('a', 1000), [], 1500)).toBe('ended');
    });
    it('兩個角色各一張：後一張覆蓋，前一張不再承諾、後一張有效', () => {
        const latest = invite('b', 2000);
        expect(listenPickCardState('a', 1000, latest, [], 2500)).toBe('ended');
        expect(listenPickCardState('b', 2000, latest, [], 2500)).toBe('active');
    });
    it('同角色再請一次：舊卡失效、新卡有效；已經在一起聽就照實說', () => {
        expect(listenPickCardState('a', 1000, invite('a', 3000), [], 3500)).toBe('ended');
        expect(listenPickCardState('a', 1000, null, ['a'], 3500)).toBe('joined');
    });
});
