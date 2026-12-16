// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MessageChannel } from 'node:worker_threads';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebCacheControl from '../components/settings/WebCacheControl';
import { createStaticCache } from '../worker/staticCache';
import { createWebUpdateSession, requestResourceCache } from './webUpdateSession';

const bridge = vi.hoisted(() => ({ session: null as ReturnType<typeof createWebUpdateSession> | null }));
vi.mock('./webUpdateSession', async importOriginal => {
  const actual = await importOriginal<typeof import('./webUpdateSession')>();
  return {
    ...actual,
    webUpdateSession: {
      subscribe: (fn: () => void) => bridge.session!.subscribe(fn),
      getSnapshot: () => bridge.session!.getSnapshot(),
      refreshStats: () => bridge.session!.refreshStats(),
      clearRuntime: () => bridge.session!.clearRuntime(),
    },
  };
});

const scope = 'https://app.example/SullyOS/';
const prefix = 'sully-static-%2FSullyOS%2F-v1-';
const runtime = prefix + 'runtime';
const shell = prefix + 'shell-one';
const shellUrl = scope + 'index.html?__sully_revision=r';
const unrelated = 'sully-static-%2Fother%2F-v1-runtime';
const savedOriginals = 'emoji-originals-fixture';
const localFixture = {
  os_api_config: JSON.stringify({ apiKey: 'synthetic-chat-key' }),
  sully_video_parse_key_v1: 'synthetic-video-key',
  backup_fixture: 'synthetic-backup-reference',
};
const stores = {
  characters: { id: 'role-1', name: '測試角色' },
  messages: { id: 'message-1', charId: 'role-1', content: '測試對話' },
  worldbooks: { id: 'worldbook-1', name: '測試世界書' },
  blob_assets: { id: 'asset-1', data: '使用者自己的素材' },
};

function idbResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function seedData() {
  const factory = new IDBFactory();
  vi.stubGlobal('indexedDB', factory);
  const request = factory.open('AetherOS_Data', 1);
  request.onupgradeneeded = () => {
    for (const [name, row] of Object.entries(stores)) {
      request.result.createObjectStore(name, { keyPath: 'id' }).add(row);
    }
  };
  (await idbResult(request)).close();
  for (const [name, value] of Object.entries(localFixture)) localStorage.setItem(name, value);
  return async () => {
    const db = await idbResult(factory.open('AetherOS_Data'));
    try {
      const tx = db.transaction(Object.keys(stores), 'readonly');
      for (const [name, row] of Object.entries(stores)) {
        expect(await idbResult(tx.objectStore(name).getAll())).toEqual([row]);
      }
      for (const [name, value] of Object.entries(localFixture)) expect(localStorage.getItem(name)).toBe(value);
    } finally { db.close(); }
  };
}

function fixture(optional = true, failRead = false) {
  const resource = (bytes: number) => new Response('fixture', { headers: { 'X-Sully-Cache-Bytes': String(bytes) } });
  const caches = new Map<string, Map<string, Response>>([
    [shell, new Map([[shellUrl, resource(100)]])],
    [unrelated, new Map([[scope + 'other.png', resource(50)]])],
    [savedOriginals, new Map([[scope + 'own.png', resource(50)]])],
    ...(optional ? [[runtime, new Map([[scope + 'runtime.png', resource(1024 * 1024)]])]] as const : []),
  ]);
  const cacheDelete = vi.fn(async (name: string) => caches.delete(name));
  const cacheStorage = {
    keys: async () => [...caches.keys()],
    open: async (name: string) => {
      const cache = caches.get(name) ?? new Map<string, Response>();
      if (!caches.has(name)) caches.set(name, cache);
      return { keys: async () => [...cache.keys()].map(url => new Request(url)), match: async (key: Request | string) => cache.get(typeof key === 'string' ? key : key.url)?.clone() };
    },
    delete: cacheDelete,
  } as unknown as CacheStorage;
  vi.stubGlobal('caches', cacheStorage);
  const engine = createStaticCache({
    scope, manifest: { buildId: 'one', appVersion: 'test', entries: [{ url: 'index.html', bytes: 100, revision: 'r' }], shell: ['index.html'] },
    caches: cacheStorage,
    fetch: async () => { throw new Error('unexpected network'); },
    digest: async () => { throw new Error('unexpected download'); },
    waitUntil: () => {},
  });
  const worker = Object.assign(new EventTarget(), {
    postMessage: vi.fn(({ type }: { type: string }, [port]: MessagePort[] = []) => {
      void (async () => {
        if (type === 'SULLY_CACHE_CLEAR') await engine.clearRuntime();
        if (type === 'SULLY_CACHE_TIDY') return;
        port.postMessage(failRead ? { error: '無法讀取' } : await engine.stats());
      })();
    }),
  }) as unknown as ServiceWorker;
  const container = Object.assign(new EventTarget(), { controller: worker }) as unknown as ServiceWorkerContainer;
  const session = createWebUpdateSession({
    buildId: 'one', appVersion: 'test', container,
    request: requestResourceCache, reload: vi.fn(), canReload: () => true,
  });
  bridge.session = session;
  const registration = Object.assign(new EventTarget(), { active: worker, waiting: null, installing: null }) as unknown as ServiceWorkerRegistration;
  return { cacheDelete, caches, engine, ready: () => session.attach(registration) };
}

