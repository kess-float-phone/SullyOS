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
const receiptStore = vi.hoisted(() => new Map<string, number>());
const receiveMock = vi.hoisted(() => vi.fn(async (row:any, scope:string, id:string) => {
  const key = id+':'+scope+':'+(row.decision==='excluded'?row.id:row.eventId);
  const existing = receiptStore.has(key);
  receiptStore.set(key,row.id);
  return {id:row.id, inserted:!existing};
}));
vi.mock('./lineReceipts',()=>({ receive:receiveMock, expireReceipts:async()=>{}, exportLineMemoryTombstones:async()=>undefined }));
vi.mock('./lineMemoryBridge',()=>({runLineMemoryBridge:vi.fn()}));
const cutoverOverride = vi.hoisted(() => ({ value: null as null | { cutoff: number } }));
vi.mock('./lineLegacyMigration', async importOriginal => {
  const actual = await importOriginal<typeof import('./lineLegacyMigration')>();
  return { ...actual, readLineLegacyCutover: async (id: string) =>
    cutoverOverride.value ? { ...cutoverOverride.value, scope: 'a'.repeat(64), binding: 'b', charId: id, id: 0, version: 1, archived: 0 } : actual.readLineLegacyCutover(id) };
});
const scope='a'.repeat(64);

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
  cutoverOverride.value = null;
  vi.resetModules();
  vi.clearAllMocks();
  receiptStore.clear();
  localStorage.clear();
  localStorage.setItem('sully_line_channel_v1',JSON.stringify(config));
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
    expect(snapshot.char.mountedWorldbooks!.map(book => book.id)).toEqual(['wb-1']);
    expect(snapshot.dialogueApi).toEqual({ baseUrl: 'https://api.example/v1', model: 'model-x', temperature: 0.7, maxTokens: 1000 });
  });

  it('T-36：在放歌時帶 listeningNow 並算進內容雜湊；沒在放不帶這個欄位', async () => {
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const music = await import('./musicPlaybackStatus');
    const idle = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    expect('listeningNow' in idle).toBe(false);
    music.publishMusicPlaybackStatus({ songId: 1, title: '晴天', artists: '周杰倫', playing: true, positionSec: 0, durationSec: 0, listeningWith: [], at: 5000 });
    const playing = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    music.publishMusicPlaybackStatus(null);
    expect(playing.listeningNow).toEqual({ title: '晴天', artists: '周杰倫', together: false, startedAt: 5000 });
    expect(playing.contentHash).not.toBe(idle.contentHash);
  });

  it('T-58：有天氣才帶 weatherText 並算進內容雜湊；傳 null 不帶', async () => {
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const weather = { text: '🌤️ 【台北实时天气】', fetchedAt: 1_000, expiresAt: 7_201_000 };
    const none = await buildLineSnapshot(makeChar(), makeUser(), globalApi, undefined, [], [], undefined, null, null);
    expect('weatherText' in none).toBe(false);
    const withWeather = await buildLineSnapshot(makeChar(), makeUser(), globalApi, undefined, [], [], undefined, null, weather);
    expect(withWeather.weatherText).toEqual(weather);
    expect(withWeather.contentHash).not.toBe(none.contentHash);
  });

  it('T-01-2：接了日記本才帶 diaryKind 並算進內容雜湊', async () => {
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const none = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
    expect('diaryKind' in none).toBe(false);
    localStorage.setItem('os_realtime_config', JSON.stringify({ feishuEnabled: true, feishuAppId: 'a', feishuAppSecret: 'b', feishuBaseId: 'c', feishuTableId: 'd' }));
    try {
      const withDiary = await buildLineSnapshot(makeChar(), makeUser(), globalApi);
      expect(withDiary.diaryKind).toBe('feishu');
      expect(withDiary.contentHash).not.toBe(none.contentHash);
      expect(JSON.stringify(withDiary)).not.toContain('"b"');
    } finally { localStorage.removeItem('os_realtime_config'); }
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

  it('keeps model credentials and unrelated fields out of the snapshot before any network call', async () => {
    const { buildLineSnapshot } = await import('./lineSnapshot');
    const role = makeChar({
      dialogueApi: { baseUrl: 'https://room.example/v1', apiKey: 'FAKE_ROOM_SECRET', model: 'role-model' },
      emotionConfig: { enabled: true, api: { apiKey: 'FAKE_EMOTION_SECRET' } },
      memoryPalaceConfig: { embedding: { apiKey: 'FAKE_EMBEDDING_SECRET' } },
      home3D: { petLife: { pets: [{ name: 'Test pet', assetId: 'pet_cat', ignored: 'FAKE_PET_SECRET' }] } },
    });
    const snapshot = await buildLineSnapshot(role, makeUser(), { ...globalApi, apiKey: 'FAKE_MAIN_SECRET' });
    expect(JSON.stringify(snapshot)).not.toMatch(/FAKE_\w+_SECRET/);
    expect(snapshot.char.emotionConfig).toEqual({ enabled: true });
    expect(snapshot.char.home3D).toEqual({ petLife: { pets: [{ name: 'Test pet', assetId: 'pet_cat' }] } });
    expect(snapshot.char.mountedWorldbooks!.map(book => book.id)).toEqual(['wb-1']);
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
  it('does not send credentials if even a 200 snapshot response fails to confirm the binding', async () => {
    const { uploadCurrentLineSnapshot } = await import('./lineSnapshot');
    const { saveLineChannel } = await import('./lineChannel');
    saveLineChannel(config);
    const reply = vi.fn(async () => Response.json({ ok: true, characterId: 'different-character' }));
    vi.stubGlobal('fetch', reply);
    await expect(uploadCurrentLineSnapshot(config, makeChar(), makeUser(), { ...globalApi, apiKey: 'FAKE_KEY' }))
      .rejects.toThrow('未確認此角色綁定');
    expect(reply).toHaveBeenCalledTimes(1);
  });

  it('上傳成功才寫水位；失敗不寫，下次還會再推', async () => {
    const { buildLineSnapshot, uploadCurrentLineSnapshot, readLineSnapshotSyncMeta } = await import('./lineSnapshot');
    const snapshot = await buildLineSnapshot(makeChar(), makeUser(), globalApi);

    // 失敗：Worker 回 500 → 拋錯、水位不動。
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, text: async () => 'boom' })));
    await expect(uploadCurrentLineSnapshot(config, makeChar(), makeUser(), globalApi)).rejects.toThrow('500');
    expect(readLineSnapshotSyncMeta().lastContentHash).toBe('');

    // 成功：新角色先建立快照，再獨立同步模型；這裡的 API 沒 key，故明確停用。
    const { saveLineChannel } = await import('./lineChannel');
    saveLineChannel(config);
    const fetchMock = vi.fn(async (url: string, _init: RequestInit) => url.endsWith('/line-snapshot')
      ? Response.json({ ok: true, characterId: 'char-1' }) : Response.json({ ok: true, configured: false }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await uploadCurrentLineSnapshot(config, makeChar(), makeUser(), globalApi)).toBe(true);
    expect(fetchMock.mock.calls).toHaveLength(2);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/line-snapshot$/);
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/line-provider$/);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({ characterId: 'char-1', provider: null });
    const meta = readLineSnapshotSyncMeta();
    expect(meta.lastContentHash).toBe(snapshot.contentHash);
    expect(meta.lastRevision).toBe(snapshot.revision);
    expect(meta.lastSyncedAt).toBeGreaterThan(0);
  });
});

