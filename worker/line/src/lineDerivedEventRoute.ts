import { deleteVerifiedLineDerivedEvent } from './lineDerivedProvenance';
import { readLineDerivedVisibility, setLineDerivedVisibility } from './lineDerivedVisibility';
import { currentMemoryBinding, type MemoryBinding } from './memoryScope';
import type { LineEnv } from './types';

export const LINE_DERIVED_COMMAND_PROTOCOL = 'line-derived-command-v1';
const commandKeys = new Set(['protocol', 'lineSourceScope', 'eventId', 'action', 'nonce', 'expectedRevision']);
const eventIdValid = (id: unknown): id is string =>
    typeof id === 'string' && !!id && id.length <= 200 && id === id.trim();
const scopeValid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const revisionValid = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;

// Called only from the authenticated, current-binding memory route.
export async function handleLineDerivedEvent(req: Request, env: LineEnv, binding: MemoryBinding,
    matchesSource: (scope: unknown) => Promise<boolean>, reply: (data: unknown) => Response,
    conflict: () => Response): Promise<Response> {
    const invalid = () => Response.json({ ok: false, error: { code: 'invalid_line_event_command' } },
        { status: 400, headers: { 'Cache-Control': 'no-store' } });
    const protocol = LINE_DERIVED_COMMAND_PROTOCOL;
    if (req.method === 'GET') {
        const params = new URL(req.url).searchParams;
        const eventId = params.get('eventId'), lineSourceScope = params.get('lineSourceScope');
        if (!eventIdValid(eventId) || !scopeValid(lineSourceScope)) return invalid();
        if (!await matchesSource(lineSourceScope)) return conflict();
        const current = await readLineDerivedVisibility(env.DB, binding, eventId, { receiptScope: lineSourceScope });
        return current ? reply({ ok: true, protocol, eventId, lineSourceScope, ...current }) : conflict();
    }
    const payload = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!payload || Array.isArray(payload) || Object.keys(payload).some(key => !commandKeys.has(key))) return invalid();
    const { eventId, lineSourceScope, nonce, action, expectedRevision } = payload;
    if (payload.protocol !== protocol || !eventIdValid(eventId) || !scopeValid(lineSourceScope)
        || typeof nonce !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(nonce)
        || (action !== 'delete' && action !== 'exclude' && action !== 'restore')
        || (action === 'delete' ? Object.hasOwn(payload, 'expectedRevision') : !revisionValid(expectedRevision))) return invalid();
    if (!await matchesSource(lineSourceScope)) return conflict();

    const ack = { ok: true, protocol, eventId, lineSourceScope, nonce, action };
    if (action === 'delete') {
        const ok = await deleteVerifiedLineDerivedEvent(env, binding, eventId, lineSourceScope, Date.now());
        return ok && await currentMemoryBinding(env.DB, binding) ? reply(ack) : conflict();
    }
    if (!revisionValid(expectedRevision)) return invalid();
    const result = await setLineDerivedVisibility(env.DB, binding, eventId, action === 'exclude', expectedRevision,
        Date.now(), { receiptScope: lineSourceScope, nonce });
    return result.status === 'applied' && await currentMemoryBinding(env.DB, binding)
        ? reply({ ...ack, revision: result.revision }) : conflict();
}
