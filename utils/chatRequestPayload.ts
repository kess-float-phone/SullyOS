import { isAppPrivateContextMessage } from './chatMessageVisibility';
import { TAIWAN_CHAT_REPLY_RULE } from './modelOutputLanguage';
import { buildMusicPlaylistPrompt } from './musicTools';
import { getMemoryPalaceHighWaterMarkForContext, selectCharacterContextMessages } from './chatContextRange';
import type { ThinkingChainSettings } from './thinkingChainPrompt';
import { expandHomeContextHistory } from './homeContextSegments';
import { protectPendingChatTurn } from './storyTheaterTimeline';
/**
 * 聊天请求载荷统一构造器
 *
 * 设计目标：让"正常聊天"、"主动消息"、"emotion 副 API 评估"三条路径吃到的
 * 上下文材料完全一致——区别只在末尾各自追加的"现在你要做什么"指令。
 *
 * 三条路径过去各拼一遍 system prompt + 消息历史，导致主动消息缺音乐共听 /
 * HTML 模式 / 双语模式 / 麦当劳小程序等块；emotion eval 也容易跟主路径分叉。
 * 现在统一从这里走，避免再分叉。
 *
 * 顺序严格对齐 useChatAI.ts 的现有实现（line 629–793），保证现有行为字节级
 * 等价。新增 caller（runProactive）只是补齐了过去缺的字段。
 */

import type { CharacterProfile, UserProfile, GroupProfile, Emoji, EmojiCategory, Message, RealtimeConfig, TranslationConfig, VisionApiConfig } from '../types';
import { ChatPrompts, detectChatModeTransition } from './chatPrompts';
import { ContextBuilder, canCharSeeUserListening } from './context';
import { injectMemoryPalace } from './memoryPalace/pipeline';
import { palaceRecallInputKey, renderSmartContextGuidance, type PreparedPalaceRecall } from './memoryPalace/smartContext';
import { BILINGUAL_TAIL_REMINDER, buildChatOutputStylePrompt } from './chatOutputStylePrompt';
import { buildMcdMiniAppContextBlock } from './mcdToolBridge';
import type { McdMiniAppSnapshot } from './mcdToolBridge';
import { buildLuckinMiniAppContextBlock, buildLuckinChatSystemBlock } from './luckinToolBridge';
import type { LuckinMiniAppSnapshot, LuckinChatState } from './luckinToolBridge';
import { isLinePushAvailable, buildLineSendToolSpec } from './linePush';
import { isMcpChatAvailable } from './mcpClient';
import { buildMcpSystemBlock, MCP_TAIL_REMINDER } from './mcpToolBridge';
import type { Song, LyricLine, MusicPlaybackSnapshot, RecentTrackChange, RecentUserInvite } from '../context/MusicContext';
import { estimatePosition } from './youtubeMusic';
import { listenInviteAnswered, noteListenInviteReply } from './listenInviteReply';
import { asksToListenTogether, buildListenTogetherHint, clearMusicActionMiss, peekMusicActionMiss } from './listenTogether';
import { cleanListeningText, getListeningVideoSummary } from './musicConversationMetadata';
import { isPromptBuildSkipped, isSystemMessageMergeEnabled } from './devDebug';
import { mergeSystemMessages } from './systemMessageMerge';
import { cleanApiMessages, flattenImageContentParts } from './promptMessageCleanup';
import { fitChatImagesToBudget } from './chatImageBudget';
import { materializeVisionDescriptions } from './visionApi';
import type { RecallEntryPoint, RecallTrace } from './memoryPalace/trace';
import { isChatConversationEntry } from './memoryPalace/trace';
import { loadCollaborationFileCabinetBlock } from '../features/collaboration/chatLibrary';
import { buildSARUserSurfaceRequest, selectSARUserSurfaceTargets } from './vrWorld/sarUserSurface';
import { getSARModuleRuntimePlan } from './vrWorld/sarModuleRuntime';
import type { WorldbookSceneId } from './worldbookScenes';

export { cleanApiMessages, flattenImageContentParts } from './promptMessageCleanup';

export interface UserListeningContext {
    songName: string;
    artists: string;
    lyricWindow: string[];
    activeIdx: number;
    /** 当前播到第几秒（一起听会话的估算进度优先，没有会话就用快照的实时进度） */
    positionSec?: number;
    /** 总时长（秒） */
    durationSec?: number;
    /** 是否正在播放（false = 停在某个位置；播放器会报暂停状态，不是不在听） */
    playing?: boolean;
    /** YouTube 影片簡介（搜尋／連結帶來的描述，截到 500 字）：讓角色知道影片在講什麼 */
    description?: string;
    channelTitle?: string;
}

