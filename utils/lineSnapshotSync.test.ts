// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 動態 import 會拉起真實的 lineSnapshot → context/db 整條鏈，第一次轉換在這台 VM 上
// 可能超過預設 5 秒超時（之後的測試走快取就很快），所以放寬。
vi.setConfig({ testTimeout: 30000 });

const buildLineSnapshot = vi.hoisted(() => vi.fn());
const uploadLineSnapshot = vi.hoisted(() => vi.fn());
const syncLineMessages = vi.hoisted(() => vi.fn());
const readOwnerDmPalaceNodes = vi.hoisted(() => vi.fn());
const readLineReplayTombstones = vi.hoisted(() => vi.fn());
const loadLineChannel = vi.hoisted(() => vi.fn());
const buildLineWeather = vi.hoisted(() => vi.fn());
const providerFetch = vi.hoisted(() => vi.fn(async (_url: string, init: RequestInit) => {
  const provider = JSON.parse(String(init.body)).provider;
  return Response.json({ ok: true, configured: provider !== null });
}));

vi.mock('./lineSnapshot', async importOriginal => {
  const actual = await importOriginal<typeof import('./lineSnapshot')>();
  return { ...actual, buildLineSnapshot, uploadLineSnapshot, syncLineMessages, readOwnerDmPalaceNodes, readLineReplayTombstones };
});
vi.mock('./lineWeather', async importOriginal => {
  const actual = await importOriginal<typeof import('./lineWeather')>();
  return { ...actual, buildLineWeather };
});
vi.mock('./lineChannel', async importOriginal => {
  const actual = await importOriginal<typeof import('./lineChannel')>();
  return { ...actual, loadLineChannel };
});

const channel = { workerUrl: 'https://sullyos-line.example.workers.dev', token: 'tok', characterId: 'char-1', enabled: true };
const char: any = {
  id: 'char-1',
  name: '夏以晝',
  systemPrompt: '你是夏以晝',
  mountedWorldbooks: [{ id: 'wb-1', title: '書', content: '內容', disable: false }],
  memoryPalaceInjection: '',
  showThinkingChain: false,
  dialogueApi: undefined,
};
const user: any = { name: 'Kess', bio: '自介' };
const apiConfig: any = { baseUrl: 'https://api.example/v1', model: 'model-x', temperature: 0.7, maxTokens: 1000 };

let state: any;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  vi.stubGlobal('fetch', providerFetch);
  loadLineChannel.mockReturnValue({ ...channel });
  buildLineSnapshot.mockResolvedValue({ contentHash: 'hash-1', revision: 1 });
  uploadLineSnapshot.mockResolvedValue(true);
  syncLineMessages.mockResolvedValue({ pulled: 0, saved: 0 });
  readOwnerDmPalaceNodes.mockResolvedValue([]);
  readLineReplayTombstones.mockResolvedValue([]);
  buildLineWeather.mockResolvedValue(undefined);
  state = { characters: [char], userProfile: user, apiConfig, apiPresets: [] };
});

/** 真實計時器下等一輪 microtask＋非同步鏈跑完。 */
async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 20));
}

/** 只有 debounce／重試測試才開假計時器：advanceTimersByTimeAsync(0) 在這裡會卡住。 */
function useFakeTimersForDebounce(): void {
  vi.useFakeTimers();
}

