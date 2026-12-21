// utils/lineSnapshot.ts
// LINE 快照：把 Worker 自己算不出来的东西在浏览器里算好，上传到 Worker 的 /line-snapshot，
// /line-sync 使用獨立的私訊收件匣與投遞收據。
//
// 快照白名单（2026-12-16）：上云的只有 Worker 实际读的栏位——角色绑定、
// 模型、已经公开给角色的召回／摘要材料、使用者自介。预设不含私聊原文与定位：
// 不回传 App / LINE 原文：历史 LINE 镜像没有可信的群聊／私聊归属。
// 位置不进快照（T-59／T-61：快照存在 Worker 的 D1）。角色档也只投影白名单
// （见 buildLineSnapshotChar），不再整包 spread。
import { ContextBuilder } from './context';
import { LINE_RECORD_CHANGED_EVENT } from './lineChatDisplay';
import { resolveDialogueApi } from './characterApi';
import { getLastInnerState } from './emotionState';
import { getCachedUserHolidayReminder } from './userHolidays';
import { applyLineNativeActions, parseLineNativeActions, readLineDiaryKind } from './lineNativeActions';
import { receive, expireReceipts, discardPendingLineMemoryReceipts, exportLineMemoryTombstones } from './lineReceipts';
import { isLineReplayFingerprint } from './lineMemoryBackup';
import type { APIConfig, ApiPreset, CharacterProfile, UserProfile } from '../types';
import { bindingVersion, lineAuthHeaders, loadLineChannel, type LineChannelConfig } from './lineChannel';
import { LineProviderSyncError, lineWorkerEndpoint, resolveLineProvider, safeLineHttpsUrl, syncLineProvider } from './lineProvider';
import { buildLineSnapshotChar, type LineSnapshotCharacter } from './lineSnapshotProjection';
import { buildWorldCognitionPrompt } from './worldCognition';
import { runLineMemoryBridge } from './lineMemoryBridge';
import { LINE_CUTOVER_PROTOCOL, hasLegacyLineMirror, lineImportLock, readLineLegacyCutover, sameCutover, sealLineLegacyMirrors } from './lineLegacyMigration';
import { SESSION_SPACE_ID } from './userSpaces';
export { buildLineSnapshotChar, type LineSnapshotCharacter } from './lineSnapshotProjection';
import { buildLineListeningNow, buildLineRecentListening, type LineListeningNow, type LineRecentListening } from './lineListeningNow';
import { buildLineWeather, buildLineWeatherSource, type LineWeather, type LineWeatherSource } from './lineWeather';
import { buildLineScheduleBoundaries } from './lineScheduleBoundaries';
import {
  importLineOutbox,
  isLineOutboxCursor,
  recordLineImportCursor,
  type LineOutboxCursor,
  type LineOutboxImportRow,
  type LineOutboxPage,
} from './lineOutboxImport';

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
  /** 保留協議欄位，App 預設不回傳任何聊天原文。 */
  recentMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string; timestamp?: number; source?: string }>;
  dialogueApi?: { baseUrl?: string; model?: string; temperature?: number; maxTokens?: number };
  thinkingActive?: boolean;
  scheduleText?: string;
  /** T-56：今天原生日程各段的開始時刻（ms），Worker 用來決定角色「正在做」的事到幾點；沒有日程就不帶。 */
  scheduleBoundaries?: number[];
  anniversaryHint?: string;
  innerState?: string;
  holidayReminder?: string;
  deviceTimeZone?: string;
  memoryPalaceInjection?: string;
  recallSummary?: string;
  /** Hashes only, never text: the LINE quotes this space deleted or excluded, keyed as
   *  lineReceipts keys them, so the Worker leaves those turns out of the owner 1:1 history. */
  replayTombstones?: string[];
  /** Owner 1:1 only: the most important palace nodes created after the LINE cutover. The Worker re-checks the cutover. */
  ownerDmPalace?: OwnerDmPalaceNode[];
  lastInteractionTs?: number;
  /** 世界認知（T-27）：同一份設定在瀏覽器預算的各場景片段（LINE 私訊／LINE 群聊／
   *  Threads 公開），Worker 原樣拼入、不各平台重設。開關預設關：關閉時不組此欄位。 */
  worldCognitionText?: { linePrivate?: string; lineGroup?: string; threadsPublic?: string };
  /** T-36：她此刻在 App 放的歌（沒在放就不帶）。Worker 只拼進她本人的 1 對 1 私訊。 */
  listeningNow?: LineListeningNow;
  /** 最近三天在 App 放過的歌（沒有就不帶）。Worker 只拼進她本人的 1 對 1 私訊。 */
  recentListening?: LineRecentListening[];
  /** T-01-2：本機接好的日記本（沒接就不帶）。Worker 只在她本人的 1 對 1 私訊教角色寫日記。 */
  diaryKind?: 'notion' | 'feishu';
  /** T-58：原生天氣感知算好的這個角色的天氣（關著、沒城市或取不到就不帶）。Worker 只拼進她本人的 1 對 1，過期不提。 */
  weatherText?: LineWeather;
  /** T-58 補強：天氣感知開著時的城市與免費源（不含 Key）。weatherText 過期後 Worker 用它自己取、快取在 D1。 */
  weatherSource?: LineWeatherSource;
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

