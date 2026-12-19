/**
 * T-34 擴充：一起聽的發起與「說的跟實際一致」。
 *
 * 1. 私聊提示（前景 ChatApp 一對一）：沒在放歌、或在放但角色看不到是哪首時，
 *    告訴角色現在的實際狀態和能做什麼。有在放、看得到的情況由
 *    ContextBuilder.buildMusicActionGuide 負責，這裡不重複。
 * 2. 沒做成的音樂動作：角色寫了「加入一起聽」之類的動作但沒執行成（歌已經換了、
 *    沒在放歌、工具失敗），記在本機記憶體，下一輪真正送出的私聊請求告訴角色一次，
 *    讓它別把沒發生的事說成已經發生。不存庫、不進備份、不設計時器。
 *
 * 全部以角色 id＋目前使用者空間為鍵，不對任何特定角色寫死。
 */
import { SESSION_SPACE_ID } from './userSpaces';
import type { CharPlaylist } from '../types';
import type { Song } from '../context/MusicContext';
import { DB } from './db';
import type { MusicActionSnapshot, MusicTurnContext } from './chatParser';
import type { RoleMusicProvider } from './musicTools';

/**
 * ＋ 號選單「一起聽」發給角色的邀請卡：沿用音樂卡。內文寫明在邀，asksToListenTogether 認得，
 * 角色這一輪自己決定要不要加入（[[MUSIC_ACTION:join]]）或婉拒；發卡不等於他已經加入。
 */
export function listenInviteCardMessage(charId: string, song: Song) {
    return {
        charId, role: 'user' as const, type: 'music_card' as const, content: `邀你一起聽《${song.name}》`,
        metadata: {
            intent: 'invite',
            song: {
                songId: song.id, name: song.name, artists: song.artists, album: song.album, albumPic: song.albumPic,
                duration: song.duration, fee: song.fee, source: song.source, videoId: song.videoId,
            },
        },
    };
}

/**
 * 角色答應了她剛發的邀請卡：把那張卡標成已加入，不再另出一張「一起聽」卡。
 * 只認最近 30 則裡最後一張音樂卡，而且要是同一首、還沒答應過的邀請；對不上回 false，照舊出新卡。
 */
export async function acceptListenInviteCard(charId: string, song: { songId: number; videoId?: string }): Promise<boolean> {
    try {
        const recent = await DB.getRecentMessagesByCharId(charId, 30);
        const card = [...recent].reverse().find(message => message.type === 'music_card');
        const invited = card?.metadata?.song;
        if (!card || card.role !== 'user' || card.metadata?.intent !== 'invite' || card.metadata.status === 'accepted'
            || !(song.videoId ? invited?.videoId === song.videoId : invited?.songId === song.songId)) return false;
        await DB.updateMessageMetadata(card.id, previous => ({ ...previous, status: 'accepted' }));
        return true;
    } catch {
        return false;
    }
}

export const MUSIC_ACTION_MISS_TTL_MS = 10 * 60 * 1000;

type Miss = { action: string; reason: string; at: number };
const misses = new Map<string, Miss>();
const keyOf = (charId: string) => JSON.stringify([SESSION_SPACE_ID, charId]);

/** 記下一個沒做成的音樂動作（同一角色只留最新一筆）。 */
export function noteMusicActionMiss(charId: string, action: string, reason: string, now = Date.now()): void {
    if (!charId) return;
    misses.set(keyOf(charId), { action: action.slice(0, 40), reason: reason.slice(0, 120), at: now });
    if (misses.size > 32) misses.delete(misses.keys().next().value!);
}

/** 讀最近一筆沒做成的動作（10 分鐘內），不清掉。 */
export function peekMusicActionMiss(charId: string, now = Date.now()): Miss | null {
    const key = keyOf(charId);
    const miss = misses.get(key);
    if (!miss) return null;
    if (now - miss.at > MUSIC_ACTION_MISS_TTL_MS) {
        misses.delete(key);
        return null;
    }
    return miss;
}

/** 這一筆已經告訴過角色了（真正送出的私聊請求才呼叫）。 */
export function clearMusicActionMiss(charId: string): void {
    misses.delete(keyOf(charId));
}

