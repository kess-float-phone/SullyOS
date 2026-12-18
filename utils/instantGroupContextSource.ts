import {
  INSTANT_GROUP_CONTEXT_MAX_HISTORY, packInstantGroupContext,
} from './instantGroupContext';
import { groupDirectoryScopeKey, type GroupDirectoryScope } from './groupChat/groupDirectoryProtocol';
import { GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL, type GroupJournalEntry } from './groupChat/groupLifecycle';

const MESSAGES = 'messages';
const CHARACTERS = 'characters';
type Binding = {
  db: IDBDatabase;
  scope: GroupDirectoryScope;
  deployment: string;
  epoch: string; // Must change even on an A → B → A session switch.
};
type Refusal = { code: 'unavailable' | 'stale' | 'unsupported' | 'too_large' | 'read_failed' };
type GroupProfile = { id: string; name: string; members: string[]; replyMode?: string;
  htmlModeEnabled?: boolean; archivedThroughMessageId?: number };
type Message = { id: number; groupId?: string; timestamp: number; role: string; charId?: string;
  type?: string; content: unknown };
type Packed = ReturnType<typeof packInstantGroupContext>;
type Prepared = (Extract<Packed, { code: 'packed' }> & { localRevision: string })
  | Exclude<Packed, { code: 'packed' }> | Refusal;
type Captured = { code: 'captured'; group: GroupProfile; localRevision: string;
  members: { id: string; name: string }[]; messages: Message[] };

function capture(binding: Binding, scopeKey: string, options: {
  groupId: string; baseVersion: string; rosterOrder: readonly string[]; historyLimit: number;
}): Promise<Captured | Refusal> {
  const { groupId, baseVersion, rosterOrder, historyLimit } = options;
  const stores = [GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL, MESSAGES, CHARACTERS];
  if (stores.some(s => !binding.db.objectStoreNames.contains(s))) {
    return Promise.resolve({ code: 'unavailable' }); // No schema migration or caller fallback.
  }
  return new Promise(resolve => {
    let tx: IDBTransaction;
    try { tx = binding.db.transaction(stores, 'readonly'); } catch { resolve({ code: 'read_failed' }); return; }
    let result: Captured | Refusal = { code: 'stale' };
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () => resolve({ code: 'read_failed' });

    const loaded = tx.objectStore(GROUP_PROFILE_STORE).get(groupId);
    loaded.onsuccess = () => {
      const group: GroupProfile | undefined = loaded.result;
      if (!group || group.id !== groupId) return;
      const key = JSON.stringify([scopeKey, groupId]);
      const journal = tx.objectStore(ISOLATED_GROUP_JOURNAL).get(key);
      journal.onsuccess = () => {
        const entry: GroupJournalEntry | undefined = journal.result;
        if (!entry || entry.key !== key || entry.groupId !== groupId || entry.scopeKey !== scopeKey
          || entry.desired !== 'present' || !entry.localRevision || entry.localRevision !== entry.syncedRevision
          || !entry.baseVersion || entry.baseVersion !== baseVersion || entry.pending || entry.terminal || entry.conflict) return;
        if (!Array.isArray(group.members) || !rosterOrder.length || rosterOrder.length > 32
          || new Set(rosterOrder).size !== rosterOrder.length || group.members.length !== rosterOrder.length
          || !rosterOrder.every(id => typeof id === 'string' && id && group.members.includes(id))) return;
        if (group.htmlModeEnabled || (group.replyMode !== undefined && group.replyMode !== 'director' && group.replyMode !== 'roundRobin')) {
          result = { code: 'unsupported' };
          return;
        }
        if (!Number.isSafeInteger(group.archivedThroughMessageId ?? 0) || (group.archivedThroughMessageId ?? 0) < 0) return;

        const members: Captured['members'] = [];
        let readIndex = 0;
        const readNext = () => {
          const id = rosterOrder[readIndex++];
          if (id === undefined) { readMessages(); return; }
          const request = tx.objectStore(CHARACTERS).get(id);
          request.onsuccess = () => {
            const row = request.result;
            if (!row || row.id !== id || typeof row.name !== 'string') return;
            // Never project a complete character row, including private context or API settings.
            members.push({ id, name: row.name });
            readNext();
          };
        };
        const readMessages = () => {
          const store = tx.objectStore(MESSAGES);
          if (!store.indexNames.contains('groupId')) { result = { code: 'unavailable' }; return; }
          const rows: Message[] = [];
          const cursor = store.index('groupId').openCursor(IDBKeyRange.only(groupId), 'prev');
          cursor.onsuccess = () => {
            const entryCursor = cursor.result;
            const row: Message | undefined = entryCursor?.value;
            if (!entryCursor || !row || row.id <= (group.archivedThroughMessageId ?? 0) || rows.length >= historyLimit) {
              result = { code: 'captured', group, localRevision: entry.localRevision, members, messages: rows.reverse() };
              return;
            }
            if (row.groupId !== groupId || !Number.isSafeInteger(row.id) || row.id !== entryCursor?.primaryKey) return;
            if (rows.length === INSTANT_GROUP_CONTEXT_MAX_HISTORY) { result = { code: 'too_large' }; return; }
            rows.push(row);
            entryCursor.continue();
          };
        };
        readNext();
      };
    };
  });
}

/** Isolated reader: group, confirmed directory revision, character names and native
 * group index in one readonly transaction. No network or live-schema connection.
 */
export async function prepareInstantGroupContextFromDb(
  current: () => Binding | null,
  options: { groupId: string; baseVersion: string; rosterOrder: readonly string[]; historyLimit: number },
): Promise<Prepared> {
  const binding = current();
  if (!binding?.epoch || !binding.deployment) return { code: 'unavailable' };
  if (!options.groupId || !options.baseVersion || !Number.isSafeInteger(options.historyLimit) || options.historyLimit <= 0) {
    return { code: 'unsupported' };
  }
  const scopeKey = groupDirectoryScopeKey(binding.scope);
  const { deployment, epoch, db } = binding;
  const owner = binding.scope.owner;
  const capturedOptions = { ...options, rosterOrder: [...options.rosterOrder] };
  const read = await capture(binding, scopeKey, capturedOptions);
  const active = current();
  if (!active || active.db !== db || active.epoch !== epoch || active.deployment !== deployment
    || groupDirectoryScopeKey(active.scope) !== scopeKey) return { code: 'stale' };
  if (read.code !== 'captured') return read;

  const scope = { deployment, owner, groupId: capturedOptions.groupId, baseVersion: capturedOptions.baseVersion };
  const packed = packInstantGroupContext({
    scope,
    group: read.group,
    mode: read.group.replyMode === 'roundRobin' ? 'round_robin' : 'director',
    historyLimit: capturedOptions.historyLimit,
    members: read.members,
    messages: read.messages,
  }, scope);
  return packed.code === 'packed' ? { ...packed, localRevision: read.localRevision } : packed;
}
