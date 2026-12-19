import { spaceDatabaseName, SESSION_SPACE_ID } from './userSpaces';
import { isLineReplayFingerprint, isLineReplayDecision, isLineMemoryDeletionKey, type LineMemoryBackupTombstones, type LineMemoryDeletionKey, type LineMemoryReplayBackup, type LineMemoryReplayDecision } from './lineMemoryBackup';
import type { LineOutboxImportRow } from './lineOutboxImport';

import { DERIVED_COMMANDS_STORE, prepareLineDerivedCommand, prepareLineDerivedEventOrigin, stageLineDerivedCommand,
  pinLineDerivedRevisionInTransaction, prepareReviewedLineDerivedCommand, settleLineDerivedCommand,
  type LineDerivedPendingCommand, type LineDerivedReviewedRevision } from './lineDerivedCommandQueue';

export type State = 'pending' | 'excluded' | 'running' | 'lock' | 'provider' | 'empty'
  | 'stored' | 'existing' | 'review' | 'legacy' | 'over_limit' | 'expired' | 'opted_out' | 'deleted';
export interface Receipt {
  key: string;
  scope: string;
  charId: string;
  binding: string;
  eventId: string | null;
  replayFingerprint?: string;
  outboxId: number;
  state: State;
  text?: string;
  digest?: string;
  expires?: number;
  due: number;
  attempts: number;
  nodes?: string[];
  eventAt?: number;
  original?: string;
  /** Who spoke: set on excluded owner-DM rows (with display) and on scoped character replies. */
  role?: 'user' | 'assistant';
  display?: string;
  /** Scoped character replies only: the paired owner quote's stable fingerprint. Read, never tombstoned here. */
  pairedFingerprint?: string;
  /** Proof of a reversible exclusion applied from this exact Worker origin. */
  derivedReceiverExclusion?: { revision: number; localRevision: number; replayRevisions?: readonly [number, number] };
  /** Exact withdrawal staged before native cleanup; never exported with backups. */
  derivedWithdrawalOrigin?: string;
  /** Local toggle generation; never part of backups or the native engine. */
  derivedReviewRevision?: number;
}

// The inbox is outside AetherOS_Data. Backups carry only node keys and event decisions, never receipts.
function open(space = SESSION_SPACE_ID) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(spaceDatabaseName('SullyLineInbox', space), 4);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('receipts')) {
        const store = req.result.createObjectStore('receipts', { keyPath: 'key' });
        store.createIndex('charId', 'charId');
        store.createIndex('due', ['scope', 'charId', 'binding', 'due']);
        store.createIndex('expires', 'expires');
      }
      if (!req.result.objectStoreNames.contains('deletedReceiptIds'))
        req.result.createObjectStore('deletedReceiptIds');
      if (!req.result.objectStoreNames.contains('deletedMemoryNodeIds'))
        req.result.createObjectStore('deletedMemoryNodeIds');
      if (!req.result.objectStoreNames.contains('lineReplayDecisions'))
        req.result.createObjectStore('lineReplayDecisions');
      if (!req.result.objectStoreNames.contains(DERIVED_COMMANDS_STORE))
        req.result.createObjectStore(DERIVED_COMMANDS_STORE, { keyPath: 'key' });
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

// No network or model await inside the read/compare/write transaction.
async function transaction<T>(work: (store: IDBObjectStore, finish: (value:T)=>void) => void, space?: string) {
  const db = await open(space);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(['receipts', 'deletedReceiptIds', 'deletedMemoryNodeIds', 'lineReplayDecisions', DERIVED_COMMANDS_STORE],'readwrite');
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || Error('LINE 收件交易中止'));
      work(tx.objectStore('receipts'), value => { result = value; });
    });
  } finally { db.close(); }
}

export async function pendingLineDerivedCommands(space = SESSION_SPACE_ID): Promise<LineDerivedPendingCommand[]> {
  const db = await open(space);
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction(DERIVED_COMMANDS_STORE).objectStore(DERIVED_COMMANDS_STORE).getAll();
      req.onsuccess = () => resolve(req.result as LineDerivedPendingCommand[]);
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
}

export function pinLineDerivedRevision(intent: Pick<LineDerivedPendingCommand, 'key' | 'nonce'>,
  revision: number, space = SESSION_SPACE_ID) {
  return transaction<LineDerivedPendingCommand | null>((store, finish) => {
    pinLineDerivedRevisionInTransaction(store.transaction, intent, revision, finish);
  }, space);
}

export function finishLineDerivedCommand(command: Pick<LineDerivedPendingCommand, 'key' | 'nonce'>,
  result: 'synced' | 'retry' | 'needs-confirmation', space = SESSION_SPACE_ID) {
  return transaction<void>((store, finish) => {
    settleLineDerivedCommand(store.transaction, command, result);
    finish();
  }, space);
}

const sameDerivedOrigin = (row: Receipt, expected: Receipt) =>
  row.scope === expected.scope && row.binding === expected.binding &&
  row.eventId === expected.eventId && row.role === expected.role;

