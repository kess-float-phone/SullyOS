import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';
import { safeLineHttpsUrl } from './lineProvider';

export interface LineDerivedMemoryOrigin {
    readonly workerUrl: string;
    readonly localBinding: string;
    readonly characterId: string;
    readonly scope: string;
}

export type LineDerivedDeleteResult = 'synced' | 'retry' | 'needs-confirmation';
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validId = (id: string) => id.length > 0 && id.length <= 200 && id === id.trim();

/** Transport only. Callers must resolve exact IDs from proven write-time mappings, never from a prefix. */
export async function syncLineDerivedMemoryDeletion(
    origin: LineDerivedMemoryOrigin,
    itemIds: readonly string[],
    getBinding: () => { config: LineChannelConfig; localBinding: string },
    fetchFn: typeof fetch = fetch,
): Promise<LineDerivedDeleteResult> {
    if (!digest(origin.scope) || !itemIds.length || !itemIds.every(validId)) return 'needs-confirmation';
    const current = () => {
        const { config, localBinding } = getBinding();
        const url = config.workerUrl.trim().replace(/\/+$/, '');
        return config.enabled && url === origin.workerUrl && config.characterId === origin.characterId &&
            localBinding === origin.localBinding && safeLineHttpsUrl(url) ? lineAuthHeaders(config) : null;
    };
    const ids = [...new Set(itemIds)];
    try {
        const headers = current();
        if (!headers) return 'needs-confirmation';
        const request = { headers, cache: 'no-store', redirect: 'error' } as const;
        const probe = await fetchFn(origin.workerUrl + '/memory-sync/binding?' +
            new URLSearchParams({ lineSourceScope: origin.scope }), request);
        const failure = (status: number) => status >= 500 || status === 429 ? 'retry' : 'needs-confirmation';
        if (!probe.ok) return failure(probe.status);
        const proof = await probe.json();
        const live = current();
        if (proof?.ok !== true || proof.lineSourceScope !== origin.scope || !digest(proof.bindingVersion) ||
            !live || live.Authorization !== headers.Authorization) return 'needs-confirmation';
        const post = await fetchFn(origin.workerUrl + '/memory-sync', {
            ...request, method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json', 'X-Memory-Binding': proof.bindingVersion },
            body: JSON.stringify({ lineSourceScope: origin.scope, items: ids.map(id => ({ id, status: 'deleted' })) }),
        });
        if (!post.ok) return failure(post.status);
        const result = await post.json();
        return result?.ok === true && Array.isArray(result.errors) && result.errors.length === 0 &&
            Number.isSafeInteger(result.deleted) && result.deleted >= 0 &&
            Number.isSafeInteger(result.skipped) && result.skipped >= 0 &&
            result.deleted + result.skipped === ids.length ? 'synced' : 'retry';
    } catch {
        return 'retry';
    }
}