export interface BuildChatPayloadInput {
    signal?: AbortSignal;
    /** 世界书生效场景，必填：私聊、QQ 桥、家园手机等调用方各自声明。 */
    scene: WorldbookSceneId;
    /** A preview holds the receipt until its reply is accepted. */
    onRecallReceipt?: (ids: string[]) => void;
    /** Local phase timings only; no request content or telemetry. */
    onPreparationStage?: (event:ChatPreparationEvent)=>void;
    /** Replace ChatApp output/tool rules, retaining the same context pipeline and ordering. */
    appPrompt?: {
        rules: string;
        scene: string;
        messages?: Array<{role: 'user' | 'assistant'; content: string}>;
        /** A live companion can recall while its first reply is being generated.
         * Resolve the planned utterance AFTER recall, BEFORE worldbook scanning/depth placement. */
        prepareMessages?: () => Promise<Array<{role: 'user' | 'assistant'; content: string}>>;
    };
    /** Present only while ChatApp is embedded in the home phone; never persisted. */
    homePhoneContext?: string;
    char: CharacterProfile;
    userProfile: UserProfile;
    groups: GroupProfile[];
    emojis: Emoji[];
    categories: EmojiCategory[];
    /** 给 buildMessageHistory 用的完整历史（≤ contextLimit） */
    historyMsgs: Message[];
    /**
     * 旧入口可提供较短近窗；私聊和 3D 家园始终使用完整可见范围，
     * 防止 UI 隐藏的跨应用记录或超过 200 条的原文从召回/世界书扫描中消失。
     */
    recentMsgsHint?: Message[];
    contextLimit: number;
    /** 本轮加载原文时的归档水位快照，避免异步构建期间再次读取变化中的水位。 */
    contextHighWaterMark?: number;
    /**
     * 额外的记忆召回提示词（拼进向量/BM25 检索的 context query）。
     * 用途：彼方等场景下，把"此刻在场的其他玩家名字 / 房间上下文"塞进召回 query，
     * 让角色能回忆起自己跟对面这些人的关系，而不是只按聊天历史召回。
     */
    recallQueryHint?: string;
    /** Trace 来源及交互召回策略的作用域。私聊与 home_3d 共用策略。 */
    recallEntryPoint?: RecallEntryPoint;

    // 实时世界 / 角色情绪
    realtimeConfig?: RealtimeConfig;
    /** 上一轮 emotion eval 产出的内心独白 */
    innerState?: string;

    // user 共听上下文（非 React 调用方可传 musicSnapshot 让 helper 自动算）
    userListeningContext?: UserListeningContext | null;
    isListeningTogether?: boolean;
    /** 备选：传一份原始播放快照，helper 内部按主路径同样的逻辑算 listening 三件套 */
    musicSnapshot?: MusicPlaybackSnapshot | null;
    /** Only foreground private chat with the local music action executor. */
    enableMusicSearchPlaylist?: boolean;
    /** 最近一次一起听途中换歌的记录（React 主路径显式传；snapshot 路径从快照里取） */
    recentTrackChange?: RecentTrackChange | null;
    /** 最近一次 user 在音乐 App 里点「一起听」邀请本 char 的记录（同上） */
    recentUserInvite?: RecentUserInvite | null;

    // 模式开关
    translationConfig?: TranslationConfig | { enabled: boolean; sourceLang: string; targetLang: string };
    htmlMode?: { enabled: boolean; customPrompt?: string };
    thinkingChain?: ThinkingChainSettings;
    /** 可选识图 API：开启后先把图片持久化转写为 [图片：描述]，主模型只接收文字。 */
    visionApiConfig?: VisionApiConfig;
    mcdMiniSnap?: McdMiniAppSnapshot;
    luckinMiniSnap?: LuckinMiniAppSnapshot;
    /** 瑞幸聊天点单模式 (点"瑞一杯"激活, 角色直接调真实工具) */
    luckinChat?: LuckinChatState;
    /**
     * 把历史里的多模态图片消息（content 数组 + image_url）压平成纯文本占位。
     * 彼方/小小窝等复用聊天历史、但配了独立 API 的场景必须开：目标模型可能不支持
     * 视觉输入（DeepSeek 等对 image_url 直接 400），且这些纯文本情景里 base64 图片
     * 只是把上下文撑爆的噪声（与群聊注入"不要把媒体当文本塞"同一约定）。
     */
    stripImages?: boolean;
    /**
     * 这一轮交给 amsg worker 在 fire 时刻生成（即时对话）。时钟 / 真实世界块 /
     * MCP 说明由 worker 那边独家供给，前端这份就不再烤进去，免得一份 prompt 里
     * 出现两个钟、两份热搜、两套工具名。
     */
    timelyByWorker?: boolean;
    /** 這一輪由 Worker 代跑情緒評估：它會把 fullMessages 還原進評估提示詞，聊天專用的語言規則不能放進去。 */
    workerEvaluatesEmotion?: boolean;
}

export type ChatPreparationStage='vision'|'memory'|'prompt'|'collaboration'|'tasks';
export type ChatPreparationEvent={stage:ChatPreparationStage;status:'start'}|{stage:ChatPreparationStage;status:'end';ms:number};

export interface BuildChatPayloadResult {
    /** Shared task receipts actually included for a home reply; acknowledge only after success. */
    amsg2ExpiredNoticeIds?: string[];
    /** 完整 system prompt（含所有可选块） */
    systemPrompt: string;
    /** 已剥离双语标签的历史消息（emotion eval 也吃这份） */
    cleanedApiMessages: Array<{ role: string; content: any }>;
    /** [system, ...cleanedApiMessages, 末尾 bilingual reminder?] —— 主 API 直接发这个 */
    fullMessages: Array<{ role: string; content: any }>;
    /**
     * fullMessages 里易变尾段那条 system 的下标；想插在钢印**之前**的块按它定位。
     *
     * 「回到你自己」焊在 volatileTail 末尾，靠 recency 抢模型开口前的最后一眼。后来
     * 贴数组尾巴的块（amsg2 排程清单）会把那一眼抢走——一份带具体内容的待办清单
     * 摆在最后，模型会当成本轮该办的事。插在这个下标前，钢印就还是最后一句。
     * -1 = 没有可插的尾段（prompt build 被跳过，或 dev 的 system 合并开关把多条并成了一条）。
     */
    volatileTailIndex: number;
    /** 本轮记忆召回的脱敏 Trace；Prompt Build 被整体跳过时不存在。 */
    recallTrace?: RecallTrace;
    /** 本轮召回正文、门牌与智能语境分析，供主动消息模板在同输入同配置时复用。 */
    palaceRecall?: PreparedPalaceRecall;
    /** 这一轮带了「她刚邀你一起听」时的歌名；续说提示要改成回应邀请（见 withChatContinuation）。 */
    listenInviteSong?: string;
    /** 调试用：bilingual / mcd 是否实际注入 */
    flags: {
        bilingualActive: boolean;
        mcdActive: boolean;
        luckinActive: boolean;
        luckinChatActive: boolean;
        mcpChatActive: boolean;
        htmlActive: boolean;
        thinkingActive: boolean;
        sarModuleActive: boolean;
        promptBuildSkipped: boolean;
    };
}

