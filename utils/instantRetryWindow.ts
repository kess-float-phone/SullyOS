/** Keep an hour of headroom before the 48-hour D1 receipt can expire. */
const MAX_RETRY_AGE_MS = 47 * 60 * 60_000;

export function isInstantRetryWithinWindow(original: unknown, current: unknown): boolean {
    return typeof original === 'number' && typeof current === 'number'
        && Number.isSafeInteger(original) && Number.isSafeInteger(current)
        && original > 0 && current >= original && current - original < MAX_RETRY_AGE_MS;
}
