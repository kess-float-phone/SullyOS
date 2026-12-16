// utils/lineSnapshot.ts
// LINE 快照：把 Worker 自己算不出来的东西在浏览器里算好，上传到 Worker 的 /line-snapshot，
// 再从 /line-sync 把 LINE 上的对话拉回来，写进 App 里跟夏以晝的私聊（source: 'line'）。
// 上传失败只记日志、绝不阻塞 App 打开；同步用 DB.saveMessageOnce 去重。
//
// 快照白名单（2026-12-16）：上云的只有 Worker 实际读的栏位——角色绑定、
// 模型、已经公开给角色的召回／摘要材料、使用者自介。预设不含私聊原文与定位：
// recentMessages 只留 LINE 线程本身（source='line'，Worker 在 D1 已有一份），
// App 私聊原文不进快照；locationContext 根本不组。角色档也只投影白名单
// （见 buildLineSnapshotChar），不再整包 spread。
// 拉回来的 LINE 对话写进私聊后，顺手触发一次原生记忆检查（见 runLineMemoryBridge）。
import { ContextBuilder } from './context';
import { resolveDialogueApi } from './characterApi';
import { loadCharacterContextMessages } from './chatContextRange';
import { getLastInnerState } from './emotionState';
import { getCachedUserHolidayReminder } from './userHolidays';
import { DB } from './db';
import type { APIConfig, CharacterProfile, DialogueApiConfig, UserProfile } from '../types';
import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';
import type { EmbeddingConfig } from './memoryPalace/types';

/**
 * 快照裡的角色白名單（與 worker/line/src/types.ts LineCharacter 同形——
 * 只列 Worker 實際讀的欄位）。
 *
 * 過去這裡是 `{ ...char }` 整個角色檔原樣上雲，連同不該上雲的東西一起帶上去：
 * 角色對話 API 的 apiKey（Worker 收到後才在 index.ts 刪掉，是事後補救）、
 * emotionConfig 裡的舊版情緒 API key、appLock 開關、avatar 等 Worker
 * 根本不讀的欄位。現在只投影 Worker 讀的欄位；Worker 那邊要讀新欄位時，
 * 先改 worker/line/src/types.ts LineCharacter，再把欄位加進這裡。
 */
export interface LineSnapshotCharacter {
  id: string;
  name: string;
  description?: string;
  systemPrompt?: string;
  worldview?: string;
  mountedWorldbooks?: CharacterProfile['mountedWorldbooks'];
  refinedMemories?: Record<string, string>;
  memories?: CharacterProfile['memories'];
  activeMemoryMonths?: string[];
  impression?: unknown;
  selfInsights?: string[];
  buffInjection?: string;
  /** 只帶 enabled：舊版 emotionConfig.api 裡有 apiKey，絕不上雲。 */
  emotionConfig?: { enabled?: boolean };
  memoryPalaceEnabled?: boolean;
  memoryPalaceInjection?: string;
  roomPlatesInjection?: string;
  scheduleFeatureEnabled?: boolean;
  scheduleStyle?: string;
  timeAwarenessEnabled?: boolean;
  customTimezoneEnabled?: boolean;
  customTimezone?: string;
  userPersona?: CharacterProfile['userPersona'];
  homeDefinition?: CharacterProfile['homeDefinition'];
  home3D?: unknown;
  showThinkingChain?: boolean;
  /** 只帶 baseUrl／model／temperature／maxTokens：apiKey 絕不上雲，
   *  Worker 用自己的 JUZI_API_KEY。 */
  dialogueApi?: { baseUrl?: string; model?: string; temperature?: number; maxTokens?: number };
}

