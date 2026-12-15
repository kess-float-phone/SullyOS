/**
 * Keep-alive diagnostics — a small in-memory event ring for the audio
 * keep-alive, so the next "切走還是會斷" report can be answered from
 * evidence instead of from code reading.
 *
 * Every event records the full snapshot the task needs to distinguish
 * "oscillator suspended" from "oscillator running but iOS froze the page
 * anyway":
 *   audioContextState, currentTime, oscillatorStarted, gainValue,
 *   visibilityState, userActivation, serviceWorkerControlled,
 *   activeGenerationCount, timestamp.
 *
 * Listeners: AudioContext `statechange` (recorded by audioKeepAlive),
 * `visibilitychange` / `pagehide` / `pageshow` / `online` / `offline` /
 * Service Worker `controllerchange` (attached here by
 * startKeepAliveDiagnostics, called from KeepAlive.init()).
 *
 * Storage: in-memory ring (32 events) + localStorage persistence at idle /
 * pagehide, mirroring utils/databaseOpenDiagnostics. No message content,
 * no names, no tokens — only keep-alive state. Never throws.
 */

const STORAGE_KEY = 'sully_keepalive_diagnostics_v1';
const LIMIT = 32;

export type KeepAliveDiagnosticKind =
  | 'prime'
  | 'start'
  | 'stop'
  | 'statechange'
  | 'gesture-unlock'
  | 'visibility'
  | 'pagehide'
  | 'pageshow'
  | 'online'
  | 'offline'
  | 'sw-controllerchange';

export interface KeepAliveAudioSnapshot {
  audioContextState: string | null;
  currentTime: number | null;
  oscillatorStarted: boolean;
  gainValue: number | null;
}

export interface KeepAliveDiagnosticEvent extends KeepAliveAudioSnapshot {
  kind: KeepAliveDiagnosticKind;
  visibilityState: string;
  userActivation: boolean;
  serviceWorkerControlled: boolean;
  activeGenerationCount: number;
  timestamp: number;
}

/** Audio-side snapshot, supplied by audioKeepAlive (it owns the context). */
let audioSnapshotProvider: (() => KeepAliveAudioSnapshot) | null = null;
export function setKeepAliveAudioSnapshotProvider(provider: (() => KeepAliveAudioSnapshot) | null): void {
  audioSnapshotProvider = provider;
}

/** Live generation count, supplied by keepAlive (it owns the refcount). */
let activeGenerationCount = 0;
export function setKeepAliveActiveGenerationCount(count: number): void {
  activeGenerationCount = Math.max(0, count);
}

let events: KeepAliveDiagnosticEvent[] = [];
let started = false;
let dirty = false;
let scheduled = false;

function readStored(): KeepAliveDiagnosticEvent[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is KeepAliveDiagnosticEvent =>
      !!item && typeof item === 'object'
      && typeof (item as KeepAliveDiagnosticEvent).kind === 'string'
      && typeof (item as KeepAliveDiagnosticEvent).timestamp === 'number').slice(-LIMIT);
  } catch {
    return [];
  }
}

function flushKeepAliveDiagnostics(): void {
  if (!dirty) return;
  dirty = false;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(events));
    }
  } catch { /* Diagnostics must never break chat. */ }
}

function schedulePersistence(): void {
  if (scheduled) return;
  scheduled = true;
  const save = () => { scheduled = false; flushKeepAliveDiagnostics(); };
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(save, { timeout: 2000 });
  } else {
    setTimeout(save, 1000);
  }
}

function currentUserActivation(): boolean {
  try {
    if (typeof navigator === 'undefined') return false;
    const activation = (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean; isActive?: boolean } }).userActivation;
    if (!activation) return false;
    return activation.hasBeenActive === true || activation.isActive === true;
  } catch {
    return false;
  }
}

function currentServiceWorkerControlled(): boolean {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
    return !!navigator.serviceWorker.controller;
  } catch {
    return false;
  }
}