type FixtureMessage = { role: string; content: string; createdAt: number; lineEventId: string | null; outboxId?: number };
const lineMessages = (items: FixtureMessage[], nextCursor: string | null = null) => Response.json({
  ok: true, nextCursor, scope, characterId:'char-1',protocol:'owner-text-v1',
  messages: items.map((item, i) => ({ outboxId: i + 1, ...item, source:'line',lineUserId:null,
    ...(item.role==='user' && item.lineEventId ? {decision:'owner-text',chatType:'user',scope} : {decision:'excluded',scope:null,content:''}) })),
});
const isAck = (url: string) => new URL(url).pathname.endsWith('/ack');
const mockBatch = (items: FixtureMessage[]) => vi.fn(async (url: string) =>
  isAck(url) ? Response.json({ ok: true }) : lineMessages(items));

describe('syncLineMessages：游標拉取＋落盤確認', () => {
  it('每輪不帶游標起步；同毫秒續頁後保存短頁末筆而非 null', async () => {
    const { syncLineMessages } = await import('./lineSnapshot');
    const { getLineImportCursor } = await import('./lineOutboxImport');
    localStorage.setItem('sully_line_sync_watermark_v1', '{"char-1":5000}');
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      role: 'user', content: 'LINE fixture', createdAt: 1000, lineEventId: 'e' + (i + 1),
    }));
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (isAck(url)) {
        const { ids } = JSON.parse(String(init?.body));
        expect(receiptStore.size).toBe(ids[ids.length - 1]);
        return Response.json({ ok: true });
      }
      if (new URL(url).pathname.endsWith('/binding')) return lineMessages([]);
      const params = new URL(url).searchParams;
      if (params.get('cursor') === '1000:100') {
        return lineMessages([{ role: 'assistant', content: 'LINE fixture', createdAt: 1000, lineEventId: 'e100', outboxId: 101 }]);
      }
      expect(params.get('since')).toBe('0');
      expect(params.has('cursor')).toBe(false);
      return receiptStore.size ? lineMessages([]) : lineMessages(firstPage, '1000:100');
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await syncLineMessages(config, 'char-1')).toEqual({ pulled: 101, excluded: 1, saved: 101 });
    expect(getLineImportCursor(scope, 'char-1')).toEqual({ createdAt: 1000, id: 101 });
    expect(await syncLineMessages(config, 'char-1')).toEqual({ pulled: 0, excluded: 0, saved: 0 });
    expect(getLineImportCursor(scope, 'char-1')).toEqual({ createdAt: 1000, id: 101 });
    expect(localStorage.getItem('sully_line_sync_watermark_v1')).toBe('{"char-1":5000}');
    expect(receiveMock.mock.calls[0][0]).toMatchObject({ decision:'owner-text',eventId:'e1' });
  });

  it('GET 失敗或舊回應格式時不 ACK、不落盤、不寫入游標', async () => {
    const { syncLineMessages } = await import('./lineSnapshot');
    const { getLineImportCursor } = await import('./lineOutboxImport');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ ok: true, messages: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(syncLineMessages(config, 'char-1')).rejects.toThrow('502');
    await expect(syncLineMessages(config, 'char-1')).rejects.toThrow('版本相符');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getLineImportCursor(scope, 'char-1')).toBeNull();
    expect(receiveMock).not.toHaveBeenCalled();
  });

  it('不把 ACK 2xx 的錯誤回應當成功；重播只算拉回、不算新增', async () => {
    const { syncLineMessages } = await import('./lineSnapshot');
    const { getLineImportCursor } = await import('./lineOutboxImport');
    const batch = [{ role: 'user', content: 'LINE fixture', createdAt: 5000, lineEventId: 'e9' }];
    let validAck = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      isAck(url) ? Response.json({ ok: validAck }) : lineMessages(batch)));
    await expect(syncLineMessages(config, 'char-1')).rejects.toThrow('未確認');
    expect(getLineImportCursor(scope, 'char-1')).toBeNull();
    validAck = true;
    expect(await syncLineMessages(config, 'char-1')).toEqual({ pulled: 1, excluded: 0, saved: 0 });
    expect(getLineImportCursor(scope, 'char-1')).toEqual({ createdAt: 5000, id: 1 });
    expect([...receiptStore.keys()]).toEqual(['char-1:'+scope+':e9']);
  });

  it('事件 ID 缺失時不同 outbox ID 不會被合併，重拉仍可去重', async () => {
    const { syncLineMessages } = await import('./lineSnapshot');
    vi.stubGlobal('fetch', mockBatch([
      { role: 'user', content: 'synthetic 1', createdAt: 5000, lineEventId: null },
      { role: 'user', content: 'synthetic 2', createdAt: 5000, lineEventId: null },
    ]));
    expect(await syncLineMessages(config, 'char-1')).toEqual({ pulled: 2, excluded: 2, saved: 2 });
    expect(await syncLineMessages(config, 'char-1')).toEqual({ pulled: 2, excluded: 2, saved: 0 });
  });
});