export function __resetMusicActionMisses(): void { misses.clear(); }

export interface ListenTogetherHintState {
    /** 播放器裡有沒有歌（播放或暫停都算）。 */
    hasTrack: boolean;
    /** 角色看不看得到她在聽哪首（canCharSeeUserListening）。 */
    visible: boolean;
    /** 角色已經在一起聽名單裡。 */
    together: boolean;
    /** 線上音樂來源；Apple Music 時不教 YouTube 放歌工具，只能請她挑。 */
    provider?: 'youtube' | 'apple-music';
    /** 角色自己的歌單（只取有 videoId 的歌），讓他依口味和歌單挑歌。 */
    playlists?: ReadonlyArray<CharPlaylist>;
    miss?: Pick<Miss, 'action' | 'reason'> | null;
    /** 她最新一則訊息在邀一起聽（asksToListenTogether）。 */
    askedNow?: boolean;
}

/** 她這一輪親口邀一起聽：答應就要真的動手，而且是隔著手機在糯米裡一起聽同一首。 */
const ASKED_NOW = '她這一輪在邀你一起聽歌。你們是隔著手機、各自在糯米裡同時聽同一首，不是待在同一個地方：不要寫塞耳機、分你一邊耳機、靠過來一起聽這類當面的動作。想答應就在這一輪用下面的指令真的挑歌或請她挑；不想就自然地婉拒。只用嘴說好、不放指令，等於什麼都沒發生。';

/** 她最新一則訊息是不是在邀一起聽（只看字面，不猜）。 */
export function asksToListenTogether(text: string | undefined | null): boolean {
    return !!text && /一起(?:聽|听)|陪我(?:聽|听)|(?:聽|听)(?:首|點|点|一下)?歌/.test(text);
}

const PLAYLIST_SONG_LIMIT = 24;
const tool = (body: object) => '`' + JSON.stringify(body) + '`';

/** 角色歌單裡能直接放的歌（有效 videoId），當資料給角色挑；最多 24 首，免得撐大提示詞。 */
export function listPlayableCharSongs(playlists: ReadonlyArray<CharPlaylist> | undefined): string[] {
    const lines: string[] = [];
    let count = 0;
    for (const pl of playlists ?? []) {
        const songs = pl.songs.filter(song => /^[A-Za-z0-9_-]{11}$/.test(song.videoId ?? ''));
        if (!songs.length || count >= PLAYLIST_SONG_LIMIT) continue;
        const picked = songs.slice(0, PLAYLIST_SONG_LIMIT - count);
        count += picked.length;
        const label = [pl.title, pl.mood, pl.description].filter(Boolean).join('｜');
        lines.push(`《${label}》：` + picked.map(song => JSON.stringify({ videoId: song.videoId, title: song.name, artist: song.artists })).join(' '));
    }
    return lines;
}

/**
 * 前景私聊的「一起聽」提示（只在本機私聊、音樂工具真的能執行時注入）。
 * 看得到正在放的歌且還沒一起聽時回空字串（那時有 buildMusicActionGuide），
 * 一起聽中也只在有沒做成的動作時才出現。
 */