/**
 * 用 MusicPlaybackSnapshot 算 user 共听上下文 —— 与 useChatAI.ts:636–666 行为一致。
 *
 * 位置和暂停状态也一起带上（Dot 的设计：播放器只报位置/状态、不传音频）：
 * 位置 = 快照里 500ms 一跳的真实採樣进度优先；还没有採樣（0）时才用一起听会话
 * 的估算当后备。歌词窗也用同一个位置和歌词时间戳算，不信快照里的 activeLyricIdx。
 * 暂停时位置停在最后那一点、playing=false，
 * 这样她说「我好喜欢这段」时，角色知道是哪首歌、播到第几秒。
 */
export function deriveListeningFromSnapshot(
    snap: MusicPlaybackSnapshot | null | undefined,
    charId: string,
): { userListeningContext: UserListeningContext | null; isListeningTogether: boolean } {
    if (!snap) return { userListeningContext: null, isListeningTogether: false };
    const { current, playing, lyric, listeningTogetherWith, listeningSession } = snap;
    let userListeningContext: UserListeningContext | null = null;
    if (current) {
        const sampled = typeof snap.progress === 'number' && Number.isFinite(snap.progress) && snap.progress > 0
            ? snap.progress : 0;
        const positionSec = sampled > 0 || !listeningSession ? sampled : estimatePosition(listeningSession);
        // 目前那一行 = 時間戳 <= 目前位置的最後一行。還沒播到第一行時是 -1：只給開頭摘錄，不標播放位置。
        let activeLyricIdx = -1;
        for (let k = 0; k < lyric.length && lyric[k].t <= positionSec; k++) activeLyricIdx = k;
        const durationSec = (snap.duration && snap.duration > 0)
            ? snap.duration
            : (current.duration > 0 ? current.duration : 0);
        let lyricWindow: string[] = [];
        let activeIdx = -1;
        const hasAlignedLyrics = !current.localLyrics || current.lyricLineTimings?.length === lyric.length;
        // YouTube 只認版本吻合、帶時間戳的歌詞（LRCLIB 對上、使用者選的版本或匯入的 LRC，見 utils/lrclib.ts）。
        const timedLocal = current.local && current.source !== 'youtube' && hasAlignedLyrics;
        const timedYoutube = (current.source === 'youtube' || current.source === 'apple-music') && snap.lyricSynced === true;
        if ((timedLocal || timedYoutube) && lyric.length > 0 && activeLyricIdx >= 0 && activeLyricIdx < lyric.length) {
            const from = Math.max(0, activeLyricIdx - 2);
            const to = Math.min(lyric.length, activeLyricIdx + 3);
            const lines = lyric.slice(from, to).map((line: LyricLine, i) => ({
                text: cleanListeningText(line.text, 180), active: i + from === activeLyricIdx,
            })).filter(line => line.text);
            lyricWindow = lines.map(line => line.text);
            activeIdx = lines.findIndex(line => line.active);
        }
        // The browser can know the written lyrics before loadedmetadata gives them timing.
        // Do not put a playhead beside an untimed opening excerpt or parse a YouTube description as LRC.
        if (current.local && current.source !== 'youtube' && !lyricWindow.length) {
            const raw = lyric.length ? lyric.slice(0, 5).map(line => line.text) : (current.localLyrics ?? '').split(/\r?\n/);
            lyricWindow = raw.map(line => cleanListeningText(line, 180)).filter(line => line && !/^\[[^\]]+\]$/.test(line)).slice(0, 5);
        }
        const description = current.source === 'youtube' ? cleanListeningText(current.description, 500) : '';
        userListeningContext = {
            songName: current.name,
            artists: current.artists,
            lyricWindow,
            activeIdx,
            positionSec,
            durationSec,
            playing,
            // 影片簡介進上下文（YouTube 才有）：讓角色知道這支影片在講什麼，
            // 而不只是歌名。截到 500 字，免得超長簡介撐爆 prompt。
            ...(description ? { description } : {}),
        };
    }
    // 一起听不要求正在播放：暂停时会话还在（只改状态），他仍知道你们在听同一首。
    const isListeningTogether = !!(current && listeningTogetherWith.includes(charId));
    return { userListeningContext, isListeningTogether };
}

/** Only a participant can cause a lookup for a missing description on the frozen track. */
/** 這一輪還沒回的她的文字訊息（角色回過之後就不算這一輪了）。 */
function pendingUserText(history: readonly Message[]): string {
    const texts: string[] = [];
    for (let i = history.length - 1; i >= 0; i--) {
        const message = history[i];
        if (message.role === 'assistant') break;
        if (message.role === 'user' && (message.type === 'text' || message.metadata?.intent === 'invite') && typeof message.content === 'string') texts.push(message.content);
    }
    return texts.join('\n');
}

