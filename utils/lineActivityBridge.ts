import { isVisibleChatMessage } from './chatMessageVisibility';
import type { LineChannelConfig } from './lineChannel';
import type { ReplyRun } from './chatReplyCancellation';
import { ACTIVITY_KINDS, ACTIVITY_ORIGINS, ACTIVITY_TTL_MS, ACTIVITY_MAX_FACTS, activityPhaseFields, activityUntil, guardActivityReply, type ActivityFact, type ActivityKind } from '../worker/line/src/activity-timeline';

/** Additive Instant Chat transport: accept only canonical facts, not source text or extra fields. */
export function sanitizeLineActivityFacts(value: unknown, now: number): ActivityFact[] | undefined {
    if (!Array.isArray(value)) return undefined;
    return value.slice(0, ACTIVITY_MAX_FACTS).flatMap((item: unknown) => {
        if (!item || typeof item !== 'object') return [];
        const {kind, origin, at} = item as ActivityFact;
        if (!ACTIVITY_KINDS.includes(kind) || !ACTIVITY_ORIGINS.includes(origin)
            || !Number.isSafeInteger(at) || at > now + 5_000 || at < now - ACTIVITY_TTL_MS) return [];
        const clamped = Math.min(at, now);
        // T-56：進行中的活動帶 phase／until，換到 App 私聊也知道角色正在做什麼。
        return [{kind, origin, at: clamped, ...activityPhaseFields(item as ActivityFact, clamped)}];
    }).sort((a, b) => b.at - a.at);
}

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
    async function commitWithKey(
        key: readonly (string | number)[], kinds: readonly ActivityKind[],
        startingKinds: readonly ActivityKind[] = [],
    ): Promise<boolean> {
        const accepted = [...new Set(kinds.filter(kind => ACTIVITY_KINDS.includes(kind)))];
        // 同一則也說做完的以做完為準，不再記進行中。
        const starting = [...new Set(startingKinds.filter(kind => ACTIVITY_KINDS.includes(kind) && !accepted.includes(kind)))];
        if (!accepted.length && !starting.length) return false;
        try {
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(key)));
            const emissionId = 'app-' + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
            const post = (withStarting: boolean) => request(url, {
                method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    characterId, emissionId, kinds: accepted,
                    ...(withStarting && starting.length ? { startingKinds: starting } : {}),
                }),
            });
            if ((await post(true))?.ok === true) return true;
            // 舊版 Worker 不認 startingKinds 會整包拒收；同 emissionId 退回只送
            // 已完成 kinds，至少不讓升級順序把原本能記的完成活動一起弄丟。
            // 若第一包其實已落地只是回應遺失，重送是 INSERT OR IGNORE 冪等。
            if (starting.length && accepted.length) return (await post(false))?.ok === true;
            return false;
        } catch { return false; }
    }
    return {
        async read(now: number, signal?: AbortSignal): Promise<ActivityFact[] | null> {
            const target = new URL(url);
            target.searchParams.set('characterId', characterId);
            const result = await request(target, { headers }, signal);
            if (result?.ok !== true) return null;
            return sanitizeLineActivityFacts(result.facts, now) ?? null;
        },
        async commit(
            space: string, id: number, kinds: readonly ActivityKind[],
            startingKinds: readonly ActivityKind[] = [],
        ): Promise<boolean> {
            if (!Number.isSafeInteger(id) || id <= 0) return false;
            return commitWithKey([space, characterId, id], kinds, startingKinds);
        },
        async commitInstantDelivery(
            messageId: string, kinds: readonly ActivityKind[],
            startingKinds: readonly ActivityKind[] = [],
        ): Promise<boolean> {
            if (!messageId || messageId.length > 512) return false;
            // Delivery IDs survive local replay and are shared by online push and
            // outbox recovery, unlike IndexedDB row IDs. Only the opaque hash leaves App.
            return commitWithKey(['instant-delivery-v1', characterId, messageId], kinds, startingKinds);
        },
    };
}