async function tombstoneId(key: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

function sourceEventFingerprint(row: LineOutboxImportRow, charId: string) {
  if (!isLineReplayFingerprint(row.replaySource) || !row.eventId) return undefined;
  return tombstoneId(JSON.stringify(['line-source-event-v1', SESSION_SPACE_ID, charId, row.replaySource, row.eventId]));
}
const stableEventFingerprint = (row: LineOutboxImportRow, charId: string) =>
  row.role === 'user' ? sourceEventFingerprint(row, charId) : undefined;

type ReplayPolicy = 'deleted' | 'excluded' | 'include';

/** A character reply is paired with the owner's quote of the same event in the same scope.
 * When that quote was deleted or excluded, the reply stays out of memory too. */
async function pairedQuoteKeys(key: string, pairedFingerprint?: string): Promise<string[] | undefined> {
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts) && parts.length === 4 && parts[2] === 'reply') {
      const scoped = await tombstoneId(JSON.stringify([parts[0], parts[1], 'event', parts[3]]));
      return pairedFingerprint ? [scoped, pairedFingerprint] : [scoped];
    }
  } catch { /* not a receipt key */ }
  return undefined;
}

function readReplayPolicy(store: IDBObjectStore, scoped: string, stable: string | undefined,
  finish: (policy: ReplayPolicy) => void, paired: readonly string[] = []) {
  const deleted = store.transaction.objectStore('deletedReceiptIds');
  const decisions = store.transaction.objectStore('lineReplayDecisions');
  const scopeDeleted = deleted.get(scoped);
  const sourceDeleted = stable === undefined ? undefined : deleted.get(stable);
  const scopeDecision = decisions.get(scoped);
  const sourceDecision = stable === undefined ? undefined : decisions.get(stable);
  const pairReads = paired.map(hash => [deleted.get(hash), decisions.get(hash)] as const);
  // IndexedDB executes the requests in order. The final result can see every read.
  const last = pairReads.at(-1)?.[1] ?? sourceDecision ?? scopeDecision;
  last.onsuccess = () => {
    if (scopeDeleted.result === true || sourceDeleted?.result === true) return finish('deleted');
    const decision = (sourceDecision?.result ?? scopeDecision.result) as LineMemoryReplayDecision | undefined;
    // A removed or excluded quote keeps its reply as a read-only record, out of memory.
    const pairBlocked = pairReads.some(([gone, choice]) => gone.result === true
      || (choice.result as LineMemoryReplayDecision | undefined)?.[2] === true);
    finish(decision?.[2] === true || pairBlocked ? 'excluded' : 'include');
  };
}

function stopBlockedReplay(store: IDBObjectStore, row: Receipt, policy: ReplayPolicy) {
  if (policy === 'include') return false;
  if (policy === 'deleted') store.delete(row.key);
  else {
    row.original = row.original ?? row.text;
    row.state = 'opted_out';
    row.due = -1;
    delete row.text;
    delete row.digest;
    delete row.expires;
    store.put(row);
  }
  return true;
}

/** Header of one verbatim LINE quotation: the owner's words, or the character's own reply. */
export const lineQuoteLabel = (row: Pick<Receipt, 'role'>) =>
  row.role === 'assistant' ? '【LINE 私訊・角色回覆引文】' : '【LINE 私訊・使用者引文】';

const RECEIPT_TTL_MS = 7 * 86400000;
async function contentDigest(text: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))).join('.');
}

export async function receive(row: LineOutboxImportRow, scope: string, charId: string, binding: string, importMemory = true) {
  const allowed = row.decision === 'owner-text';
  // A scoped character reply shares its burst's event ID, so it needs its own receipt kind.
  const reply = allowed && row.role === 'assistant';
  const key = JSON.stringify([scope, charId, allowed ? reply ? 'reply' : 'event' : 'excluded', allowed ? row.eventId : row.id]);
  const [tombstoneKey, replayFingerprint, digest, pairedFingerprint] = await Promise.all([
    tombstoneId(key), stableEventFingerprint(row, charId), allowed && importMemory ? contentDigest(row.content) : undefined,
    reply ? sourceEventFingerprint(row, charId) : undefined,
  ]);
  const paired = await pairedQuoteKeys(key, pairedFingerprint);
  // deleted：她刪過這則（或它引用的那則），呼叫方不得補做它帶的原生動作。
  return transaction<{id:number; inserted:boolean; deleted?: true}>((store, finish) => {
    readReplayPolicy(store, tombstoneKey, replayFingerprint, policy => {
      if (policy === 'deleted') return finish({id: row.id, inserted: false, deleted: true});
      const excluded = allowed && policy === 'excluded';
      const get = store.get(key);
      get.onsuccess = () => {
        const old = get.result as Receipt | undefined;
        if (old && (old.eventId !== row.eventId
          || (old.replayFingerprint && replayFingerprint && old.replayFingerprint !== replayFingerprint)
          || (importMemory && old.state !== 'opted_out' && old.digest !== digest))) return store.transaction.abort();
        if (!old) {
          const state = !allowed ? 'excluded' : (!importMemory || excluded) ? 'opted_out' : row.content.length > 5000 ? 'over_limit' : 'pending';
          store.add({ key, scope, charId, binding, eventId:row.eventId, outboxId:row.id,
            state, digest: excluded ? undefined : digest, original: excluded && importMemory && row.content.length <= 5000 ? row.content : undefined, eventAt: row.createdAt, text: state === 'pending' ? row.content : undefined, expires:state === 'pending' ? Date.now()+RECEIPT_TTL_MS : undefined,
            attempts:0, due:state === 'pending' ? 0 : -1,
            ...(replayFingerprint === undefined ? {} : { replayFingerprint }),
            ...(reply ? { role: 'assistant' as const } : {}),
            ...(pairedFingerprint === undefined ? {} : { pairedFingerprint }),
            ...(!allowed && row.displayText !== undefined ? { role: row.role, display: row.displayText } : {}) } satisfies Receipt);
        }
        finish({id:row.id, inserted:!old});
      };
    }, paired);
  });
}