/** 角色檔投影成快照白名單。世界書一樣只留未停用的（見 buildLineSnapshot 註解）。 */
export function buildLineSnapshotChar(char: CharacterProfile): LineSnapshotCharacter {
  const dialogueApi = char.dialogueApi
    ? {
        baseUrl: char.dialogueApi.baseUrl || undefined,
        model: char.dialogueApi.model || undefined,
        temperature: typeof char.dialogueApi.temperature === 'number' ? char.dialogueApi.temperature : undefined,
        maxTokens: typeof char.dialogueApi.maxTokens === 'number' ? char.dialogueApi.maxTokens : undefined,
      }
    : undefined;
  return {
    id: char.id,
    name: char.name,
    description: char.description,
    systemPrompt: char.systemPrompt,
    worldview: char.worldview,
    mountedWorldbooks: (char.mountedWorldbooks || []).filter(book => !book.disable),
    refinedMemories: char.refinedMemories,
    memories: char.memories,
    activeMemoryMonths: char.activeMemoryMonths,
    impression: char.impression,
    selfInsights: char.selfInsights,
    buffInjection: char.buffInjection,
    emotionConfig: char.emotionConfig ? { enabled: char.emotionConfig.enabled } : undefined,
    memoryPalaceEnabled: char.memoryPalaceEnabled,
    memoryPalaceInjection: char.memoryPalaceInjection,
    roomPlatesInjection: char.roomPlatesInjection,
    scheduleFeatureEnabled: char.scheduleFeatureEnabled,
    scheduleStyle: char.scheduleStyle,
    timeAwarenessEnabled: char.timeAwarenessEnabled,
    customTimezoneEnabled: char.customTimezoneEnabled,
    customTimezone: char.customTimezone,
    userPersona: char.userPersona,
    homeDefinition: char.homeDefinition,
    home3D: char.home3D,
    showThinkingChain: char.showThinkingChain,
    dialogueApi,
  };
}

/** 与 worker/line/src/types.ts LineSnapshot 同形的 JSON（version 1）。 */
export interface LineSnapshotPayload {
  version: 1;
  characterId: string;
  snapshotVersion: number;
  uploadedAt: number;
  /** 快照格式版本（2026-12-16 引入）：1 = 含 schemaVersion/snapshotId/revision/contentHash/generatedAt。 */
  schemaVersion: 1;
  /** 穩定快照 ID（每角色一個）：`line:<characterId>`。 */
  snapshotId: string;
  /** 內容修訂號：內容雜湊與上次已同步的不同時 +1，相同時不變。 */
  revision: number;
  /** 內容雜湊（排除 generatedAt/snapshotId/revision/uploadedAt 等每次都變的欄位）。 */
  contentHash: string;
  /** 生成時間（ms epoch；uploadedAt 與它相同，留著是為了相容舊 Worker）。 */
  generatedAt: number;
  char: LineSnapshotCharacter;
  user: { name: string; bio?: string };
  /**
   * LINE 線程本身（source='line' 的訊息，Worker 在 D1 已有一份）：Worker
   * 回覆時要靠它接續上下文。App 私聊原文預設不進快照（白名單，見
   * buildLineSnapshot）；要讓 Worker 看到 App 那邊的上下文，必須由使用者
   * 另外明確授權，不在本函式裡偷帶。
   */
  recentMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string; timestamp?: number; source?: string }>;
  dialogueApi?: { baseUrl?: string; model?: string; temperature?: number; maxTokens?: number };
  thinkingActive?: boolean;
  scheduleText?: string;
  anniversaryHint?: string;
  innerState?: string;
  holidayReminder?: string;
  /** 定位預設不進快照（白名單）：欄位留在型別裡是為了與 Worker 的
   *  LineSnapshot 同形，App 端永遠不填。Worker 讀不到就跳過定位段落。 */
  locationContext?: string;
  deviceTimeZone?: string;
  memoryPalaceInjection?: string;
  recallSummary?: string;
  lastInteractionTs?: number;
}

/** 同步水位（localStorage）：只在後端 ACK 之後更新，絕不在上傳前寫。 */
export const LINE_SNAPSHOT_SYNC_META_KEY = 'sully_line_snapshot_sync_v1';

export interface LineSnapshotSyncMeta {
  /** 上次成功同步的內容雜湊。 */
  lastContentHash: string;
  /** 上次成功同步的修訂號。 */
  lastRevision: number;
  /** 上次成功同步的時間（ms epoch）。 */
  lastSyncedAt: number;
  /** 上次成功同步時的狀態指紋（見 utils/lineSnapshotSync）：指紋不變就不重推。 */
  lastFingerprint?: string;
}

