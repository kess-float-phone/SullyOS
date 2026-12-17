/** One unconfirmed submission receipt per character, not a resend queue. The
 * localStorage view is already isolated by the active user space. No prompt or
 * credentials are retained here. */
export const INSTANT_SUBMISSION_KEY = 'amsg2_instant_chat_submissions_v1';
const MAX_RECONCILE_AGE_MS = 48 * 60 * 60_000;
const MAX_POLL_AGE_MS = 15 * 60_000;
const MIN_ACCEPTANCE_AGE_MS = 90_000;
const MIN_MISSING_CHECK_INTERVAL_MS = 45_000;
const REQUIRED_MISSING_CHECKS = 3;

export interface InstantChatSubmission {
    charId: string;
    charName: string;
    uuid: string;
    scope: string;
    startedAt: number;
    messageId?: number;
    missingChecks?: number;
    lastMissingAt?: number;
    retryReady?: boolean;
    retryBlocked?: boolean;
    receiptSince?: number;
    receiptServerNow?: number;
}

export class InstantChatRetryExpired extends Error {}

export class InstantChatAcceptanceUnknown extends Error {
    constructor(cause?: unknown) {
        super('尚未確認雲端是否收到。回到前景時會對帳，不會自動重送。', { cause });
    }
}

/** Check against the connection actually used for the authenticated request. */
export async function instantChatSubmissionScope(config: { workerUrl: string; userId: string }): Promise<string> {
    const input = new TextEncoder().encode(JSON.stringify([config.workerUrl.trim().replace(/\/+$/, ''), config.userId]));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function listInstantChatSubmissions(now = Date.now()): InstantChatSubmission[] {
    try {
        const data: unknown = JSON.parse(localStorage.getItem(INSTANT_SUBMISSION_KEY) ?? '[]');
        return Array.isArray(data) ? data.filter((item): item is InstantChatSubmission =>
            item && typeof item.charId === 'string' && typeof item.charName === 'string'
            && typeof item.uuid === 'string' && typeof item.scope === 'string'
            && Number.isFinite(item.startedAt) && Math.abs(now - item.startedAt) < MAX_RECONCILE_AGE_MS) : [];
    } catch { return []; }
}

export function hasInstantChatSubmissionsForPolling(now = Date.now()): boolean {
    return listInstantChatSubmissions(now).some(item => !item.retryReady && !item.retryBlocked);
}

export function hasRecentInstantChatSubmission(now = Date.now()): boolean {
    return listInstantChatSubmissions(now).some(item => !item.retryReady && !item.retryBlocked
        && Math.abs(now - item.startedAt) <= MAX_POLL_AGE_MS);
}

export function rememberInstantChatSubmission(receipt: InstantChatSubmission): void {
    const existing = listInstantChatSubmissions();
    if (existing.some(item => item.charId === receipt.charId && item.uuid === receipt.uuid && !item.retryReady)) return;
    // Write before attempting POST. If persistence is unavailable, do not leave
    // a freshly created task that this device cannot correlate after a restart.
    localStorage.setItem(INSTANT_SUBMISSION_KEY, JSON.stringify([...existing.filter(item => item.charId !== receipt.charId), receipt]));
}

export function forgetInstantChatSubmission(charId: string, uuid: string): void {
    try {
        const items = listInstantChatSubmissions();
        const next = items.filter(item => item.charId !== charId || item.uuid !== uuid);
        if (next.length !== items.length) localStorage.setItem(INSTANT_SUBMISSION_KEY, JSON.stringify(next));
    } catch { /* Cleanup must not convert a received 202 into a failed send. */ }
}

export function recordInstantChatSubmissionCheck(uuid: string, missing: boolean, now = Date.now()): string | null {
    const items = listInstantChatSubmissions(now);
    const item = items.find(receipt => receipt.uuid === uuid);
    if (!item || item.retryReady || item.retryBlocked) return null;
    if (!missing && !item.missingChecks) return null;
    if (missing && (now - item.startedAt < MIN_ACCEPTANCE_AGE_MS
        || (item.lastMissingAt !== undefined && now - item.lastMissingAt < MIN_MISSING_CHECK_INTERVAL_MS))) return null;
    const missingChecks = missing ? (item.missingChecks ?? 0) + 1 : 0;
    const exhausted = missingChecks >= REQUIRED_MISSING_CHECKS;
    const retryReady = exhausted && Number.isSafeInteger(item.messageId) && Number.isSafeInteger(item.receiptSince) && item.receiptSince! > 0
        && Number.isSafeInteger(item.receiptServerNow) && item.receiptServerNow! >= item.receiptSince!;
    const retryBlocked = exhausted && !retryReady;
    try {
        localStorage.setItem(INSTANT_SUBMISSION_KEY, JSON.stringify(items.map(receipt => receipt.uuid === uuid
            ? { ...receipt, missingChecks, lastMissingAt: missing ? now : undefined, retryReady, retryBlocked } : receipt)));
    } catch { return null; }
    return exhausted ? item.charId : null;
}

export function blockInstantChatRetry(charId: string, uuid: string): void {
    try {
        const next = listInstantChatSubmissions().map(item => item.charId === charId && item.uuid === uuid
            ? { ...item, retryReady: false, retryBlocked: true } : item);
        localStorage.setItem(INSTANT_SUBMISSION_KEY, JSON.stringify(next));
    } catch { /* If storage is unavailable, the next click still checks the epoch. */ }
}
