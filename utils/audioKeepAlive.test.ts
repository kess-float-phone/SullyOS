// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const watch = vi.hoisted(() => vi.fn());
vi.mock('./webUpdateSession', () => ({ watchWebUpdates: watch, changeWebUpdateActivity: vi.fn() }));
vi.mock('./databaseOpenDiagnostics', () => ({ recordDatabaseOpen: vi.fn() }));

/** Fake Web Audio: records every node/context so tests can assert the wiring. */
class FakeOscillator {
  static instances: FakeOscillator[] = [];
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
  constructor() { FakeOscillator.instances.push(this); }
}

class FakeGainNode {
  static instances: FakeGainNode[] = [];
  gain = { value: 1 };
  connect = vi.fn();
  disconnect = vi.fn();
  constructor() { FakeGainNode.instances.push(this); }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = 'suspended';
  destination = {};
  currentTime = 0;
  resume = vi.fn(async () => { this.state = 'running'; });
  suspend = vi.fn(async () => { this.state = 'suspended'; });
  createOscillator = vi.fn(() => new FakeOscillator());
  createGain = vi.fn(() => new FakeGainNode());
  private listeners: Record<string, Array<() => void>> = {};
  addEventListener = vi.fn((type: string, handler: () => void) => {
    (this.listeners[type] ??= []).push(handler);
  });
  removeEventListener = vi.fn((type: string, handler: () => void) => {
    this.listeners[type] = (this.listeners[type] ?? []).filter(item => item !== handler);
  });
  /** Test helper: fire a statechange the way iOS would when backgrounding. */
  emitStateChange() {
    [...(this.listeners.statechange ?? [])].forEach(handler => handler());
  }
  constructor() { FakeAudioContext.instances.push(this); }
}

const KEY = 'audioKeepAliveEnabled';

function clearFakes() {
  FakeAudioContext.instances.length = 0;
  FakeOscillator.instances.length = 0;
  FakeGainNode.instances.length = 0;
  delete (window as any).AudioContext;
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  clearFakes();
  watch.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearFakes();
  localStorage.clear();
});

async function loadAudio() {
  return import('./audioKeepAlive');
}

function installFakeAudio() {
  (window as any).AudioContext = FakeAudioContext;
}

it('重入計數：兩次 start 只建一個振盪器，一次 stop 還在跑，第二次 stop 才拆掉', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  expect(audio.isAudioKeepAliveEnabled()).toBe(true);

  audio.startAudioKeepAlive();
  audio.startAudioKeepAlive();
  expect(FakeAudioContext.instances).toHaveLength(1);
  expect(FakeOscillator.instances).toHaveLength(1);
  expect(FakeGainNode.instances).toHaveLength(1);
  const osc = FakeOscillator.instances[0];
  const gain = FakeGainNode.instances[0];
  const ctx = FakeAudioContext.instances[0];
  expect(osc.start).toHaveBeenCalledOnce();
  expect(gain.gain.value).toBe(0);
  expect(gain.connect).toHaveBeenCalledWith(ctx.destination);

  audio.stopAudioKeepAlive();
  expect(osc.stop).not.toHaveBeenCalled();
  expect(ctx.suspend).not.toHaveBeenCalled();

  audio.stopAudioKeepAlive();
  expect(osc.stop).toHaveBeenCalledOnce();
  expect(osc.disconnect).toHaveBeenCalledOnce();
  expect(gain.disconnect).toHaveBeenCalledOnce();
  expect(ctx.suspend).toHaveBeenCalledOnce();

  // 多餘的 stop 不拋錯、不重複拆。
  audio.stopAudioKeepAlive();
  expect(osc.stop).toHaveBeenCalledOnce();
});

it('開關關閉路徑：disabled 時 start/stop 都是 no-op，localStorage 持久化', async () => {
  localStorage.setItem(KEY, 'false');
  installFakeAudio();
  const audio = await loadAudio();
  expect(audio.isAudioKeepAliveEnabled()).toBe(false);

  audio.startAudioKeepAlive();
  expect(FakeAudioContext.instances).toHaveLength(0);
  audio.stopAudioKeepAlive();
  expect(FakeAudioContext.instances).toHaveLength(0);

  audio.setAudioKeepAliveEnabled(true);
  expect(audio.isAudioKeepAliveEnabled()).toBe(true);
  expect(localStorage.getItem(KEY)).toBe('true');
  audio.startAudioKeepAlive();
  expect(FakeAudioContext.instances).toHaveLength(1);

  audio.setAudioKeepAliveEnabled(false);
  expect(audio.isAudioKeepAliveEnabled()).toBe(false);
  expect(localStorage.getItem(KEY)).toBe('false');
  // 關掉開關會釋放正在跑的 session（否則 stop 是 no-op，振盪器會永遠跑下去）。
  expect(FakeOscillator.instances[0].stop).toHaveBeenCalledOnce();
  expect(FakeAudioContext.instances[0].suspend).toHaveBeenCalledOnce();
});