/** 世界書不預篩關鍵字，讓 Worker 能用當前 LINE 輸入匹配。
 * 原文不從 App 上傳：舊 outbox 只有 sender user ID，擁有者也能在群組發言。
 * 將來如需多輪 LINE 上下文，應在 Worker 內按可信房間和收件者讀取已送出原文。 */
export type OwnerDmPalaceNode = { content: string; createdAt: number; importance: number };
export const OWNER_DM_PALACE_LIMIT = 8;

/**
 * Read-only: the existing palace nodes of this character with the highest importance, created
 * after the LINE cutover. No recall, no model call. Derived, summarized or imported nodes and
 * nodes whose own date can't be shown to be after the cutover stay out.
 */
export async function readOwnerDmPalaceNodes(char: CharacterProfile): Promise<OwnerDmPalaceNode[]> {
  if (!char.memoryPalaceEnabled) return [];
  const cutover = await readLineLegacyCutover(char.id);
  if (!cutover || !Number.isSafeInteger(cutover.cutoff)) return [];
  const cutoverDay = new Intl.DateTimeFormat('en-CA').format(cutover.cutoff);
  const now = Date.now();
  const { MemoryNodeDB } = await import('./memoryPalace/db');
  return (await MemoryNodeDB.getByCharId(char.id))
    .filter(node => typeof node.content === 'string' && node.content.trim() !== ''
      && Number.isFinite(node.createdAt) && node.createdAt > cutover.cutoff && node.createdAt <= now
      && Number.isFinite(node.importance)
      && (node.origin ?? 'extraction') === 'extraction' && !node.sourceId && !node.isBoxSummary && !node.legacyCsy
      && !(node.relativeTimeAnchor && !(node.relativeTimeAnchor.dateKey >= cutoverDay)))
    .sort((a, b) => b.importance - a.importance || b.createdAt - a.createdAt)
    .slice(0, OWNER_DM_PALACE_LIMIT)
    .map(node => ({ content: node.content, createdAt: node.createdAt, importance: node.importance }));
}

/** Deleted and still-excluded LINE quotes, from the same tombstones the backup exports.
 *  A read failure throws: uploading without them would let deleted turns back into a prompt. */
export async function readLineReplayTombstones(): Promise<string[]> {
  const replay = (await exportLineMemoryTombstones())?.replay;
  if (!replay) return [];
  return [...new Set([...replay.deleted, ...replay.decisions.filter(d => d[2]).map(d => d[0])])].sort();
}

