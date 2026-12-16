/** Import authorized Threads posts into the separate local Threads store. */
import { DB } from './db';
import type { ThreadsPost } from '../types';
import { isThreadsImageUrl } from './threadsImageUrl';

export type ThreadsAccount = 'her' | 'him';
type TokenStatus = {configured: boolean; status: 'valid' | 'expiring_soon' | 'expired' | 'missing' | 'unknown'; expiresAt: number | null};
export interface ThreadsReadingSettings {
    autoSyncEnabled: boolean;
    publicProfile: {username: string; status: 'disabled' | 'not_connected' | 'pending' | 'ready' | 'permission_required' | 'unavailable'};
}
export interface ThreadsStatus extends Partial<ThreadsReadingSettings> {
    enabled: boolean;
    publishEnabled?: boolean;
    herUsername: string | null;
    himUsername?: string | null;
    lastPullAt: number;
    lastPullError?: string | null;
    tokens: Record<ThreadsAccount, TokenStatus>;
}

type Scope = {her: string | null; public: string | null};
const currentScopes = new Map<string, Scope>();
// A response started before a settings/authorization change must not restore old display access.
const scopeRevisions = new Map<string, number>();
function invalidateScope(workerUrl: string, scope: Scope = {her: null, public: null}) {
    const url = normalizeWorkerUrl(workerUrl);
    scopeRevisions.set(url, (scopeRevisions.get(url) ?? 0) + 1);
    currentScopes.set(url, scope);
}

function handleName(value: unknown): string | null {
    return typeof value === 'string' && /^[a-z0-9_.]{1,60}$/i.test(value) ? value.toLowerCase() : null;
}
function matchesScope(post: ThreadsPost, scope: Scope): boolean {
    const username = handleName(post?.username);
    return Boolean(username && ((post.account === 'her' && scope.her === username)
        || (post.account === 'public' && scope.public === username)));
}

export interface ThreadsSyncResult {
    /** 本次從 Worker 拿到的貼文數。 */
    fetched: number;
    /** 寫進本機的貼文數（與 fetched 相同；id 相同直接覆蓋）。 */
    saved: number;
    /** Worker 的當下時間（毫秒）。 */
    serverTime: number;
}

export function normalizeWorkerUrl(workerUrl: string): string {
    return workerUrl.trim().replace(/\/+$/, '');
}

async function callWorker(workerUrl: string, workerToken: string, path: string, init: RequestInit = {}): Promise<any> {
    const res = await fetch(`${normalizeWorkerUrl(workerUrl)}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${workerToken}`, ...(init.headers || {}) },
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.ok === false) {
        const message = body?.error?.message || `HTTP ${res.status}`;
        if (res.status === 401) invalidateScope(workerUrl);
        throw new Error(message);
    }
    return body;
}

/** 讀 Worker 的 /threads-status（token 狀態、拉取水位、最近錯誤）。 */
export async function fetchThreadsStatus(workerUrl: string, workerToken: string): Promise<ThreadsStatus> {
    return callWorker(workerUrl, workerToken, '/threads-status');
}

export async function fetchThreadsAuthorizeUrl(
    workerUrl: string, workerToken: string, account: ThreadsAccount, includePublic = false,
): Promise<{ authorizeUrl: string }> {
    const body = await callWorker(workerUrl, workerToken, `/threads-oauth-url?account=${account}${account === 'her' && includePublic ? '&public=1' : ''}`);
    const url = new URL(body.authorizeUrl);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !['threads.com', 'www.threads.com'].includes(url.hostname) || url.pathname !== '/oauth/authorize') {
        throw new Error('Threads 授權連結無效');
    }
    return {authorizeUrl: url.href};
}

export async function saveThreadsSettings(
    workerUrl: string, workerToken: string, settings: {publicUsername?: string; autoSyncEnabled?: boolean},
): Promise<ThreadsReadingSettings> {
    const saved = await callWorker(workerUrl, workerToken, '/threads-settings', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(settings),
    });
    const {publicProfile, autoSyncEnabled} = saved;
    if (settings.publicUsername !== undefined) {
        const previous = currentScopes.get(normalizeWorkerUrl(workerUrl));
        invalidateScope(workerUrl, {her: previous?.her ?? null, public: null});
    }
    return {publicProfile, autoSyncEnabled};
}

export async function disconnectThreads(workerUrl: string, workerToken: string, account: ThreadsAccount): Promise<void> {
    await callWorker(workerUrl, workerToken, '/threads-disconnect', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({account}),
    });
    if (account === 'her') invalidateScope(workerUrl);
}

