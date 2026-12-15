// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

const watch = vi.hoisted(() => vi.fn());
vi.mock('./webUpdateSession', () => ({ watchWebUpdates: watch, changeWebUpdateActivity: vi.fn() }));
vi.mock('./databaseOpenDiagnostics', () => ({ recordDatabaseOpen: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); watch.mockReset(); });

it('shares one pending registration with the first reply and does not await cache preparation', async () => {
  vi.resetModules();
  let registered!: (reg: any) => void, ready!: () => void;
  const reg = { scope: '/SullyOS/' };
  const register = vi.fn(() => new Promise(resolve => { registered = resolve; }));
  const controller = { postMessage: vi.fn() };
  vi.stubGlobal('navigator', { serviceWorker: { register, ready: new Promise<void>(resolve => { ready = resolve; }), controller } });
  // Cache attachment can remain pending indefinitely without becoming a readiness gate.
  watch.mockReturnValue(new Promise(() => {}));
  const { KeepAlive } = await import('./keepAlive');
  const init = KeepAlive.init(), first = KeepAlive.start();
  expect(register).toHaveBeenCalledOnce();
  registered(reg); await Promise.resolve();
  expect(watch).toHaveBeenCalledWith(reg);
  expect(controller.postMessage).not.toHaveBeenCalled();
  ready(); await Promise.all([init, first]);
  expect(controller.postMessage).toHaveBeenCalledWith({ type: 'keepalive-start' });
  await KeepAlive.start();
  expect(register).toHaveBeenCalledOnce();
});

it('allows another registration attempt after failure without leaving a rejected readiness promise', async () => {
  vi.resetModules();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const register = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ scope: '/' });
  vi.stubGlobal('navigator', { serviceWorker: { register, ready: Promise.resolve(), controller: null } });
  const { KeepAlive } = await import('./keepAlive');
  await KeepAlive.init(); await KeepAlive.init();
  expect(register).toHaveBeenCalledTimes(2);
});

it('refcount：重疊的 start 只啟動一次，第一個 stop 不關，最後一個 stop 才關', async () => {
  vi.resetModules();
  const controller = { postMessage: vi.fn() };
  vi.stubGlobal('navigator', {
    serviceWorker: {
      register: vi.fn().mockResolvedValue({ scope: '/' }),
      ready: Promise.resolve(),
      controller,
    },
  });
  const { KeepAlive } = await import('./keepAlive');
  await KeepAlive.start();
  expect(KeepAlive.isActive()).toBe(true);
  expect(controller.postMessage).toHaveBeenCalledTimes(1);
  expect(controller.postMessage).toHaveBeenCalledWith({ type: 'keepalive-start' });

  await KeepAlive.start(); // 第二個生成重疊進來
  expect(controller.postMessage).toHaveBeenCalledTimes(1); // 沒有重複啟動

  KeepAlive.stop(); // 第一個生成結束，還有一個在跑
  expect(KeepAlive.isActive()).toBe(true);
  expect(controller.postMessage).toHaveBeenCalledTimes(1); // 還沒關

  KeepAlive.stop(); // 最後一個結束
  expect(KeepAlive.isActive()).toBe(false);
  expect(controller.postMessage).toHaveBeenCalledTimes(2);
  expect(controller.postMessage).toHaveBeenCalledWith({ type: 'keepalive-stop' });
});

it('競態：start 的 SW 註冊還沒回來就 stop，不會補發 keepalive-start', async () => {
  vi.resetModules();
  let registered!: (reg: any) => void;
  const register = vi.fn(() => new Promise(resolve => { registered = resolve; }));
  const controller = { postMessage: vi.fn() };
  vi.stubGlobal('navigator', {
    serviceWorker: {
      register,
      ready: Promise.resolve(),
      controller,
    },
  });
  const { KeepAlive } = await import('./keepAlive');
  const pending = KeepAlive.start(); // 註冊進行中
  expect(KeepAlive.isActive()).toBe(true);
  KeepAlive.stop(); // 還沒註冊完就結束
  expect(KeepAlive.isActive()).toBe(false);
  registered({ scope: '/' });
  await pending;
  expect(controller.postMessage).not.toHaveBeenCalledWith({ type: 'keepalive-start' });
  expect(controller.postMessage).toHaveBeenCalledWith({ type: 'keepalive-stop' });
  expect(controller.postMessage).toHaveBeenCalledTimes(1);
});

it('init 掛上啟動手勢解鎖：生成開始前隨便點一下，context 就跑起來', async () => {
  vi.resetModules();
  class FakeOscillator {
    connect = vi.fn();
    start = vi.fn();
  }
  class FakeGainNode {
    gain = { value: 1 };
    connect = vi.fn();
  }
  class FakeAudioContext {
    static instances: FakeAudioContext[] = [];
    state = 'suspended';
    destination = {};
    resume = vi.fn(async () => { this.state = 'running'; });
    suspend = vi.fn(async () => { this.state = 'suspended'; });
    createOscillator = vi.fn(() => new FakeOscillator());
    createGain = vi.fn(() => new FakeGainNode());
    constructor() { FakeAudioContext.instances.push(this); }
  }
  (window as any).AudioContext = FakeAudioContext;
  const controller = { postMessage: vi.fn() };
  vi.stubGlobal('navigator', {
    serviceWorker: {
      register: vi.fn().mockResolvedValue({ scope: '/' }),
      ready: Promise.resolve(),
      controller,
    },
  });
  const { KeepAlive } = await import('./keepAlive');
  const diagnostics = await import('./keepAliveDiagnostics');
  await KeepAlive.init();
  // 還沒任何生成：一次 pointerdown 就該把保活 context 解鎖。
  // 斷言以本模組實例的診斷事件為準：同檔案前面的測試在 resetModules 後留下的
  // window 監聽器也會 prime（各自的模組實例），FakeAudioContext 計數會跟著膨脹。
  window.dispatchEvent(new window.Event('pointerdown'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(FakeAudioContext.instances.length).toBeGreaterThanOrEqual(1);
  const primeEvents = diagnostics.getKeepAliveDiagnosticEvents().filter(event => event.kind === 'prime');
  expect(primeEvents).toHaveLength(1);
  expect(primeEvents[0].audioContextState).toBe('running');
  expect(primeEvents[0].oscillatorStarted).toBe(true);
  delete (window as any).AudioContext;
});