export const buildLineSnapshot = async (
  char: CharacterProfile,
  user: UserProfile,
  globalApi: APIConfig,
  presets?: readonly ApiPreset[],
  tombstones?: string[],
  palace?: OwnerDmPalaceNode[],
  listening: LineListeningNow | undefined = buildLineListeningNow(char.id),
  diaryKindIn?: 'notion' | 'feishu' | null,
  weatherIn?: LineWeather | null,
  scheduleIn?: number[] | null,
  recentListening: LineRecentListening[] = buildLineRecentListening(char.id),
): Promise<LineSnapshotPayload> => {
  const diaryKind = diaryKindIn === undefined ? readLineDiaryKind() : diaryKindIn ?? undefined;
  const [scheduleText, anniversaryHint, replayTombstones, ownerDmPalace, weatherText, scheduleBoundaries] = await Promise.all([
    ContextBuilder.buildCurrentScheduleContext(char).catch(() => ''),
    ContextBuilder.todayAnniversaryHint(char.id).catch(() => ''),
    tombstones ?? readLineReplayTombstones(),
    palace ?? readOwnerDmPalaceNodes(char),
    weatherIn === undefined ? buildLineWeather(char.id, undefined, char.ownWeather) : weatherIn ?? undefined,
    scheduleIn === undefined ? buildLineScheduleBoundaries(char) : scheduleIn ?? undefined,
  ]);
  const recentMessages: LineSnapshotPayload['recentMessages'] = [];
  const lastInteractionTs = Date.now();
  // Snapshot carries non-secret model metadata only. Credentials have their own route.
  const effective = resolveDialogueApi(globalApi, char, undefined, presets);
  const dialogueApi = {
    baseUrl: safeLineHttpsUrl(effective.baseUrl || '') ? effective.baseUrl : undefined,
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
  const weatherSource = buildLineWeatherSource(char.id, undefined, char.ownWeather);
  const generatedAt = Date.now();
  const content = {
    characterId: char.id,
    // A cached recall may include private LINE imports. Never send it back to a shared prompt.
    char: buildLineSnapshotChar({ ...char, roomPlatesInjection:'', memoryPalaceInjection: '', memories:
      char.memories?.filter(m => m.mood !== 'palace') }),
    user: { name: user.name, bio: user.bio },
    recentMessages,
    dialogueApi,
    thinkingActive: char.showThinkingChain === true,
    scheduleText,
    anniversaryHint,
    innerState,
    holidayReminder,
    // 位置不組：快照存 D1，T-61 只允許不留存的單次位置，現在沒有這種路徑（T-59）。
    deviceTimeZone,
    memoryPalaceInjection: '',
    recallSummary: '',
    replayTombstones,
    ...(ownerDmPalace.length ? { ownerDmPalace } : {}),
    ...(listening ? { listeningNow: listening } : {}),
    ...(recentListening.length ? { recentListening } : {}),
    ...(diaryKind ? { diaryKind } : {}),
    ...(weatherText ? { weatherText } : {}),
    ...(weatherSource ? { weatherSource } : {}),
    ...(scheduleBoundaries ? { scheduleBoundaries } : {}),
    // 世界認知開關開啟才帶片段；關閉時 undefined、快照與現行一致。
    worldCognitionText: (() => {
      const linePrivate = buildWorldCognitionPrompt(char.worldCognition, 'line-private');
      if (!linePrivate) return undefined;
      return {
        linePrivate,
        lineGroup: buildWorldCognitionPrompt(char.worldCognition, 'line-group') || undefined,
        threadsPublic: buildWorldCognitionPrompt(char.worldCognition, 'threads-public') || undefined,
      };
    })(),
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
  if (config.characterId !== snapshot.characterId || snapshot.char.id !== snapshot.characterId)
    throw new LineProviderSyncError('LINE 角色與快照不一致');
  const endpoint = lineWorkerEndpoint(config.workerUrl, 'line-snapshot');
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(snapshot),
      credentials: 'omit', cache: 'no-store', redirect: 'error',
    });
  } catch {
    throw new LineProviderSyncError('快照上傳失敗：無法連線到已綁定的 Worker');
  }
  if (!res.ok) throw new LineProviderSyncError(`快照上传失败（${res.status}）`);
  const receipt: unknown = await res.json().catch(() => null);
  if (!receipt || typeof receipt !== 'object' || !('ok' in receipt) || receipt.ok !== true
      || !('characterId' in receipt) || receipt.characterId !== snapshot.characterId) {
    throw new LineProviderSyncError('快照上傳失敗：Worker 未確認此角色綁定');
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
  if (ok) {
    recordLineSnapshotSynced(snapshot.contentHash, snapshot.revision);
    const selected = resolveLineProvider(globalApi, char);
    const isCurrent = () => {
      const live = loadLineChannel();
      return live.enabled === config.enabled && live.workerUrl === config.workerUrl.trim().replace(/\/+$/, '')
        && live.token === config.token.trim() && live.characterId === char.id;
    };
    if (!isCurrent()) throw new LineProviderSyncError('LINE 綁定已變更，未傳送模型設定');
    await syncLineProvider({ ...config, characterId: char.id }, config.enabled ? selected.provider : null, { force: true, isCurrent });
    if (config.enabled && selected.issue) throw new LineProviderSyncError(selected.issue);
  }
  return ok;
};