export function readLineSnapshotSyncMeta(): LineSnapshotSyncMeta {
  try {
    if (typeof localStorage === 'undefined') return { lastContentHash: '', lastRevision: 0, lastSyncedAt: 0 };
    const raw = localStorage.getItem(LINE_SNAPSHOT_SYNC_META_KEY);
    if (!raw) return { lastContentHash: '', lastRevision: 0, lastSyncedAt: 0 };
    const parsed = JSON.parse(raw) as Partial<LineSnapshotSyncMeta>;
    return {
      lastContentHash: typeof parsed.lastContentHash === 'string' ? parsed.lastContentHash : '',
      lastRevision: Number.isSafeInteger(parsed.lastRevision) && (parsed.lastRevision as number) >= 0 ? parsed.lastRevision as number : 0,
      lastSyncedAt: Number.isSafeInteger(parsed.lastSyncedAt) && (parsed.lastSyncedAt as number) >= 0 ? parsed.lastSyncedAt as number : 0,
      lastFingerprint: typeof parsed.lastFingerprint === 'string' ? parsed.lastFingerprint : undefined,
    };
  } catch {
    return { lastContentHash: '', lastRevision: 0, lastSyncedAt: 0 };
  }
}

/**
 * 後端 ACK 之後才呼叫：把這次同步的雜湊／修訂號／時間寫進水位。
 * 呼叫方是 uploadCurrentLineSnapshot（上傳成功後），不要在別處先寫。
 * fingerprint 由 SnapshotSyncService 傳進來（指紋不變就不重推的依據）。
 */
export function recordLineSnapshotSynced(contentHash: string, revision: number, fingerprint?: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const previous = readLineSnapshotSyncMeta();
    localStorage.setItem(LINE_SNAPSHOT_SYNC_META_KEY, JSON.stringify({
      lastContentHash: contentHash,
      lastRevision: revision,
      lastSyncedAt: Date.now(),
      lastFingerprint: fingerprint ?? previous.lastFingerprint,
    } satisfies LineSnapshotSyncMeta));
  } catch { /* 水位寫不進去不影響本次同步，下次會再推一次。 */ }
}

/**
 * 穩定序列化：遞迴排序 key、跳過 undefined，保證同一份內容每次算出同一個字串。
 * 只給內容雜湊用，不做通用 JSON（不處理循環引用——快照內容沒有循環引用）。
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}

/**
 * 內容雜湊：非加密用途（只做「內容變了沒有」的比對），FNV-1a 32 位。
 * 雜湊的輸入排除每次都變的欄位（generatedAt / snapshotId / revision /
 * uploadedAt / version / snapshotVersion / lastInteractionTs），否則每次
 * 上傳都會被判定為「變了」。lastInteractionTs 沒訊息時就是 Date.now()，
 * 純時間噪音；有訊息時 recentMessages 已經能反映內容變化。
 */