it('降級路徑：AudioContext 不可用、建構失敗、resume 被拒都不拋錯', async () => {
  // 1) 完全沒有 AudioContext（jsdom 預設就是這樣）。
  const audio = await loadAudio();
  expect(() => audio.startAudioKeepAlive()).not.toThrow();
  expect(() => audio.stopAudioKeepAlive()).not.toThrow();

  // 2) 建構子直接 throw。
  vi.resetModules();
  (window as any).AudioContext = class {
    constructor() { throw new Error('no audio device'); }
  };
  const audio2 = await loadAudio();
  expect(() => audio2.startAudioKeepAlive()).not.toThrow();
  expect(() => audio2.stopAudioKeepAlive()).not.toThrow();

  // 3) resume 被拒：手勢解鎖的 rejected promise 會被靜默吃掉。
  vi.resetModules();
  installFakeAudio();
  const audio3 = await loadAudio();
  audio3.startAudioKeepAlive();
  const ctx = FakeAudioContext.instances[0];
  ctx.resume = vi.fn(() => Promise.reject(new Error('resume denied')));
  ctx.state = 'suspended';
  expect(() => window.dispatchEvent(new window.Event('pointerdown'))).not.toThrow();
  expect(ctx.resume).toHaveBeenCalled();
  await Promise.resolve();
  audio3.stopAudioKeepAlive();
});

it('手勢解鎖：第一次 pointerdown resume context，之後不再重複 resume', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  audio.startAudioKeepAlive();
  const ctx = FakeAudioContext.instances[0];
  // 排除 start() 當下那次 best-effort resume，只看手勢這條路。
  ctx.resume.mockClear();
  ctx.state = 'suspended';

  window.dispatchEvent(new window.Event('pointerdown'));
  expect(ctx.resume).toHaveBeenCalledOnce();
  expect(ctx.state).toBe('running');

  window.dispatchEvent(new window.Event('pointerdown'));
  expect(ctx.resume).toHaveBeenCalledOnce();
  audio.stopAudioKeepAlive();
});

it('KeepAlive 接線：start() 建振盪器、stop() 拆掉，SW ping 邏輯不變', async () => {
  installFakeAudio();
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
  expect(FakeAudioContext.instances).toHaveLength(1);
  expect(FakeOscillator.instances[0].start).toHaveBeenCalledOnce();
  expect(controller.postMessage).toHaveBeenCalledWith({ type: 'keepalive-start' });

  KeepAlive.stop();
  expect(FakeOscillator.instances[0].stop).toHaveBeenCalledOnce();
  expect(controller.postMessage).toHaveBeenCalledWith({ type: 'keepalive-stop' });
});

it('跨代重用：stop 後再 start 重用同一個 AudioContext（不再新建），振盪器照樣跑起來', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  audio.startAudioKeepAlive();
  const ctx = FakeAudioContext.instances[0];
  expect(ctx.resume).toHaveBeenCalled();
  audio.stopAudioKeepAlive();
  expect(ctx.suspend).toHaveBeenCalledOnce();

  // 第二代：沒有新手勢、沒有新建 context，直接 resume 舊的——舊寫法在這裡
  // 會新建一個 suspended 的 context，resume 因不在手勢裡被拒，保活實際是死的。
  ctx.resume.mockClear();
  ctx.state = 'suspended';
  audio.startAudioKeepAlive();
  expect(FakeAudioContext.instances).toHaveLength(1);
  expect(FakeOscillator.instances).toHaveLength(2);
  expect(ctx.resume).toHaveBeenCalled();
  expect(ctx.state).toBe('running');
  audio.stopAudioKeepAlive();
});

it('手勢監聽器：第一次 start 的監聽器被消耗後，下一次 start 會重新掛上', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  audio.startAudioKeepAlive();
  const ctx = FakeAudioContext.instances[0];
  ctx.resume.mockClear();
  ctx.state = 'suspended';
  window.dispatchEvent(new window.Event('pointerdown'));
  expect(ctx.resume).toHaveBeenCalledOnce();
  audio.stopAudioKeepAlive();

  // 第二代 start 重新掛監聽器，下一次點擊還能解鎖。
  audio.startAudioKeepAlive();
  ctx.resume.mockClear();
  ctx.state = 'suspended';
  window.dispatchEvent(new window.Event('pointerdown'));
  expect(ctx.resume).toHaveBeenCalledOnce();
  expect(ctx.state).toBe('running');
  audio.stopAudioKeepAlive();
});

