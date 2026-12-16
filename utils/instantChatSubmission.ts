/** One unconfirmed submission receipt per character, not a resend queue. The
 * localStorage view is already isolated by the active user space. No prompt or
 * credentials are retained here. */
export const INSTANT_SUBMISSION_KEY = 'amsg2_instant_chat_submissions_v1';
const MAX_RECONCILE_AGE_MS = 48 * 60 * 60_000;
const MAX_POLL_AGE_MS = 15 * 60_000;

export interface InstantChatSubmission {
    charId: string;
    charName: string;
    uuid: string;
    scope: string;
    startedAt: number;
}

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
            && Number.isFinite(item.startedAt) && Math.abs(now - item.startedAt) <= MAX_RECONCILE_AGE_MS) : [];
    } catch { return []; }
}

export function hasInstantChatSubmissionsForPolling(now = Date.now()): boolean {
    return listInstantChatSubmissions(now).some(item => Math.abs(now - item.startedAt) <= MAX_POLL_AGE_MS);
}

export function rememberInstantChatSubmission(receipt: InstantChatSubmission): void {
    const existing = listInstantChatSubmissions();
    if (existing.some(item => item.charId === receipt.charId && item.uuid === receipt.uuid)) return;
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
