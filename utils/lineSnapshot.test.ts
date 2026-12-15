// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./context', () => ({
  ContextBuilder: {
    buildCurrentScheduleContext: vi.fn(async () => '行程文字'),
    todayAnniversaryHint: vi.fn(async () => '紀念日提示'),
  },
}));
vi.mock('./characterApi', () => ({
  resolveDialogueApi: vi.fn((globalApi: any) => globalApi),
}));
vi.mock('./chatContextRange', () => ({
  loadCharacterContextMessages: vi.fn(async () => []),
}));
vi.mock('./emotionState', () => ({ getLastInnerState: vi.fn(() => '內在狀態') }));
vi.mock('./userHolidays', () => ({ getCachedUserHolidayReminder: vi.fn(() => '') }));
vi.mock('./userLocation', () => ({ getUserLocationContext: vi.fn(async () => '') }));
const saveMessageOnceMock = vi.hoisted(() => vi.fn(async () => 1));
vi.mock('./db', () => ({ DB: { saveMessageOnce: saveMessageOnceMock } }));

const config = { workerUrl: 'https://sullyos-line.example.workers.dev', token: 'tok', characterId: 'char-1', enabled: true };
const globalApi: any = { baseUrl: 'https://api.example/v1', model: 'model-x', temperature: 0.7, maxTokens: 1000 };

function makeChar(overrides: Record<string, unknown> = {}): any {
  return {
    id: 'char-1',
    name: '夏以晝',
    systemPrompt: '你是夏以晝',
    mountedWorldbooks: [
      { id: 'wb-1', title: '世界書一', content: '內容一', disable: false },
      { id: 'wb-2', title: '停用的書', content: '內容二', disable: true },
    ],
    memoryPalaceInjection: '',
    showThinkingChain: false,
    dialogueApi: undefined,
    ...overrides,
  };
}

function makeUser(overrides: Record<string, unknown> = {}): any {
  return { name: 'Kess', bio: '測試自介', ...overrides };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('buildLineSnapshot：個人資料原樣帶過去，不發明、不改寫', () => {
  it('填好的個人資料＋角色 userPersona 原樣進快照', async () => {
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const char = makeChar({
      userPersona: { name: '葉安冉', appearance: '黑髮', supplement: '喜歡蘋果' },
    });
    const snapshot = await buildLineSnapshot(char, makeUser(), globalApi);
    expect(snapshot.user).toEqual({ name: 'Kess', bio: '測試自介' });
    expect(snapshot.char.userPersona).toEqual({ name: '葉安冉', appearance: '黑髮', supplement: '喜歡蘋果' });
    // 停用的世界書不進快照。
    expect(snapshot.char.mountedWorldbooks.map(book => book.id)).toEqual(['wb-1']);
    expect(snapshot.dialogueApi).toEqual({ baseUrl: 'https://api.example/v1', model: 'model-x', temperature: 0.7, maxTokens: 1000 });
  });

  it('空／預設個人資料也原樣通過（不補內容、不改預設）', async () => {
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const snapshot = await buildLineSnapshot(makeChar(), makeUser({ name: '用户', bio: '' }), globalApi);
    expect(snapshot.user).toEqual({ name: '用户', bio: '' });
    expect(snapshot.char.userPersona).toBeUndefined();
  });

  it('版本欄位齊全：schemaVersion／snapshotId／revision／contentHash／generatedAt', async () => {
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const snapshot = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    expect(snapshot.version).toBe(1);
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.snapshotId).toBe('line:char-1');
    expect(snapshot.revision).toBe(1);
    expect(snapshot.contentHash).toMatch(/^[0-9a-f]{8}$/);
    expect(Number.isFinite(snapshot.generatedAt)).toBe(true);
    expect(snapshot.uploadedAt).toBe(snapshot.generatedAt);
  });

  it('內容雜湊穩定：同樣輸入兩次雜湊相同、修訂號不變', async () => {
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const first = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    const second = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    expect(second.contentHash).toBe(first.contentHash);
    expect(second.revision).toBe(first.revision);
  });

  it('快照的 recentMessages 帶上每條的 source：Worker 那邊也認得出 LINE 來的對話', async () => {
    const chatContextRange = await import('./chatContextRange');
    vi.mocked(chatContextRange.loadCharacterContextMessages).mockResolvedValueOnce([
      { role: 'user', content: 'LINE 上說的', timestamp: 1000, metadata: { source: 'line' } },
      { role: 'assistant', content: 'App 裡回的', timestamp: 2000, metadata: {} },
    ] as any);
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const snapshot = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    expect(snapshot.recentMessages).toHaveLength(2);
    expect(snapshot.recentMessages[0]).toMatchObject({ role: 'user', content: 'LINE 上說的', source: 'line' });
    // 沒有 source 的訊息不帶這個欄位。
    expect('source' in snapshot.recentMessages[1]).toBe(false);
  });

  it('修訂號：內容變了＋1，內容回到已同步過的就不再跳', async () => {
    const { buildLineSnapshot, recordLineSnapshotSynced } = await import('./lineSnapshot');
    const first = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    expect(first.revision).toBe(1);
    recordLineSnapshotSynced(first.contentHash, first.revision);

    const changed = await buildLineSnapshot(makeChar(), makeUser({ name: 'Kess2' }), globalApi);
    expect(changed.revision).toBe(2);
    expect(changed.contentHash).not.toBe(first.contentHash);
    recordLineSnapshotSynced(changed.contentHash, changed.revision);

    const changedAgain = await buildLineSnapshot(makeChar(), makeUser({ name: 'Kess2' }), globalApi);
    expect(changedAgain.revision).toBe(2);
    expect(changedAgain.contentHash).toBe(changed.contentHash);
  });
});

