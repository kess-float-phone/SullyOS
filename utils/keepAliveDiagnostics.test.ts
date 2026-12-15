// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function loadDiagnostics() {
  return import('./keepAliveDiagnostics');
}

it('事件帶齊全部欄位：audio 狀態、能見度、手勢、SW、生成數、時間戳', async () => {
  const diagnostics = await loadDiagnostics();
  diagnostics.setKeepAliveAudioSnapshotProvider(() => ({
    audioContextState: 'running',
    currentTime: 12.5,
    oscillatorStarted: true,
    gainValue: 0,
  }));
  diagnostics.setKeepAliveActiveGenerationCount(2);
  const event = diagnostics.recordKeepAliveEvent('start');
  expect(event.kind).toBe('start');
  expect(event.audioContextState).toBe('running');
  expect(event.currentTime).toBe(12.5);
  expect(event.oscillatorStarted).toBe(true);
  expect(event.gainValue).toBe(0);
  expect(typeof event.visibilityState).toBe('string');
  expect(event.userActivation).toBe(false);
  expect(event.serviceWorkerControlled).toBe(false);
  expect(event.activeGenerationCount).toBe(2);
  expect(Number.isFinite(event.timestamp)).toBe(true);
});

it('頁面生命週期監聽器：visibility / pagehide / pageshow / online / offline 都記事件', async () => {
  const diagnostics = await loadDiagnostics();
  diagnostics.startKeepAliveDiagnostics();
  document.dispatchEvent(new window.Event('visibilitychange'));
  window.dispatchEvent(new window.Event('pageshow'));
  window.dispatchEvent(new window.Event('online'));
  window.dispatchEvent(new window.Event('offline'));
  window.dispatchEvent(new window.Event('pagehide'));
  const kinds = diagnostics.getKeepAliveDiagnosticEvents().map(event => event.kind);
  expect(kinds).toContain('visibility');
  expect(kinds).toContain('pageshow');
  expect(kinds).toContain('online');
  expect(kinds).toContain('offline');
  expect(kinds).toContain('pagehide');
});

it('報告是可讀文字：最新事件一行列出 audio 狀態與生成數', async () => {
  const diagnostics = await loadDiagnostics();
  diagnostics.setKeepAliveAudioSnapshotProvider(() => ({
    audioContextState: 'suspended',
    currentTime: 0,
    oscillatorStarted: false,
    gainValue: null,
  }));
  diagnostics.recordKeepAliveEvent('prime');
  const report = diagnostics.keepAliveDiagnosticReport();
  expect(report).toContain('prime');
  expect(report).toContain('audio=suspended');
  expect(report).toContain('osc=off');
  expect(report).toContain('gen=0');
});

it('沒有事件時報告說明是空的，不拋錯', async () => {
  const diagnostics = await loadDiagnostics();
  expect(diagnostics.getLatestKeepAliveDiagnosticEvent()).toBeNull();
  expect(diagnostics.keepAliveDiagnosticReport()).toContain('暂无记录');
});