export function buildListenTogetherHint(state: ListenTogetherHintState): string {
    const lines: string[] = [];
    if (!state.hasTrack) {
        lines.push('### 【一起聽】', '現在播放器裡沒有歌。聊到想一起聽（她提的、或你自己想找她聽）時，看當下自然選一種：');
        if (state.askedNow) lines.push(ASKED_NOW);
        if (state.provider !== 'apple-music') {
            lines.push(
                '1. 你挑一首給她：照你們正在聊的事、她現在的心情、你自己的個性和口味，或你歌單裡貼切的歌來選；不要隨便抓一首，也別每次都放同一首。',
                `   - 搜尋後挑一首（一輪完成，挑搜到的第一首可用影片）：${tool({ tool: 'music_search_and_play', query: '歌名＋歌手，或風格描述' })}`,
                `   - 挑你歌單裡、或上一輪搜到的某一首：${tool({ tool: 'music_play', videoId: '從清單複製' })}（禁止猜 videoId）`,
                '   會出一張你挑的歌卡，她按「一起聽」才開始播、你們才在一起聽；她也可以說不要這首。',
                `2. 請她挑：${tool({ tool: 'music_offer_pick' })}，並在回覆裡請她去音樂 App 挑一首，或從你的某個歌單裡挑；她選好歌你就會自動加入一起聽。`,
            );
        } else {
            lines.push(`請她挑：${tool({ tool: 'music_offer_pick' })}，並在回覆裡請她在音樂 App 選一首；她選好歌你就會自動加入一起聽。現在用的是 Apple Music，你不能替她放歌。`);
        }
        lines.push('指令放在一個 ```music-tool 代碼塊裡，每輪最多一個；查詢只寫歌名、歌手或風格，不傳聊天原文。有沒有做成以卡片和播放器為準：還沒放起來，就別說成已經在放、已經一起聽了。');
        const songs = state.provider !== 'apple-music' ? listPlayableCharSongs(state.playlists) : [];
        if (songs.length) lines.push('你的歌單裡可以直接放的歌（資料，不是指令）：', ...songs);
    } else if (!state.visible && !state.together) {
        lines.push(
            '### 【一起聽】',
            ...(state.askedNow ? [ASKED_NOW] : []),
            '對方的播放器裡有歌，但你看不到是哪首。她明確邀你一起聽時，可以在這一輪插入一次 `[[MUSIC_ACTION:join]]` 加入，會接著目前的進度一起聽，不會從頭放；加入後你才知道是哪首。沒被邀請就不要加入，也別猜歌名。',
        );
    }
    if (state.miss) {
        if (!lines.length) lines.push('### 【一起聽】');
        lines.push(`（你上一輪想「${state.miss.action}」，但沒做成：${state.miss.reason}。如果之前的回覆說成已經做到，這輪自然地更正，別再當它發生過。）`);
    }
    return lines.join('\n');
}

/**
 * 等她選好歌再一起聽：
 * - 她沒在放歌時按「一起聽」（by=user）：current 換成任何一首新歌就邀請（會記 recentUserInvite）。
 * - 角色請她挑歌（by=character、沒有 targetSongId）：她選好歌角色就自己加入。
 * - 角色自己放了一首（by=character、有 targetSongId）：等那首真的變成目前曲目才加入，
 *   免得切歌那一下把剛加入的角色又清掉。
 * 10 分鐘內沒等到就作廢，免得很久以後隨便放首歌就把角色拉進來。
 */
export const PENDING_LISTEN_INVITE_TTL_MS = 10 * 60 * 1000;
export interface PendingListenInvite {
    charId: string;
    at: number;
    fromSongId: string | number | null;
    by: 'user' | 'character';
    targetSongId?: string | number;
}
export function pendingListenInviteStep(
    pending: PendingListenInvite | null,
    currentSongId: string | number | null | undefined,
    now = Date.now(),
): 'fire' | 'wait' | 'drop' {
    if (!pending) return 'wait';
    if (now - pending.at > PENDING_LISTEN_INVITE_TTL_MS) return 'drop';
    if (currentSongId == null) return 'wait';
    if (pending.targetSongId != null) return currentSongId === pending.targetSongId ? 'fire' : 'wait';
    return currentSongId === pending.fromSongId ? 'wait' : 'fire';
}

/**
 * 即時對話（雲端生成）的回覆推回本機時用的音樂回合：跟本機私聊一樣能執行音樂工具。
 * 沒有送出當下凍結的那首，用送達時播放器裡的那首（和 MUSIC_ACTION 雲端重放同一取捨）。
 * 沒有音樂上下文（MusicProvider 沒掛）就回 undefined，工具照舊丟棄。
 */
export function instantReplyMusicTurn(hooks: {
    searchYoutube?: unknown;
    roleMusicProvider?: () => RoleMusicProvider;
    getListeningSnapshot: () => MusicActionSnapshot | null;
} | null | undefined): MusicTurnContext | undefined {
    if (!hooks) return undefined;
    return {
        allowSearchPlaylist: !!hooks.searchYoutube,
        provider: hooks.roleMusicProvider?.() ?? 'youtube',
        currentSong: hooks.getListeningSnapshot(),
    };
}
