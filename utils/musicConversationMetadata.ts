/** Chat-only metadata lookup. Never downloads audio, captions or lyrics from YouTube. */
import {getProxyWorkerUrl} from './proxyWorker';
import {YOUTUBE_API_BASE} from './youtubeMusic';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const TTL_MS = 5 * 60_000;
const NO_RESULT_MS = 30_000;
const WAIT_MS = 1200;
type VideoSummary = { description: string; title?: string; channelTitle?: string };
const cache = new Map<string, {until: number; data?: VideoSummary}>();
const inFlight = new Map<string, Promise<VideoSummary | undefined>>();

export function cleanListeningText(value: unknown, maxChars: number): string {
    if (typeof value !== 'string') return '';
    const clean = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/https?:\/\/\S+/gi, '').replace(/[\t ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    return Array.from(clean).slice(0, maxChars).join('');
}

function normalizeVideo(value: unknown): VideoSummary | undefined {
    const item = value as Partial<VideoSummary> | null | undefined;
    const description = cleanListeningText(item?.description, 500);
    const title = cleanListeningText(item?.title, 150);
    const channelTitle = cleanListeningText(item?.channelTitle, 120);
    if (!description && !title && !channelTitle) return undefined;
    return {description, title, channelTitle};
}

export function getListeningVideoSummary(videoId: string, apiKey = '', workerUrl = getProxyWorkerUrl()): Promise<VideoSummary | undefined> {
    if (!VIDEO_ID.test(videoId)) return Promise.resolve(undefined);
    const key = apiKey.trim();
    // Scope failures to the transport so configuring BYOK is effective immediately.
    // The API key is never placed in an in-memory cache key.
    const cacheKey = key ? `direct:${videoId}` : `worker:${workerUrl}:${videoId}`;
    const saved = cache.get(cacheKey);
    if (saved && saved.until > Date.now()) return Promise.resolve(saved.data);
    const existing = inFlight.get(cacheKey);
    if (existing) return existing;
    if (!key && !workerUrl) return Promise.resolve(undefined);

    const promise = (async () => {
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const url = key ? `${YOUTUBE_API_BASE}/videos?${new URLSearchParams({part:'snippet', id:videoId, key})}`
                : `${workerUrl.replace(/\/+$/, '')}/youtube/video-details?id=${videoId}`;
            const request = async () => {
                const res = await fetch(url, {signal: abort.signal, redirect:'error'});
                if (!res.ok) return undefined;
                const json = await res.json();
                if (key) return normalizeVideo(json?.items?.find((item: {id?: unknown}) => item?.id === videoId)?.snippet);
                return json?.videoId === videoId ? normalizeVideo(json) : undefined;
            };
            const data = await Promise.race([
                request(),
                new Promise<undefined>(resolve => {timer = setTimeout(() => {resolve(undefined); abort.abort();}, WAIT_MS);}),
            ]).catch(() => undefined);
            if (cache.size >= 128) cache.delete(cache.keys().next().value!);
            cache.set(cacheKey, {until: Date.now() + (data ? TTL_MS : NO_RESULT_MS), data});
            return data;
        } finally {
            if (timer !== undefined) clearTimeout(timer);
        }
    })().finally(() => { inFlight.delete(cacheKey); });
    inFlight.set(cacheKey, promise);
    return promise;
}
