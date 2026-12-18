import { groupDirectoryScopeKey, type GroupDirectoryCommand, type GroupDirectoryResult, type GroupDirectoryScope } from './groupDirectoryProtocol';
import { editGroupJournal, type GroupDirectoryOperation } from './groupLifecycle';

/** Bound to an already authenticated transport. Neither owner nor Worker URL is a request field. */
export interface GroupDirectorySession {
  scope: GroupDirectoryScope;
  send(request: { groupId: string; operationId: string; command: GroupDirectoryCommand }): Promise<{
    scope: GroupDirectoryScope; groupId: string; operationId: string; result: GroupDirectoryResult;
  }>;
}

/** One bounded reconciliation step for an explicitly installed isolation session. */
export async function syncGroupDirectory(
  db: IDBDatabase, groupId: string, currentSession: () => GroupDirectorySession | null,
): Promise<'idle' | 'pending' | 'synced' | 'conflict' | 'stale_session'> {
  const session = currentSession();
  if (!session) return 'idle';
  const scope = { ...session.scope };
  const scopeKey = groupDirectoryScopeKey(scope);
  const isCurrent = () => currentSession() === session && groupDirectoryScopeKey(session.scope) === scopeKey;

  const staged = await editGroupJournal<GroupDirectoryOperation | 'idle' | 'conflict' | 'stale_session'>(db, scope, groupId, (entry, group) => {
    if (!isCurrent()) return { result: 'stale_session' as const };
    if ((entry.desired === 'present') !== Boolean(group)) return { result: 'conflict' as const };
    if (entry.conflict || (entry.terminal && entry.desired === 'present')) return { result: 'conflict' as const };
    if (entry.terminal || entry.localRevision === entry.syncedRevision) return { result: 'idle' as const };

    const pending = entry.pending;
    let command: GroupDirectoryCommand;
    if (pending?.command.kind === 'register' && entry.desired === 'retired') {
      // The register might be in flight. Fence its exact identity without
      // resending a creation request for a locally deleted group.
      command = { kind: 'retireRegistration', registrationId: pending.id };
    } else if (pending) {
      return { result: pending };
    } else if (entry.baseVersion) {
      command = { kind: entry.desired === 'present' ? 'revise' : 'retire', expectedVersion: entry.baseVersion };
    } else if (entry.desired === 'present') {
      command = { kind: 'register' };
    } else {
      return { entry: { ...entry, terminal: true }, result: 'idle' as const };
    }
    const operation: GroupDirectoryOperation = { id: crypto.randomUUID(), localRevision: entry.localRevision, command };
    return { entry: { ...entry, pending: operation }, result: operation };
  });

  if (!staged || typeof staged === 'string') return staged ?? 'idle';
  if (!isCurrent()) return 'stale_session';
  let reply: Awaited<ReturnType<GroupDirectorySession['send']>>;
  try {
    reply = await session.send({ groupId, operationId: staged.id, command: staged.command });
  } catch {
    return isCurrent() ? 'pending' : 'stale_session';
  }
  if (!isCurrent() || groupDirectoryScopeKey(reply.scope) !== scopeKey || reply.groupId !== groupId
    || reply.operationId !== staged.id) return 'stale_session';

  return await editGroupJournal<'synced' | 'conflict' | 'stale_session'>(db, scope, groupId, (entry, group) => {
    if (!isCurrent() || entry.pending?.id !== staged.id) return { result: 'stale_session' as const };
    if ((entry.desired === 'present') !== Boolean(group)) return { result: 'conflict' as const };
    const { code } = reply.result;
    const retiring = staged.command.kind === 'retire' || staged.command.kind === 'retireRegistration';
    const expected = retiring ? 'retired' : staged.command.kind === 'register' ? 'registered' : 'revised';
    if (code === expected || code === 'already_applied' || (code === 'group_retired' && entry.desired === 'retired')) {
      if (code !== 'group_retired' && (!('baseVersion' in reply.result) || typeof reply.result.baseVersion !== 'string'
        || !reply.result.baseVersion || reply.result.baseVersion.length > 128)) {
        return { entry: { ...entry, conflict: true }, result: 'conflict' as const };
      }
      const terminal = retiring || code === 'group_retired';
      // No remote snapshot may overwrite a local group. Advance only this
      // operation's base and leave any newer local revision pending for the next pass.
      const baseVersion = 'baseVersion' in reply.result ? reply.result.baseVersion : entry.baseVersion;
      return { entry: { ...entry, pending: undefined, baseVersion, syncedRevision: staged.localRevision,
        ...(terminal ? { terminal: true } : {}) }, result: 'synced' as const };
    }
    return { entry: { ...entry, conflict: true }, result: 'conflict' as const };
  }) ?? 'stale_session';
}
