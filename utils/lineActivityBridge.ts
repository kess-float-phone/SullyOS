import type { LineChannelConfig } from './lineChannel';
import type { ReplyRun } from './chatReplyCancellation';
import { ACTIVITY_KINDS, ACTIVITY_ORIGINS, ACTIVITY_TTL_MS, ACTIVITY_MAX_FACTS, guardActivityReply, type ActivityFact, type ActivityKind } from '../worker/line/src/activity-timeline';

export function createLineActivityBridge(config: LineChannelConfig, characterId: string, fetchFn = fetch) {
    if (!config.enabled || !characterId || config.characterId !== characterId || !config.token.trim()) return null;
    let url: URL;
    try { url = new URL(config.workerUrl.trim().replace(/\/+$/, '') + '/line-activity'); }
    catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    const headers = { Authorization: 'Bearer ' + config.token.trim() };
    const request = async (target: URL, init: RequestInit, signal?: AbortSignal) => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) return null;
        signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, 1500);
        try {
            const res = await fetchFn(target, { ...init, credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal });
            if (!res.ok) return null;
            return (await res.json()) as { ok?: unknown; facts?: unknown };
        } catch { return null; }
        finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    };
    return {
        async read(now: number, signal?: AbortSignal): Promise<ActivityFact[] | null> {
            const target = new URL(url);
            target.searchParams.set('characterId', characterId);
            const result = await request(target, { headers }, signal);
            if (result?.ok !== true || !Array.isArray(result.facts)) return null;
            return result.facts.slice(0, ACTIVITY_MAX_FACTS).flatMap((value: unknown) => {
                if (!value || typeof value !== 'object') return [];
                const {kind, origin, at} = value as ActivityFact;
                if (!ACTIVITY_KINDS.includes(kind) || !ACTIVITY_ORIGINS.includes(origin)
                    || !Number.isSafeInteger(at) || at > now + 5_000 || at < now - ACTIVITY_TTL_MS) return [];
                return [{kind, origin, at: Math.min(at, now)}];
            }).sort((a, b) => b.at - a.at);
        },
        async commit(space: string, id: number, kinds: readonly ActivityKind[]): Promise<boolean> {
            if (!Number.isSafeInteger(id) || id <= 0 || !kinds.length) return false;
            const accepted = [...new Set(kinds.filter(kind => ACTIVITY_KINDS.includes(kind)))];
            if (!accepted.length) return false;
            try {
                const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([space, characterId, id])));
                const emissionId = 'app-' + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
                const result = await request(url, {
                    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ characterId, emissionId, kinds: accepted }),
                });
                return result?.ok === true;
            } catch { return false; }
        },
    };
}


/** Install only on a negotiated foreground private turn. Never sync raw messages. */
export function installLocalActivityGuard(
    run: ReplyRun, bridge: NonNullable<ReturnType<typeof createLineActivityBridge>>, initial: ActivityFact[],
) {
    const save = run.saveMessage;
    const ownFacts: ActivityFact[] = [];
    const writes: {id: number; kinds: ActivityKind[]}[] = [];
    let fresh: Promise<ActivityFact[] | null> | undefined;
    run.saveMessage = async message => {
        if (message.role !== 'assistant' || message.type !== 'text'
            || message.metadata?.source === 'line' || message.metadata?.linePush) return save(message);
        fresh ??= bridge.read(Date.now(), run.signal);
        const facts = await fresh ?? initial;
        const now = Date.now();
        const guarded = guardActivityReply(message.content, [...ownFacts, ...facts], now);
        const id = await save(guarded.blocked.length ? { ...message, content: guarded.text } : message);
        if (guarded.completed.length) {
            ownFacts.push(...guarded.completed.map(kind => ({kind, origin: 'app_private' as const, at: now})));
            writes.push({id, kinds: guarded.completed});
        }
        return id;
    };
    return async (space: string) => {
        if (run.signal.aborted) return;
        for (const item of writes) {
            if (!await bridge.commit(space, item.id, item.kinds) && !run.signal.aborted) {
                // Retry once with the same idempotency key, without re-sending the chat turn.
                await new Promise(resolve => setTimeout(resolve, 350));
                if (!run.signal.aborted) await bridge.commit(space, item.id, item.kinds);
            }
        }
    };
}