it('passes display-only text of excluded rows through, and ignores a malformed one without blocking sync',async()=>{
  const { syncLineMessages } = await import('./lineSnapshot');
  const data=await lineMessages([
    {role:'assistant',content:'',createdAt:1,lineEventId:'e1'},
    {role:'assistant',content:'',createdAt:2,lineEventId:'e2'},
    {role:'assistant',content:'',createdAt:3,lineEventId:'e3'},
  ]).json();
  data.messages[0].displayText='角色回覆原文';
  data.messages[1].displayText=42;
  data.messages[2].displayText='x'.repeat(5001);
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>isAck(url)?Response.json({ok:true}):url.includes('/binding?')?lineMessages([]):Response.json(data)));
  expect(await syncLineMessages(config,'char-1')).toEqual({ pulled: 3, excluded: 3, saved: 3 });
  expect(receiveMock.mock.calls.map(call=>call[0].displayText)).toEqual(['角色回覆原文',undefined,undefined]);
  expect(receiveMock.mock.calls[0][0]).toMatchObject({ decision:'excluded', content:'', role:'assistant' });
});
it('rejects a contradictory group classification before receipt or ACK',async()=>{
  const {syncLineMessages}=await import('./lineSnapshot');
  const data=await lineMessages([{role:'user',content:'test',createdAt:1,lineEventId:'e'}]).json();
  data.messages[0].chatType='group';
  const transport=vi.fn(async(url:string)=>url.includes('/binding?')?lineMessages([]):Response.json(data));
  vi.stubGlobal('fetch',transport);
  await expect(syncLineMessages(config,'char-1')).rejects.toThrow('版本相符');
  expect(transport).toHaveBeenCalledTimes(2);
  expect(receiveMock).not.toHaveBeenCalled();
});
describe('buildLineSnapshot：快照白名單（私聊原文與定位預設不上雲）', () => {
  it('不讀取或回傳聊天原文與定位；世界書仍保留角色設定', async () => {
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
    expect(chatContextRange.loadCharacterContextMessages).not.toHaveBeenCalled();
    expect(snapshot.recentMessages).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE-APP-SECRET');
    expect(JSON.stringify(snapshot)).not.toContain('LINE 上說的');
    expect(JSON.stringify(snapshot)).not.toContain('LINE 回一句');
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
    // 角色對話 API 不進 char：快照層的 dialogueApi 只帶非密鑰的模型資訊，
    // 憑證走獨立的加密綁定（見 utils/lineProvider）。
    expect('dialogueApi' in snapshot.char).toBe(false);
    // 這個測試 mock 掉 resolveDialogueApi（直接回 globalApi），所以快照層
    // dialogueApi 就是 globalApi 的四個欄位，不含 apiKey。
    expect(snapshot.dialogueApi).toEqual({ baseUrl: 'https://api.example/v1', model: 'model-x', temperature: 0.7, maxTokens: 1000 });
    // 情緒設定只留 enabled，舊版情緒 API key 不上雲。
    expect(snapshot.char.emotionConfig).toEqual({ enabled: true });
    // Worker 不讀的欄位根本不在白名單裡。
    expect('avatar' in snapshot.char).toBe(false);
    expect('appLockEnabled' in snapshot.char).toBe(false);
  });
});

