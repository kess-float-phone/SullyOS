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

/** Threads allows up to 20 items in one carousel. */
export const THREADS_MAX_IMAGES = 20;

/** Every displayable picture of one post: a carousel's pictures, or a single image. */
export function threadsPostImageUrls(post: {mediaType?: string | null; mediaUrl?: string | null; mediaUrls?: unknown}): string[] {
    const list = Array.isArray(post.mediaUrls) ? post.mediaUrls.filter(isThreadsImageUrl).slice(0, THREADS_MAX_IMAGES) : [];
    if (list.length) return list;
    return post.mediaType?.toUpperCase() === 'IMAGE' && isThreadsImageUrl(post.mediaUrl) ? [post.mediaUrl] : [];
}
