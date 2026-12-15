/**
 * 糯米 Threads：瀏覽器把 Worker（D1）裡的貼文拉回本機 IndexedDB。
 *
 * 呼叫方：App 開啟時、以及 Threads 設定頁按「立即同步」時。
 * Worker 位址與前端口令（LINE_WORKER_TOKEN）由 LINE 接入設定擁有，
 * 這裡只收參數、不自己存 localStorage 鍵（不新增備份分類）。
 *
 * 同步方向只有 Worker → 瀏覽器。寫進 threads_posts 表（與 social_posts 的
 * 哔哔本機模擬貼文分開）；顯示層未定——不混進哔哔、不改顯示 UI，
 * 見 docs/threads-setup.md「顯示層兩個選項」。
 */
import { DB } from './db';
import type { ThreadsPost } from '../types';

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
        throw new Error(message);
    }
    return body;
}

/** 讀 Worker 的 /threads-status（token 狀態、拉取水位、最近錯誤）。 */
export async function fetchThreadsStatus(workerUrl: string, workerToken: string): Promise<any> {
    return callWorker(workerUrl, workerToken, '/threads-status');
}

/** 取授權 URL（Worker 用 THREADS_APP_ID 現組，App ID 不進前端）。 */
export async function fetchThreadsAuthorizeUrl(
    workerUrl: string, workerToken: string, account: 'her' | 'him',
): Promise<{ authorizeUrl: string }> {
    return callWorker(workerUrl, workerToken, `/threads-oauth-url?account=${account}`);
}

/** 手動觸發一次拉取（路線 A），再把新貼文同步回本機。 */
export async function pullThreadsNow(workerUrl: string, workerToken: string): Promise<{ pulled: number; inserted: number } & ThreadsSyncResult> {
    const pull = await callWorker(workerUrl, workerToken, '/threads-pull', { method: 'POST' });
    const sync = await syncThreadsFromWorker(workerUrl, workerToken);
    return { pulled: pull.pulled, inserted: pull.inserted, ...sync };
}

/**
 * 把 Worker D1 裡的新貼文拉回本機。
 * since 取本機已存貼文的最大 postedAt（不用另存水位鍵）。
 */
export async function syncThreadsFromWorker(workerUrl: string, workerToken: string): Promise<ThreadsSyncResult> {
    const local = await DB.getThreadsPosts();
    const since = local.reduce((max, p) => Math.max(max, p.postedAt || 0), 0);
    const body = await callWorker(workerUrl, workerToken, `/threads-sync?since=${since}&limit=200`);
    const posts = (body.posts ?? []) as ThreadsPost[];
    if (posts.length > 0) await DB.saveThreadsPosts(posts);
    return { fetched: posts.length, saved: posts.length, serverTime: body.serverTime ?? Date.now() };
}

/** 本機 Threads 貼文（依發文時間倒序）。 */
export async function getLocalThreadsPosts(): Promise<ThreadsPost[]> {
    const posts = await DB.getThreadsPosts();
    return posts.sort((a, b) => (b.postedAt || 0) - (a.postedAt || 0));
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
