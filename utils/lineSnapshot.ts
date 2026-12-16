// utils/lineSnapshot.ts
// LINE 快照：把 Worker 自己算不出来的东西在浏览器里算好，上传到 Worker 的 /line-snapshot，
// 再从 /line-sync 把 LINE 上的对话拉回来，留在 App 原生消息表供记忆使用（source: 'line'）。
// 上传失败只记日志、绝不阻塞 App 打开；同步用 DB.saveMessageOnce 去重。
//
// 快照白名单（2026-12-16）：上云的只有 Worker 实际读的栏位——角色绑定、
// 模型、已经公开给角色的召回／摘要材料、使用者自介。预设不含私聊原文与定位：
// 不回传 App / LINE 原文：历史 LINE 镜像没有可信的群聊／私聊归属。
// locationContext 根本不组。角色档也只投影白名单
// （见 buildLineSnapshotChar），不再整包 spread。
// 拉回来的 LINE 对话写进原生消息表后，顺手触发一次原生记忆检查（见 runLineMemoryBridge）。
import { ContextBuilder } from './context';
import { resolveDialogueApi } from './characterApi';
import { getLastInnerState } from './emotionState';
import { getCachedUserHolidayReminder } from './userHolidays';
import { DB } from './db';
import type { APIConfig, ApiPreset, CharacterProfile, UserProfile } from '../types';
import { lineAuthHeaders, loadLineChannel, type LineChannelConfig } from './lineChannel';
import { LineProviderSyncError, lineWorkerEndpoint, resolveLineProvider, safeLineHttpsUrl, syncLineProvider } from './lineProvider';
import { buildLineSnapshotChar, type LineSnapshotCharacter } from './lineSnapshotProjection';
import { runLineMemoryBridge } from './lineMemoryBridge';
export { buildLineSnapshotChar, type LineSnapshotCharacter } from './lineSnapshotProjection';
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

/** 世界書不預篩關鍵字，讓 Worker 能用當前 LINE 輸入匹配。
 * 原文不從 App 上傳：舊 outbox 只有 sender user ID，擁有者也能在群組發言。
 * 將來如需多輪 LINE 上下文，應在 Worker 內按可信房間和收件者讀取已送出原文。 */
export const buildLineSnapshot = async (
  char: CharacterProfile,
  user: UserProfile,
  globalApi: APIConfig,
  presets?: readonly ApiPreset[],
): Promise<LineSnapshotPayload> => {
  const [scheduleText, anniversaryHint] = await Promise.all([
    ContextBuilder.buildCurrentScheduleContext(char).catch(() => ''),
    ContextBuilder.todayAnniversaryHint(char.id).catch(() => ''),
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

function parseLineOutboxPage(value: unknown): LineOutboxPage {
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
    return { ...position, eventId: lineEventId, role, content, lineUserId };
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
): Promise<{ pulled: number; saved: number }> => {
  const headers = lineAuthHeaders(config);
  if (!config.workerUrl.trim() || !headers) throw new Error('请先填 Worker 地址和 LINE_WORKER_TOKEN');
  if (!characterId) throw new Error('请先绑定角色');
  const workerUrl = config.workerUrl.trim().replace(/\/+$/, '');
  const endpoint = `${workerUrl}/line-sync`;
  // 每輪先從未確認隊首拉，不拿上次游標過濾。這也補得到舊 since
  // 漏掉的同毫秒列，以及前一輪分頁期間新增、但時間較早的列。
  const result = await importLineOutbox(null, {
    async fetchPage(cursor: LineOutboxCursor | null) {
      const params = new URLSearchParams({ characterId });
      if (cursor) params.set('cursor', `${cursor.createdAt}:${cursor.id}`);
      else params.set('since', String(since));
      const res = await fetch(`${endpoint}?${params}`, { headers, cache: 'no-store' });
      if (!res.ok) throw new Error(`同步失败（${res.status}）`);
      return parseLineOutboxPage(await res.json());
    },
    saveRow(row) {
      // 保留已匯入訊息的去重鍵；沒事件 ID 才用該 Worker 的 outbox ID。
      const deliveryId = row.eventId
        ? `line:${row.eventId}:${row.role}`
        : `line-outbox:${workerUrl}:${row.id}`;
      return DB.saveMessageOnceWithResult(deliveryId, {
        charId: characterId,
        role: row.role,
        type: 'text',
        content: row.content,
        timestamp: row.createdAt,
        metadata: { source: 'line', lineUserId: row.lineUserId, lineEventId: row.eventId, deliveryId },
      });
    },
    async acknowledge(ids) {
      const res = await fetch(`${endpoint}/ack`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId, ids }),
      });
      if (!res.ok) throw new Error(`確認 LINE 同步失敗（${res.status}）`);
      const body = await res.json() as { ok?: unknown } | null;
      if (body?.ok !== true) throw new Error('Worker 未確認 LINE 同步');
    },
    recordImportCursor: cursor => recordLineImportCursor(workerUrl, characterId, cursor),
  });
  // 仍用 B6 原生橋的觸發規則：完整同步成功後檢查一次，就算 saved=0。
  void runLineMemoryBridge(characterId);
  return result;
};