const legacyProtocol = 'owner-text-v1';

/** 這台裝置還沒保存舊 LINE 紀錄，而 Worker 已過切換時間：先保存再同步。 */
class LegacySealNeeded extends Error {}

/**
 * 把舊版拉回私聊的 LINE 副本原樣搬到唯讀保存區（同一筆資料庫交易，失敗就全部不動）。
 * 期間鎖住這個角色的記憶整理，跨分頁也只有一邊能做，所以不需要她先開手動維護。
 */
export async function migrateLegacyLineMirrors(config: LineChannelConfig, characterId: string) {
  const { lockMemoryForTurnRevision } = await import('./memoryPalace/pipeline');
  const headers = lineAuthHeaders(config);
  const url = config.workerUrl.trim().replace(/\/+$/, '');
  if (!headers || !safeLineHttpsUrl(url) || !navigator.locks)
    throw Error('需使用安全連線及支援跨分頁鎖的瀏覽器');
  const binding = bindingVersion();
  const current = () => {
    const live = loadLineChannel();
    return config.enabled && live.enabled && live.characterId === characterId &&
      live.workerUrl === url && live.token === config.token.trim() && bindingVersion() === binding;
  };
  if (!current()) throw Error('LINE 綁定已變更，或 LINE 已停用；沒有改動本機資料');
  return navigator.locks.request(lineImportLock(SESSION_SPACE_ID, characterId), async () => {
    const unlock = lockMemoryForTurnRevision(characterId);
    if (!unlock) throw Error('正在整理記憶，尚未移動任何舊資料');
    try {
      const query = new URLSearchParams({ characterId, memory: LINE_CUTOVER_PROTOCOL });
      const started = performance.now();
      const request = await fetch(`${url}/line-sync/binding?${query}`, { headers, cache:'no-store', redirect:'error' });
      if (!request.ok) throw Error(request.status === 409
        ? 'LINE Worker 沒有設定切換時間（LINE_MEMORY_CUTOVER_MS），沒有改動本機資料'
        : request.status === 403
        ? 'LINE Worker 的切換時間不是有效的 13 位毫秒時間戳，或綁定尚未啟用（403），沒有改動本機資料'
        : `Worker 尚未準備好遷移（${request.status}），沒有改動本機資料`);
      const body = await request.json();
      if (body?.ok !== true || body.protocol !== LINE_CUTOVER_PROTOCOL || body.characterId !== characterId ||
          !/^[a-f0-9]{64}$/.test(body.scope || '') || !Number.isSafeInteger(body.cutover) ||
          !Number.isSafeInteger(body.serverTime) || !current())
        throw Error('無法確認 Worker 的遷移綁定');
      const cutover = { scope: body.scope, cutoff: body.cutover, binding };
      const prior = await readLineLegacyCutover(characterId);
      // 遲到的首次遷移：切換時間已過也可以搬移。封存的是本機舊路徑訊息，
      // 邊界早已過去，不必再等；只在切換即將到來（不到五分鐘）時才擋下，
      // 避免封存做到一半就跨過邊界。
      if (!prior && body.cutover > body.serverTime && body.cutover - body.serverTime < 300_000)
        throw Error('距切換少於五分鐘，沒有搬移資料。請先調整 Worker 切換時間');
      // 切換已過時，給封存一段固定 120 秒窗口；切換在未來時，沿用原本的算法。
      const slack = body.cutover - body.serverTime - 60_000;
      const deadline = started + (slack > 0 ? Math.min(slack, 120_000) : 120_000);
      return await sealLineLegacyMirrors(characterId, cutover, () => current() && (!!prior || performance.now() < deadline));
    } finally { unlock(); }
  });
}