afterEach(async () => {
  const sync = await import('./lineSnapshotSync').catch(() => null);
  sync?.shutdownLineSnapshotSync();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function loadSync() {
  const sync = await import('./lineSnapshotSync');
  sync.initLineSnapshotSync(() => state);
  return sync;
}

describe('SnapshotSyncService', () => {
  it('App 打開推一次：指紋不變時第二次不重推', async () => {
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    expect(syncLineMessages).toHaveBeenCalledTimes(1);

    // 同樣狀態再推一次：指紋不變，連請求都不發。
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
  });

  it('replaces an otherwise-current legacy snapshot once and omits credentials from the new fingerprint', async () => {
    const sync = await loadSync();
    const snapshotModule = await import('./lineSnapshot');
    const safeFingerprint = sync.computeLineSnapshotFingerprint(state, channel);
    const oldProjection = JSON.parse(safeFingerprint);
    delete oldProjection.privacyProjection;
    snapshotModule.recordLineSnapshotSynced('old-hash', 1, snapshotModule.stableStringify(oldProjection));
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    expect(snapshotModule.readLineSnapshotSyncMeta().lastFingerprint).toBe(safeFingerprint);
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);

    state = { ...state, characters: [{ ...char, dialogueApi: { apiKey: 'SYNTHETIC-ROLE-TOKEN', model: 'chosen' } }] };
    const withConfig = sync.computeLineSnapshotFingerprint(state, channel);
    expect(withConfig).toContain('chosen');
    expect(withConfig).not.toContain('SYNTHETIC-ROLE-TOKEN');
  });

  it('T-56：今天的日程換段時刻變了才重推；沒有日程時指紋與舊版相同', async () => {
    const sync = await loadSync();
    const base = sync.computeLineSnapshotFingerprint(state, channel);
    expect(sync.computeLineSnapshotFingerprint(state, channel, [], [], undefined, undefined, undefined, [])).toBe(base);
    const today = sync.computeLineSnapshotFingerprint(state, channel, [], [], undefined, undefined, undefined, [1, 2]);
    expect(today).not.toBe(base);
    expect(sync.computeLineSnapshotFingerprint(state, channel, [], [], undefined, undefined, undefined, [1, 3])).not.toBe(today);
  });

  it('T-01-2：接上日記本就重推快照並帶上種類；沒接時指紋與快照都不帶', async () => {
    const sync = await loadSync();
    expect(sync.computeLineSnapshotFingerprint(state, channel, [], [], undefined, undefined)).toBe(sync.computeLineSnapshotFingerprint(state, channel));
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    expect(buildLineSnapshot.mock.calls[0][7]).toBeNull();
    localStorage.setItem('os_realtime_config', JSON.stringify({ notionEnabled: true, notionApiKey: 'k', notionDatabaseId: 'd' }));
    try {
      sync.requestLineSnapshotSync('app-open');
      await flush();
      expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
      expect(buildLineSnapshot.mock.calls[1][7]).toBe('notion');
    } finally { localStorage.removeItem('os_realtime_config'); }
  });

  it('新歸檔一則記憶就重推快照', async () => {
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    state = { ...state, characters: [{ ...char, memories: [{ id: 'm1', date: '2026-12-18', summary: '鑰匙放管理室' }] }] };
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
  });

  it('T-36：換歌／暫停時重推快照，帶上此刻在放的歌與是否一起聽；狀態沒變不重推', async () => {
    const sync = await loadSync();
    const music = await import('./musicPlaybackStatus');
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    expect(buildLineSnapshot.mock.calls.at(-1)![6]).toBeUndefined();
    const playing = { songId: 1, title: '晴天', artists: '周杰倫', playing: true, positionSec: 30, durationSec: 240, listeningWith: ['char-1'], at: 100_000 };
    const pushAfter = async (status: typeof playing | null) => {
      useFakeTimersForDebounce();
      music.publishMusicPlaybackStatus(status);
      await vi.advanceTimersByTimeAsync(3100);
      vi.useRealTimers();
      await flush();
    };
    await pushAfter(playing);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
    expect(buildLineSnapshot.mock.calls.at(-1)![6]).toEqual({ title: '晴天', artists: '周杰倫', together: true, startedAt: 70_000, endsAt: 310_000 });
    await pushAfter({ ...playing });
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
    await pushAfter({ ...playing, playing: false });
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(3);
    expect(buildLineSnapshot.mock.calls.at(-1)![6]).toBeUndefined();
  });

  it('T-58：天氣讀數換了才重推；天氣感知關掉後重推不帶天氣', async () => {
    const sync = await loadSync();
    const weather = { text: '🌤️ 【台北实时天气】', fetchedAt: 1_000, expiresAt: 1_000 + 7_200_000 };
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    expect(buildLineSnapshot.mock.calls.at(-1)![8]).toBeNull();
    buildLineWeather.mockResolvedValue(weather);
    sync.requestLineSnapshotSync('settings');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
    expect(buildLineSnapshot.mock.calls.at(-1)![8]).toEqual(weather);
    // 同一份快取讀數：不重推。
    sync.requestLineSnapshotSync('interval');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
    // 快取到期重取（時間變了）：重推，Worker 端期限跟著延長。
    buildLineWeather.mockResolvedValue({ ...weather, fetchedAt: 2_000, expiresAt: 2_000 + 7_200_000 });
    sync.requestLineSnapshotSync('interval');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(3);
    buildLineWeather.mockResolvedValue(undefined);
    sync.requestLineSnapshotSync('settings');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(4);
    expect(buildLineSnapshot.mock.calls.at(-1)![8]).toBeNull();
  });

  it('a new owner 1:1 palace node re-uploads, from the memory-node change event alone', async () => {
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    const palace = [{ content: '鑰匙放管理室', createdAt: 2, importance: 8 }];
    readOwnerDmPalaceNodes.mockResolvedValue(palace);
    useFakeTimersForDebounce();
    window.dispatchEvent(new CustomEvent('sully:memory-nodes-changed', { detail: { charId: 'char-1' } }));
    await vi.advanceTimersByTimeAsync(3100);
    vi.useRealTimers();
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
    expect(buildLineSnapshot.mock.calls.at(-1)![5]).toEqual(palace);
    readOwnerDmPalaceNodes.mockRejectedValue(new Error('idb'));
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(3);
    expect(buildLineSnapshot.mock.calls.at(-1)![5]).toEqual([]);
  });

  it('打開 App 時推拉各自獨立：上傳失敗也不擋拉取', async () => {
    uploadLineSnapshot.mockRejectedValue(new Error('Worker 500'));
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    // PUSH 失敗照樣拉取（她在 LINE 上說的話還是要進 App），重試只排上傳。
    expect(syncLineMessages).toHaveBeenCalledTimes(1);
    expect(sync.getLineSnapshotSyncStatus().lastError).toBe('LINE 同步失敗');
  });

  it('從背景切回 App 也拉回 LINE 對話；一分鐘內重複切回不重拉', async () => {
    const sync = await loadSync();
    const setVisibility = (value: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    setVisibility('visible');
    await flush();
    expect(syncLineMessages).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    setVisibility('visible');
    await flush();
    expect(syncLineMessages).toHaveBeenCalledTimes(1);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + sync.LINE_RESUME_PULL_MIN_GAP_MS + 1);
    setVisibility('visible');
    await flush();
    expect(syncLineMessages).toHaveBeenCalledTimes(2);
  });

  it('狀態變化 debounce 3 秒才推；個人資料改了才真的重推', async () => {
    useFakeTimersForDebounce();
    const sync = await loadSync();
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(1000);
    expect(uploadLineSnapshot).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);

    // 沒變：再標髒也不推。
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(3000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);

    // 個人資料改了：指紋變了，真的重推。
    state = { ...state, userProfile: { name: 'Kess2', bio: '自介' } };
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(3000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
  });

  it('a LINE quote deleted or excluded in the App re-uploads with its tombstone; a failed read uploads nothing', async () => {
    useFakeTimersForDebounce();
    const sync = await loadSync();
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(3000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    const tombstone = 'a'.repeat(64);
    readLineReplayTombstones.mockResolvedValue([tombstone]);
    sync.markLineSnapshotDirty('line-memory-deleted');
    await vi.advanceTimersByTimeAsync(3000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
    expect(buildLineSnapshot.mock.calls.at(-1)![4]).toEqual([tombstone]);
    expect(localStorage.getItem('sully_line_snapshot_sync_v1') ?? '').not.toContain(tombstone);

    readLineReplayTombstones.mockRejectedValue(new Error('idb'));
    sync.markLineSnapshotDirty('line-memory-excluded');
    await vi.advanceTimersByTimeAsync(3000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
  });

  it('LINE 沒設定／沒綁角色／總開關關了都不推、不報錯', async () => {
    const sync = await loadSync();
    loadLineChannel.mockReturnValue({ ...channel, workerUrl: '' });
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).not.toHaveBeenCalled();

    loadLineChannel.mockReturnValue({ ...channel, enabled: false });
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).not.toHaveBeenCalled();

    loadLineChannel.mockReturnValue({ ...channel, characterId: '' });
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).not.toHaveBeenCalled();
    expect(providerFetch.mock.calls).toHaveLength(1);
    expect(JSON.parse(String(providerFetch.mock.calls[0][1].body))).toEqual({ characterId: 'char-1', provider: null });
    expect(sync.getLineSnapshotSyncStatus().lastError).toBeNull();
  });

  it('上傳失敗按 5s／30s／2min／10min 退避重試，5 次後停下來等下一次觸發', async () => {
    useFakeTimersForDebounce();
    uploadLineSnapshot.mockRejectedValue(new Error('Worker 500'));
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await vi.advanceTimersByTimeAsync(10);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(120000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(4);
    // 定期複查（10 分鐘）在重試排程中不插隊：這一跳剛好落在 600000ms 處，
    // 若沒有 guard 會多推一次。
    await vi.advanceTimersByTimeAsync(600000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(5);
    expect(sync.getLineSnapshotSyncStatus().pending).toBe(false);
    expect(sync.getLineSnapshotSyncStatus().lastError).toBe('LINE 同步失敗');
    // 退避用完：60 秒內不會自己再推（下一次觸發是狀態變化／斷網恢復／定期複查）。
    await vi.advanceTimersByTimeAsync(60000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(5);
  });

  it('syncs saved role/global settings separately: rotate key, remove override, clear owner key', async () => {
    useFakeTimersForDebounce();
    state = {
      ...state, apiConfig: { ...apiConfig, apiKey: 'fake-app-global' },
      characters: [{ ...char, dialogueApi: { baseUrl: 'https://room.example/v1', apiKey: 'fake-room', model: 'room' } }],
    };
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await vi.advanceTimersByTimeAsync(10);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    const bodies = () => providerFetch.mock.calls.map(([_url, init]) => JSON.parse(String(init.body)));
    expect(bodies().map(b => b.provider?.apiKey)).toEqual(['fake-room']);
    state = { ...state, characters: [{ ...state.characters[0], dialogueApi: {
      ...state.characters[0].dialogueApi, apiKey: 'fake-room-rotated',
    } }] };
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(3000);
    expect(bodies().map(b => b.provider?.apiKey)).toEqual(['fake-room', 'fake-room-rotated']);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(localStorage)).not.toContain('fake-room-rotated');
    expect(sync.getLineSnapshotSyncStatus().lastFingerprint).not.toContain('fake-room');

    state = { ...state, characters: [char] };
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(3000);
    expect(bodies().at(-1).provider.apiKey).toBe('fake-app-global');
    state = { ...state, apiConfig: { ...state.apiConfig, apiKey: '' } };
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(3000);
    expect(bodies().at(-1)).toEqual({ characterId: 'char-1', provider: null });
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer provider update when the prior fetch is still in flight', async () => {
    useFakeTimersForDebounce();
    let release = () => {};
    providerFetch.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      return Response.json({ ok: true, configured: true });
    });
    state = { ...state, apiConfig: { ...apiConfig, apiKey: 'fake-first' } };
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await vi.advanceTimersByTimeAsync(20);
    state = { ...state, apiConfig: { ...apiConfig, apiKey: 'fake-second' } };
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(3000);
    expect(providerFetch).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(20);
    expect(providerFetch.mock.calls.map(([_url, init]) => JSON.parse(String(init.body)).provider.apiKey))
      .toEqual(['fake-first', 'fake-second']);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
  });

  it('角色卡／世界書內容變了也算變（指紋含世界書內容）', async () => {
    useFakeTimersForDebounce();
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await vi.advanceTimersByTimeAsync(10);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);

    state = {
      ...state,
      characters: [{
        ...char,
        mountedWorldbooks: [{ id: 'wb-1', title: '書', content: '改過的內容', disable: false }],
      }],
    };
    sync.markLineSnapshotDirty('state-change');
    await vi.advanceTimersByTimeAsync(3000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(2);
  });
});