/** Build one event from the live environment + the audio snapshot provider. */
export function buildKeepAliveDiagnosticEvent(kind: KeepAliveDiagnosticKind): KeepAliveDiagnosticEvent {
  let audio: KeepAliveAudioSnapshot = { audioContextState: null, currentTime: null, oscillatorStarted: false, gainValue: null };
  try {
    if (audioSnapshotProvider) audio = audioSnapshotProvider();
  } catch { /* Provider failure must not break the event. */ }
  let visibilityState = 'unknown';
  try {
    if (typeof document !== 'undefined') visibilityState = document.visibilityState || 'unknown';
  } catch { /* ignore */ }
  return {
    kind,
    ...audio,
    visibilityState,
    userActivation: currentUserActivation(),
    serviceWorkerControlled: currentServiceWorkerControlled(),
    activeGenerationCount,
    timestamp: Date.now(),
  };
}

/** Record one diagnostics event. Never throws; cheap in-memory append. */
export function recordKeepAliveEvent(kind: KeepAliveDiagnosticKind, extra?: Partial<KeepAliveAudioSnapshot>): KeepAliveDiagnosticEvent {
  const event = buildKeepAliveDiagnosticEvent(kind);
  if (extra) Object.assign(event, extra);
  events = [...events, event].slice(-LIMIT);
  dirty = true;
  schedulePersistence();
  return event;
}

/** Events recorded this page load (in order). */
export function getKeepAliveDiagnosticEvents(): KeepAliveDiagnosticEvent[] {
  return [...events];
}

/** Latest recorded event, if any. */
export function getLatestKeepAliveDiagnosticEvent(): KeepAliveDiagnosticEvent | null {
  return events.length ? events[events.length - 1] : null;
}

/**
 * Attach the page-lifecycle listeners. Idempotent; safe to call from
 * KeepAlive.init() at startup. AudioContext statechange events are
 * recorded by audioKeepAlive itself (it owns the context).
 */
export function startKeepAliveDiagnostics(): void {
  if (started) return;
  started = true;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    document.addEventListener('visibilitychange', () => recordKeepAliveEvent('visibility'));
    window.addEventListener('pagehide', () => {
      recordKeepAliveEvent('pagehide');
      flushKeepAliveDiagnostics();
    });
    window.addEventListener('pageshow', () => recordKeepAliveEvent('pageshow'));
    window.addEventListener('online', () => recordKeepAliveEvent('online'));
    window.addEventListener('offline', () => recordKeepAliveEvent('offline'));
    if ('serviceWorker' in navigator && navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener('controllerchange', () => recordKeepAliveEvent('sw-controllerchange'));
    }
  } catch { /* Listeners are best-effort. */ }
}

function line(event: KeepAliveDiagnosticEvent): string {
  const audio = [
    `audio=${event.audioContextState ?? 'none'}`,
    event.currentTime !== null && `t=${event.currentTime.toFixed(2)}s`,
    `osc=${event.oscillatorStarted ? 'on' : 'off'}`,
    event.gainValue !== null && `gain=${event.gainValue}`,
  ].filter((value) => value !== false && value !== undefined).join(' ');
  const env = [
    `vis=${event.visibilityState}`,
    `activation=${event.userActivation ? 'yes' : 'no'}`,
    `sw=${event.serviceWorkerControlled ? 'controlled' : 'none'}`,
    `gen=${event.activeGenerationCount}`,
  ].join(' ');
  return `${new Date(event.timestamp).toISOString()} ${event.kind} ${audio} ${env}`;
}

/** Human-readable report: in-memory events + the persisted ring. */
export function keepAliveDiagnosticReport(): string {
  let history: KeepAliveDiagnosticEvent[] = [];
  try {
    history = readStored();
  } catch { /* In-memory events remain available. */ }
  const merged = [...history, ...events].sort((a, b) => a.timestamp - b.timestamp).slice(-LIMIT);
  if (!merged.length) return '保活诊断：暂无记录（还没有任何一次生成或手势解锁）';
  return `保活诊断（本机时间，UTC）：\n${merged.map(line).join('\n')}`;
}

/** Test/dev helper: drop the in-memory ring (persisted copy untouched). */
export function clearKeepAliveDiagnosticEvents(): void {
  events = [];
  dirty = false;
}
