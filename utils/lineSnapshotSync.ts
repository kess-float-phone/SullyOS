// utils/lineSnapshotSync.ts
// LINE 快照自動上傳（SnapshotSyncService）：Kess 2026-12-15 17:10 的決定——
// 「開著的時候就推：有變化就推／定時推…打開 App 就先把 LINE 新對話拉進來」。
// 在此之前上傳只有 LineSettings 裡的「上傳快照」按鈕（手動），她填好個人資料後
// Worker 還是拿舊快照，直到她想起來按。
//
// 觸發：App 打開、使用者資料／綁定角色／角色卡／世界書／系統提示詞／長期記憶／
// 模型設定／LINE 綁定設定改變（OSContext 的 state effect 全部匯到
// markLineSnapshotDirty）、斷網恢復、每 10 分鐘一次指紋複查。
// 指紋（fingerprint）只算「會進快照的內容」：user.name/bio、綁定角色的
// userPersona/systemPrompt/世界書（含內容與停用）/記憶宮殿注入/思考鏈/對話 API、
// 全域對話 API、預設（id＋模型＋地址）、LINE 綁定（角色 id＋開關＋地址）。
// 最近訊息／行程／紀念日／定位不算——那些本來就每則訊息都在變，算進去就等於每則都推。
// 快照指紋不變就不重送；有效模型憑據獨立向 Worker 對帳。
// lastSyncedHash／修訂號／指紋只在後端 ACK 之後寫（見 utils/lineSnapshot），
// 上傳失敗按 5s／30s／2min／10min 退避重試，最多 4 次，之後等下一次觸發。
// 任何一步失敗都只記 log、絕不阻塞 App、不拋到呼叫方。
// Token、API key 不進快照、指紋或 log；只在獨立的認證模型端點傳送。
import { loadLineChannel, LINE_CHANNEL_STORAGE_KEY, type LineChannelConfig } from './lineChannel';
import {
  buildLineSnapshot,
  computeLineSnapshotContentHash,
  readLineReplayTombstones,
  readLineSnapshotSyncMeta,
  recordLineSnapshotSynced,
  stableStringify,
  readOwnerDmPalaceNodes,
  syncLineMessages,
  uploadLineSnapshot,
  type LineSnapshotPayload,
  type OwnerDmPalaceNode,
} from './lineSnapshot';
import { MEMORY_NODES_CHANGED } from './memoryPalace/nodeChanges';
import { MUSIC_PLAYBACK_CHANGED } from './musicPlaybackStatus';
import { buildLineListeningNow, buildLineRecentListening, type LineListeningNow, type LineRecentListening } from './lineListeningNow';
import { readLineDiaryKind } from './lineNativeActions';
import { buildLineScheduleBoundaries } from './lineScheduleBoundaries';
import { buildLineWeather, type LineWeather } from './lineWeather';
import type { APIConfig, ApiPreset, CharacterProfile, UserProfile } from '../types';
import { LineProviderSyncError, clearLineProviderSyncCache, resolveLineProvider, safeLineHttpsUrl, sameLineProvider, syncLineProvider } from './lineProvider';

export interface LineSnapshotSyncState {
  characters: CharacterProfile[];
  userProfile: UserProfile;
  apiConfig: APIConfig;
  /** Existing settings state; only public preset metadata goes into the snapshot fingerprint. */
  apiPresets?: readonly ApiPreset[];
}

export interface LineSnapshotSyncStatus {
  /** 最後一次成功同步（ms epoch），0 = 還沒成功過。 */
  lastSyncAt: number;
  /** 最後一次失敗的錯誤訊息，成功後清掉。 */
  lastError: string | null;
  /** 目前有待處理的上傳（debounce 中或重試排程中）。 */
  pending: boolean;
  /** 目前的重試次數（0 = 沒在重試）。 */
  retryCount: number;
  /** 上次成功同步的指紋（空字串 = 還沒成功過）。 */
  lastFingerprint: string;
}