export function computeLineSnapshotContentHash(content: Omit<LineSnapshotPayload, 'version' | 'snapshotVersion' | 'uploadedAt' | 'schemaVersion' | 'snapshotId' | 'revision' | 'contentHash' | 'generatedAt' | 'lastInteractionTs'>): string {
  const text = stableStringify(content);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export interface LineSyncMessage {
  role: 'user' | 'assistant';
  content: string;
  source: string;
  lineEventId: string | null;
  lineUserId: string | null;
  createdAt: number;
}

const RECENT_MESSAGE_LIMIT = 30;

/** 组装快照。世界书不过滤关键字：关键字要由 Worker 拿 LINE 那句新消息现匹配，
// 前端按 App 旧记录预筛会把只在 LINE 里出现的关键字条目漏掉；只去掉已停用的书省体积。
// 白名单（2026-12-16）：recentMessages 只留 LINE 线程（source='line'），
// App 私聊原文不进快照；定位不组（locationContext 永遠不填）。 */
export const buildLineSnapshot = async (
  char: CharacterProfile,
  user: UserProfile,
  globalApi: APIConfig,
): Promise<LineSnapshotPayload> => {
  const [recent, scheduleText, anniversaryHint] = await Promise.all([
    loadCharacterContextMessages(char).catch(() => []),
    ContextBuilder.buildCurrentScheduleContext(char).catch(() => ''),
    ContextBuilder.todayAnniversaryHint(char.id).catch(() => ''),
  ]);
  // 只留 LINE 線程：這些訊息本來就是 Worker 經 webhook 收到、寫回 outbox 的，
  // Worker 在 D1 已有一份，快照裡再帶一次只是為了讓它回覆時接續上下文。
  // 沒有 source（App 私聊原文）的一律不進快照。
  const recentMessages = recent
    .filter(message => (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string' && message.content.trim())
    .filter(message => message.metadata?.source === 'line')
    .slice(-RECENT_MESSAGE_LIMIT)
    // source 帶給 Worker：LINE 同步進來的對話要讓 Worker 那邊也認得出是 LINE 上說的
    // （App 這邊的 prompt 標記見 utils/chatPrompts buildMessageHistory）。
    .map(message => ({
      role: message.role as 'user' | 'assistant',
      content: message.content,
      timestamp: message.timestamp,
      source: 'line' as const,
    }));
  const lastInteractionTs = recentMessages.length ? recentMessages[recentMessages.length - 1].timestamp : Date.now();
  // 对话 API 取角色→全局的解析结果；apiKey 绝不上云，Worker 用自己的 JUZI_API_KEY。
  const effective = resolveDialogueApi(globalApi, char);
  const dialogueApi = {
    baseUrl: effective.baseUrl || undefined,
    model: effective.model || undefined,
    temperature: typeof effective.temperature === 'number' ? effective.temperature : undefined,
    maxTokens: typeof effective.maxTokens === 'number' ? effective.maxTokens : undefined,
  };
  let innerState = '';
  try { innerState = getLastInnerState(char.id) || ''; } catch { /* localStorage 不可用时留空 */ }
  let holidayReminder = '';
  try { holidayReminder = getCachedUserHolidayReminder(user.name) || ''; } catch { /* 留空 */ }
  let deviceTimeZone = '';
  try { deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* 留空 */ }
  const generatedAt = Date.now();
  const content = {
    characterId: char.id,
    char: buildLineSnapshotChar(char),
    user: { name: user.name, bio: user.bio },
    recentMessages,
    dialogueApi,
    thinkingActive: char.showThinkingChain === true,
    scheduleText,
    anniversaryHint,
    innerState,
    holidayReminder,
    // locationContext：白名單——預設不帶定位，欄位直接不組（Worker 讀不到就跳過）。
    deviceTimeZone,
    memoryPalaceInjection: char.memoryPalaceInjection || '',
    recallSummary: '',
    lastInteractionTs,
  };
  // 版本欄位：雜湊只算內容，修訂號只看「內容跟上次已同步的是不是同一份」。
  // 注意 revision 讀的是水位（上次後端 ACK 的），不是「這次有沒有組出來」——
  // 上傳失敗不寫水位，下次內容不變時 revision 不會亂跳。
  // lastInteractionTs 不進雜湊：沒訊息時它就是 Date.now()，每次組都不一樣。
  const { lastInteractionTs: _lastInteractionTs, ...hashableContent } = content;
  const contentHash = computeLineSnapshotContentHash(hashableContent);
  const meta = readLineSnapshotSyncMeta();
  const revision = meta.lastContentHash === contentHash ? meta.lastRevision : meta.lastRevision + 1;
  return {
    version: 1,
    snapshotVersion: 1,
    uploadedAt: generatedAt,
    schemaVersion: 1,
    snapshotId: `line:${char.id}`,
    revision,
    contentHash,
    generatedAt,
    ...content,
  };
};

/** 上传快照到 Worker。成功回 true；失败抛错（调用方只提示，不阻塞）。 */
export const uploadLineSnapshot = async (
  config: LineChannelConfig,
  snapshot: LineSnapshotPayload,
): Promise<boolean> => {
  const headers = lineAuthHeaders(config);
  if (!config.workerUrl.trim() || !headers) throw new Error('请先填 Worker 地址和 LINE_WORKER_TOKEN');
  const res = await fetch(`${config.workerUrl.trim().replace(/\/+$/, '')}/line-snapshot`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`快照上传失败（${res.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`);
  }
  return true;
};

/** 一步到位：组装＋上传当前角色的快照。成功后才写同步水位（见 recordLineSnapshotSynced）。 */
export const uploadCurrentLineSnapshot = async (
  config: LineChannelConfig,
  char: CharacterProfile,
  user: UserProfile,
  globalApi: APIConfig,
): Promise<boolean> => {
  const snapshot = await buildLineSnapshot(char, user, globalApi);
  const ok = await uploadLineSnapshot(config, snapshot);
  if (ok) recordLineSnapshotSynced(snapshot.contentHash, snapshot.revision);
  return ok;
};

/** 從 Worker 拉回 LINE 對話，寫進 App 私聊；按 line 事件去重，重复拉取不产生重复消息。
 * Delta-only：預設用本機水位（上次成功拉回的最新 createdAt）當 since，只拉新的；
 * 傳 since=0 可以強制整段重拉（去重仍由 saveMessageOnce 保證）。拉取失敗不動水位，
 * 下次打開 App 會從同一個水位重試，不會漏訊息。 */
export const LINE_SYNC_WATERMARK_KEY = 'sully_line_sync_watermark_v1';

export function getLineSyncWatermark(characterId: string): number {
  try {
    if (typeof localStorage === 'undefined' || !characterId) return 0;
    const raw = localStorage.getItem(LINE_SYNC_WATERMARK_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const value = parsed[characterId];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

/** 只往前推水位（舊的 createdAt 不會把它拉回去）。 */
function recordLineSyncWatermark(characterId: string, createdAt: number): void {
  try {
    if (typeof localStorage === 'undefined' || !characterId || !Number.isFinite(createdAt) || createdAt <= 0) return;
    const raw = localStorage.getItem(LINE_SYNC_WATERMARK_KEY);
    const parsed: Record<string, unknown> = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const previous = typeof parsed[characterId] === 'number' ? (parsed[characterId] as number) : 0;
    if (createdAt <= previous) return;
    parsed[characterId] = createdAt;
    localStorage.setItem(LINE_SYNC_WATERMARK_KEY, JSON.stringify(parsed));
  } catch { /* 水位寫不進去不影響本次拉取，下次會從舊水位重拉、去重保證不重複。 */ }
}

/** 記憶宮殿全域設定（localStorage `os_memory_palace_config`，與
 *  utils/activeMsgRuntime.ts、utils/memoryPalace/pipeline.ts 同一個 key；
 *  正式的 key 常數在 utils/apiSlots.ts MEMORY_PALACE_STORAGE_KEY）。 */
interface StoredMemoryPalaceConfig {
  embedding?: { baseUrl?: string; apiKey?: string; model?: string; dimensions?: number };
  lightLLM?: { baseUrl?: string; apiKey?: string; model?: string; presetId?: string };
}

function readStoredMemoryPalaceConfig(): StoredMemoryPalaceConfig | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem('os_memory_palace_config');
    if (!raw) return undefined;
    return JSON.parse(raw) as StoredMemoryPalaceConfig;
  } catch {
    return undefined;
  }
}

/**
 * 記憶橋（LINE → 原生記憶管線）：LINE 對話寫進私聊後，跑一次原生記憶檢查，
 * 讓 LINE 上說的話也能進記憶宮殿的提取／歸檔（App 仍是唯一的記憶生成端，
 * 流程與 useChatAI 回覆後、activeMsgRuntime push 尾段、homeMemoryPostHook
 * 的觸發模式相同）。
 *
 * 為什麼是「直接呼叫」而不是「掛一個 pending 旗標」：引擎裡本來就沒有
 * pending-check 旗標這種東西，也沒有任何迴圈會去消費它；唯一會跑
 * processNewMessages 的就是各入口在回覆後直接呼叫。這裡沿用同一模式。
 * 「標記待檢查」由兩件事合起來做：
 *  - saveMessageOnce 在真正寫入時會清掉 `mp_lastMsgId_<charId>` 快取鏡像
 *    （見 utils/db.ts），管線下次讀水位線時會從 DB 重算，不會用舊快取跳過；
 *  - 這裡直接呼叫 processNewMessagesWithAutoArchive()，管線自己的
 *    hot-zone／buffer 閾值決定要不要真的做事（不夠條數就 skip，不調 LLM）。
 *
 * 觸發條件是「這次拉取成功」，不用 saved 計數判斷：saveMessageOnce
 * 重放也回傳既有 ID，saved 數不代表真的新寫了幾則。
 * fire-and-forget：跑在背景，同步結果不等它；內部絕不拋錯，記憶整理失敗
 * 只記 log，同步本身一定成功。Threads 不走這條私聊入口，不會經過這裡。
 *
 * 記憶模組用動態 import：lineSnapshot 是快照同步的靜態入口，
 * 靜態 import 記憶宮殿整條鏈會讓任何「真實 import lineSnapshot」
 * 的測試第一次轉換就超時（見 utils/lineSnapshotSync.test.ts 的註解）。
 * 橋只在拉取成功後才需要管線，動態載入不影響行為。
 */
async function runLineMemoryBridge(characterId: string): Promise<void> {
  try {
    const [char, user] = await Promise.all([
      DB.getCharacter(characterId),
      DB.getUserProfile().catch(() => null),
    ]);
    if (!char?.memoryPalaceEnabled) return;
    const mpConfig = readStoredMemoryPalaceConfig();
    const emb = mpConfig?.embedding;
    if (!emb?.baseUrl || !emb?.apiKey) return;
    const [{ resolveMemoryPalaceLlm, hasRunnableMemoryPalaceLlm }, { processNewMessagesWithAutoArchive }] = await Promise.all([
      import('./memoryPalace/pipeline'),
      import('./memoryPalace/autoArchive'),
    ]);
    const llm = resolveMemoryPalaceLlm(mpConfig?.lightLLM as Partial<DialogueApiConfig> | undefined);
    if (!hasRunnableMemoryPalaceLlm(llm)) return;
    // 第一個參數管線內部直接從 DB 讀，傳 []（與 homeMemoryPostHook /
    // MemoryPalaceApp 相同）；force=false：走原生 hot-zone／buffer 閾值，
    // 絕不逐則強制總結。
    await processNewMessagesWithAutoArchive([], char.id, char.name, emb as EmbeddingConfig, llm, user?.name || '', false);
  } catch (error) {
    console.warn('[LineMemoryBridge] 記憶整理失敗（同步不受影響）：', error instanceof Error ? error.message : String(error));
  }
}

export const syncLineMessages = async (
  config: LineChannelConfig,
  characterId: string,
  since?: number,
): Promise<{ pulled: number; saved: number }> => {
  const headers = lineAuthHeaders(config);
  if (!config.workerUrl.trim() || !headers) throw new Error('请先填 Worker 地址和 LINE_WORKER_TOKEN');
  if (!characterId) throw new Error('请先绑定角色');
  const cursor = since ?? getLineSyncWatermark(characterId);
  const url = `${config.workerUrl.trim().replace(/\/+$/, '')}/line-sync?characterId=${encodeURIComponent(characterId)}&since=${cursor}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`同步失败（${res.status}）`);
  const data = await res.json() as { messages?: LineSyncMessage[] };
  const messages = Array.isArray(data.messages) ? data.messages : [];
  let saved = 0;
  let maxCreatedAt = 0;
  for (const message of messages) {
    if (!message.content || (message.role !== 'user' && message.role !== 'assistant')) continue;
    const deliveryId = `line:${message.lineEventId || 'unknown'}:${message.role}`;
    const id = await DB.saveMessageOnce(deliveryId, {
      charId: characterId,
      role: message.role,
      type: 'text',
      content: message.content,
      timestamp: message.createdAt || Date.now(),
      metadata: { source: 'line', lineUserId: message.lineUserId, lineEventId: message.lineEventId, deliveryId },
    });
    if (id) saved += 1;
    if (Number.isFinite(message.createdAt) && (message.createdAt as number) > maxCreatedAt) maxCreatedAt = message.createdAt as number;
  }
  // 整批處理完才推水位：中途失敗不推，下次從舊水位重拉（去重保證不重複寫入）。
  if (maxCreatedAt > 0) recordLineSyncWatermark(characterId, maxCreatedAt);
  // 記憶橋：拉取成功就觸發一次原生記憶檢查（fire-and-forget，見 runLineMemoryBridge）。
  // 注意 saved 只是 saveMessageOnce 回傳 ID 的次數——重放也回傳既有 ID，所以
  // 不能用它判斷「真的新寫了幾則」；觸發條件只看「這次拉取成功」。
  void runLineMemoryBridge(characterId);
  return { pulled: messages.length, saved };
};