export async function prepareListeningForChat(snap: MusicPlaybackSnapshot | null | undefined, charId: string) {
    const derived = deriveListeningFromSnapshot(snap, charId);
    const current = snap?.current;
    const listening = derived.userListeningContext;
    if (!derived.isListeningTogether || !listening || listening.description ||
        current?.source !== 'youtube' || !current.videoId) return derived;
    const details = await getListeningVideoSummary(current.videoId, snap?.cfg?.youtubeApiKey);
    if (!details) return derived;
    return {...derived, userListeningContext: {
        ...listening,
        // Only fill absent/placeholder fields; the channel is not necessarily the singer.
        songName: /^YouTube (?:影片|视频)$/i.test(listening.songName.trim()) && details.title ? details.title : listening.songName,
        ...(details.channelTitle && !listening.artists.trim() ? {channelTitle: details.channelTitle} : {}),
        ...(details.description ? {description:details.description} : {}),
    }};
}

/** 换歌记录多久内算"刚刚"——超过就不再向 char 提起（一首歌的量级） */
const TRACK_CHANGE_FRESH_MS = 10 * 60 * 1000;

/**
 * 把原始换歌记录折算成"该 char 这一轮是否需要察觉换歌"。
 * 命中条件：char 换歌那刻在一起听名单里、还没重新加入、且换歌发生在刚才。
 * 导出仅为单测。
 */
export function deriveRecentTrackSwitchForChar(
    record: RecentTrackChange | null | undefined,
    charId: string,
    isListeningTogether: boolean,
): { songName: string; artists: string } | null {
    if (!record || isListeningTogether) return null;
    if (!record.charIds.includes(charId)) return null;
    if (Date.now() - record.at > TRACK_CHANGE_FRESH_MS) return null;
    return { songName: record.previousSong.name, artists: record.previousSong.artists };
}

/**
 * 把「user 刚在音乐 App 里点一起听邀请本 char」的记录折算成下一轮要不要提一句「她刚邀请你」。
 * 命中条件：邀请的是本 char、和 user 正在一起听、邀请发生在刚才（10 分钟内），且这次邀请还没回过。
 * 导出仅为单测。
 */
export function deriveJustInvitedToListen(
    record: { charId: string; at: number } | null | undefined,
    charId: string,
    isListeningTogether: boolean,
): boolean {
    if (!record || !isListeningTogether) return false;
    if (record.charId !== charId) return false;
    if (Date.now() - record.at > TRACK_CHANGE_FRESH_MS) return false;
    return !listenInviteAnswered(charId, record.at);
}

/**
 * 构造完整 chat 请求载荷。三段式结构（稳定前缀 / 历史 / 易变尾段）：
 *
 *   1. injectMemoryPalace（向量召回挂到 char.memoryPalaceInjection）
 *   2. ChatPrompts.buildSystemPromptParts → { stable, volatileState, recencyTail }
 *   3. stable += 双语指令 / HTML 模式 / 思考链（按角色配置，变化慢）
 *   4. ChatPrompts.buildMessageHistory → apiMessages → 剥离旧双语标签 → cleanedApiMessages
 *   5. volatileTail = volatileState + 麦当劳/瑞幸/瑞一杯实时快照块
 *   6. stable += 通用 MCP 工具块（工具清单持久化，变化慢）
 *   7. volatileTail += recencyTail（总纲+「回到你自己」钢印，永远最后）
 *   8. fullMessages = [stable system, ...cleanedApiMessages, volatileTail system]
 *   9. fullMessages.push（末尾双语 reminder / MCP reminder）
 *
 * 设计动机：稳定前缀不含分钟级时间戳/召回/buff → 中转的 prompt 前缀缓存能跨轮命中
 * （TTFT 直降）；易变状态贴着生成点，时间/情绪拿到最强 recency 注意力。
 *
 * emotion eval 吃 (systemPrompt=stable+volatileTail 拼接, cleanedApiMessages) ——
 * 信息与主 API 完全一致，仅易变段的位置不同（主 API 在历史后，eval 拼在 system 文本里）。
 */