/** 防抖：狀態連續變化時等 3 秒再推，避免邊打字邊推。 */
export const LINE_SNAPSHOT_SYNC_DEBOUNCE_MS = 3000;
/** 失敗重試退避：5s／30s／2min／10min。 */
export const LINE_SNAPSHOT_SYNC_RETRY_DELAYS_MS = [5000, 30000, 120000, 600000];
/** 定期複查間隔：指紋不變就不發請求，純本機比對。 */
export const LINE_SNAPSHOT_SYNC_INTERVAL_MS = 10 * 60 * 1000;
/** 從背景切回 App 也拉一次 LINE 對話；離上次拉取不到這麼久就不拉。 */
export const LINE_RESUME_PULL_MIN_GAP_MS = 60 * 1000;

type Listener = () => void;

let provider: (() => LineSnapshotSyncState | null) | null = null;
let listenersAttached = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let intervalTimer: ReturnType<typeof setInterval> | null = null;
let retryCount = 0;
let lastError: string | null = null;
let pending = false;
let lastSyncAt = 0;
/** 一次上傳／拉取正在進行中：重疊的觸發（StrictMode、定時＋重試撞期）直接跳過，
// 不會同時推兩次同一份快照。 */
let attemptInFlight = false;
let queuedAttempt: { reason: string; pull: boolean } | null = null;
let lastPullAt = 0;

function clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
  if (timer !== null) clearTimeout(timer);
  return null;
}

/** 綁定角色的快照相關欄位投影（完整角色物件太大、也含不會進快照的欄位）。 */
function characterProjection(char: CharacterProfile): unknown {
  return {
    id: char.id,
    userPersona: char.userPersona ?? null,
    systemPrompt: char.systemPrompt ?? '',
    mountedWorldbooks: (char.mountedWorldbooks ?? []).map(book => ({
      id: book.id,
      title: book.title,
      content: book.content,
      disable: book.disable ?? false,
    })),
    memoryPalaceInjection: char.memoryPalaceInjection ?? '',
    // 新歸檔的記憶要重推，Worker 才能給擁有者 1:1 用上 cutover 之後的記憶。
    memories: (char.memories ?? []).filter(m => m.mood !== 'palace').map(m => [m.date, m.summary]),
    refinedMemories: char.refinedMemories ?? null,
    activeMemoryMonths: char.activeMemoryMonths ?? [],
    // 世界認知（T-27）會進快照片段，變更時要觸發重推。
    worldCognition: char.worldCognition ?? null,
    showThinkingChain: char.showThinkingChain === true,
    dialogueApi: char.dialogueApi ? {
      baseUrl: safeLineHttpsUrl(char.dialogueApi.baseUrl || '')?.href ?? '',
      model: char.dialogueApi.model || '',
      temperature: char.dialogueApi.temperature ?? null,
      maxTokens: char.dialogueApi.maxTokens ?? null,
    } : null,
  };
}

/**
 * 狀態指紋：只有「會進快照的內容」變了才算變。最近訊息、行程、定位等
 * 每次都變的欄位刻意不算，否則等於每則訊息都推一次。
 */
export function computeLineSnapshotFingerprint(
  state: LineSnapshotSyncState,
  channel: Pick<LineChannelConfig, 'characterId' | 'enabled' | 'workerUrl'>,
  replayTombstones: readonly string[] = [],
  ownerDmPalace: readonly OwnerDmPalaceNode[] = [],
  listeningNow?: LineListeningNow,
  diaryKind?: 'notion' | 'feishu',
  weather?: LineWeather,
  scheduleBoundaries?: readonly number[],
  recentListening: readonly LineRecentListening[] = [],
): string {
  const char = state.characters.find(item => item.id === channel.characterId) ?? null;
  return stableStringify({
    // Invalidate a successful pre-allowlist upload even if the App state is identical.
    // Persist this only through the normal Worker ACK path below.
    privacyProjection: 'no-transcript-v1',
    providerProjection: 1, // Replace old snapshots, even when App state is unchanged.
    user: { name: state.userProfile.name, bio: state.userProfile.bio ?? '' },
    char: char ? characterProjection(char) : null,
    globalApi: {
      baseUrl: safeLineHttpsUrl(state.apiConfig.baseUrl || '')?.href ?? '',
      model: state.apiConfig.model ?? '',
      temperature: state.apiConfig.temperature ?? null,
      maxTokens: state.apiConfig.maxTokens ?? null,
    },
    presets: (state.apiPresets ?? []).map(preset => ({ id: preset.id, model: preset.config.model ?? '', baseUrl: safeLineHttpsUrl(preset.config.baseUrl || '')?.href ?? '',
      temperature: preset.config.temperature ?? null, maxTokens: preset.config.maxTokens ?? null })),
    channel: { characterId: channel.characterId, enabled: channel.enabled, workerUrl: channel.workerUrl },
    // A deletion or exclusion re-uploads the snapshot; the list itself stays out of local storage.
    replay: replayTombstones.length ? computeLineSnapshotContentHash({ replayTombstones } as never) : '',
    // Owner 1:1 palace nodes (T-41 ③); left out when empty so earlier fingerprints still match.
    ...(ownerDmPalace.length ? { ownerDmPalace } : {}),
    // T-36：換歌／暫停／一起聽變動才重傳；沒在放就不帶，舊指紋不受影響。
    ...(listeningNow ? { listeningNow } : {}),
    // T-01-2：接上或拔掉日記本才重傳；沒接就不帶，舊指紋不受影響。
    ...(diaryKind ? { diaryKind } : {}),
    // T-58：天氣讀數換了（含快取到期重取，順便延長 Worker 端的期限）或設定關掉才重傳；沒有就不帶。
    ...(weather ? { weather } : {}),
    // T-56：今天的日程換段時刻變了（換日、改日程）才重傳；沒有日程就不帶，舊指紋不受影響。
    ...(scheduleBoundaries?.length ? { scheduleBoundaries } : {}),
    // 最近放過的歌多一首、換了一起聽的人才重傳；沒有就不帶，舊指紋不受影響。
    ...(recentListening.length ? { recentListening } : {}),
  });
}

