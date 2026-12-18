import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';
import { lineDerivedBindingDigest, type LineDerivedEventOrigin, type LineDerivedPendingCommand, type LineDerivedReviewedRevision } from './lineDerivedCommandQueue';
import { safeLineHttpsUrl } from './lineProvider';

type Result = 'synced' | 'retry' | 'needs-confirmation' | 'superseded';
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const actions = new Set(['delete', 'exclude', 'restore']);
const protocol = 'line-derived-command-v1';
const disposition = (status: number): 'retry' | 'needs-confirmation' => status === 429 || status >= 500 ? 'retry' : 'needs-confirmation';

type GetBinding = () => { config: LineChannelConfig; localBinding: string };
type BeforeAction = () => Promise<boolean>;
type Failure = Exclude<Result, 'synced'>;
type Session = { url: string; live: () => boolean; bindingVersion: string;
  init: { headers: Record<string, string>; cache: 'no-store'; redirect: 'error' } };
const validRevision = (value: unknown): value is number => typeof value === 'number' &&
  Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;

function validOrigin(origin: Readonly<LineDerivedEventOrigin>) {
  return digest(origin.scope) && digest(origin.bindingDigest) && !!origin.charId &&
    !!origin.eventId && origin.eventId.trim() === origin.eventId && origin.eventId.length <= 200 &&
    origin.key === JSON.stringify([origin.scope, origin.charId, origin.bindingDigest, origin.eventId]);
}

function validCommand(command: Readonly<LineDerivedPendingCommand>) {
  return validOrigin(command) && command.state === 'pending' && actions.has(command.action) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(command.nonce);
}

async function openBoundSession(command: Readonly<LineDerivedEventOrigin>, getBinding: GetBinding,
  stillCurrent: BeforeAction, fetchFn: typeof fetch): Promise<Session | { error: Failure }> {
  const { config, localBinding } = getBinding();
  const url = config.workerUrl.trim().replace(/\/+$/, '');
  const headers = lineAuthHeaders(config);
  if (!headers?.Authorization) return { error: 'needs-confirmation' };
  const live = () => {
    const current = getBinding();
    return current.config.enabled && current.config.characterId === command.charId &&
      current.config.workerUrl.trim().replace(/\/+$/, '') === url &&
      current.localBinding === localBinding && lineAuthHeaders(current.config)?.Authorization === headers.Authorization;
  };
  if (!safeLineHttpsUrl(url) ||
      await lineDerivedBindingDigest(localBinding) !== command.bindingDigest || !live()) return { error: 'needs-confirmation' };
  if (!await stillCurrent()) return { error: 'superseded' };
  if (!live()) return { error: 'needs-confirmation' };
  const init = { headers, cache: 'no-store', redirect: 'error' } as const;
  const probe = await fetchFn(url + '/memory-sync/binding?' + new URLSearchParams({ lineSourceScope: command.scope }), init);
  if (!probe.ok) return { error: disposition(probe.status) };
  const proof = await probe.json().catch(() => null);
  if (proof?.ok !== true || proof.lineDerivedCommandProtocol !== protocol || proof.lineSourceScope !== command.scope ||
      !digest(proof.bindingVersion)) return { error: 'needs-confirmation' };
  if (!await stillCurrent()) return { error: 'superseded' };
  if (!live()) return { error: 'needs-confirmation' };
  return { url, init, live, bindingVersion: proof.bindingVersion };
}

export type LineDerivedReceiverObservation =
  | { status: 'observed'; originKey: string; revision: number; excluded: boolean }
  | { status: 'deleted'; originKey: string }
  | { status: Failure };

/** Read only a positively verified event from the same Worker binding.
 * A failed request, unknown event, or stale receipt is never a withdrawal.
 */