export async function buildChatRequestPayload(input: BuildChatPayloadInput): Promise<BuildChatPayloadResult> {
    const prepare=async<T>(stage:ChatPreparationStage,work:()=>Promise<T>)=>{
        const started=performance.now();input.onPreparationStage?.({stage,status:'start'});
        try{return await work();}finally{input.onPreparationStage?.({stage,status:'end',ms:Math.round(performance.now()-started)});}
    };
    const char = { ...input.char, memoryPalaceInjection: '', roomPlatesInjection: '' };
    const {
        userProfile, groups, historyMsgs, contextLimit,
        realtimeConfig, innerState,
        translationConfig, htmlMode, thinkingChain, mcdMiniSnap, luckinMiniSnap, luckinChat,
    } = input;
    // 角色可见性必须在统一载荷层再次收口。UI 聊天、1.0 本地主动消息、2.0 推送、
    // 彼方/小小窝等调用方各自维护筛选很容易漏掉一条路径；一旦把全量表情传进来，
    // 模型既会看到其他角色的专属表情，历史里的同名表情也可能反查到错误 URL。
    // 即使调用方已经过滤过，重复过滤仍是幂等的。
    const { emojis, categories } = ChatPrompts.filterVisibleEmojis(
        input.emojis,
        input.categories,
        char.id,
    );
    // 正文、召回、世界书扫描和识图共用可见范围；UI 近窗可能仍缓存着范围外旧消息。
    const contextHighWaterMark = input.contextHighWaterMark ?? getMemoryPalaceHighWaterMarkForContext(char.id);
    // App private requests exclude imported LINE text before recall, worldbooks, and vision.
    const appPrivate = input.recallEntryPoint === 'chat_app';
    const eligibleHistory = appPrivate ? historyMsgs.filter(isAppPrivateContextMessage) : historyMsgs;
    const selectedHistory = selectCharacterContextMessages(eligibleHistory, char, contextHighWaterMark);
    const visibleIds = new Set(selectedHistory.map(message => message.id));
    const rawRecentMsgsHint = input.recentMsgsHint && !isChatConversationEntry(input.recallEntryPoint)
        ? input.recentMsgsHint.filter(message => visibleIds.has(message.id))
        : selectedHistory;
    const stickerVision = input.recallEntryPoint === 'chat_app' && char.stickerVision === true;
    const useVisionDescriptions = input.visionApiConfig?.enabled === true;
    let historyMsgsForPrompt = selectedHistory;
    let recentMsgsHint = rawRecentMsgsHint;

    if (useVisionDescriptions) {
        // historyMsgs 通常来自 DB、recentMsgsHint 通常来自 React state；按 id 合并后只识别一次，
        // 再把写回 metadata 的新快照映射回两套窗口，避免同一轮的 system/history 各跑一次识图。
        const uniqueMessages = new Map<number, Message>();
        for (const message of rawRecentMsgsHint) uniqueMessages.set(message.id, message);
        for (const message of selectedHistory) uniqueMessages.set(message.id, message);
        const visionAppMeta = input.recallEntryPoint === 'home_3d'
            ? { appId: 'room3d', appName: '3D家园' }
            : input.recallEntryPoint === 'companion'
                ? { appId: 'companion', appName: '同行' }
            : input.recallEntryPoint === 'collaboration'
                ? { appId: 'collaboration', appName: '协同工作' }
                : input.recallEntryPoint === 'vr_world'
                    ? { appId: 'vrworld', appName: '彼方' }
                    : input.recallEntryPoint === 'world_home'
                        ? { appId: 'worldhome', appName: '家园' }
                        : { appId: 'chat', appName: '消息' };
        const prepared = await prepare('vision',()=>materializeVisionDescriptions(
            [...uniqueMessages.values()],
            input.visionApiConfig,
            { ...visionAppMeta, charId: char.id, charName: char.name, purpose: '识图' }, stickerVision,
        ));
        const preparedById = new Map(prepared.map(message => [message.id, message]));
        historyMsgsForPrompt = selectedHistory.map(message => preparedById.get(message.id) || message);
        recentMsgsHint = rawRecentMsgsHint.map(message => preparedById.get(message.id) || message);
    }

    // Range/vision processing must retain database IDs. Only after those steps may
    // legacy home rows expand into their actual speakers and chronological events.
    // Recall and live context must see the same timeline as buildMessageHistory.
    recentMsgsHint = protectPendingChatTurn(expandHomeContextHistory(recentMsgsHint));
    const chronologicalHistory = protectPendingChatTurn(expandHomeContextHistory(historyMsgsForPrompt));

    if (isPromptBuildSkipped()) {
        const { apiMessages } = ChatPrompts.buildMessageHistory(
            historyMsgsForPrompt,
            contextLimit,
            char,
            userProfile,
            emojis,
            undefined,
            { useVisionDescriptions, stickerVision, contextHighWaterMark, protectPendingChatTurn: true },
        );
        const cleanedApiMessages = cleanApiMessages(input.stripImages ? flattenImageContentParts(apiMessages) : await fitChatImagesToBudget(apiMessages));
        console.warn('[DevDebug] Prompt Build skipped: sending chat history without system prompt injection.');
        return {
            systemPrompt: '',
            cleanedApiMessages,
            fullMessages: [...cleanedApiMessages],
            volatileTailIndex: -1,
            flags: {
                bilingualActive: false,
                mcdActive: false,
                luckinActive: false,
                luckinChatActive: false,
                mcpChatActive: false,
                htmlActive: false,
                thinkingActive: false,
                sarModuleActive: false,
                promptBuildSkipped: true,
            },
        };
    }

    input.signal?.throwIfAborted();
    // ── 1. Memory Palace 向量召回 ─────────────────────────
    const recallTrace = await prepare('memory',()=>injectMemoryPalace(
        char,
        recentMsgsHint,
        input.recallQueryHint,
        userProfile?.name,
        { entryPoint: input.recallEntryPoint ?? 'chat_payload', onRecallReceipt: input.onRecallReceipt },
    ));

    input.signal?.throwIfAborted();
    // ── 2. 解析音乐共听（如果 caller 没显式给，就从 snapshot 推） ──
    let userListeningContext = input.userListeningContext;
    let isListeningTogether = input.isListeningTogether;
    let recentTrackChange = input.recentTrackChange;
    let recentUserInvite = input.recentUserInvite;
    if (userListeningContext === undefined && input.musicSnapshot !== undefined) {
        const derived = await prepareListeningForChat(input.musicSnapshot, char.id);
        input.signal?.throwIfAborted();
        userListeningContext = derived.userListeningContext;
        isListeningTogether = derived.isListeningTogether;
        if (recentTrackChange === undefined) recentTrackChange = input.musicSnapshot?.recentTrackChange ?? null;
        if (recentUserInvite === undefined) recentUserInvite = input.musicSnapshot?.recentUserInvite ?? null;
    }
    // 换歌察觉：char 换歌那刻在一起听、还没重新加入 → 下一轮回复里注入"歌切了"的提示
    const recentTrackSwitch = deriveRecentTrackSwitchForChar(recentTrackChange, char.id, !!isListeningTogether);
    // 刚被邀请：user 刚点一起听邀请本 char → 下一轮回复里注入「她刚邀请你」，怎么回由角色自己决定
    const justInvitedToListen = deriveJustInvitedToListen(recentUserInvite, char.id, !!isListeningTogether);
    // 聊天 App 真正發出的這一輪帶了提示，就算回過了：之後的回合不再提這次邀請。
    if (justInvitedToListen && input.scene === 'chat.private' && input.recallEntryPoint === 'chat_app') {
        noteListenInviteReply(char.id, userListeningContext?.songName ?? '');
    }

    // ── 3. buildSystemPromptParts 核心（三段式） ──────────
    // stable → 消息数组第一条 system（前缀稳定，吃 prompt cache）；
    // volatileTail → 历史消息之后的 system（时间/召回/buff/日程/音乐等实时状态 + 点单类模式块）；
    // recencyTail（总纲+「回到你自己」钢印）最后拼进 volatileTail 末尾，保证它是模型
    // 开口前读到的最后内容 —— 双语/HTML/思考链等格式块都只能拼在 stable 里、排它前面。
    // UI 为了不把通话/见面/剧情正文画进 ChatApp，会把这些 source 从 React state 过滤掉；
    // 但主 API 的 historyMsgsForPrompt 来自完整 DB，仍然会看到它们。模式切换必须以 API
    // 真正要发送的历史为准，否则模型会收到特殊模式正文，却收不到「切回聊天格式」的提示。
    const returningFromMode = detectChatModeTransition(chronologicalHistory);
    // 在公共上下文管线之前准备实际历史，世界书触发和摆放共用这一份消息。
    const { apiMessages } = ChatPrompts.buildMessageHistory(
        historyMsgsForPrompt,
        contextLimit,
        char,
        userProfile,
        emojis,
        undefined,
        { useVisionDescriptions, stickerVision, contextHighWaterMark, protectPendingChatTurn: true },
    );

    // ── 8. 剥离历史里旧的双语标签（stripImages 时先压平 image_url → 纯文本占位；
    //       否则图片超预算时从最早的开始换成文字占位，最后一轮不动，见 chatImageBudget.ts） ──
    const cleanedApiMessages = cleanApiMessages(input.stripImages ? flattenImageContentParts(apiMessages) : await fitChatImagesToBudget(apiMessages));
    // Scene materials participate in keyword/depth handling, without fake private-message IDs.
    if (input.appPrompt?.messages) cleanedApiMessages.push(...input.appPrompt.messages);
    if (input.appPrompt?.prepareMessages) {
        cleanedApiMessages.push(...await input.appPrompt.prepareMessages());
        input.signal?.throwIfAborted();
    }

    const parts = await prepare('prompt',()=>ChatPrompts.buildSystemPromptParts(
        char, userProfile, groups, emojis, categories, recentMsgsHint,
        realtimeConfig, innerState,
        userListeningContext ?? null,
        !!isListeningTogether,
        recentTrackSwitch,
        {
            history: cleanedApiMessages,
            scene: input.scene,
            timelyByWorker: input.timelyByWorker === true,
            includeUserLocation: isChatConversationEntry(input.recallEntryPoint),
            // 「对方那边几点」只给隔着手机的私聊；家园手机是同一个家里拿手机聊，跟家园、彼方一样不带。
            includeUserClock: input.recallEntryPoint === 'chat_app' && !input.homePhoneContext,
            returningFromMode: returningFromMode || undefined,
            appRules: input.appPrompt?.rules,
            justInvitedToListen: justInvitedToListen || undefined,
        },
    ));
    input.signal?.throwIfAborted();
    let systemPrompt = parts.stable;
    let volatileTail = parts.volatileState;
    // 即時對話（雲端生成）也帶：回覆推回本機後照樣在這台手機執行音樂工具（activeMsgRuntime 帶 musicTurn）。
    if (input.enableMusicSearchPlaylist && input.scene === 'chat.private' && input.recallEntryPoint === 'chat_app'
        && !input.appPrompt) {
        volatileTail += `\n${buildMusicPlaylistPrompt(char.id, input.musicSnapshot?.cfg?.onlineSource ?? 'youtube')}\n`;
        // T-34 擴充：沒歌／看不到歌時告訴角色怎麼發起一起聽；上一輪沒做成的音樂動作提一次。
        const miss = peekMusicActionMiss(char.id);
        const listenHint = buildListenTogetherHint({
            hasTrack: !!input.musicSnapshot?.current,
            visible: canCharSeeUserListening(char, userListeningContext, !!isListeningTogether),
            together: !!isListeningTogether,
            provider: input.musicSnapshot?.cfg?.onlineSource ?? 'youtube',
            playlists: char.musicProfile?.playlists,
            miss,
            askedNow: asksToListenTogether(pendingUserText(chronologicalHistory)),
        });
        if (listenHint) volatileTail += `\n${listenHint}\n`;
        if (miss) clearMusicActionMiss(char.id);
    }
    const sarModulePlan = input.recallEntryPoint === 'chat_app' && !input.appPrompt
        ? getSARModuleRuntimePlan(char, userProfile)
        : undefined;
    const sarModuleBlock = isChatConversationEntry(input.recallEntryPoint)
        ? ContextBuilder.buildSARModuleContext(char, userProfile, input.appPrompt ? 'home' : 'chat')
        : '';
    const sarEnvelopeActive = sarModulePlan?.requiresEnvelope === true;

    const { prompt: outputStylePrompt, bilingualActive, htmlActive, thinkingActive } = buildChatOutputStylePrompt({
        charName: char.name,
        userName: userProfile?.name,
        ...(!input.appPrompt ? { translationConfig, htmlMode, thinkingChain, sarEnvelopeActive } : {}),
    });
    systemPrompt += outputStylePrompt;

    // 地點標記（2026-12-16）：歷史裡有 LINE 同步進來的對話時，告訴模型 [LINE] /
    // [聊天] 標記是什麼意思——否則他會把 LINE 上說過的話當成在這個 App 裡說的。
    // 只在真的有 LINE 訊息時才加這段，沒 LINE 對話的輪次 prompt 一字不動。
    if (historyMsgsForPrompt.some(message => message.metadata?.source === 'line')) {
        systemPrompt += `\n\n### 【对话地点 · 不要认错地方】\n（下面对话记录里，每句话前面都有地点标记：[LINE] 表示那句话是在 LINE 上说的，[聊天] 表示是在这个 App（糯米）里说的。LINE 和这个 App 是两个分开的地方——LINE 上说过的话，不要说成是在这里说的；在这里说过的话，也不要说成是在 LINE 上说的。对方问起「我们刚刚是在哪里聊的」时，按标记回答，不要猜。）\n`;
    }

    // line_send 工具（2026-12-16）：只有 1:1 私聊、且 LINE 已設定＋開啟時才告訴模型
    // 他可以被叫去用 LINE 發訊息。群聊／家園／彼方等其他入口不提供（發送對象是鎖定的她一人）。
    // 工具說明本身不含任何憑證；模型輸出指令後由 useChatAI 攔截、驗證、再調 Worker 真的發。
    if (input.recallEntryPoint === 'chat_app' && isLinePushAvailable()) {
        systemPrompt += `\n\n${buildLineSendToolSpec()}\n`;
    }

    const messagesWithWorldbookDepth = parts.history;

    // ── 9. 麦当劳小程序上下文（购物车/菜单实时快照 → 易变尾段） ──
    const mcdActive = !!mcdMiniSnap?.open;
    if (mcdActive) {
        const block = buildMcdMiniAppContextBlock(mcdMiniSnap, userProfile?.name || '用户');
        if (block) {
            volatileTail += block;
        }
    }

    // ── 9b. 瑞幸小程序上下文（同上，易变尾段） ──
    const luckinActive = !!luckinMiniSnap?.open;
    if (luckinActive) {
        const block = buildLuckinMiniAppContextBlock(luckinMiniSnap, userProfile?.name || '用户');
        if (block) {
            volatileTail += block;
        }
    }

    // ── 9c. 瑞幸聊天点单模式 (角色直接调真实工具；含实时定位/会话状态 → 易变尾段) ──
    const luckinChatActive = !!luckinChat?.active;
    if (luckinChatActive) {
        const block = buildLuckinChatSystemBlock(luckinChat, recentMsgsHint, userProfile?.name || '用户');
        if (block) {
            volatileTail += block;
        }
    }

    // ── 9d. 通用 MCP 工具模式 (用户自配的远程 MCP 服务器, 见 docs/mcp-client.md) ──
    // 工具清单来自持久化的发现结果，变化很慢 → 稳定段。
    //
    // 即时对话路径：MCP 说明由 worker 的 buildMcpFireBlock 独家供给（与凭据同源同拍），
    // 前端这份不注入——两份工具说明两套工具名，模型会两种都写一遍。
    // mcpChatActive 的取值不受影响：它还要告诉上层「这一轮算不算 MCP 模式」。
    const mcpChatActive = !input.appPrompt && isMcpChatAvailable(char.id);
    if (mcpChatActive && !input.timelyByWorker) {
        const block = buildMcpSystemBlock(userProfile?.name || '用户', char.id);
        if (block) {
            systemPrompt += block;
        }
    }

    // ── 10. recency 钢印归位 + 组装 fullMessages ─────────
    // 私聊与 3D 家园共用本地语境分析：它告诉主模型“这句话此刻在做什么”，
    // 不指定具体记忆答案、不改变角色人格，也不进入其他 App 的专属写作提示。
    if (isChatConversationEntry(input.recallEntryPoint)) {
        volatileTail += renderSmartContextGuidance(recallTrace, false, char.name);
        if (char.chatCollaborationEnabled) {
            volatileTail += await prepare('collaboration',()=>loadCollaborationFileCabinetBlock(
                char.id,
                chronologicalHistory,
                userProfile?.name || '用户',
            ));
        }
    }

    // 「关于对方的表达」+「回到你自己」必须是易变尾段的最后内容：修复旧版把双语/HTML/
    // 思考链/点单块拼在钢印之后、模型开口前最后读到的是格式说明书的问题。
    if (input.appPrompt) volatileTail += input.appPrompt.scene;
    volatileTail += parts.recencyTail;
    if (sarModuleBlock) volatileTail += sarModuleBlock;

    // 结构：[稳定 system] + [历史消息] + [易变状态 system] (+ 末尾 reminder)。
    // 稳定前缀不再包含分钟级时间戳等易变内容 → 支持前缀缓存的中转能跨轮命中；
    // 易变状态贴着生成点注入，时间/情绪/日程反而拿到最强 recency 注意力。
    // 注意：即时对话的 worker 端情绪评估把 messages[0] 当 system、messages[1..]
    // 展平为对话历史 —— 易变尾段会以「[系统]: …」行出现在历史末尾，信息不丢。
    if(input.homePhoneContext) volatileTail += `\n\n${input.homePhoneContext}`;
    // 只給私聊主請求的純文字回覆。雙語、HTML、SAR 與指定語種的語音各有輸出格式與語言約定，不追加；
    // 回傳的 systemPrompt 供情緒評估（JSON）使用，也不帶這句。雲端評估直接讀 messages[0]，
    // 所以 Worker 會代跑評估的那一輪不追加，主回覆沿用 systemPrompt 既有的語言約定。
    const plainChatReply = input.recallEntryPoint === 'chat_app' && !input.appPrompt && !input.workerEvaluatesEmotion
        && !bilingualActive && !htmlActive && !sarEnvelopeActive && !sarModuleBlock
        && !(char.chatVoiceEnabled && char.chatVoiceLang);
    let fullMessages: Array<{ role: string; content: any }> = [
        { role: 'system', content: plainChatReply ? `${systemPrompt}\n\n${TAIWAN_CHAT_REPLY_RULE}` : systemPrompt },
        ...messagesWithWorldbookDepth,
        { role: 'system', content: volatileTail },
    ];
    if (bilingualActive) {
        fullMessages.push({
            role: 'system',
            content: sarEnvelopeActive
                ? `[Reminder: 最外层输出 <SAR_MODULE_OUTPUT>；CHAR_TRUE 和 CHAR_SURFACE 内的每个气泡都分别使用完整的 <翻译><原文>...</原文><译文>...</译文></翻译>，原文/译文语义一致，一句一个标签。]`
                : BILINGUAL_TAIL_REMINDER,
        });
    }
    if (mcpChatActive && !input.timelyByWorker) {
        fullMessages.push({ role: 'system', content: MCP_TAIL_REMINDER });
    }
    if (sarModuleBlock && !input.appPrompt) {
        fullMessages.push({
            role: 'system',
            content: '[SAR MODULE REMINDER: 模块是角色在彼方能感知、能记得的外来装置，不是幕后文风要求；CHAR_TRUE 必须包含角色对异常的当下反应，不能若无其事。生效时最终只输出 <SAR_MODULE_OUTPUT> 容器。聊天的 CHAR_TRUE / CHAR_SURFACE 必须逐气泡对齐；纯括号动作原位逐字复制，禁止删泡、合并或新增气泡。内置翻译要在两字段中分别保留完整翻译标签；语音要保留 <语音>/<字幕> 结构并同步改写口播与字幕；“日文（中文翻译）”一类同泡格式不可把括号译文误判成动作。真实语义写 CHAR_TRUE，临时外显写 CHAR_SURFACE，用户外显写 USER_SURFACE，不得把外显当作内心。]',
        });
    }

    if (sarModulePlan?.user?.phase === 'active') {
        fullMessages.push({ role: 'system', content: buildSARUserSurfaceRequest(
            selectSARUserSurfaceTargets(input.historyMsgs, char.id, sarModulePlan.user),
        ) });
    }

    // ChatApp refreshes this same block inside its tool loop. Home has one request,
    // so take the same task/receipt snapshot here, before the live-state tail.
    let amsg2ExpiredNoticeIds: string[] | undefined;
    let volatileTailIndex = 1 + messagesWithWorldbookDepth.length;
    if (input.recallEntryPoint === 'home_3d' && char.activeMsg2Config?.enabled) {
        await prepare('tasks',async()=>{
        const { isAmsg2GlobalReady } = await import('./amsg2ToolBridge');
        if (await isAmsg2GlobalReady()) {
            const { collectAmsg2TaskContext, buildAmsg2TaskContextText, insertAmsg2TaskContextBlock } = await import('./amsg2TaskContext');
            let text: string;
            try {
                const tasks = await collectAmsg2TaskContext(char, userProfile.name);
                text = tasks.text;
                amsg2ExpiredNoticeIds = tasks.expiredIds;
            } catch (error) {
                console.warn('[Home context] 作废回执读取失败，本轮保留进行中任务', error);
                const { getPendingTasks } = await import('./amsg2Tasks');
                const { resolveCharTimeZone } = await import('./timezone');
                const now = Date.now();
                text = buildAmsg2TaskContextText(getPendingTasks(char.activeMsg2Config, now), [], now, resolveCharTimeZone(char), undefined, userProfile.name);
            }
            fullMessages = insertAmsg2TaskContextBlock(fullMessages, { role: 'system', content: text }, volatileTailIndex);
            volatileTailIndex++;
        }
        });
    }
    input.signal?.throwIfAborted();

    if (!input.appPrompt || input.recallEntryPoint === 'home_3d') {
        const {homeVisitPrompt}=await import('./homeVisits');
        const visits=await homeVisitPrompt(char);
        if(visits)fullMessages.push({role:'system',content:visits});
        input.signal?.throwIfAborted();
    }
    // Dev 开关：多条 system 合并成开头一条，A/B 对照中转适配层对多 system 的计量行为。
    let finalMessages = fullMessages;
    if (isSystemMessageMergeEnabled()) {
        finalMessages = mergeSystemMessages(fullMessages);
        console.warn(`[DevDebug] Merge system messages: ${fullMessages.length} → ${finalMessages.length} messages (system ${fullMessages.length - finalMessages.length + 1} → 1).`);
    }

    return {
        // 返回给情绪评估 / 调试查看器的仍是"完整拼接"——信息与主 API 完全一致，
        // 只是主 API 的实际消息结构把易变尾段放在历史之后（见上）。
        systemPrompt: systemPrompt + volatileTail,
        cleanedApiMessages: messagesWithWorldbookDepth,
        fullMessages: finalMessages,
        // 合并开关开着时多条 system 被并进开头一条，下标失去意义 → 交出 -1，调用方退回贴尾。
        volatileTailIndex: finalMessages === fullMessages ? volatileTailIndex : -1,
        amsg2ExpiredNoticeIds,
        recallTrace,
        palaceRecall: {
            memoryPalaceInjection: char.memoryPalaceInjection || '',
            roomPlatesInjection: char.roomPlatesInjection || '',
            trace: recallTrace,
            inputKey: palaceRecallInputKey(char, recentMsgsHint, userProfile?.name, input.recallQueryHint),
        },
        listenInviteSong: justInvitedToListen ? userListeningContext?.songName : undefined,
        flags: { bilingualActive, mcdActive, luckinActive, luckinChatActive, mcpChatActive, htmlActive, thinkingActive, sarModuleActive: !!sarModuleBlock, promptBuildSkipped: false },
    };
}