describe('readOwnerDmPalaceNodes：cutover 之後最重要的記憶宮殿節點（唯讀）', () => {
  const cutoff = Date.parse('2026-12-16T10:00:00+08:00');
  const node = (id: string, createdAt: number, importance: number, extra: Record<string, unknown> = {}) =>
    ({ id, charId: 'char-1', content: id, room: 'living_room', tags: [], importance, mood: 'calm', embedded: true,
      createdAt, lastAccessedAt: createdAt, accessCount: 0, ...extra });

  it('keeps extracted nodes dated after the cutover, most important first, at most 8; leaves the rest out', async () => {
    cutoverOverride.value = { cutoff };
    const { MemoryNodeDB } = await import('./memoryPalace/db');
    const getByCharId = vi.spyOn(MemoryNodeDB, 'getByCharId').mockResolvedValue([
      node('BEFORE', cutoff - 1, 10),
      node('DIGESTED', cutoff + 10, 10, { origin: 'digestion' }),
      node('DERIVED', cutoff + 10, 10, { sourceId: 'x' }),
      node('BOX', cutoff + 10, 10, { isBoxSummary: true }),
      node('IMPORTED', cutoff + 10, 10, { legacyCsy: { originalId: 'o', title: 't', originalContent: 'c' } }),
      node('FUTURE', Date.now() + 86_400_000, 10),
      node('OLD-MESSAGE', cutoff + 10, 10, { relativeTimeAnchor: { dateKey: '2026-12-01', source: 'message' } }),
      node('NO-DATE', Number.NaN, 10),
      ...Array.from({ length: 9 }, (_, i) => node('AFTER-' + i, cutoff + 1000 + i, i + 1)),
    ] as never);
    const { readOwnerDmPalaceNodes, buildLineSnapshot } = await import('./lineSnapshot');
    const nodes = await readOwnerDmPalaceNodes(makeChar({ memoryPalaceEnabled: true }));
    expect(getByCharId).toHaveBeenCalledWith('char-1');
    expect(nodes.map(n => n.content)).toEqual(['AFTER-8', 'AFTER-7', 'AFTER-6', 'AFTER-5', 'AFTER-4', 'AFTER-3', 'AFTER-2', 'AFTER-1']);
    expect(Object.keys(nodes[0]).sort()).toEqual(['content', 'createdAt', 'importance']);
    const snap = await buildLineSnapshot(makeChar({ memoryPalaceEnabled: true }), { name: 'Kess' } as never, globalApi);
    expect(snap.ownerDmPalace?.map(n => n.content)).toEqual(nodes.map(n => n.content));
  });

  it('sends nothing with the palace off or without a sealed cutover', async () => {
    const { MemoryNodeDB } = await import('./memoryPalace/db');
    vi.spyOn(MemoryNodeDB, 'getByCharId').mockResolvedValue([node('AFTER', cutoff + 1000, 9)] as never);
    const { readOwnerDmPalaceNodes, buildLineSnapshot } = await import('./lineSnapshot');
    cutoverOverride.value = { cutoff };
    expect(await readOwnerDmPalaceNodes(makeChar({ memoryPalaceEnabled: false }))).toEqual([]);
    cutoverOverride.value = null;
    expect(await readOwnerDmPalaceNodes(makeChar({ memoryPalaceEnabled: true }))).toEqual([]);
    const snap = await buildLineSnapshot(makeChar({ memoryPalaceEnabled: true }), { name: 'Kess' } as never, globalApi);
    expect('ownerDmPalace' in snap).toBe(false);
  });
});
