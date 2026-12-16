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
// saveMessageOnce 的寫入語意模擬：與 utils/db.ts 相同——同一個
// charId＋deliveryId 只寫一筆，重放回傳既有 ID（saved 計數因此不能
// 用來判斷真的新寫了幾則）。store 在 beforeEach 清掉。
const saveMessageOnceStore = vi.hoisted(() => new Map<string, number>());
const saveMessageOnceMock = vi.hoisted(() => vi.fn(async (deliveryId: string, msg: any) => {
  const key = `${msg.charId}:${deliveryId}`;
  const existing = saveMessageOnceStore.get(key);
  if (existing !== undefined) return existing;
  const id = saveMessageOnceStore.size + 1;
  saveMessageOnceStore.set(key, id);
  return id;
}));
const getCharacterMock = vi.hoisted(() => vi.fn(async (_id: string) => undefined as any));
const getUserProfileMock = vi.hoisted(() => vi.fn(async () => null as any));
vi.mock('./db', () => ({ DB: { saveMessageOnce: saveMessageOnceMock, getCharacter: getCharacterMock, getUserProfile: getUserProfileMock } }));
// 記憶橋的邊界一律 mock：不斷言管線內部，只斷言 syncLineMessages 有沒有呼叫它、
// 用什麼參數呼叫（force=false、不逐則強制總結）。
const processNewMessagesWithAutoArchiveMock = vi.hoisted(() => vi.fn(async () => null));
vi.mock('./memoryPalace/autoArchive', () => ({ processNewMessagesWithAutoArchive: processNewMessagesWithAutoArchiveMock }));
const resolveMemoryPalaceLlmMock = vi.hoisted(() => vi.fn((_lightLLM: any) => ({ baseUrl: 'https://llm.example/v1', apiKey: 'llm-key', model: 'light-model' })));
const hasRunnableMemoryPalaceLlmMock = vi.hoisted(() => vi.fn(() => true));
vi.mock('./memoryPalace/pipeline', () => ({ resolveMemoryPalaceLlm: resolveMemoryPalaceLlmMock, hasRunnableMemoryPalaceLlm: hasRunnableMemoryPalaceLlmMock }));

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
  saveMessageOnceStore.clear();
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

  it('快照的 recentMessages 只留 LINE 線程：App 私聊原文不進快照', async () => {
    const chatContextRange = await import('./chatContextRange');
    vi.mocked(chatContextRange.loadCharacterContextMessages).mockResolvedValueOnce([
      { role: 'user', content: 'LINE 上說的', timestamp: 1000, metadata: { source: 'line' } },
      { role: 'assistant', content: 'App 裡回的', timestamp: 2000, metadata: {} },
    ] as any);
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const snapshot = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    // App 裡回的那句是私聊原文，不進快照；LINE 那句留著，Worker 才能接續上下文。
    expect(snapshot.recentMessages).toHaveLength(1);
    expect(snapshot.recentMessages[0]).toMatchObject({ role: 'user', content: 'LINE 上說的', source: 'line' });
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

  it('去重：同一批 outbox 事件拉兩次，IndexedDB 裡只有一筆（同一個 deliveryId）', async () => {
    const { syncLineMessages } = await import('./lineSnapshot');
    const batch = lineMessages([
      { role: 'user', content: 'LINE 上說的備用鑰匙', createdAt: 5000, lineEventId: 'e9' },
    ]);
    vi.stubGlobal('fetch', vi.fn(async () => batch));
    await syncLineMessages(config, 'char-1');
    await syncLineMessages(config, 'char-1');
    // 兩次都用同一個去重鍵寫同一個角色：模擬的 store 裡只有一筆。
    expect(saveMessageOnceStore.size).toBe(1);
    expect([...saveMessageOnceStore.keys()]).toEqual(['char-1:line:e9:user']);
    // 寫進去的那筆屬於正確的角色、帶 LINE 來源標記。
    expect(saveMessageOnceMock.mock.calls[0][1]).toMatchObject({ charId: 'char-1', content: 'LINE 上說的備用鑰匙' });
    expect(saveMessageOnceMock.mock.calls[0][1].metadata).toMatchObject({ source: 'line', deliveryId: 'line:e9:user' });
  });
});