export function receipts(charId: string) {
  return transaction<Receipt[]>((store, finish) => {
    const req = store.index('charId').getAll(charId);
    req.onsuccess = () => finish(req.result);
  });
}

export async function claim(scope: string, charId: string, binding: string): Promise<Receipt | undefined> {
  const range = () => IDBKeyRange.bound([scope, charId, binding, 0], [scope, charId, binding, Date.now()]);
  for (;;) {
    // WebCrypto awaits outside the IDB transaction. Recheck the candidate before claiming.
    const candidate = await transaction<Receipt | undefined>((store, finish) => {
      const req = store.index('due').get(range());
      req.onsuccess = () => finish(req.result);
    });
    if (!candidate) return undefined;
    const [hash, paired] = await Promise.all([tombstoneId(candidate.key), pairedQuoteKeys(candidate.key, candidate.pairedFingerprint)]);
    const result = await transaction<Receipt | null>((store, finish) => {
      const req = store.get(candidate.key);
      req.onsuccess = () => {
        const row = req.result as Receipt | undefined;
        if (!row || row.scope !== scope || row.charId !== charId || row.binding !== binding
          || row.due !== candidate.due || row.attempts !== candidate.attempts || row.digest !== candidate.digest
          || row.due < 0 || row.due > Date.now()) return finish(null);
        if (!row.text || !['pending','provider','lock'].includes(row.state)) return store.transaction.abort();
        readReplayPolicy(store, hash, row.replayFingerprint, policy => {
          if (stopBlockedReplay(store, row, policy)) return finish(null);
          row.state = 'running';
          row.due = -1;
          row.attempts++;
          store.put(row);
          finish(row);
        }, paired);
      };
    });
    if (result) return result;
  }
}

/** A restore may add replay decisions while the bridge is confirming its binding over the network. */
export async function canImportClaimedLineReceipt(job: Receipt) {
  const pair = await pairedQuoteKeys(job.key, job.pairedFingerprint);
  if (job.replayFingerprint === undefined && pair === undefined) return true;
  const scoped = await tombstoneId(job.key);
  return transaction<boolean>((store, finish) => {
    const get = store.get(job.key);
    get.onsuccess = () => {
      const row = get.result as Receipt | undefined;
      if (row?.state !== 'running' || row.attempts !== job.attempts || row.binding !== job.binding
        || row.replayFingerprint !== job.replayFingerprint || !row.text) return finish(false);
      readReplayPolicy(store, scoped, row.replayFingerprint, policy => finish(!stopBlockedReplay(store, row, policy)), pair);
    };
  });
}

export function settle(job:Receipt, state:State, nodes?:string[]) {
  return transaction<void>((store, finish) => {
    const get = store.get(job.key);
    get.onsuccess = () => {
      const row:Receipt | undefined = get.result;
      if (row?.state === 'running' && row.attempts === job.attempts && row.binding === job.binding) {
        row.state = state;
        row.nodes = nodes;
        if (state === 'lock' || (state === 'provider' && job.attempts < 3)) {
          row.due = Date.now() + Math.min(3600000, (state === 'lock' ? 5000 : 60000) * 2 ** Math.min(job.attempts-1,10));
        }
        if (state === 'stored' && nodes?.length && row.text) row.original = row.text;
        if (['stored','existing','empty','opted_out'].includes(state)) {
          delete row.text;
          delete row.expires;
        }
        if (state === 'opted_out') delete row.digest;
        store.put(row);
      }
      finish();
    };
  });
}

export function expireReceipts() {
  return transaction<void>((store,finish) => {
    const req = store.index('expires').openCursor(IDBKeyRange.upperBound(Date.now()));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return finish();
      const row:Receipt = cursor.value;
      if (row.text) {
        delete row.text;
        delete row.expires;
        row.due = -1;
        if (row.state !== 'running') row.state = 'expired';
        cursor.update(row);
      }
      cursor.continue();
    };
  });
}