function setStatusAfterSuccess(uploaded: boolean): void {
  retryCount = 0;
  lastError = null;
  pending = false;
  // 只有真的上傳成功才更新 lastSyncAt；指紋不變跳過時不動（上次成功時間不變）。
  if (uploaded) lastSyncAt = Date.now();
}

export function getLineSnapshotSyncStatus(): LineSnapshotSyncStatus {
  const meta = readLineSnapshotSyncMeta();
  return {
    lastSyncAt: lastSyncAt || meta.lastSyncedAt,
    lastError,
    pending,
    retryCount,
    lastFingerprint: meta.lastFingerprint ?? '',
  };
}

function scheduleRetry(reason: string): void {
  if (retryCount >= LINE_SNAPSHOT_SYNC_RETRY_DELAYS_MS.length) {
    // 退避用完就停，等下一次觸發（狀態變化／斷網恢復／定期複查）再推。
    pending = false;
    return;
  }
  const delay = LINE_SNAPSHOT_SYNC_RETRY_DELAYS_MS[retryCount];
  retryCount += 1;
  pending = true;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    // 重試時指紋重算：兩次嘗試之間狀態可能變了，用舊指紋寫水位會把新內容誤判為已同步。
    attemptSyncGuarded(reason, false);
  }, delay);
}

/**
 * 真正推一次：指紋不變就跳過（不發請求）；變了才組快照＋上傳。
 * 成功後把水位＋指紋一起寫（recordLineSnapshotSynced 只在 ACK 後呼叫，
 * 這裡是它之外的唯一寫水位點——同樣只在成功後）。
 * PUSH 和 PULL 各自獨立：上傳失敗不擋拉取（打開 App 時兩個方向都要跑，
 * 只是一個方向失敗不該拖另一個下水）；拉取失敗也不影響上傳的重試。
 * pullMessages 只在 App 打開時帶：順便把 LINE 新對話拉回私聊（她的 17:10 決定），
 * 拉取失敗只記 log、不 toast、不重試，下次打開再拉。
 */