describe('uploadCurrentLineSnapshot：水位只在後端 ACK 後寫', () => {
  it('上傳成功才寫水位；失敗不寫，下次還會再推', async () => {
    const { buildLineSnapshot, uploadCurrentLineSnapshot, readLineSnapshotSyncMeta } = await import('./lineSnapshot');
    const snapshot = await buildLineSnapshot(makeChar(), makeUser(), globalApi);

    // 失敗：Worker 回 500 → 拋錯、水位不動。
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, text: async () => 'boom' })));
    await expect(uploadCurrentLineSnapshot(config, makeChar(), makeUser(), globalApi)).rejects.toThrow('500');
    expect(readLineSnapshotSyncMeta().lastContentHash).toBe('');

    // 成功：水位寫進這次的雜湊與修訂號。
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => '' })));
    expect(await uploadCurrentLineSnapshot(config, makeChar(), makeUser(), globalApi)).toBe(true);
    const meta = readLineSnapshotSyncMeta();
    expect(meta.lastContentHash).toBe(snapshot.contentHash);
    expect(meta.lastRevision).toBe(snapshot.revision);
    expect(meta.lastSyncedAt).toBeGreaterThan(0);
  });
});

describe('syncLineMessages：delta-only 拉取＋去重', () => {
  const lineMessages = (items: Array<{ role: string; content: string; createdAt: number; lineEventId: string }>) => ({
    ok: true,
    json: async () => ({
      messages: items.map(item => ({ ...item, source: 'line', lineUserId: 'U123' })),
    }),
  });

  it('第一次 since=0，拉完水位推到最新 createdAt；第二次只拉新的', async () => {
    const { syncLineMessages, getLineSyncWatermark } = await import('./lineSnapshot');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(lineMessages([
        { role: 'user', content: 'LINE 第一句', createdAt: 1000, lineEventId: 'e1' },
        { role: 'assistant', content: 'LINE 回一句', createdAt: 2000, lineEventId: 'e2' },
      ]))
      .mockResolvedValueOnce(lineMessages([
        { role: 'user', content: 'LINE 新的一句', createdAt: 3000, lineEventId: 'e3' },
      ]));
    vi.stubGlobal('fetch', fetchMock);

    const first = await syncLineMessages(config, 'char-1');
    expect(first).toEqual({ pulled: 2, saved: 2 });
    expect(fetchMock.mock.calls[0][0]).toContain('since=0');
    expect(getLineSyncWatermark('char-1')).toBe(2000);
    // 寫進私聊的訊息帶 source: 'line'（地點標記的源頭）。
    expect(saveMessageOnceMock).toHaveBeenCalledTimes(2);
    expect(saveMessageOnceMock.mock.calls[0][1].metadata).toMatchObject({ source: 'line', lineEventId: 'e1' });

    const second = await syncLineMessages(config, 'char-1');
    expect(second).toEqual({ pulled: 1, saved: 1 });
    expect(fetchMock.mock.calls[1][0]).toContain('since=2000');
    expect(getLineSyncWatermark('char-1')).toBe(3000);
  });

  it('同一批重拉：deliveryId 相同（去重靠它），水位不倒退', async () => {
    const { syncLineMessages, getLineSyncWatermark } = await import('./lineSnapshot');
    const batch = lineMessages([
      { role: 'user', content: '重複的一句', createdAt: 5000, lineEventId: 'e9' },
    ]);
    vi.stubGlobal('fetch', vi.fn(async () => batch));
    await syncLineMessages(config, 'char-1');
    await syncLineMessages(config, 'char-1');
    const deliveryIds = saveMessageOnceMock.mock.calls.map(call => call[0]);
    expect(deliveryIds).toEqual(['line:e9:user', 'line:e9:user']);
    expect(getLineSyncWatermark('char-1')).toBe(5000);
  });

  it('拉取失敗（Worker 連不上）不動水位，下次從舊水位重試', async () => {
    const { syncLineMessages, getLineSyncWatermark } = await import('./lineSnapshot');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, text: async () => '' })));
    await expect(syncLineMessages(config, 'char-1')).rejects.toThrow('502');
    expect(getLineSyncWatermark('char-1')).toBe(0);
    expect(saveMessageOnceMock).not.toHaveBeenCalled();
  });

  it('顯式傳 since=0 可以強制整段重拉', async () => {
    const { syncLineMessages } = await import('./lineSnapshot');
    const fetchMock = vi.fn(async () => lineMessages([]));
    vi.stubGlobal('fetch', fetchMock);
    await syncLineMessages(config, 'char-1', 0);
    expect(fetchMock.mock.calls[0][0]).toContain('since=0');
  });
});