/** Whole-space rollback/reset must not open or recreate a receipt database. */
export function deleteLineReceiptDatabase(space: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(spaceDatabaseName('SullyLineInbox', space));
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('LINE 收件資料庫仍在使用，請關閉其他分頁後再試'));
  });
}

export function clearLineReceipts(space:string, charId?:string) {
  return transaction<void>((store,finish) => {
    if (charId === undefined) { store.clear(); return finish(); }
    const req = store.index('charId').openCursor(charId);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return finish();
      cursor.delete();
      cursor.continue();
    };
  },space);
}

/** A retained tombstone preserves ACK/dedup without making a future backlog. */
export function discardPendingLineMemoryReceipts(charId?: string, resumeAt?: number) {
  return transaction<void>((store, finish) => {
    const request = charId === undefined ? store.openCursor() : store.index('charId').openCursor(charId);
    request.onsuccess = () => {
      const rowCursor = request.result;
      if (!rowCursor) return finish();
      const row = rowCursor.value as Receipt;
      if (!row.derivedWithdrawalOrigin && ['pending','provider','lock','legacy','review','over_limit'].includes(row.state)
        && (resumeAt === undefined || row.eventAt === undefined || row.eventAt <= resumeAt)) {
        row.state = 'opted_out';
        row.due = -1;
        delete row.text;
        delete row.expires;
        delete row.digest;
        rowCursor.update(row);
      }
      rowCursor.continue();
    };
  });
}

function recordReceiptDeletion(store: IDBObjectStore, row: Receipt, tombstoneKey: string) {
  const deleted = store.transaction.objectStore('deletedReceiptIds');
  deleted.put(true, tombstoneKey);
  if (row.replayFingerprint) deleted.put(true, row.replayFingerprint);
  store.delete(row.key);
}

export async function removeLineMemoryReceipt(job: Receipt, options?: { stageDerivedCommand: true }) {
  const tombstoneKey = await tombstoneId(job.key);
  const command = options && await prepareLineDerivedCommand(job, 'delete');
  return transaction<void>((store, finish) => {
    const request = store.get(job.key);
    request.onsuccess = () => {
      const row = request.result as Receipt | undefined;
      if (!row || row.derivedWithdrawalOrigin || row.charId !== job.charId || row.state !== job.state
        || JSON.stringify(row.nodes) !== JSON.stringify(job.nodes) || row.attempts !== job.attempts
        || row.replayFingerprint !== job.replayFingerprint || (command && !sameDerivedOrigin(row, job))) {
        store.transaction.abort();
        return;
      }
      recordReceiptDeletion(store, row, tombstoneKey);
      stageLineDerivedCommand(store.transaction, command);
      finish();
    };
  });
}


/** The remote vector copy is not mutated. Prevent this space from rehydrating
 * a node explicitly deleted here; no text, vector, token or URL is stored. */
export function suppressRemovedLineMemoryNodes(charId: string, ids: readonly string[]) {
  return retainLineMemoryDeletionKeys(ids.map(id => [charId, id]));
}

export function retainLineMemoryDeletionKeys(keys: readonly LineMemoryDeletionKey[], space = SESSION_SPACE_ID) {
  if (!keys.length) return Promise.resolve();
  return transaction<void>((store, finish) => {
    const tombstones = store.transaction.objectStore('deletedMemoryNodeIds');
    for (const key of keys) tombstones.put(true, [...key]);
    finish();
  }, space);
}

function putReplayDecision(store: IDBObjectStore, hash: string, excluded: boolean, saved?: (revision: number) => void) {
  const decisions = store.transaction.objectStore('lineReplayDecisions');
  const req = decisions.get(hash);
  req.onsuccess = () => {
    const previous = req.result as LineMemoryReplayDecision | undefined;
    const revision = (previous?.[1] ?? (excluded ? 0 : 1)) + 1;
    if (!Number.isSafeInteger(revision)) return store.transaction.abort();
    decisions.put([hash, revision, excluded] satisfies LineMemoryReplayDecision, hash);
    saved?.(revision);
  };
}

export function retainLineMemoryReplayBackup(replay: LineMemoryReplayBackup, space = SESSION_SPACE_ID) {
  return transaction<void>((store, finish) => {
    const decisions = store.transaction.objectStore('lineReplayDecisions');
    const deleted = store.transaction.objectStore('deletedReceiptIds');
    for (const hash of replay.deleted) deleted.put(true, hash);
    for (const incoming of replay.decisions) {
      const req = decisions.get(incoming[0]);
      req.onsuccess = () => {
        const current = req.result as LineMemoryReplayDecision | undefined;
        // Equal concurrent revisions resolve conservatively to exclusion.
        if (!current || incoming[1] > current[1] || (incoming[1] === current[1] && incoming[2] && !current[2]))
          decisions.put(incoming, incoming[0]);
      };
    }
    finish();
  }, space);
}