/** Install only on a negotiated foreground private turn. Never sync raw messages. */
export function installLocalActivityGuard(
    run: ReplyRun, bridge: NonNullable<ReturnType<typeof createLineActivityBridge>>, initial: ActivityFact[],
) {
    const save = run.saveMessage;
    const ownFacts: ActivityFact[] = [];
    const writes: {id: number; kinds: ActivityKind[]; startingKinds: ActivityKind[]}[] = [];
    let fresh: Promise<ActivityFact[] | null> | undefined;
    run.saveMessage = async message => {
        if (message.role !== 'assistant' || message.type !== 'text'
            || message.metadata?.source === 'line' || message.metadata?.linePush) return save(message);
        fresh ??= bridge.read(Date.now(), run.signal);
        const facts = await fresh ?? initial;
        const now = Date.now();
        const guarded = guardActivityReply(message.content, [...ownFacts, ...facts], now);
        const id = await save(guarded.blocked.length ? { ...message, content: guarded.text } : message);
        if (guarded.completed.length || guarded.starting.length) {
            ownFacts.push(...guarded.completed.map(kind => ({kind, origin: 'app_private' as const, at: now})));
            // T-57：本輪自己說的「要去」也進時間線；同輪後續氣泡先以進行中
            // 事實擋重複宣告，確認落庫後 flush 才上傳。
            ownFacts.push(...guarded.starting.map(kind => ({
                kind, origin: 'app_private' as const, at: now,
                phase: 'starting' as const, until: activityUntil(kind, now),
            })));
            writes.push({id, kinds: guarded.completed, startingKinds: guarded.starting});
        }
        return id;
    };
    return async (space: string) => {
        if (run.signal.aborted) return;
        for (const item of writes) {
            if (!await bridge.commit(space, item.id, item.kinds, item.startingKinds) && !run.signal.aborted) {
                // Retry once with the same idempotency key, without re-sending the chat turn.
                await new Promise(resolve => setTimeout(resolve, 350));
                if (!run.signal.aborted) await bridge.commit(space, item.id, item.kinds, item.startingKinds);
            }
        }
    };
}

/** Existing LINE endpoint stamps receipt time; don't relabel an old recovery as a fresh activity. */
const MAX_INSTANT_ACTIVITY_RECEIPT_AGE_MS = 2 * 60_000;
export function readInstantActivityReceiptKinds(value: unknown, sentAt: unknown, now: number): ActivityKind[] {
    if (!Array.isArray(value) || !Number.isSafeInteger(sentAt) || typeof sentAt !== 'number'
        || sentAt <= 0 || sentAt > now + 5_000 || now - sentAt > MAX_INSTANT_ACTIVITY_RECEIPT_AGE_MS) return [];
    return [...new Set(value.slice(0, ACTIVITY_KINDS.length).filter((kind): kind is ActivityKind => ACTIVITY_KINDS.includes(kind)))];
}

/**
 * Reconcile Worker-attested completions/startings once a visible assistant bubble actually commits.
 * This is not another guard and must not mutate the delivered message or block its display.
 */
export async function syncInstantActivityReceipt(args: {
    characterId: string;
    messageId: string;
    sentAt: unknown;
    attestedKinds: unknown;
    attestedStartingKinds?: unknown;
    durableIds: readonly number[];
    readMessage: (id: number) => Promise<import('../types').Message | null | undefined>;
    bridge: NonNullable<ReturnType<typeof createLineActivityBridge>>;
    isCurrent: () => boolean;
}): Promise<void> {
    const { characterId, messageId, readMessage, bridge, isCurrent } = args;
    const remaining = new Set(readInstantActivityReceiptKinds(args.attestedKinds, args.sentAt, Date.now()));
    const remainingStarting = new Set(
        readInstantActivityReceiptKinds(args.attestedStartingKinds, args.sentAt, Date.now())
            .filter(kind => !remaining.has(kind)));
    if ((!remaining.size && !remainingStarting.size) || !messageId || !isCurrent()) return;
    for (const id of args.durableIds) {
        if ((!remaining.size && !remainingStarting.size) || !isCurrent()) return;
        const row = await readMessage(id);
        if (!row || row.charId !== characterId || row.metadata?.activeMsg2?.messageId !== messageId
            || row.role !== 'assistant' || row.type !== 'text' || !isVisibleChatMessage(row)) continue;
        const visibleText = row.content.split('%%BILINGUAL%%', 1)[0];
        const guarded = guardActivityReply(visibleText, [], Date.now());
        const completed = guarded.completed.filter(kind => remaining.has(kind));
        const starting = guarded.starting.filter(kind => remainingStarting.has(kind) && !completed.includes(kind));
        if ((!completed.length && !starting.length) || !isCurrent()) continue;
        const send = () => readInstantActivityReceiptKinds([...completed, ...starting], args.sentAt, Date.now()).length > 0
            && isCurrent() ? bridge.commitInstantDelivery(messageId, completed, starting) : Promise.resolve(false);
        const ok = await send();
        if (!ok && isCurrent()) {
            await new Promise(resolve => setTimeout(resolve, 350));
            await send();
        }
        // At most one durable id per activity kind in the same Worker segment.
        completed.forEach(kind => { remaining.delete(kind); remainingStarting.delete(kind); });
        starting.forEach(kind => remainingStarting.delete(kind));
    }
}
