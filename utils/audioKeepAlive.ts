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
 * - Enabled by default; persisted in localStorage under
 *   `audioKeepAliveEnabled` (missing value = true). While disabled, start
 *   and stop are no-ops.
 *
 * Wired into `KeepAlive.start()` / `KeepAlive.stop()` in `./keepAlive`.
 * The settings page switch (written by another worker) drives this through
 * `setAudioKeepAliveEnabled` / `isAudioKeepAliveEnabled`.
 */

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
let gestureListenerAttached = false;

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

/** Best-effort resume; a refused resume silently degrades, never throws. */
function resumeAudioContext(): void {
  if (!audioContext) return;
  try {
    if (audioContext.state === 'suspended') swallow(audioContext.resume());
  } catch {
    // Silent degrade: a refused resume must never interrupt chat.
  }
}

/**
 * iOS only unlocks audio inside a user gesture. Attach once-only listeners
 * on the first start; the first pointerdown / touchstart resumes the
 * context. Listeners are attached at most once per page load.
 */
function ensureGestureListener(): void {
  if (gestureListenerAttached) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  gestureListenerAttached = true;
  const unlock = () => { resumeAudioContext(); };
  window.addEventListener('pointerdown', unlock, { once: true, passive: true });
  window.addEventListener('touchstart', unlock, { once: true, passive: true });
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
  } catch {
    try { osc?.stop(); } catch { /* ignore */ }
    try { osc?.disconnect(); } catch { /* ignore */ }
    try { gain?.disconnect(); } catch { /* ignore */ }
  }
}

/** Stop the oscillator, disconnect the graph, and suspend the context. */
function teardownAudioSession(): void {
  const osc = oscillator;
  const gain = gainNode;
  const ctx = audioContext;
  oscillator = null;
  gainNode = null;
  audioContext = null;
  try { osc?.stop(); } catch { /* ignore */ }
  try { osc?.disconnect(); } catch { /* ignore */ }
  try { gain?.disconnect(); } catch { /* ignore */ }
  try { swallow(ctx?.suspend()); } catch { /* ignore */ }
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
  ensureOscillator();
  // Best-effort resume now (covers desktop and calls made inside a gesture);
  // on iOS the first-gesture listener above does the real unlock.
  resumeAudioContext();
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