export async function exportLineMemoryTombstones(space = SESSION_SPACE_ID): Promise<LineMemoryBackupTombstones | undefined> {
  const db = await open(space);
  try {
    const snapshot = await new Promise<{nodes: unknown[]; deleted: unknown[]; decisions: unknown[]; legacy: string[]}>((resolve, reject) => {
      const tx = db.transaction(['deletedMemoryNodeIds', 'deletedReceiptIds', 'lineReplayDecisions', 'receipts']);
      const nodes = tx.objectStore('deletedMemoryNodeIds').getAllKeys();
      const deleted = tx.objectStore('deletedReceiptIds').getAllKeys();
      const decisions = tx.objectStore('lineReplayDecisions').getAll();
      const legacy: string[] = [];
      const cursor = tx.objectStore('receipts').openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result?.value as Receipt | undefined;
        if (!row) return;
        // Event keys only: a reply's opted_out state may be inherited from its paired quote, and
        // exporting it would freeze that into an exclusion of its own. Replies export only their
        // explicit replay decisions.
        if (row.state === 'opted_out' && typeof row.original === 'string' && row.eventId
          && row.key === JSON.stringify([row.scope, row.charId, 'event', row.eventId]))
          legacy.push(row.key);
        cursor.result!.continue();
      };
      tx.oncomplete = () => resolve({nodes: nodes.result, deleted: deleted.result, decisions: decisions.result, legacy});
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    const nodes = snapshot.nodes.filter(isLineMemoryDeletionKey);
    const deleted = snapshot.deleted.filter(isLineReplayFingerprint);
    const decisions = new Map(snapshot.decisions.filter(isLineReplayDecision).map(row => [row[0], row]));
    for (const key of snapshot.legacy) {
      const hash = await tombstoneId(key);
      if (!decisions.has(hash)) decisions.set(hash, [hash, 1, true]);
    }
    const replay = deleted.length || decisions.size ? {deleted, decisions: [...decisions.values()]} : undefined;
    return nodes.length || replay ? {version: 1, nodes, ...(replay ? {replay} : {})} : undefined;
  } finally { db.close(); }
}

export async function readSuppressedLineMemoryNodeIds(charId: string): Promise<Set<string>> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('deletedMemoryNodeIds');
      const req = tx.objectStore('deletedMemoryNodeIds').getAllKeys(IDBKeyRange.bound([charId], [charId, []]));
      req.onsuccess = () => resolve(new Set((req.result as [string, string][]).map(([,id]) => id)));
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

type ReversibleReceiptOptions = { stageDerivedCommand: true; reviewedRevision?: LineDerivedReviewedRevision };

function applyReceiptExclusion(store: IDBObjectStore, row: Receipt, hash: string,
  saved?: (revisions: readonly [number, number]) => void) {
  const quote = row.original ?? row.text;
  row.state = 'opted_out';
  row.derivedReviewRevision = (row.derivedReviewRevision ?? 0) + 1;
  row.due = -1;
  delete row.text;
  delete row.expires;
  delete row.digest;
  delete row.nodes;
  if (quote !== undefined) row.original = quote;
  let scopeRevision: number;
  putReplayDecision(store, hash, true, revision => { scopeRevision = revision; });
  if (row.replayFingerprint) putReplayDecision(store, row.replayFingerprint, true,
    revision => saved?.([scopeRevision, revision]));
}

/** One message excluded from memory by the user: keep the quote and the dedup
 * row, never claim it again. Same compare-and-swap as removal. */
export async function excludeLineMemoryReceipt(job: Receipt, options?: ReversibleReceiptOptions) {
  const hash = await tombstoneId(job.key);
  const command = options?.reviewedRevision
    ? await prepareReviewedLineDerivedCommand(job, 'exclude', options.reviewedRevision)
    : options && await prepareLineDerivedCommand(job, 'exclude');
  return transaction<void>((store, finish) => {
    const request = store.get(job.key);
    request.onsuccess = () => {
      const row = request.result as Receipt | undefined;
      if (!row || row.derivedWithdrawalOrigin || row.charId !== job.charId || row.state !== job.state
        || JSON.stringify(row.nodes) !== JSON.stringify(job.nodes) || row.attempts !== job.attempts
        || row.replayFingerprint !== job.replayFingerprint || (command && !sameDerivedOrigin(row, job))
        || row.derivedReviewRevision !== job.derivedReviewRevision) {
        store.transaction.abort();
        return;
      }
      applyReceiptExclusion(store, row, hash);
      store.put(row);
      stageLineDerivedCommand(store.transaction, command);
      finish();
    };
  });
}

type RemoteReversibleReceiptDecision = { status: 'observed'; originKey: string; revision: number; excluded: boolean };

/** Isolated receiver application for an exact, untouched receipt only. Anything that may
 * already own native nodes or local intent goes to the later import-lock reconciliation.
 */
export async function applyUnclaimedLineReceiverExclusion(job: Receipt, decision: RemoteReversibleReceiptDecision):
  Promise<'applied' | 'unchanged' | 'needs-reconciliation'> {
  if (decision.status !== 'observed' || decision.excluded !== true ||
      !Number.isSafeInteger(decision.revision) || decision.revision < 1)
    return 'needs-reconciliation';
  const origin = await prepareLineDerivedEventOrigin(job);
  if (!origin || origin.key !== decision.originKey) return 'needs-reconciliation';
  const hash = await tombstoneId(job.key);
  return transaction<'applied' | 'unchanged' | 'needs-reconciliation'>((store, finish) => {
    const found = store.get(job.key);
    found.onsuccess = () => {
      const row = found.result as Receipt | undefined;
      if (!row || row.derivedWithdrawalOrigin || row.charId !== job.charId || !sameDerivedOrigin(row, job) || row.replayFingerprint !== job.replayFingerprint)
        return finish('needs-reconciliation');
      const queue = store.transaction.objectStore(DERIVED_COMMANDS_STORE).get(origin.key);
      queue.onsuccess = () => {
        if (queue.result) return finish('needs-reconciliation');
        const prior = row.derivedReceiverExclusion;
        if (prior) {
          if (row.state === 'opted_out' && row.derivedReviewRevision === prior.localRevision &&
              prior.revision >= decision.revision) return finish('unchanged');
          return finish('needs-reconciliation');
        }
        if (row.derivedReviewRevision !== undefined || row.state !== 'pending' || job.state !== 'pending' || row.attempts !== 0 || job.attempts !== 0 ||
            row.nodes?.length || job.nodes?.length || !row.text || row.text !== job.text ||
            row.outboxId !== job.outboxId || row.derivedReviewRevision !== job.derivedReviewRevision)
          return finish('needs-reconciliation');
        readReplayPolicy(store, hash, row.replayFingerprint, policy => {
          if (policy !== 'include') return finish('needs-reconciliation');
          applyReceiptExclusion(store, row, hash, replayRevisions => {
            row.derivedReceiverExclusion = { revision: decision.revision, localRevision: row.derivedReviewRevision!, replayRevisions };
            store.put(row); // No outbound command for a received decision.
            finish('applied');
          });
        });
      };
    };
  });
}

/** Apply an observed permanent withdrawal only where the inbox proves no
 * native import ever started and no existing replay needs import-lock cleanup. */
export async function applyUnclaimedLineReceiverWithdrawal(job: Receipt,
    decision: { status: 'deleted'; originKey: string }):
  Promise<'applied' | 'unchanged' | 'needs-reconciliation'> {
  if (decision.status !== 'deleted' || job.attempts !== 0 || job.nodes?.length || job.pairedFingerprint)
    return 'needs-reconciliation';
  const origin = await prepareLineDerivedEventOrigin(job);
  const fingerprint = job.replayFingerprint;
  if (!origin || origin.key !== decision.originKey || !fingerprint) return 'needs-reconciliation';
  const hash = await tombstoneId(job.key);
  return transaction<'applied' | 'unchanged' | 'needs-reconciliation'>((store, finish) => {
    const found = store.get(job.key);
    found.onsuccess = () => {
      const row = found.result as Receipt | undefined;
      if (!row) {
        const deleted = store.transaction.objectStore('deletedReceiptIds');
        const scoped = deleted.get(hash);
        const stable = deleted.get(fingerprint);
        stable.onsuccess = () => finish(scoped.result === true && stable.result === true ? 'unchanged' : 'needs-reconciliation');
        return;
      }
      const untouched = row.state === 'pending' && row.derivedReviewRevision === undefined && !row.derivedReceiverExclusion;
      const receiverExcluded = row.state === 'opted_out' && !!row.derivedReceiverExclusion?.replayRevisions
        && row.derivedReceiverExclusion.localRevision === row.derivedReviewRevision;
      if (row.derivedWithdrawalOrigin || (!untouched && !receiverExcluded) || row.state !== job.state || !sameDerivedOrigin(row, job) ||
          row.replayFingerprint !== fingerprint || row.pairedFingerprint || row.attempts !== 0 || row.nodes?.length ||
          row.outboxId !== job.outboxId || row.derivedReviewRevision !== job.derivedReviewRevision)
        return finish('needs-reconciliation');
      const queue = store.transaction.objectStore(DERIVED_COMMANDS_STORE).get(origin.key);
      queue.onsuccess = () => {
        if (queue.result) return finish('needs-reconciliation');
        const scan = store.index('charId').openCursor(row.charId);
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (cursor) {
            const other = cursor.value as Receipt;
            if (other.key !== row.key && other.replayFingerprint === fingerprint)
              return finish('needs-reconciliation');
            cursor.continue();
            return;
          }
          recordReceiptDeletion(store, row, hash);
          finish('applied');
        };
      };
    };
  });
}