it('切回前景：visibilitychange / pageshow 時，生成中被打斷的 context 會被 resume', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  audio.startAudioKeepAlive();
  const ctx = FakeAudioContext.instances[0];
  ctx.resume.mockClear();
  ctx.state = 'suspended';
  document.dispatchEvent(new window.Event('visibilitychange'));
  expect(ctx.resume).toHaveBeenCalledOnce();
  expect(ctx.state).toBe('running');

  // 生成結束後切回前景不再 resume。
  audio.stopAudioKeepAlive();
  ctx.resume.mockClear();
  ctx.state = 'suspended';
  window.dispatchEvent(new window.Event('pageshow'));
  expect(ctx.resume).not.toHaveBeenCalled();
});

it('手勢內 prime：primeAudioKeepAlive 不碰 refcount，context 直接跑起來', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  // 還沒任何 start：模擬發送手勢裡同步呼叫 prime。
  audio.primeAudioKeepAlive();
  const ctx = FakeAudioContext.instances[0];
  expect(FakeOscillator.instances).toHaveLength(1);
  expect(FakeOscillator.instances[0].start).toHaveBeenCalledOnce();
  expect(FakeGainNode.instances[0].gain.value).toBe(0);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ctx.resume).toHaveBeenCalled();
  expect(ctx.state).toBe('running');

  // prime 沒動 refcount：沒有配對的 start，stop 是 no-op，振盪器還在跑。
  audio.stopAudioKeepAlive();
  expect(FakeOscillator.instances[0].stop).not.toHaveBeenCalled();
  expect(ctx.suspend).not.toHaveBeenCalled();

  // 之後的 start 重用同一個已解鎖的 context，不新建。
  audio.startAudioKeepAlive();
  expect(FakeAudioContext.instances).toHaveLength(1);
  audio.stopAudioKeepAlive();
  expect(FakeOscillator.instances[0].stop).toHaveBeenCalledOnce();
});

it('啟動手勢監聽器：生成開始前隨便點一下就 prime，跑起來後不再重複 resume', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  audio.ensureStartupGestureListener();
  // 生成還沒開始：一次 pointerdown 就該把 context 建起來並 resume。
  window.dispatchEvent(new window.Event('pointerdown'));
  const ctx = FakeAudioContext.instances[0];
  expect(ctx).toBeDefined();
  expect(FakeOscillator.instances).toHaveLength(1);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ctx.state).toBe('running');
  const resumeCalls = ctx.resume.mock.calls.length;
  expect(resumeCalls).toBeGreaterThanOrEqual(1);

  // 跑起來後監聽器已拆掉：再點不會重複 resume。
  window.dispatchEvent(new window.Event('pointerdown'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ctx.resume.mock.calls.length).toBe(resumeCalls);
  audio.stopAudioKeepAlive();
});

it('中斷後重掛：context 變 interrupted 時，下一次點擊能再次解鎖', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  audio.ensureStartupGestureListener();
  window.dispatchEvent(new window.Event('pointerdown'));
  // 取最後建的那個 context：同檔案前面的測試在 resetModules 後留下的 window
  // 監聽器也會 prime，各自的模組實例會先建一個；本模組的監聽器最後掛上、最後建。
  const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1];
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ctx.state).toBe('running');

  // iOS 把頁面切走時 context 變 interrupted：statechange 要把監聽器掛回去。
  ctx.resume.mockClear();
  ctx.state = 'interrupted';
  ctx.emitStateChange();
  window.dispatchEvent(new window.Event('pointerdown'));
  expect(ctx.resume).toHaveBeenCalled();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ctx.state).toBe('running');
  audio.stopAudioKeepAlive();
});

it('interrupted 也能 resume：resume 不只認 suspended', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  audio.startAudioKeepAlive();
  const ctx = FakeAudioContext.instances[0];
  ctx.resume.mockClear();
  ctx.state = 'interrupted';
  audio.primeAudioKeepAlive();
  expect(ctx.resume).toHaveBeenCalledOnce();
  audio.stopAudioKeepAlive();
});

it('診斷事件：start 後記錄 settled 的 audioContextState 與完整快照', async () => {
  installFakeAudio();
  const audio = await loadAudio();
  const diagnostics = await import('./keepAliveDiagnostics');
  audio.startAudioKeepAlive();
  await new Promise(resolve => setTimeout(resolve, 0));
  const events = diagnostics.getKeepAliveDiagnosticEvents();
  const startEvent = events.find(event => event.kind === 'start');
  expect(startEvent).toBeDefined();
  expect(startEvent!.audioContextState).toBe('running');
  expect(startEvent!.oscillatorStarted).toBe(true);
  expect(startEvent!.gainValue).toBe(0);
  expect(typeof startEvent!.currentTime).toBe('number');
  expect(typeof startEvent!.visibilityState).toBe('string');
  expect(typeof startEvent!.userActivation).toBe('boolean');
  expect(typeof startEvent!.serviceWorkerControlled).toBe('boolean');
  expect(startEvent!.activeGenerationCount).toBe(0);
  expect(Number.isFinite(startEvent!.timestamp)).toBe(true);
  expect(diagnostics.keepAliveDiagnosticReport()).toContain('audio=running');
  audio.stopAudioKeepAlive();
});