async function attemptSync(reason: string, expectedFingerprint: string | null, pullMessages: boolean): Promise<void> {
  let channel: LineChannelConfig;
  try {
    channel = loadLineChannel();
  } catch {
    pending = false;
    return;
  }
  if (!channel.workerUrl.trim() || !channel.token.trim() || !channel.characterId) {
    pending = false;
    return;
  }
  const state = provider?.() ?? null;
  if (!state) {
    pending = false;
    return;
  }
  const char = state.characters.find(item => item.id === channel.characterId);
  const matchingChannel = (live: LineChannelConfig) => (
    live.workerUrl === channel.workerUrl && live.token === channel.token && live.characterId === channel.characterId
  );
  if (!channel.enabled || !char) {
    const isCurrent = () => {
      const live = loadLineChannel();
      return matchingChannel(live) && (!live.enabled || !provider?.()?.characters.some(item => item.id === channel.characterId));
    };
    try {
      await syncLineProvider(channel, null, { isCurrent });
      setStatusAfterSuccess(false);
    } catch (error) {
      lastError = error instanceof LineProviderSyncError ? error.message : 'LINE 模型設定未能撤下';
      if (isCurrent()) scheduleRetry(reason);
    }
    return;
  }
  let snapshot: LineSnapshotPayload | null = null;
  let retryScheduled = false;
  let providerIssue: string | undefined;
  try {
    const tombstones = await readLineReplayTombstones();
    // Leaving the palace out is safe, so a failed read doesn't hold back the rest of the sync.
    const palace = await readOwnerDmPalaceNodes(char).catch(() => []);
    const listening = buildLineListeningNow(char.id);
    const diaryKind = readLineDiaryKind();
    const weather = await buildLineWeather(char.id);
    const schedule = await buildLineScheduleBoundaries(char).catch(() => undefined);
    const recent = buildLineRecentListening(char.id);
    const fingerprint = expectedFingerprint ?? computeLineSnapshotFingerprint(state, channel, tombstones, palace, listening, diaryKind, weather, schedule, recent);
    const meta = readLineSnapshotSyncMeta();
    const upToDate = meta.lastFingerprint === fingerprint && meta.lastContentHash !== '';
    if (!upToDate) {
      snapshot = await buildLineSnapshot(char, state.userProfile, state.apiConfig, state.apiPresets, tombstones, palace, listening, diaryKind ?? null, weather ?? null, schedule ?? null, recent);
      await uploadLineSnapshot(channel, snapshot);
      recordLineSnapshotSynced(snapshot.contentHash, snapshot.revision, fingerprint);
      lastSyncAt = Date.now();
    }
    // Always check the current effective slot, even if the non-secret snapshot
    // fingerprint didn't change (a key-only rotation/clear is intentionally invisible there).
    const resolved = resolveLineProvider(state.apiConfig, char, state.apiPresets);
    const isCurrent = () => {
      const live = loadLineChannel();
      const latest = provider?.();
      const latestChar = latest?.characters.find(item => item.id === channel.characterId);
      return matchingChannel(live) && live.enabled && !!latest && !!latestChar
        && sameLineProvider(resolved.provider, resolveLineProvider(latest.apiConfig, latestChar, latest.apiPresets).provider);
    };
    await syncLineProvider(channel, resolved.provider, { isCurrent });
    providerIssue = resolved.issue;
    setStatusAfterSuccess(false);
    if (providerIssue) lastError = providerIssue;
  } catch (error) {
    lastError = error instanceof LineProviderSyncError ? error.message : 'LINE 同步失敗';
    // The helpers generate fixed, credential-free diagnostics; do not log errors or payloads here.
    console.warn('[LineSnapshotSync] 同步未完成，將重試');
    scheduleRetry(reason);
    retryScheduled = true;
  }
  if (pullMessages) {
    lastPullAt = Date.now();
    try {
      await syncLineMessages(channel, channel.characterId);
    } catch (error) {
      // 拉回對話是順帶的：失敗只記 log，不影響快照同步結果、不重試、不 toast。
      // 打開 App 時不要因為 Worker 連不上就彈錯。
      console.warn('[LineSnapshotSync] 打開 App 時拉回 LINE 對話失敗：', error instanceof Error ? error.message : String(error));
    }
  }
  // 有重試排程時 pending 保持 true（scheduleRetry 已經設了），不要在這裡清掉。
  if (!retryScheduled) pending = false;
}

function attemptSyncGuarded(reason: string, pullMessages: boolean): void {
  // Serialize requests, but remember a settings change made during an in-flight
  // upload. Otherwise that key change can disappear until the long polling interval.
  if (attemptInFlight) {
    queuedAttempt = { reason, pull: pullMessages || !!queuedAttempt?.pull };
    return;
  }
  attemptInFlight = true;
  pending = true;
  void attemptSync(reason, null, pullMessages).catch(error => {
    lastError = 'LINE 同步失敗';
    console.warn('[LineSnapshotSync] 快照同步出錯');
    pending = false;
  }).finally(() => {
    attemptInFlight = false;
    const next = queuedAttempt;
    queuedAttempt = null;
    if (provider && next) {
      retryTimer = clearTimer(retryTimer);
      attemptSyncGuarded(next.reason, next.pull);
    }
  });
}