/** Stage only a plan checked under the role's native LINE import lock. All
 * portable tombstones and receipt-local recovery markers commit together. */
export async function stageVerifiedLineReceiverWithdrawal(job: Receipt, evidence: { status: 'deleted'; originKey: string },
    sources: readonly Receipt[]): Promise<'staged' | 'needs-reconciliation'> {
  const anchor = await prepareLineDerivedEventOrigin(job);
  const fingerprint = job.replayFingerprint;
  if (evidence.status !== 'deleted' || !anchor || evidence.originKey !== anchor.key || !fingerprint ||
      !sources.some(source => source.key === job.key && sameDerivedOrigin(source, job)
        && source.derivedReviewRevision === job.derivedReviewRevision && source.outboxId === job.outboxId) ||
      new Set(sources.map(source => source.key)).size !== sources.length) return 'needs-reconciliation';
  const prepared = await Promise.all(sources.map(async source => ({
    source, origin: await prepareLineDerivedEventOrigin(source), hash: await tombstoneId(source.key),
  })));
  if (prepared.some(({source, origin}) => !origin || source.charId !== job.charId || source.replayFingerprint !== fingerprint ||
      source.state === 'running' || (source.state === 'stored' ? !source.nodes?.length : source.attempts !== 0 || source.nodes?.length)))
    return 'needs-reconciliation';
  const nodeKeys = prepared.flatMap(({source}) => (source.nodes ?? []).map(id => [job.charId, id] as const));
  if (!nodeKeys.length || !nodeKeys.every(isLineMemoryDeletionKey) || new Set(nodeKeys.map(key => key[1])).size !== nodeKeys.length)
    return 'needs-reconciliation';
  const exact = new Map(prepared.map(item => [item.source.key, item]));
  const affectedNodes = new Set(nodeKeys.map(key => key[1]));
  return transaction<'staged' | 'needs-reconciliation'>((store, finish) => {
    const checked: { row: Receipt; hash: string }[] = [];
    const queues = prepared.map(({origin}) => store.transaction.objectStore(DERIVED_COMMANDS_STORE).get(origin!.key));
    const request = store.index('charId').openCursor(job.charId);
    request.onsuccess = () => {
      const cursor = request.result;
      if (queues.some(queue => queue.result)) return finish('needs-reconciliation');
      if (cursor) {
        const row = cursor.value as Receipt;
        const item = exact.get(row.key);
        if (item) {
          const source = item.source;
          if (row.replayFingerprint !== fingerprint || !sameDerivedOrigin(row, source) ||
              row.derivedReviewRevision !== source.derivedReviewRevision || row.outboxId !== source.outboxId ||
              row.state !== source.state || row.attempts !== source.attempts ||
              JSON.stringify(row.nodes) !== JSON.stringify(source.nodes) ||
              (row.derivedWithdrawalOrigin && row.derivedWithdrawalOrigin !== evidence.originKey))
            return finish('needs-reconciliation');
          checked.push({ row, hash: item.hash });
        } else if (row.replayFingerprint === fingerprint || row.nodes?.some(id => affectedNodes.has(id))) {
          return finish('needs-reconciliation');
        }
        cursor.continue();
        return;
      }
      if (checked.length !== prepared.length) return finish('needs-reconciliation');
      const deleted = store.transaction.objectStore('deletedReceiptIds');
      const nodes = store.transaction.objectStore('deletedMemoryNodeIds');
      deleted.put(true, fingerprint);
      for (const {row, hash} of checked) {
        deleted.put(true, hash);
        row.derivedWithdrawalOrigin = evidence.originKey;
        row.due = -1; // Preserve even an otherwise claimable sibling until native cleanup finishes.
        store.put(row); // Retain exact links for resumable native cleanup.
      }
      for (const key of nodeKeys) nodes.put(true, [...key]);
      finish('staged');
    };
  });
}

