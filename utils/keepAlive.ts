/**
 * Keep-Alive utility — signals the Service Worker to prevent background suspension
 * during long-running AI API calls (especially on mobile / Capacitor).
 *
 * Usage:
 *   import { KeepAlive } from '../utils/keepAlive';
 *
 *   KeepAlive.start();   // before API call
 *   await fetch(...);
 *   KeepAlive.stop();    // after API call completes
 *
 * Central generation state (2026-12-15 全局保活): every text generation path
 * (1:1 chat, group chat, local proactive / away messages) holds this, and the
 * hold is refcounted — overlapping generations share one activation, and only
 * the last stop tears it down. That keeps the keep-alive alive when the user
 * leaves the chat screen mid-generation, and when two generations overlap.
 * The audio oscillator has its own inner refcount for the same reason; the two
 * counts move together (one start/stop pair per generation per layer).
 */

import { changeWebUpdateActivity, watchWebUpdates } from './webUpdateSession';
import { recordDatabaseOpen } from './databaseOpenDiagnostics';
import { ensureStartupGestureListener, startAudioKeepAlive, stopAudioKeepAlive } from './audioKeepAlive';
import { setKeepAliveActiveGenerationCount, startKeepAliveDiagnostics } from './keepAliveDiagnostics';

let registered = false;
let registering: Promise<void> | null = null;

/**
 * How many generations currently hold the keep-alive. The three legs
 * (oscillator, web-update session, SW ping) are only (de)activated on the
 * 0 → 1 / 1 → 0 transitions.
 */
let activeCount = 0;
/** A start's SW registration is still in flight; cleared by stop() so a
 *  stop that raced it cannot leave a stray keepalive-start behind. */
let swStartPending = false;

function ensureRegistered(): Promise<void> {
  if (registered || !('serviceWorker' in navigator)) return Promise.resolve();
  // Startup and a fast first reply share registration instead of issuing it twice.
  if (!registering) registering = register().finally(() => { registering = null; });
  return registering;
}

async function register(): Promise<void> {
  recordDatabaseOpen('sw-requested');
  try {
    const base = import.meta.env.BASE_URL || '/';
    const scriptUrl = base + 'sw-keep-alive.js';
    const reg = await navigator.serviceWorker.register(scriptUrl, { scope: base, updateViaCache: 'none' });
    watchWebUpdates(reg);
    await navigator.serviceWorker.ready;
    registered = true;
    recordDatabaseOpen('sw-ready');
    console.log('[KeepAlive] Service Worker registered', reg.scope);
  } catch (e) {
    recordDatabaseOpen('sw-error', {}, e);
    console.warn('[KeepAlive] SW registration failed, keep-alive disabled:', e);
  }
}

function postToSW(msg: { type: string }) {
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;
  navigator.serviceWorker.controller.postMessage(msg);
}

export const KeepAlive = {
  /**
   * Register the SW on app startup (idempotent, call early). Also starts
   * the keep-alive diagnostics listeners and the startup gesture unlock:
   * ANY tap primes the audio context long before a generation starts, so
   * the send → wait → switch-apps flow has a running oscillator. None of
   * these block startup or throw.
   */
  init(): Promise<void> {
    startKeepAliveDiagnostics();
    ensureStartupGestureListener();
    return ensureRegistered();
  },

  /** True while at least one generation holds the keep-alive. */
  isActive(): boolean {
    return activeCount > 0;
  },

  /**
   * Signal that a long-running request is starting. Refcounted: the second
   * overlapping start only bumps the count and does not re-activate the
   * legs. The SW ping is only sent once registration completes and at
   * least one generation is still active — a stop that raced the
   * registration cancels the pending start instead of leaking it.
   */
  async start() {
    activeCount += 1;
    setKeepAliveActiveGenerationCount(activeCount);
    if (activeCount > 1) return;
    startAudioKeepAlive();
    changeWebUpdateActivity(1);
    swStartPending = true;
    await ensureRegistered();
    if (swStartPending && activeCount > 0) postToSW({ type: 'keepalive-start' });
    swStartPending = false;
  },

  /**
   * Signal that the request has finished. Only the last matching stop
   * tears the legs down; a stop with no matching start is a no-op.
   */
  stop() {
    if (activeCount <= 0) return;
    activeCount -= 1;
    setKeepAliveActiveGenerationCount(activeCount);
    if (activeCount > 0) return;
    swStartPending = false;
    stopAudioKeepAlive();
    changeWebUpdateActivity(-1);
    postToSW({ type: 'keepalive-stop' });
  },

  /**
   * Force re-register the SW. 调用方 (深度重置订阅) 已经先 unregister 了旧 SW;
   * 这里只负责把内部 `registered` flag 清掉再走一遍 ensureRegistered, 否则
   * 老的 idempotent guard 会以为 "已注册" 直接 return.
   */
  async reregister() {
    registered = false;
    await ensureRegistered();
  },
};
