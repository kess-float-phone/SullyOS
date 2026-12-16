// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 動態 import 會拉起真實的 lineSnapshot → context/db 整條鏈，第一次轉換在這台 VM 上
// 可能超過預設 5 秒超時（之後的測試走快取就很快），所以放寬。
vi.setConfig({ testTimeout: 30000 });

const buildLineSnapshot = vi.hoisted(() => vi.fn());
const uploadLineSnapshot = vi.hoisted(() => vi.fn());
const syncLineMessages = vi.hoisted(() => vi.fn());
const loadLineChannel = vi.hoisted(() => vi.fn());

vi.mock('./lineSnapshot', async importOriginal => {
  const actual = await importOriginal<typeof import('./lineSnapshot')>();
  return { ...actual, buildLineSnapshot, uploadLineSnapshot, syncLineMessages };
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
  loadLineChannel.mockReturnValue({ ...channel });
  buildLineSnapshot.mockResolvedValue({ contentHash: 'hash-1', revision: 1 });
  uploadLineSnapshot.mockResolvedValue(true);
  syncLineMessages.mockResolvedValue({ pulled: 0, saved: 0 });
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

  it('打開 App 時推拉各自獨立：上傳失敗也不擋拉取', async () => {
    uploadLineSnapshot.mockRejectedValue(new Error('Worker 500'));
    const sync = await loadSync();
    sync.requestLineSnapshotSync('app-open');
    await flush();
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(1);
    // PUSH 失敗照樣拉取（她在 LINE 上說的話還是要進 App），重試只排上傳。
    expect(syncLineMessages).toHaveBeenCalledTimes(1);
    expect(sync.getLineSnapshotSyncStatus().lastError).toContain('Worker 500');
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
    expect(sync.getLineSnapshotSyncStatus().lastError).toContain('Worker 500');
    // 退避用完：60 秒內不會自己再推（下一次觸發是狀態變化／斷網恢復／定期複查）。
    await vi.advanceTimersByTimeAsync(60000);
    expect(uploadLineSnapshot).toHaveBeenCalledTimes(5);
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