function parseLineOutboxPage(value: unknown, scope: string): LineOutboxPage {
  const mismatch = () => new Error('LINE Worker 未回傳有效的游標和確認資料，請確認 App 與 Worker 版本相符');
  if (!value || typeof value !== 'object') throw mismatch();
  const { ok, messages, nextCursor } = value as Record<string, unknown>;
  if (ok !== true || !Array.isArray(messages) || messages.length > 100) throw mismatch();
  const rows = messages.map((item: unknown): LineOutboxImportRow => {
    if (!item || typeof item !== 'object') throw mismatch();
    const row = item as Record<string, unknown>;
    const { role, content, lineEventId, lineUserId } = row;
    const position = { createdAt: row.createdAt, id: row.outboxId };
    if (!isLineOutboxCursor(position) || row.source !== 'line'
      || (role !== 'user' && role !== 'assistant') || typeof content !== 'string'
      || (lineEventId !== null && typeof lineEventId !== 'string')
      || (lineUserId !== null && typeof lineUserId !== 'string')) throw mismatch();
    const decision = row.decision;
    if (decision === 'owner-text') {
      if ((role !== 'user' && role !== 'assistant') || row.chatType !== 'user' || row.scope !== scope
          || !lineEventId?.trim() || !content.trim()) throw mismatch();
    } else if (decision !== 'excluded' || content !== '' || row.scope !== null) throw mismatch();
    const replaySource = row.replaySource;
    if (replaySource !== undefined && (!isLineReplayFingerprint(replaySource)
        || (role !== 'user' && decision !== 'owner-text') || row.chatType !== 'user' || !lineEventId?.trim() || lineUserId !== null)) throw mismatch();
    // 舊 Worker 不送 displayText；只給私聊唯讀顯示用，格式不對就當沒有，不擋同步。
    const displayText = decision === 'excluded' && typeof row.displayText === 'string'
      && row.displayText.trim() && row.displayText.length <= 5000 ? row.displayText : undefined;
    // 舊 Worker 不送；只收她本人 1 對 1 的角色回覆，格式不對就當沒有，不擋同步。
    const nativeActions = role === 'assistant' && row.chatType === 'user' ? parseLineNativeActions(row.nativeActions) : undefined;
    return { ...position, decision, eventId: lineEventId, role, content, lineUserId,
      ...(displayText === undefined ? {} : { displayText }), ...(replaySource === undefined ? {} : { replaySource }),
      ...(nativeActions === undefined ? {} : { nativeActions }) };
  });
  if (nextCursor === null && rows.length < 100) return { rows, nextCursor };
  if (typeof nextCursor !== 'string' || !/^\d+:\d+$/.test(nextCursor) || rows.length !== 100) throw mismatch();
  const [createdAt, id] = nextCursor.split(':').map(Number);
  const position = { createdAt, id };
  if (!isLineOutboxCursor(position)) throw mismatch();
  return { rows, nextCursor: position };
}

export const syncLineMessages = async (
  config: LineChannelConfig,
  characterId: string,
  since = 0,
): Promise<{ pulled: number; saved: number; excluded: number }> => {
  try {
    return await pullLineMessages(config, characterId, since);
  } catch (error) {
    if (!(error instanceof LegacySealNeeded)) throw error;
    await migrateLegacyLineMirrors(config, characterId);
    return pullLineMessages(config, characterId, since);
  }
};