/** Finish only the exact marked set, after the caller verified native removal
 * under the same role import lock. Existing tombstones are not cleared. */
export function finishVerifiedLineReceiverWithdrawal(charId: string, originKey: string, sources: readonly Receipt[]):
  Promise<boolean> {
  if (!sources.length || sources.some(row => row.charId !== charId || !row.replayFingerprint)) return Promise.resolve(false);
  const expected = new Map(sources.map(row => [row.key, row]));
  return transaction<boolean>((store, finish) => {
    const found = new Set<string>();
    const request = store.index('charId').openCursor(charId);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        const row = cursor.value as Receipt;
        const before = expected.get(row.key);
        if (before) {
          if (row.derivedWithdrawalOrigin !== originKey || !sameDerivedOrigin(row, before) ||
              row.outboxId !== before.outboxId || row.state !== before.state || row.replayFingerprint !== before.replayFingerprint ||
              row.derivedReviewRevision !== before.derivedReviewRevision || row.attempts !== before.attempts ||
              JSON.stringify(row.nodes) !== JSON.stringify(before.nodes)) return finish(false);
          found.add(row.key);
        } else if (row.derivedWithdrawalOrigin === originKey || row.replayFingerprint === sources[0].replayFingerprint) {
          return finish(false);
        }
        cursor.continue();
        return;
      }
      if (found.size !== expected.size) return finish(false);
      for (const key of found) store.delete(key);
      finish(true);
    };
  });
}

