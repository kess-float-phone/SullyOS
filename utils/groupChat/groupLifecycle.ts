import { groupDirectoryScopeKey, type GroupDirectoryCommand, type GroupDirectoryScope } from './groupDirectoryProtocol';

export const GROUP_PROFILE_STORE = 'groups';
// Created only by the isolation harness. The live DB and its backups have no journal store yet.
export const ISOLATED_GROUP_JOURNAL = 'amsg_group_directory_journal';
export const ISOLATED_GROUP_PENDING = 'pendingByScope';

type GroupRow = { id: string };
type GroupChange<Profile extends GroupRow> = { kind: 'save'; group: Profile }
  | { kind: 'update'; id: string; updates: Partial<Profile> }
  | { kind: 'delete'; id: string };

export type GroupDirectoryOperation = { id: string; localRevision: string; command: GroupDirectoryCommand };

export interface GroupJournalEntry {
  key: string;
  scopeKey: string;
  groupId: string;
  desired: 'present' | 'retired';
  localRevision: string;
  syncedRevision?: string;
  baseVersion?: string;
  pending?: GroupDirectoryOperation;
  terminal?: true;
  conflict?: true;
}

const journalKey = (scopeKey: string, groupId: string) => JSON.stringify([scopeKey, groupId]);
const putJournal = (store: IDBObjectStore, entry: GroupJournalEntry) => {
  const pending = !entry.terminal && !entry.conflict && entry.localRevision !== entry.syncedRevision ? 1 : 0;
  store.put({ ...entry, needsSync: pending });
};

function transaction<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode,
  work: (tx: IDBTransaction, result: (value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let value: T;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error ?? new Error('Group transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('Group transaction failed'));
    work(tx, next => { value = next; });
  });
}

/** Foreground group persistence. The isolated caller can journal intent in the same commit. */
export function commitGroupChange<Profile extends GroupRow>(db: IDBDatabase, change: GroupChange<Profile>, isolatedScope?: GroupDirectoryScope) {
  const id = change.kind === 'save' ? change.group.id : change.id;
  const scopeKey = isolatedScope ? groupDirectoryScopeKey(isolatedScope) : null;
  const stores = scopeKey ? [GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL] : [GROUP_PROFILE_STORE];
  return transaction<{ before?: Profile; after?: Profile }>(db, stores, 'readwrite', (tx, result) => {
    const groups = tx.objectStore(GROUP_PROFILE_STORE);
    const read = groups.get(id);
    read.onsuccess = () => {
      const before = read.result as Profile | undefined;
      const after = change.kind === 'save' ? change.group
        : change.kind === 'update' && before ? { ...before, ...change.updates, id } : undefined;
      result({ before, after });
      if (!before && !after) return;
      if (after) groups.put(after);
      else groups.delete(id);
      if (!scopeKey) return;

      const journal = tx.objectStore(ISOLATED_GROUP_JOURNAL);
      const key = journalKey(scopeKey, id);
      const entry = journal.get(key);
      entry.onsuccess = () => {
        const previous = entry.result as GroupJournalEntry | undefined;
        if (!after && !previous) return; // Absence on this device is not a remote enrollment.
        putJournal(journal, {
          ...previous, key, scopeKey, groupId: id,
          desired: after ? 'present' : 'retired', localRevision: crypto.randomUUID(),
        });
      };
    };
  });
}

/** CAS and reads for the isolated journal. `edit` runs inside the IndexedDB transaction. */
export function editGroupJournal<T>(db: IDBDatabase, scope: GroupDirectoryScope, groupId: string,
  edit: (entry: GroupJournalEntry, group: GroupRow | undefined) => { entry?: GroupJournalEntry; result: T },
): Promise<T | undefined> {
  const key = journalKey(groupDirectoryScopeKey(scope), groupId);
  return transaction<T | undefined>(db, [GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL], 'readwrite', (tx, result) => {
    const journal = tx.objectStore(ISOLATED_GROUP_JOURNAL);
    const read = journal.get(key);
    read.onsuccess = () => {
      if (!read.result) return result(undefined);
      const profile = tx.objectStore(GROUP_PROFILE_STORE).get(groupId);
      profile.onsuccess = () => {
        const next = edit(read.result, profile.result);
        if (next.entry) putJournal(journal, next.entry);
        result(next.result);
      };
    };
  });
}

/** Bounded lookup for reconnect, including explicit deletions whose native group row is gone. */
export function pendingGroupDirectoryIds(db: IDBDatabase, scope: GroupDirectoryScope): Promise<string[]> {
  return transaction<string[]>(db, [ISOLATED_GROUP_JOURNAL], 'readonly', (tx, result) => {
    const index = tx.objectStore(ISOLATED_GROUP_JOURNAL).index(ISOLATED_GROUP_PENDING);
    const read = index.getAll(IDBKeyRange.only([groupDirectoryScopeKey(scope), 1]), 50);
    read.onsuccess = () => result((read.result as GroupJournalEntry[]).map(entry => entry.groupId));
  });
}