/** 手動觸發一次拉取（路線 A），再把新貼文同步回本機。 */
export async function pullThreadsNow(workerUrl: string, workerToken: string): Promise<{ pulled: number; inserted: number } & ThreadsSyncResult> {
    const pull = await callWorker(workerUrl, workerToken, '/threads-pull', { method: 'POST' });
    const sync = await syncThreadsFromWorker(workerUrl, workerToken);
    return { pulled: pull.pulled, inserted: pull.inserted, ...sync };
}

/** Refresh one already-synced owned post without relying on the regular latest-200 view. */
export async function refreshThreadsImage(workerUrl: string, workerToken: string, postId: string): Promise<ThreadsPost[]> {
    const url = normalizeWorkerUrl(workerUrl);
    const owner = currentScopes.get(url)?.her;
    const revision = scopeRevisions.get(url) ?? 0;
    const assertScope = () => {
        if (!owner || currentScopes.get(url)?.her !== owner || (scopeRevisions.get(url) ?? 0) !== revision) {
            throw new Error('讀取帳號已變更，請重新整理。');
        }
    };
    assertScope();
    const rows = await getLocalThreadsPosts(url);
    const post = rows.find(row => row.id === postId && row.account === 'her' && row.mediaType?.toUpperCase() === 'IMAGE');
    assertScope();
    if (!post) throw new Error('沒有找到已同步的圖片。');
    const {image} = await callWorker(url, workerToken, '/threads-refresh-image', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({postId}),
    });
    assertScope();
    if (image?.id !== postId || handleName(image.username) !== owner || image.mediaType !== 'IMAGE' || !isThreadsImageUrl(image.mediaUrl)) {
        throw new Error('Threads 未提供可用的圖片。');
    }
    // Read again so a concurrent sync does not lose updated non-media fields.
    const current = (await getLocalThreadsPosts(url)).find(row => row.id === postId && row.account === 'her');
    assertScope();
    if (!current) throw new Error('貼文已不在快取。');
    await DB.saveThreadsPosts([{...current, mediaUrl: image.mediaUrl, mediaType: image.mediaType}]);
    return getLocalThreadsPosts(url);
}

/**
 * Pull the latest authorized window, not a mixed-account postedAt high-water mark.
 * A newly added public profile can have older posts than the existing own-post cache.
 * Keep existing rows on disk, but let only the current Worker scope show through the UI.
 */
export async function syncThreadsFromWorker(workerUrl: string, workerToken: string): Promise<ThreadsSyncResult> {
    const url = normalizeWorkerUrl(workerUrl);
    const revision = scopeRevisions.get(url) ?? 0;
    const body = await callWorker(workerUrl, workerToken, '/threads-sync?since=0&limit=200');
    const isCurrent = () => (scopeRevisions.get(url) ?? 0) === revision;
    const scope: Scope = {her: handleName(body.herUsername), public: handleName(body.publicUsername)};
    // Older Workers return no identity stamp. Verify their owner separately and never
    // display old publishing rows; check legacy authorization status before reusing posts.
    if (!Object.prototype.hasOwnProperty.call(body, 'herUsername')) {
        const status = await fetchThreadsStatus(workerUrl, workerToken);
        if (status.tokens.her.configured && status.tokens.her.status !== 'expired') scope.her = handleName(status.herUsername);
    }
    const posts = (Array.isArray(body.posts) ? body.posts : []).filter((post: ThreadsPost) => matchesScope(post, scope)) as ThreadsPost[];
    const serverTime = body.serverTime ?? Date.now();
    if (!isCurrent()) return {fetched: 0, saved: 0, serverTime};
    if (posts.length > 0) await DB.saveThreadsPosts(posts);
    if (isCurrent()) currentScopes.set(url, scope);
    return {fetched: posts.length, saved: posts.length, serverTime};
}

export async function getLocalThreadsPosts(workerUrl: string): Promise<ThreadsPost[]> {
    const url = normalizeWorkerUrl(workerUrl);
    const posts = await DB.getThreadsPosts();
    const scope = currentScopes.get(url);
    if (!scope) return [];
    return posts.filter(post => matchesScope(post, scope)).sort((a, b) => (b.postedAt || 0) - (a.postedAt || 0));
}

/** 發文（他的帳號，手動觸發）。超長文案 Worker 會自動拆成串文。 */
export async function publishThreadsPost(
    workerUrl: string, workerToken: string, text: string, replyToId?: string | null,
): Promise<{ taskId: string; publishedIds: string[]; permalinks: (string | undefined)[] }> {
    return callWorker(workerUrl, workerToken, '/threads-publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, replyToId: replyToId ?? null }),
    });
}

export function isThreadsPostInScope(workerUrl: string, post: ThreadsPost): boolean {
    const scope = currentScopes.get(normalizeWorkerUrl(workerUrl));
    return scope ? matchesScope(post, scope) : false;
}