export async function observeLineDerivedReceiverState(
  origin: Readonly<LineDerivedEventOrigin>,
  getBinding: GetBinding,
  stillCurrent: BeforeAction,
  fetchFn: typeof fetch = fetch,
): Promise<LineDerivedReceiverObservation> {
  if (!validOrigin(origin)) return { status: 'needs-confirmation' };
  try {
    const session = await openBoundSession(origin, getBinding, stillCurrent, fetchFn);
    if ('error' in session) return { status: session.error };
    const { url, init, bindingVersion, live } = session;
    if (!live()) return { status: 'needs-confirmation' };
    const query = new URLSearchParams({ lineSourceScope: origin.scope, eventId: origin.eventId });
    const response = await fetchFn(url + '/memory-sync/line-event?' + query, {
      ...init, headers: { ...init.headers, 'X-Memory-Binding': bindingVersion },
    });
    if (!response.ok) return { status: disposition(response.status) };
    const state = await response.json().catch(() => null);
    if (state?.ok !== true || state.protocol !== protocol || state.lineSourceScope !== origin.scope ||
        state.eventId !== origin.eventId) return { status: 'needs-confirmation' };
    const deleted = state.deleted === true && !Object.hasOwn(state, 'revision') && !Object.hasOwn(state, 'excluded');
    if (!deleted && (Object.hasOwn(state, 'deleted') || !validRevision(state.revision) || typeof state.excluded !== 'boolean'))
      return { status: 'needs-confirmation' };
    if (!await stillCurrent()) return { status: 'superseded' };
    if (!live()) return { status: 'needs-confirmation' };
    return deleted ? { status: 'deleted', originKey: origin.key } :
      { status: 'observed', originKey: origin.key, revision: state.revision, excluded: state.excluded };
  } catch {
    return { status: 'retry' };
  }
}

export type LineDerivedRevisionObservation =
  | { status: 'observed'; revision: number; excluded: boolean; review: LineDerivedReviewedRevision }
  | { status: Failure };

/** Read-only observation before presenting an explicit reversible choice. Never call
 * this to refresh a staged offline intent or after its 409.
 */
export async function observeLineDerivedRevision(
  command: Readonly<LineDerivedPendingCommand>,
  getBinding: GetBinding,
  stillCurrent: BeforeAction,
  fetchFn: typeof fetch = fetch,
): Promise<LineDerivedRevisionObservation> {
  if (!validCommand(command) || command.action === 'delete' || command.expectedRevision !== undefined)
    return { status: 'needs-confirmation' };
  const observation = await observeLineDerivedReceiverState(command, getBinding, stillCurrent, fetchFn);
  if (observation.status === 'deleted') return { status: 'needs-confirmation' };
  if (observation.status !== 'observed') return observation;
  return { status: 'observed', revision: observation.revision, excluded: observation.excluded, review: { key: command.key, nonce: command.nonce, action: command.action,
    revision: observation.revision, localReceiptRevision: command.localReceiptRevision ?? 0 } };
}

/** Isolated transport contract; no callers, automatic draining, or credentials on disk.
 * For reversible operations the caller must persist the original revision before first send.
 */
export async function sendLineDerivedCommand(
  command: Readonly<LineDerivedPendingCommand>,
  expectedRevision: number | undefined,
  getBinding: () => { config: LineChannelConfig; localBinding: string },
  stillCurrent: () => Promise<boolean>,
  fetchFn: typeof fetch = fetch,
): Promise<Result> {
  if (!validCommand(command) || (command.action === 'delete'
    ? expectedRevision !== undefined || command.expectedRevision !== undefined
    : command.expectedRevision !== expectedRevision || !validRevision(expectedRevision))) return 'needs-confirmation';
  try {
    const session = await openBoundSession(command, getBinding, stillCurrent, fetchFn);
    if ('error' in session) return session.error;
    const { url, init, bindingVersion, live } = session;
    if (!await stillCurrent()) return 'superseded';
    if (!live()) return 'needs-confirmation';
    const post = await fetchFn(url + '/memory-sync/line-event', {
      ...init, method: 'POST',
      headers: { ...init.headers, 'Content-Type': 'application/json', 'X-Memory-Binding': bindingVersion },
      body: JSON.stringify({ protocol, lineSourceScope: command.scope, eventId: command.eventId,
        action: command.action, nonce: command.nonce, ...(expectedRevision === undefined ? {} : { expectedRevision }) }),
    });
    if (!post.ok) return disposition(post.status);
    const ack = await post.json().catch(() => null);
    return ack?.ok === true && ack.protocol === protocol && ack.lineSourceScope === command.scope &&
      ack.eventId === command.eventId && ack.action === command.action && ack.nonce === command.nonce &&
      (expectedRevision === undefined || ack.revision === expectedRevision + 1) ? 'synced' : 'needs-confirmation';
  } catch {
    return 'retry';
  }
}