describe('syncLineMessages：記憶橋（LINE → 原生記憶管線）', () => {
  const lineMessages = (items: Array<{ role: string; content: string; createdAt: number; lineEventId: string }>) => ({
    ok: true,
    json: async () => ({
      messages: items.map(item => ({ ...item, source: 'line', lineUserId: 'U123' })),
    }),
  });

  /** 記憶橋跑起來的最低條件：角色開了記憶宮殿＋embedding／lightLLM 已配置。 */
  function enableMemoryBridge() {
    localStorage.setItem('os_memory_palace_config', JSON.stringify({
      embedding: { baseUrl: 'https://emb.example/v1', apiKey: 'emb-key', model: 'emb-model', dimensions: 1024 },
      lightLLM: { baseUrl: 'https://llm.example/v1', apiKey: 'llm-key', model: 'light-model' },
    }));
    getCharacterMock.mockResolvedValue({ id: 'char-1', name: '夏以晝', memoryPalaceEnabled: true } as any);
    getUserProfileMock.mockResolvedValue({ name: 'Kess' } as any);
  }

  it('拉取成功後呼叫 processNewMessagesWithAutoArchive（force=false，不逐則強制總結）', async () => {
    enableMemoryBridge();
    const { syncLineMessages } = await import('./lineSnapshot');
    vi.stubGlobal('fetch', vi.fn(async () => lineMessages([
      { role: 'user', content: 'LINE 第一句', createdAt: 1000, lineEventId: 'e1' },
    ])));
    const result = await syncLineMessages(config, 'char-1');
    expect(result).toEqual({ pulled: 1, saved: 1 });
    // 橋是 fire-and-forget：等它在背景跑完再斷言。
    await vi.waitFor(() => expect(processNewMessagesWithAutoArchiveMock).toHaveBeenCalledTimes(1));
    expect(processNewMessagesWithAutoArchiveMock).toHaveBeenCalledWith(
      [],
      'char-1',
      '夏以晝',
      { baseUrl: 'https://emb.example/v1', apiKey: 'emb-key', model: 'emb-model', dimensions: 1024 },
      { baseUrl: 'https://llm.example/v1', apiKey: 'llm-key', model: 'light-model' },
      'Kess',
      false,
    );
  });

  it('觸發條件是「拉取成功」，不是 saved 計數：同一批重拉（0 則新寫入）也會再檢查一次', async () => {
    enableMemoryBridge();
    const { syncLineMessages } = await import('./lineSnapshot');
    const batch = lineMessages([
      { role: 'user', content: '重複的一句', createdAt: 5000, lineEventId: 'e9' },
    ]);
    vi.stubGlobal('fetch', vi.fn(async () => batch));
    await syncLineMessages(config, 'char-1');
    await syncLineMessages(config, 'char-1');
    // 第二次重放沒有新寫入（store 仍只有一筆），但兩次拉取都成功，橋各跑一次。
    expect(saveMessageOnceStore.size).toBe(1);
    await vi.waitFor(() => expect(processNewMessagesWithAutoArchiveMock).toHaveBeenCalledTimes(2));
  });

  it('角色沒開記憶宮殿／沒配 embedding 時不呼叫（靜默跳過，不報錯）', async () => {
    getCharacterMock.mockResolvedValue({ id: 'char-1', name: '夏以晝', memoryPalaceEnabled: false } as any);
    const { syncLineMessages } = await import('./lineSnapshot');
    vi.stubGlobal('fetch', vi.fn(async () => lineMessages([
      { role: 'user', content: 'LINE 第一句', createdAt: 1000, lineEventId: 'e1' },
    ])));
    expect(await syncLineMessages(config, 'char-1')).toEqual({ pulled: 1, saved: 1 });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(processNewMessagesWithAutoArchiveMock).not.toHaveBeenCalled();
  });

  it('記憶呼叫拋錯時同步照樣成功（失敗隔離：只記 log）', async () => {
    enableMemoryBridge();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    processNewMessagesWithAutoArchiveMock.mockRejectedValueOnce(new Error('LLM 掛了'));
    const { syncLineMessages } = await import('./lineSnapshot');
    vi.stubGlobal('fetch', vi.fn(async () => lineMessages([
      { role: 'user', content: 'LINE 第一句', createdAt: 1000, lineEventId: 'e1' },
    ])));
    const result = await syncLineMessages(config, 'char-1');
    expect(result).toEqual({ pulled: 1, saved: 1 });
    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[LineMemoryBridge]'),
      expect.anything(),
    ));
  });
});

