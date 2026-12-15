/**
 * Audio keep-alive — a silent Web Audio oscillator that keeps the page's
 * audio session alive while a long AI reply is generating, so iOS does not
 * suspend the page mid-stream.
 *
 * - OscillatorNode with gain 0: completely silent. Unlike a looping silent
 *   audio file, an oscillator never shows a lock-screen player.
 * - Refcounted: nested start/stop pairs share one oscillator; only the last
 *   stop tears the session down (stop oscillator, disconnect, suspend
 *   context).
 * - iOS gesture rule: the AudioContext is resumed on the first user gesture
 *   (pointerdown / touchstart, once-only listeners). If the AudioContext
 *   cannot be created, resume is refused, or Web Audio is unsupported, the
 *   module silently degrades: no throw, no interruption to chat, no UI.
 * - Gesture-time prime (2026-12-16): primeAudioKeepAlive() creates + resumes
 *   the context WITHOUT touching the refcount, and must be called
 *   synchronously inside a user gesture — the send tap in apps/Chat.tsx,
 *   before the first await. A startup listener (ensureStartupGestureListener,
 *   attached by KeepAlive.init) primes on ANY tap and stays attached until
 *   the context reports "running", re-attaching if iOS interrupts it. That
 *   is what makes the oscillator actually run for the send → wait →
 *   switch-apps flow, where start() alone always arrives after the gesture
 *   window is spent.
 * - Diagnostics: every prime/start/stop/statechange records the settled
 *   audioContext.state (plus oscillator/gain/visibility/SW/generation count)
 *   into utils/keepAliveDiagnostics, so a later "還是會斷" report can be
 *   checked against evidence.
 * - The AudioContext is kept across generations (never nulled on stop):
 *   iOS only lets a resume outside a gesture succeed on a context that was
 *   already unlocked. A fresh context per generation would stay suspended
 *   from the second generation on, because its one gesture listener was
 *   already spent on the first tap. The gesture listener is therefore
 *   re-attachable on every start, and returning to the foreground
 *   (visibilitychange / pageshow) resumes an interrupted context while a
 *   generation is in progress.
 * - Enabled by default; persisted in localStorage under
 *   `audioKeepAliveEnabled` (missing value = true). While disabled, start
 *   and stop are no-ops.
 *
 * Wired into `KeepAlive.start()` / `KeepAlive.stop()` in `./keepAlive`.
 * The settings page switch (written by another worker) drives this through
 * `setAudioKeepAliveEnabled` / `isAudioKeepAliveEnabled`.
 */

import {
  recordKeepAliveEvent,
  setKeepAliveAudioSnapshotProvider,
  type KeepAliveAudioSnapshot,
} from './keepAliveDiagnostics';

/** localStorage key for the persisted enabled flag. Missing value = true. */
export const AUDIO_KEEP_ALIVE_STORAGE_KEY = 'audioKeepAliveEnabled';

function readEnabledFromStorage(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(AUDIO_KEEP_ALIVE_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

/** Attach a no-op rejection handler when the value is a promise; ignore otherwise. */
function swallow(promise: unknown): void {
  if (promise && typeof (promise as Promise<void>).catch === 'function') {
    (promise as Promise<void>).catch(() => {});
  }
}

let enabled = readEnabledFromStorage();
let refCount = 0;
let audioContext: AudioContext | null = null;
let oscillator: OscillatorNode | null = null;
let gainNode: GainNode | null = null;
/** A startup gesture unlock listener is currently attached (and not yet fired). */
let startupGestureListenerAttached = false;
/** The startup gesture unlock handler (kept so it can be removed once running). */
let startupGestureHandler: (() => void) | null = null;
/** A gesture unlock listener is currently attached (and not yet fired). */
let gestureListenerPending = false;
/** The foreground-return recovery listener was attached (once per page load). */
let visibilityListenerAttached = false;
/** The AudioContext statechange listener was attached to the live context. */
let contextStateListenerAttached = false;

function getAudioContextCtor(): (new () => AudioContext) | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.AudioContext
      || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      || null;
  } catch {
    return null;
  }
}

/**
 * Best-effort resume; a refused resume silently degrades, never throws.
 * iOS can also park the context in "interrupted" (not just "suspended")
 * when the page is backgrounded — resume() is the way out of both states.
 * Returns the resume promise when one was started, so callers can log the
 * settled state as proof (a resume refused outside a gesture resolves to a
 * still-suspended context, which the diagnostics event then shows).
 */
