import type { Receipt } from './lineReceipts';

export const DERIVED_COMMANDS_STORE = 'lineDerivedCommands';
export type LineDerivedCommandAction = 'delete' | 'exclude' | 'restore';
export interface LineDerivedPendingCommand {
  key: string;
  nonce: string;
  scope: string;
  charId: string;
  bindingDigest: string;
  eventId: string;
  action: LineDerivedCommandAction;
  state: 'pending' | 'needs-confirmation';
  expectedRevision?: number;
}
const digestPattern = /^[a-f0-9]{64}$/;

export async function lineDerivedBindingDigest(binding: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(['line-derived-local-binding-v1', binding]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    b => b.toString(16).padStart(2, '0')).join('');
}

export async function prepareLineDerivedCommand(row: Receipt,
    action: LineDerivedCommandAction): Promise<LineDerivedPendingCommand | undefined> {
  if (row.role === 'assistant' || !digestPattern.test(row.scope) || !row.binding || row.binding === 'initial' ||
      !row.replayFingerprint || !digestPattern.test(row.replayFingerprint) ||
      !row.eventId || row.eventId.trim() !== row.eventId || row.eventId.length > 200 ||
      row.key !== JSON.stringify([row.scope, row.charId, 'event', row.eventId])) return undefined;
  const bindingDigest = await lineDerivedBindingDigest(row.binding);
  return {
    key: JSON.stringify([row.scope, row.charId, bindingDigest, row.eventId]),
    nonce: crypto.randomUUID(),
    scope: row.scope, charId: row.charId, bindingDigest, eventId: row.eventId,
    action, state: 'pending',
  };
}

/** Must run inside the original receipt mutation transaction. */
export function stageLineDerivedCommand(tx: IDBTransaction, command?: LineDerivedPendingCommand) {
  if (!command) return;
  const queue = tx.objectStore(DERIVED_COMMANDS_STORE);
  const existing = queue.get(command.key);
  existing.onsuccess = () => {
    const previous = existing.result as LineDerivedPendingCommand | undefined;
    if (previous?.action === 'delete') return;
    queue.put({
      ...command, state: previous?.state === 'needs-confirmation' ? 'needs-confirmation' : 'pending',
    } satisfies LineDerivedPendingCommand);
  };
}

/** Pin the already verified baseline for this exact intent.
 * Callers must not fetch a fresh baseline to resolve a 409 or an old offline decision.
 */
export function pinLineDerivedRevisionInTransaction(tx: IDBTransaction,
    intent: Pick<LineDerivedPendingCommand, 'key' | 'nonce'>, revision: number,
    finish: (command: LineDerivedPendingCommand | null) => void) {
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
    finish(null);
    return;
  }
  const queue = tx.objectStore(DERIVED_COMMANDS_STORE);
  const waiting = queue.get(intent.key);
  waiting.onsuccess = () => {
    const current = waiting.result as LineDerivedPendingCommand | undefined;
    if (!current || current.nonce !== intent.nonce || current.state !== 'pending' || current.action === 'delete' ||
        (current.expectedRevision !== undefined && current.expectedRevision !== revision)) {
      finish(null);
      return;
    }
    if (current.expectedRevision !== undefined) {
      finish(current);
      return;
    }
    const pinned = { ...current, expectedRevision: revision };
    queue.put(pinned);
    finish(pinned);
  };
}

/** A stale ACK cannot clear a newer intent. A binding conflict pauses this exact origin. */
export function settleLineDerivedCommand(tx: IDBTransaction, command: Pick<LineDerivedPendingCommand, 'key' | 'nonce'>,
    result: 'synced' | 'retry' | 'needs-confirmation') {
  if (result === 'retry') return;
  const queue = tx.objectStore(DERIVED_COMMANDS_STORE);
  const waiting = queue.get(command.key);
  waiting.onsuccess = () => {
    const current = waiting.result as LineDerivedPendingCommand | undefined;
    if (!current || current.state !== 'pending') return;
    if (result === 'synced' && current.nonce === command.nonce) queue.delete(command.key);
    if (result === 'needs-confirmation') queue.put({ ...current, state: 'needs-confirmation' });
  };
}
