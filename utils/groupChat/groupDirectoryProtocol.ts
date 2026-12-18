import { isAmsg2WorkerActive } from '../amsgGlobalGate';

/** Existing AMSg identity inputs. Credentials are never part of the durable group journal. */
export function groupDirectoryScope(spaceId: string, config: {
  userId?: string; workerUrl?: string; initializedAt?: number; enabled?: boolean;
}) {
  if (!isAmsg2WorkerActive(config) || !config.userId || !config.workerUrl || !config.initializedAt) return null;
  return { spaceId, owner: config.userId, workerUrl: config.workerUrl, generation: config.initializedAt };
}

export type GroupDirectoryScope = NonNullable<ReturnType<typeof groupDirectoryScope>>;
export const groupDirectoryScopeKey = ({ spaceId, owner, workerUrl, generation }: GroupDirectoryScope) =>
  JSON.stringify([spaceId, owner, workerUrl, generation]);

export type GroupDirectoryCommand = { kind: 'register' }
  | { kind: 'revise' | 'retire'; expectedVersion: string }
  | { kind: 'retireRegistration'; registrationId: string };

export type GroupDirectoryResult =
  | { code: 'registered' | 'revised' | 'retired' | 'already_applied'; baseVersion: string }
  | { code: 'group_exists' | 'stale_group_base'; baseVersion: string }
  | { code: 'group_retired' | 'group_not_found' | 'operation_conflict' | 'invalid_group' };
