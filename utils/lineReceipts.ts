import { spaceDatabaseName, SESSION_SPACE_ID } from './userSpaces';
import { isLineMemoryDeletionKey, type LineMemoryBackupTombstones, type LineMemoryDeletionKey } from './lineMemoryBackup';
import type { LineOutboxImportRow } from './lineOutboxImport';

export type State = 'pending' | 'excluded' | 'running' | 'lock' | 'provider' | 'empty'
  | 'stored' | 'existing' | 'review' | 'legacy' | 'over_limit' | 'expired' | 'opted_out' | 'deleted';
export interface Receipt {
  key: string;
  scope: string;
  charId: string;
  binding: string;
  eventId: string | null;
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
}

// The inbox is outside AetherOS_Data. Only exact node-deletion keys are portable; receipts are never exported.
function open(space = SESSION_SPACE_ID) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(spaceDatabaseName('SullyLineInbox', space), 2);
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
      const tx = db.transaction(['receipts', 'deletedReceiptIds', 'deletedMemoryNodeIds'],'readwrite');
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || Error('LINE 收件交易中止'));
      work(tx.objectStore('receipts'), value => { result = value; });
    });
  } finally { db.close(); }
}

async function tombstoneId(key: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

const RECEIPT_TTL_MS = 7 * 86400000;
async function contentDigest(text: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))).join('.');
}

export async function receive(row: LineOutboxImportRow, scope: string, charId: string, binding: string, importMemory = true) {
  const allowed = row.decision === 'owner-text';
  const key = JSON.stringify([scope, charId, allowed ? 'event' : 'excluded', allowed ? row.eventId : row.id]);
  const tombstoneKey = await tombstoneId(key);
  const digest = allowed && importMemory ? await contentDigest(row.content) : undefined;
  return transaction<{id:number; inserted:boolean}>((store, finish) => {
    const tombstone = store.transaction.objectStore('deletedReceiptIds').get(tombstoneKey);
    tombstone.onsuccess = () => {
      if (tombstone.result === true) return finish({id: row.id, inserted: false});
      const get = store.get(key);
      get.onsuccess = () => {
        const old = get.result as Receipt | undefined;
        if (old && (old.eventId !== row.eventId || (importMemory && old.state !== 'opted_out' && old.digest !== digest))) return store.transaction.abort();
        if (!old) {
          const state = !allowed ? 'excluded' : !importMemory ? 'opted_out' : row.content.length > 5000 ? 'over_limit' : 'pending';
          store.add({ key, scope, charId, binding, eventId:row.eventId, outboxId:row.id,
            state, digest, eventAt: row.createdAt, text: state === 'pending' ? row.content : undefined, expires:state === 'pending' ? Date.now()+RECEIPT_TTL_MS : undefined,
            attempts:0, due:state === 'pending' ? 0 : -1 } satisfies Receipt);
        }
        finish({id:row.id, inserted:!old});
      };
    };
  });
}

export function receipts(charId: string) {
  return transaction<Receipt[]>((store, finish) => {
    const req = store.index('charId').getAll(charId);
    req.onsuccess = () => finish(req.result);
  });
}

export function claim(scope:string, charId:string, binding:string) {
  return transaction<Receipt | undefined>((store, finish) => {
    const prefix = [scope, charId, binding];
    const req = store.index('due').openCursor(IDBKeyRange.bound([...prefix,0],[...prefix,Date.now()]));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return finish(undefined);
      const job:Receipt = cursor.value;
      if (!job.text || !['pending','provider','lock'].includes(job.state)) return store.transaction.abort();
      job.state = 'running';
      job.due = -1;
      job.attempts++;
      cursor.update(job);
      finish(job);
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
      if (['pending','provider','lock','legacy','review','over_limit'].includes(row.state)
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

export async function removeLineMemoryReceipt(job: Receipt) {
  const tombstoneKey = await tombstoneId(job.key);
  return transaction<void>((store, finish) => {
    const request = store.get(job.key);
    request.onsuccess = () => {
      const row = request.result as Receipt | undefined;
      if (!row || row.charId !== job.charId || row.state !== job.state
        || JSON.stringify(row.nodes) !== JSON.stringify(job.nodes) || row.attempts !== job.attempts) {
        store.transaction.abort();
        return;
      }
      store.transaction.objectStore('deletedReceiptIds').put(true, tombstoneKey);
      store.delete(job.key);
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

export async function exportLineMemoryTombstones(space = SESSION_SPACE_ID): Promise<LineMemoryBackupTombstones | undefined> {
  const db = await open(space);
  try {
    const nodes = await new Promise<LineMemoryDeletionKey[]>((resolve, reject) => {
      const tx = db.transaction('deletedMemoryNodeIds');
      const req = tx.objectStore('deletedMemoryNodeIds').getAllKeys();
      req.onsuccess = () => resolve(req.result.filter(isLineMemoryDeletionKey));
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error);
    });
    return nodes.length ? { version: 1, nodes } : undefined;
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

/** One message excluded from memory by the user: keep the quote and the dedup
 * row, never claim it again. Same compare-and-swap as removal. */
export function excludeLineMemoryReceipt(job: Receipt) {
  return transaction<void>((store, finish) => {
    const request = store.get(job.key);
    request.onsuccess = () => {
      const row = request.result as Receipt | undefined;
      if (!row || row.charId !== job.charId || row.state !== job.state
        || JSON.stringify(row.nodes) !== JSON.stringify(job.nodes) || row.attempts !== job.attempts) {
        store.transaction.abort();
        return;
      }
      const quote = row.original ?? row.text;
      row.state = 'opted_out';
      row.due = -1;
      delete row.text;
      delete row.expires;
      delete row.digest;
      delete row.nodes;
      if (quote !== undefined) row.original = quote;
      store.put(row);
      finish();
    };
  });
}

/** Undo a user exclusion: the kept quote goes back in the queue as if just received.
 * Same compare-and-swap; the memory pipeline picks it up on its next normal run. */
export async function includeLineMemoryReceipt(job: Receipt) {
  const quote = job.original;
  if (job.state !== 'opted_out' || quote === undefined) throw Error('這筆不能恢復');
  const digest = await contentDigest(quote);
  return transaction<void>((store, finish) => {
    const request = store.get(job.key);
    request.onsuccess = () => {
      const row = request.result as Receipt | undefined;
      if (!row || row.charId !== job.charId || row.state !== 'opted_out' || row.original !== quote) {
        store.transaction.abort();
        return;
      }
      // A quote is only kept from a pending text, which was already within the 5000-character limit.
      Object.assign(row, { state: 'pending', text: quote, digest, expires: Date.now() + RECEIPT_TTL_MS, attempts: 0, due: 0 });
      delete row.nodes;
      store.put(row);
      finish();
    };
  });
}