describe('buildLineSnapshot：快照白名單（私聊原文與定位預設不上雲）', () => {
  it('私聊原文與定位不進快照；世界書關鍵字不過濾（LINE 與 App 拿到同一份角色設定）', async () => {
    const chatContextRange = await import('./chatContextRange');
    vi.mocked(chatContextRange.loadCharacterContextMessages).mockResolvedValueOnce([
      { role: 'user', content: 'PRIVATE-APP-SECRET-把備用鑰匙放紫色鐵盒', timestamp: 1000, metadata: {} },
      { role: 'user', content: 'LINE 上說的', timestamp: 2000, metadata: { source: 'line' } },
      { role: 'assistant', content: 'LINE 回一句', timestamp: 3000, metadata: { source: 'line' } },
    ] as any);
    const char = makeChar({
      mountedWorldbooks: [
        { id: 'wb-kw', title: '關鍵字書', content: '提到紫色鐵盒時要記得備用鑰匙', disable: false },
      ],
    });
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const snapshot = await buildLineSnapshot(char, makeUser(), globalApi);
    // recentMessages 只剩 LINE 線程。
    expect(snapshot.recentMessages.map(m => m.content)).toEqual(['LINE 上說的', 'LINE 回一句']);
    // 整份快照裡沒有任何一句 App 私聊原文。
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE-APP-SECRET');
    // 定位欄位根本不組。
    expect('locationContext' in snapshot).toBe(false);
    expect(snapshot.locationContext).toBeUndefined();
    // 世界書不過濾關鍵字：LINE 這邊收到的角色設定與 App 那邊一致，
    // 關鍵字條目（紫色鐵盒）在快照裡原樣帶著，Worker 拿 LINE 新訊息現匹配。
    expect(snapshot.char.mountedWorldbooks?.map(book => book.id)).toEqual(['wb-kw']);
    expect(JSON.stringify(snapshot.char.mountedWorldbooks)).toContain('紫色鐵盒');
  });

  it('角色白名單：只帶 Worker 讀的欄位，apiKey 與其它私檔不上雲', async () => {
    const char = makeChar({
      dialogueApi: { baseUrl: 'https://x.example/v1', model: 'm', apiKey: 'SECRET-KEY', temperature: 0.7 },
      emotionConfig: { enabled: true, api: { baseUrl: 'https://e.example', apiKey: 'EMOTION-SECRET', model: 'e' } },
      avatar: 'avatar-blob-id',
      appLockEnabled: true,
    });
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const snapshot = await buildLineSnapshot(char, makeUser(), globalApi);
    const dumped = JSON.stringify(snapshot);
    expect(dumped).not.toContain('SECRET-KEY');
    expect(dumped).not.toContain('EMOTION-SECRET');
    // 對話 API 只留 Worker 調模型要的四個欄位（Worker 用自己的 JUZI_API_KEY）。
    expect(snapshot.char.dialogueApi).toEqual({ baseUrl: 'https://x.example/v1', model: 'm', temperature: 0.7 });
    // 情緒設定只留 enabled，舊版情緒 API key 不上雲。
    expect(snapshot.char.emotionConfig).toEqual({ enabled: true });
    // Worker 不讀的欄位根本不在白名單裡。
    expect('avatar' in snapshot.char).toBe(false);
    expect('appLockEnabled' in snapshot.char).toBe(false);
  });
});
