import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';
import { lineDerivedBindingDigest, type LineDerivedPendingCommand } from './lineDerivedCommandQueue';
import { safeLineHttpsUrl } from './lineProvider';

type Result = 'synced' | 'retry' | 'needs-confirmation' | 'superseded';
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const actions = new Set(['delete', 'exclude', 'restore']);
const protocol = 'line-derived-command-v1';
const disposition = (status: number): Result => status === 429 || status >= 500 ? 'retry' : 'needs-confirmation';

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
  if (command.state !== 'pending' || !digest(command.scope) || !digest(command.bindingDigest) ||
      !command.charId || !actions.has(command.action) ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(command.nonce) ||
      !command.eventId || command.eventId.trim() !== command.eventId || command.eventId.length > 200 ||
      command.key !== JSON.stringify([command.scope, command.charId, command.bindingDigest, command.eventId]) ||
      (command.action === 'delete' ? expectedRevision !== undefined || command.expectedRevision !== undefined :
        command.expectedRevision !== expectedRevision ||
        typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
        expectedRevision >= Number.MAX_SAFE_INTEGER)) return 'needs-confirmation';
  try {
    const { config, localBinding } = getBinding();
    const url = config.workerUrl.trim().replace(/\/+$/, '');
    const headers = lineAuthHeaders(config);
    const live = () => {
      const current = getBinding();
      return current.config.enabled && current.config.characterId === command.charId &&
        current.config.workerUrl.trim().replace(/\/+$/, '') === url &&
        current.localBinding === localBinding && lineAuthHeaders(current.config).Authorization === headers.Authorization;
    };
    if (!headers.Authorization || !safeLineHttpsUrl(url) ||
        await lineDerivedBindingDigest(localBinding) !== command.bindingDigest || !live()) return 'needs-confirmation';
    if (!await stillCurrent()) return 'superseded';
    if (!live()) return 'needs-confirmation';
    const init = { headers, cache: 'no-store', redirect: 'error' } as const;
    const probe = await fetchFn(url + '/memory-sync/binding?' + new URLSearchParams({ lineSourceScope: command.scope }), init);
    if (!probe.ok) return disposition(probe.status);
    const proof = await probe.json().catch(() => null);
    if (proof?.ok !== true || proof.lineDerivedCommandProtocol !== protocol || proof.lineSourceScope !== command.scope ||
        !digest(proof.bindingVersion)) return 'needs-confirmation';
    if (!await stillCurrent()) return 'superseded';
    if (!live()) return 'needs-confirmation';
    const post = await fetchFn(url + '/memory-sync/line-event', {
      ...init, method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'X-Memory-Binding': proof.bindingVersion },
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