function resumeAudioContext(): Promise<void> | void {
  if (!audioContext) return;
  try {
    if (audioContext.state === 'suspended' || audioContext.state === 'interrupted') {
      const result = audioContext.resume() as Promise<void> | void;
      if (result && typeof (result as Promise<void>).catch === 'function') {
        return (result as Promise<void>).catch(() => {});
      }
      return result;
    }
  } catch {
    // Silent degrade: a refused resume must never interrupt chat.
  }
  return undefined;
}

/** Current audio snapshot for the diagnostics ring. */
function audioSnapshot(): KeepAliveAudioSnapshot {
  return {
    audioContextState: audioContext ? audioContext.state : null,
    currentTime: audioContext ? audioContext.currentTime : null,
    oscillatorStarted: oscillator !== null,
    gainValue: gainNode ? gainNode.gain.value : null,
  };
}

/** Record the settled state after a resume attempt (proof, not just intent). */
function recordSettledState(kind: 'prime' | 'start', pending: Promise<void> | void): void {
  const settle = () => {
    recordKeepAliveEvent(kind);
    if (audioContext && audioContext.state === 'running') detachStartupGestureListener();
  };
  if (pending && typeof (pending as Promise<void>).then === 'function') {
    (pending as Promise<void>).then(settle);
  } else {
    settle();
  }
}

/**
 * Startup gesture unlock — the fix for "send → wait → switch apps" cutting
 * the reply. The send tap itself is the only guaranteed user gesture in
 * that flow, and by the time KeepAlive.start() runs (after IndexedDB
 * writes and other awaits) the gesture window is already spent, so
 * resume() outside it is refused by iOS. This listener is attached once at
 * app startup (KeepAlive.init) and stays attached until the AudioContext
 * is actually running: ANY tap anywhere primes the context long before a
 * generation starts. It is NOT once-only — if iOS later interrupts the
 * context, the statechange handler re-attaches it so the next tap unlocks
 * again. Detaching only happens once the context reports "running".
 */
function detachStartupGestureListener(): void {
  if (!startupGestureListenerAttached || !startupGestureHandler) return;
  startupGestureListenerAttached = false;
  const handler = startupGestureHandler;
  startupGestureHandler = null;
  try {
    window.removeEventListener('pointerdown', handler);
    window.removeEventListener('touchstart', handler);
  } catch { /* ignore */ }
}

export function ensureStartupGestureListener(): void {
  if (startupGestureListenerAttached) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  startupGestureListenerAttached = true;
  const unlock = () => {
    // Still inside the gesture: prime now, and let the settled-state
    // record detach this listener once the context reports "running".
    primeAudioKeepAlive();
  };
  startupGestureHandler = unlock;
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('touchstart', unlock, { passive: true });
}

/**
 * The context reports its own state transitions. "running" means the
 * startup listener has done its job; "interrupted" (iOS backgrounding)
 * means the next tap must unlock again, so the listener goes back on.
 * Also the one place that proves, in the diagnostics ring, whether the
 * oscillator was actually running when a generation started.
 */
function onAudioContextStateChange(): void {
  recordKeepAliveEvent('statechange');
  if (!audioContext) return;
  if (audioContext.state === 'running') {
    detachStartupGestureListener();
  } else if (audioContext.state === 'interrupted') {
    ensureStartupGestureListener();
  }
}

function ensureContextStateListener(): void {
  if (contextStateListenerAttached || !audioContext) return;
  if (typeof audioContext.addEventListener !== 'function') return;
  contextStateListenerAttached = true;
  audioContext.addEventListener('statechange', onAudioContextStateChange);
}

/**
 * iOS only unlocks audio inside a user gesture. Attach once-only listeners
 * on every start that doesn't already have one pending: the first
 * pointerdown / touchstart after that start resumes the context. The
 * listener must be re-attachable — the old "at most once per page load"
 * version was spent by the first tap after the first generation, so later
 * generations had no listener left to unlock a (then freshly created)
 * context. The pending flag only prevents stacking two listeners at once.
 */
function ensureGestureListener(): void {
  if (gestureListenerPending) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  gestureListenerPending = true;
  const unlock = () => {
    gestureListenerPending = false;
    resumeAudioContext();
  };
  window.addEventListener('pointerdown', unlock, { once: true, passive: true });
  window.addEventListener('touchstart', unlock, { once: true, passive: true });
}

/**
 * Returning to the foreground resumes a context iOS interrupted while the
 * page was in the background. Attached once per page load; the handler is a
 * no-op when no generation is in progress. `pageshow` covers a bfcache
 * restore, where `visibilitychange` does not always fire.
 */
function ensureVisibilityListener(): void {
  if (visibilityListenerAttached) return;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof window.addEventListener !== 'function' || typeof document.addEventListener !== 'function') return;
  visibilityListenerAttached = true;
  const recover = () => {
    if (refCount <= 0) return;
    resumeAudioContext();
  };
  document.addEventListener('visibilitychange', recover);
  window.addEventListener('pageshow', recover);
}

