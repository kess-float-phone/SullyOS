/** Threads images load directly from Meta's HTTPS CDN, not from the Weibo proxy. */
export function isThreadsImageUrl(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port
            && /(?:^|\.)(?:cdninstagram\.com|fbcdn\.net|cdnthreads\.net)$/i.test(url.hostname);
    } catch {
        return false;
    }
}