let host: HTMLDivElement;
let root: Root;
function button(text: string) {
  const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text);
  if (!found) throw new Error(`Button not found: ${text}`);
  return found;
}
async function click(text: string) {
  await act(async () => button(text).click());
}
async function mount(f: ReturnType<typeof fixture>) {
  await f.ready();
  await act(async () => root.render(React.createElement(WebCacheControl)));
}
async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 30; attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    if (check()) return;
  }
  expect(check()).toBe(true);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('MessageChannel', MessageChannel);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  for (const key of Object.keys(localFixture)) localStorage.removeItem(key);
  vi.unstubAllGlobals();
});

describe('設定：瘦身', () => {
  it('預覽、取消都不清；確認後只移除目前 App 的下載快取，資料與啟動檔不變', async () => {
    const verifyUserData = await seedData();
    const f = fixture();
    await mount(f);
    expect(f.cacheDelete).not.toHaveBeenCalled();
    await click('瘦身');
    expect(host.textContent).toContain('預估可清除 1 項（1.0 MB）');
    expect(host.textContent).toContain('角色、對話、世界書、記憶、金鑰、備份及離線啟動檔都會保留');
    expect(f.cacheDelete).not.toHaveBeenCalled();
    await click('取消');
    expect(host.textContent).not.toContain('瘦身會清除什麼');
    expect(f.caches.has(runtime)).toBe(true);
    expect(f.cacheDelete).not.toHaveBeenCalled();

    await click('瘦身');
    await click('確認瘦身');
    await waitFor(() => host.textContent?.includes('已清除下載快取') ?? false);
    expect(f.cacheDelete.mock.calls).toEqual([[runtime]]);
    expect([...f.caches.keys()]).toEqual([shell, unrelated, savedOriginals]);
    expect(await f.engine.stats()).toMatchObject({ offlineReady: true, shellBytes: 100, runtimeEntries: 0 });
    await verifyUserData();
  });

  it('瘦身後五張記憶表的所有記錄（含向量、關聯與盒子）完全不變', async () => {
    const factory = new IDBFactory();
    vi.stubGlobal('indexedDB', factory);
    const memoryStores = {
      memory_nodes: { keyPath: 'id', rows: [
        { id: 'node-1', charId: 'role-1', content: '記憶一', eventBoxId: 'event-1' },
        { id: 'node-2', charId: 'role-1', content: '記憶二' },
      ] },
      memory_vectors: { keyPath: 'memoryId', rows: [
        { memoryId: 'node-1', charId: 'role-1', dimensions: 3, vector: new Uint8Array(new Float32Array([0.125, -0.75, 0.5]).buffer) },
        { memoryId: 'node-2', charId: 'role-1', dimensions: 3, vector: [0.25, 0.5, -0.125] },
      ] },
      memory_links: { keyPath: 'id', rows: [
        { id: 'link-1', charId: 'role-1', sourceId: 'node-1', targetId: 'node-2', type: 'temporal', strength: 0.75 },
      ] },
      topic_boxes: { keyPath: 'id', rows: [
        { id: 'topic-1', charId: 'role-1', topic: '測試話題', messageIds: [1, 2], status: 'sealed' },
      ] },
      event_boxes: { keyPath: 'id', rows: [
        { id: 'event-1', charId: 'role-1', name: '測試事件', liveMemoryIds: ['node-1'], archivedMemoryIds: [] },
      ] },
    };
    const tableNames = Object.keys(memoryStores);
    const request = indexedDB.open('AetherOS_Data', 1);
    request.onupgradeneeded = () => {
      for (const [name, { keyPath, rows }] of Object.entries(memoryStores)) {
        const store = request.result.createObjectStore(name, { keyPath });
        for (const row of rows) store.add(row);
      }
    };
    (await idbResult(request)).close();

    // fake-indexeddb 的 structured clone 會跨 jsdom realm；用型別標籤和原始位元組比對。
    const comparable = (rows: unknown[]) => rows.map(row => {
      const value = row as { vector?: unknown };
      if (!ArrayBuffer.isView(value.vector)) return value;
      const { buffer, byteOffset, byteLength } = value.vector;
      return { ...value, vector: {
        type: Object.prototype.toString.call(value.vector),
        bytes: Array.from(new Uint8Array(buffer, byteOffset, byteLength)),
      } };
    });
    const snapshot = async () => {
      const db = await idbResult(indexedDB.open('AetherOS_Data'));
      try {
        const tx = db.transaction(tableNames, 'readonly');
        return await Promise.all(tableNames.map(async name => ({
          name, rows: comparable(await idbResult(tx.objectStore(name).getAll())),
        })));
      } finally { db.close(); }
    };
    const before = await snapshot();
    for (const { name, rows } of before) {
      expect(rows, name).toEqual(comparable(memoryStores[name as keyof typeof memoryStores].rows));
    }

    const f = fixture();
    await mount(f);
    await click('瘦身');
    await click('確認瘦身');
    await waitFor(() => host.textContent?.includes('已清除下載快取') ?? false);
    expect(f.cacheDelete.mock.calls).toEqual([[runtime]]);
    expect(f.caches.has(runtime)).toBe(false);
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    { optional: false, failRead: false, hint: '目前沒有可清除的快取' },
    { optional: true, failRead: true, hint: '還沒讀到快取用量' },
  ])('空快取或讀取失敗不允許確認（optional=$optional, failRead=$failRead）',
    async ({ optional, failRead, hint }) => {
      const f = fixture(optional, failRead);
      await mount(f);
      await click('瘦身');
      expect(host.textContent).toContain(hint);
      expect(button('確認瘦身').disabled).toBe(true);
      await click('確認瘦身');
      expect(f.cacheDelete).not.toHaveBeenCalled();
    },
  );
});