/** Create the silent oscillator if there isn't one yet; silently no-op when unsupported. */
function ensureOscillator(): void {
  if (oscillator) return;
  const Ctor = getAudioContextCtor();
  if (!Ctor) return;
  try {
    if (!audioContext || audioContext.state === 'closed') audioContext = new Ctor();
  } catch {
    audioContext = null;
    return;
  }
  let osc: OscillatorNode | null = null;
  let gain: GainNode | null = null;
  try {
    osc = audioContext.createOscillator();
    gain = audioContext.createGain();
    gain.gain.value = 0;
    osc.connect(gain);
    gain.connect(audioContext.destination);
    osc.start();
    oscillator = osc;
    gainNode = gain;
    ensureContextStateListener();
  } catch {
    try { osc?.stop(); } catch { /* ignore */ }
    try { osc?.disconnect(); } catch { /* ignore */ }
    try { gain?.disconnect(); } catch { /* ignore */ }
  }
}

/**
 * Stop the oscillator, disconnect the graph, and suspend the context.
 * The AudioContext itself is deliberately KEPT, not nulled: a context that
 * was already unlocked can be resumed without a user gesture, so the next
 * generation reuses it and the oscillator actually runs. Nulling it here
 * (the old behaviour) forced every generation after the first to create a
 * brand-new context whose resume — outside any gesture — iOS refuses, which
 * silently killed the keep-alive even with the toggle on.
 */
function teardownAudioSession(): void {
  const osc = oscillator;
  const gain = gainNode;
  const ctx = audioContext;
  oscillator = null;
  gainNode = null;
  try { osc?.stop(); } catch { /* ignore */ }
  try { osc?.disconnect(); } catch { /* ignore */ }
  try { gain?.disconnect(); } catch { /* ignore */ }
  try { swallow(ctx?.suspend()); } catch { /* ignore */ }
}

/**
 * Gesture-time prime: create the context + oscillator and resume it WITHOUT
 * touching the refcount. Must be called synchronously inside a user gesture
 * (the send tap in apps/Chat.tsx, or any tap via the startup listener):
 * that is the only moment iOS allows resume() on a never-unlocked context.
 * startAudioKeepAlive() later reuses the already-unlocked context, so the
 * oscillator is actually running when the generation — and the switch to
 * another app — happens. Safe to call when disabled or unsupported.
 */
export function primeAudioKeepAlive(): void {
  if (!enabled) return;
  ensureOscillator();
  recordSettledState('prime', resumeAudioContext());
}

/**
 * Start (or share) the silent oscillator. Refcounted: the second start
 * while one is running only bumps the count. No-op while disabled.
 */
export function startAudioKeepAlive(): void {
  if (!enabled) return;
  refCount += 1;
  if (refCount > 1) return;
  ensureGestureListener();
  ensureVisibilityListener();
  ensureOscillator();
  // Best-effort resume now (covers desktop and calls made inside a gesture);
  // on iOS the first-gesture listener above does the real unlock. The
  // context is kept across stops, so from the second generation on this
  // resume succeeds without a gesture because the context is already unlocked.
  // The settled state is recorded in the diagnostics ring as proof.
  recordSettledState('start', resumeAudioContext());
}

/**
 * Release one start. Only the last matching stop tears the session down.
 * No-op while disabled, and safe to call without a matching start.
 */
export function stopAudioKeepAlive(): void {
  if (!enabled) return;
  if (refCount <= 0) return;
  refCount -= 1;
  if (refCount > 0) return;
  teardownAudioSession();
  recordKeepAliveEvent('stop');
}

/**
 * Persist the enabled flag (localStorage, best-effort) and apply it.
 * Turning the switch off also releases a running session: with the flag
 * off, stop() is a no-op, so without this the oscillator would run forever.
 * Turning it back on does not auto-start; the next start() creates a
 * fresh session.
 */
export function setAudioKeepAliveEnabled(next: boolean): void {
  enabled = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUDIO_KEEP_ALIVE_STORAGE_KEY, next ? 'true' : 'false');
    }
  } catch {
    // Persistence is best-effort; the in-memory flag still applies.
  }
  if (!next) {
    refCount = 0;
    teardownAudioSession();
  }
}

/** Current enabled flag (default true; read from localStorage at module load). */
export function isAudioKeepAliveEnabled(): boolean {
  return enabled;
}

/** Diagnostics ring reads the live audio state through this provider. */
setKeepAliveAudioSnapshotProvider(audioSnapshot);