const pullLineMessages = async (
  config: LineChannelConfig,
  characterId: string,
  since: number,
): Promise<{ pulled: number; saved: number; excluded: number }> => {
  const headers = lineAuthHeaders(config);
  if (!config.workerUrl.trim() || !headers) throw new Error('请先填 Worker 地址和 LINE_WORKER_TOKEN');
  if (!characterId) throw new Error('请先绑定角色');
  const workerUrl = config.workerUrl.trim().replace(/\/+$/, '');
  if (!safeLineHttpsUrl(workerUrl)) throw Error('需要 HTTPS Worker');
  const version = bindingVersion();
  const migration = await readLineLegacyCutover(characterId);
  const protocol = migration ? LINE_CUTOVER_PROTOCOL : legacyProtocol;
  if (migration && migration.binding !== version) throw Error('遷移綁定已變更。請在「舊 LINE 紀錄」按一次「保存舊 LINE 紀錄」，再同步');
  const current = () => {
    const live = loadLineChannel();
    return config.enabled && config.characterId === characterId && live.enabled && live.characterId === characterId
      && live.workerUrl === workerUrl && live.token === config.token.trim() && bindingVersion() === version;
  };
  if (!current()) throw Error('LINE 綁定已變更');
  if (migration && await hasLegacyLineMirror(characterId)) throw Error('仍有舊版 LINE 寫入；停止同步');
  await expireReceipts();
  const memoryConfig = () => loadLineChannel();
  const initialMemory = memoryConfig();
  if (initialMemory.memoryImportEnabled === false || initialMemory.memoryImportResumeAt !== undefined)
    await discardPendingLineMemoryReceipts(characterId,
      initialMemory.memoryImportEnabled === false ? undefined : initialMemory.memoryImportResumeAt);

  let excluded = 0;
  const endpoint = `${workerUrl}/line-sync`;
  // 409 = this device and the Worker speak different protocols. Ask the binding route with the
  // other protocol (read-only, no import) so the message says which side to fix, and with what.
  const explainProtocolMismatch = async (): Promise<string> => {
    const other = migration ? legacyProtocol : LINE_CUTOVER_PROTOCOL;
    try {
      const probe = await fetch(`${endpoint}/binding?${new URLSearchParams({ characterId, memory: other })}`,
        { headers, cache: 'no-store', redirect: 'error' });
      const body = probe.ok ? await probe.json() : null;
      if (body?.protocol === other) {
        if (!migration && body.serverTime > body.cutover) throw new LegacySealNeeded();
        return migration
          ? `LINE Worker 少了切換時間設定，同步已停止、沒有改動資料。請在 Worker 把 LINE_MEMORY_CUTOVER_MS 設回 ${migration.cutoff}（這台裝置遷移時記下的時間），LINE_MEMORY_GENERATION 維持遷移時的值`
          : 'LINE Worker 的切換時間還沒到，時間到後會自動保存舊 LINE 紀錄並同步';
      }
    } catch (error) {
      if (error instanceof LegacySealNeeded) throw error;
      // Otherwise fall through to the generic message.
    }
    return 'LINE Worker 尚未啟用可信私訊協議（409）：請確認 Worker 已設 LINE_MEMORY_GENERATION，且切換時間設定與這台裝置一致';
  };
  // A legacy GET can have side effects. Probe a dedicated non-consuming route first.
  const readScope = async ():Promise<string> => {
    if (!current()) throw Error('LINE 綁定已變更');
    const query = new URLSearchParams({characterId, memory:protocol});
    const res = await fetch(`${endpoint}/binding?${query}`, {headers, cache:'no-store', redirect:'error'});
    if (res.status === 409) throw Error(await explainProtocolMismatch());
    if (!res.ok) throw Error(`未確認 LINE 私訊協議或綁定（${res.status}），請確認版本相符`);
    const body = await res.json();
    if (body?.ok !== true || body.protocol !== protocol || body.characterId !== characterId
        || typeof body.scope !== 'string' || !/^[a-f0-9]{64}$/.test(body.scope) || !current())
      throw Error('LINE Worker 不支援可信私訊，請確認版本相符');
    if (migration && (!sameCutover(migration, { scope: body.scope, cutoff: body.cutover, binding: version }) ||
      !Number.isSafeInteger(body.serverTime) || body.serverTime <= migration.cutoff))
      throw Error('LINE 切換時間未到，或綁定已變更；停止同步');
    return body.scope;
  };
  const scope = await readScope();
  // 每輪先從未確認隊首拉，不拿上次游標過濾。這也補得到舊 since
  // 漏掉的同毫秒列，以及前一輪分頁期間新增、但時間較早的列。
  const result = await importLineOutbox(null, {
    async fetchPage(cursor: LineOutboxCursor | null) {
      if (!current()) throw Error('LINE 綁定已變更');
      const params = new URLSearchParams({ characterId, memory:protocol });
      if (cursor) params.set('cursor', `${cursor.createdAt}:${cursor.id}`);
      else params.set('since', String(since));
      const res = await fetch(`${endpoint}?${params}`, { headers, cache: 'no-store', redirect:'error' });
      if (res.status === 409) throw Error(await explainProtocolMismatch());
      if (!res.ok) throw new Error(`同步失败（${res.status}）`);
      const data = await res.json();
      if (data?.protocol !== protocol || data.characterId !== characterId || scope !== data.scope || !current())
        throw Error('LINE Worker 不支援可信私訊或綁定已變更，請確認版本相符');
      return parseLineOutboxPage(data, scope);
    },
    async saveRow(row) {
      if (!current()) throw Error('LINE 綁定已變更');
      if (row.decision === 'excluded') excluded++;
      const memory = memoryConfig();
      const saved = await receive(row, scope, characterId, version, memory.memoryImportEnabled !== false
        && (memory.memoryImportResumeAt === undefined || row.createdAt > memory.memoryImportResumeAt));
      // T-01-1：角色在 LINE 上用了原生功能（例如加日程），交給原生執行。重播（ACK 沒到、
      // 上一輪中途失敗）也會走到這裡：每個動作有穩定編號，已做完的不重做。她刪掉的回覆不補做。
      // 執行失敗就丟錯，整頁不確認收件，下次同步重播再補，不能 ACK 掉讓日程無聲遺失。
      if (!saved.deleted && row.nativeActions && current()) {
        await applyLineNativeActions(characterId, row.nativeActions, row.createdAt, `${scope.slice(0, 16)}:${row.id}`)
          .catch(error => { throw new Error('LINE 角色用的原生功能沒做完（日程／日記／音樂），未確認收件，下次同步再補', { cause: error }); });
      }
      return saved;
    },
    async acknowledge(ids) {
      if (migration && await hasLegacyLineMirror(characterId)) throw Error('仍有舊版 LINE 寫入；不確認收件');
      if (!current()) throw Error('LINE 綁定已變更');
      const res = await fetch(`${endpoint}/ack`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        redirect:'error', body: JSON.stringify({ characterId, ids, protocol, scope }),
      });
      if (!res.ok) throw new Error(`確認 LINE 同步失敗（${res.status}）`);
      const body = await res.json() as { ok?: unknown } | null;
      if (body?.ok !== true) throw new Error('Worker 未確認 LINE 同步');
    },
    recordImportCursor: cursor => recordLineImportCursor(scope, characterId, cursor),
  });
  // 私聊的 LINE 折疊列讀同一份收件紀錄；有新紀錄就請它重讀（只讀，不寫私聊）。
  if (result.saved) globalThis.dispatchEvent?.(new Event(LINE_RECORD_CHANGED_EVENT));
  if (memoryConfig().memoryImportEnabled !== false)
    await runLineMemoryBridge(characterId, scope, version, async () =>
      memoryConfig().memoryImportEnabled !== false && (await readScope()) === scope && memoryConfig().memoryImportEnabled !== false);
  return { ...result, excluded };
};
