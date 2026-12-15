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
  resume = vi.fn(async () => { this.state = 'running'; });
  suspend = vi.fn(async () => { this.state = 'suspended'; });
  createOscillator = vi.fn(() => new FakeOscillator());
  createGain = vi.fn(() => new FakeGainNode());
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