function restoreReceiptForImport(store: IDBObjectStore, row: Receipt, hash: string, quote: string, digest: string) {
  // Re-enter the existing inbox; only the normal claim/import writes native memory.
  Object.assign(row, { state: 'pending', text: quote, digest, expires: Date.now() + RECEIPT_TTL_MS, attempts: 0, due: 0 });
  delete row.nodes;
  row.derivedReviewRevision = (row.derivedReviewRevision ?? 0) + 1;
  putReplayDecision(store, hash, false);
  if (row.replayFingerprint) putReplayDecision(store, row.replayFingerprint, false);
}

/** Undo only our exact unclaimed receiver exclusion. A backup can change the
 * replay clock without changing the receipt, so verify both clocks before writing. */
export async function restoreUnclaimedLineReceiverExclusion(job: Receipt, decision: RemoteReversibleReceiptDecision):
  Promise<'applied' | 'unchanged' | 'needs-reconciliation'> {
  const quote = job.original;
  if (decision.status !== 'observed' || decision.excluded !== false || !Number.isSafeInteger(decision.revision) ||
      decision.revision < 1 || job.state !== 'opted_out' || !quote || !job.replayFingerprint || job.pairedFingerprint)
    return 'needs-reconciliation';
  const origin = await prepareLineDerivedEventOrigin(job);
  if (!origin || origin.key !== decision.originKey) return 'needs-reconciliation';
  const [hash, digest] = await Promise.all([tombstoneId(job.key), contentDigest(quote)]);
  return transaction<'applied' | 'unchanged' | 'needs-reconciliation'>((store, finish) => {
    const found = store.get(job.key);
    found.onsuccess = () => {
      const row = found.result as Receipt | undefined;
      const prior = row?.derivedReceiverExclusion;
      if (!row || row.derivedWithdrawalOrigin || row.state !== 'opted_out' || row.original !== quote || row.attempts !== 0 ||
          row.nodes?.length || row.pairedFingerprint || row.outboxId !== job.outboxId ||
          !sameDerivedOrigin(row, job) || !row.replayFingerprint || row.replayFingerprint !== job.replayFingerprint ||
          !prior?.replayRevisions || row.derivedReviewRevision !== prior.localRevision ||
          row.derivedReviewRevision !== job.derivedReviewRevision) return finish('needs-reconciliation');
      if (decision.revision <= prior.revision) return finish('unchanged');
      const queue = store.transaction.objectStore(DERIVED_COMMANDS_STORE).get(origin.key);
      const deleted = store.transaction.objectStore('deletedReceiptIds');
      const decisions = store.transaction.objectStore('lineReplayDecisions');
      const scopedDeleted = deleted.get(hash);
      const sourceDeleted = deleted.get(row.replayFingerprint);
      const scoped = decisions.get(hash);
      const source = decisions.get(row.replayFingerprint);
      source.onsuccess = () => {
        const matches = (value: unknown, key: string, revision: number) =>
          isLineReplayDecision(value) && value[0] === key && value[1] === revision && value[2] === true;
        if (queue.result || scopedDeleted.result === true || sourceDeleted.result === true ||
            !matches(scoped.result, hash, prior.replayRevisions![0]) ||
            !matches(source.result, row.replayFingerprint!, prior.replayRevisions![1])) return finish('needs-reconciliation');
        restoreReceiptForImport(store, row, hash, quote, digest);
        store.put(row);
        finish('applied');
      };
    };
  });
}

/** Undo a user exclusion: the kept quote goes back in the queue as if just received.
 * Same compare-and-swap; the memory pipeline picks it up on its next normal run. */
export async function includeLineMemoryReceipt(job: Receipt, options?: ReversibleReceiptOptions) {
  const quote = job.original;
  if (job.state !== 'opted_out' || quote === undefined) throw Error('這筆不能恢復');
  const digest = await contentDigest(quote);
  const hash = await tombstoneId(job.key);
  const command = options?.reviewedRevision
    ? await prepareReviewedLineDerivedCommand(job, 'restore', options.reviewedRevision)
    : options && await prepareLineDerivedCommand(job, 'restore');
  return transaction<void>((store, finish) => {
    const request = store.get(job.key);
    request.onsuccess = () => {
      const row = request.result as Receipt | undefined;
      if (!row || row.derivedWithdrawalOrigin || row.charId !== job.charId || row.state !== 'opted_out' || row.original !== quote
        || row.replayFingerprint !== job.replayFingerprint || (command && !sameDerivedOrigin(row, job))
        || row.derivedReviewRevision !== job.derivedReviewRevision) {
        store.transaction.abort();
        return;
      }
      restoreReceiptForImport(store, row, hash, quote, digest);
      store.put(row);
      stageLineDerivedCommand(store.transaction, command);
      finish();
    };
  });
}