/**
 * 標記快照內容髒了：debounce 3 秒後推一次。連續呼叫只會重設計時器，
 * 不會多推。任何觸發點（OSContext state effect、LINE 設定頁、斷網恢復）
 * 都走這裡。
 */
export function markLineSnapshotDirty(_reason: string): void {
  if (!provider) return;
  pending = true;
  debounceTimer = clearTimer(debounceTimer);
  retryTimer = clearTimer(retryTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    attemptSyncGuarded('dirty', false);
  }, LINE_SNAPSHOT_SYNC_DEBOUNCE_MS);
}

/**
 * 立刻推一次（App 打開時用，順便拉回 LINE 對話）。不會被 debounce 擋，
 * 但指紋不變時仍然跳過上傳。
 */
export function requestLineSnapshotSync(reason: string): void {
  if (!provider) return;
  debounceTimer = clearTimer(debounceTimer);
  retryTimer = clearTimer(retryTimer);
  attemptSyncGuarded(reason === 'app-open' ? 'app-open' : reason, reason === 'app-open');
}

function onOnline(): void {
  markLineSnapshotDirty('online');
}

/** 手機 PWA 從背景切回來通常不會重新載入，只靠「App 打開」那次拉取會漏掉剛在 LINE 上聊的內容。 */
function onVisibilityChange(): void {
  if (!provider || document.visibilityState !== 'visible') return;
  if (Date.now() - lastPullAt < LINE_RESUME_PULL_MIN_GAP_MS) return;
  attemptSyncGuarded('resume', true);
}

function onMemoryNodesChanged(): void {
  markLineSnapshotDirty('memory-nodes');
}

function onMusicPlaybackChanged(): void {
  markLineSnapshotDirty('music-playback');
}

function onStorage(event: StorageEvent): void {
  // LINE 綁定設定在別的分頁改了也推一次（同頁改設定走 LineSettings 的 markDirty）。
  if (event.key === LINE_CHANNEL_STORAGE_KEY) markLineSnapshotDirty('line-channel-storage');
}

/**
 * 啟動同步服務：provider 讀 OSContext 的最新 state（用 ref，閉包不會舊）。
 * 只做一次；重複呼叫只換 provider。App 打開的上傳由 OSContext 在
 * isDataLoaded 後呼叫 requestLineSnapshotSync('app-open') 觸發。
 */
export function initLineSnapshotSync(nextProvider: () => LineSnapshotSyncState | null): void {
  provider = nextProvider;
  if (listenersAttached) return;
  listenersAttached = true;
  if (typeof window === 'undefined') return;
  try {
    window.addEventListener('online', onOnline);
    window.addEventListener('storage', onStorage);
    window.addEventListener(MEMORY_NODES_CHANGED, onMemoryNodesChanged);
    window.addEventListener(MUSIC_PLAYBACK_CHANGED, onMusicPlaybackChanged);
    document.addEventListener('visibilitychange', onVisibilityChange);
    intervalTimer = setInterval(() => {
      if (!provider) return;
      // debounce／重試已經排了下一次上傳時，定期複查不插隊、不打亂退避。
      if (debounceTimer !== null || retryTimer !== null) return;
      attemptSyncGuarded('interval', false);
    }, LINE_SNAPSHOT_SYNC_INTERVAL_MS);
  } catch { /* 監聽器掛不上時，state effect 的 markDirty 仍能推。 */ }
}

/** 測試／StrictMode 清理：停掉所有計時器與監聽器。 */
export function shutdownLineSnapshotSync(): void {
  debounceTimer = clearTimer(debounceTimer);
  retryTimer = clearTimer(retryTimer);
  attemptInFlight = false;
  queuedAttempt = null;
  clearLineProviderSyncCache();
  if (intervalTimer !== null) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
  if (listenersAttached && typeof window !== 'undefined') {
    try {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(MEMORY_NODES_CHANGED, onMemoryNodesChanged);
      window.removeEventListener(MUSIC_PLAYBACK_CHANGED, onMusicPlaybackChanged);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    } catch { /* ignore */ }
  }
  listenersAttached = false;
  provider = null;
  retryCount = 0;
  lastError = null;
  pending = false;
  lastPullAt = 0;
}
