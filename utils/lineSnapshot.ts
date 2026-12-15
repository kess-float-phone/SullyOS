// utils/lineSnapshot.ts
// LINE 快照：把 Worker 自己算不出来的东西在浏览器里算好，上传到 Worker 的 /line-snapshot，
// 再从 /line-sync 把 LINE 上的对话拉回来，写进 App 里跟夏以晝的私聊（source: 'line'）。
// 上传失败只记日志、绝不阻塞 App 打开；同步用 DB.saveMessageOnce 去重。
import { ContextBuilder } from './context';
import { resolveDialogueApi } from './characterApi';
import { loadCharacterContextMessages } from './chatContextRange';
import { getLastInnerState } from './emotionState';
import { getCachedUserHolidayReminder } from './userHolidays';
import { getUserLocationContext } from './userLocation';
import { DB } from './db';
import type { APIConfig, CharacterProfile, UserProfile } from '../types';
import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';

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
  char: CharacterProfile;
  user: { name: string; bio?: string };
  recentMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string; timestamp?: number; source?: string }>;
  dialogueApi?: { baseUrl?: string; model?: string; temperature?: number; maxTokens?: number };
  thinkingActive?: boolean;
  scheduleText?: string;
  anniversaryHint?: string;
  innerState?: string;
  holidayReminder?: string;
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
// 前端按 App 旧记录预筛会把只在 LINE 里出现的关键字条目漏掉；只去掉已停用的书省体积。 */
export const buildLineSnapshot = async (
  char: CharacterProfile,
  user: UserProfile,
  globalApi: APIConfig,
): Promise<LineSnapshotPayload> => {
  const [recent, scheduleText, anniversaryHint, locationContext] = await Promise.all([
    loadCharacterContextMessages(char).catch(() => []),
    ContextBuilder.buildCurrentScheduleContext(char).catch(() => ''),
    ContextBuilder.todayAnniversaryHint(char.id).catch(() => ''),
    getUserLocationContext(user.name, char.id, false).catch(() => ''),
  ]);
  const recentMessages = recent
    .filter(message => (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string' && message.content.trim())
    .slice(-RECENT_MESSAGE_LIMIT)
    // source 帶給 Worker：LINE 同步進來的對話要讓 Worker 那邊也認得出是 LINE 上說的
    // （App 這邊的 prompt 標記見 utils/chatPrompts buildMessageHistory）。
    // 沒有 source 的訊息不帶這個欄位（JSON 會直接省略，不佔體積）。
    .map(message => ({
      role: message.role as 'user' | 'assistant',
      content: message.content,
      timestamp: message.timestamp,
      ...(typeof message.metadata?.source === 'string' && message.metadata.source
        ? { source: message.metadata.source as string }
        : {}),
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
    char: {
      ...char,
      mountedWorldbooks: (char.mountedWorldbooks || []).filter(book => !book.disable),
    },
    user: { name: user.name, bio: user.bio },
    recentMessages,
    dialogueApi,
    thinkingActive: char.showThinkingChain === true,
    scheduleText,
    anniversaryHint,
    innerState,
    holidayReminder,
    locationContext,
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
  return { pulled: messages.length, saved };
};
