import { spaceDatabaseName, SESSION_SPACE_ID } from './userSpaces';
import type { LineOutboxImportRow } from './lineOutboxImport';

export type State = 'pending' | 'excluded' | 'running' | 'lock' | 'provider' | 'empty'
  | 'stored' | 'existing' | 'review' | 'legacy' | 'over_limit' | 'expired';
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
}

// Deliberately outside AetherOS_Data: never serialized with messages, assets or backups.
function open(space = SESSION_SPACE_ID) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(spaceDatabaseName('SullyLineInbox', space), 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('receipts', { keyPath: 'key' });
      store.createIndex('charId', 'charId');
      store.createIndex('due', ['scope', 'charId', 'binding', 'due']);
      store.createIndex('expires', 'expires');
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
      const tx = db.transaction('receipts','readwrite');
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || Error('LINE 收件交易中止'));
      work(tx.objectStore('receipts'), value => { result = value; });
    });
  } finally { db.close(); }
}

export async function receive(row: LineOutboxImportRow, scope: string, charId: string, binding: string) {
  const allowed = row.decision === 'owner-text';
  const key = JSON.stringify([scope, charId, allowed ? 'event' : 'excluded', allowed ? row.eventId : row.id]);
  const digest = allowed ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(row.content)))).join('.') : undefined;
  return transaction<{id:number; inserted:boolean}>((store, finish) => {
    const get = store.get(key);
    get.onsuccess = () => {
      const old = get.result as Receipt | undefined;
      if (old && (old.digest !== digest || old.eventId !== row.eventId)) return store.transaction.abort();
      if (!old) {
        const state = !allowed ? 'excluded' : row.content.length > 5000 ? 'over_limit' : 'pending';
        store.add({ key, scope, charId, binding, eventId:row.eventId, outboxId:row.id,
          state, digest, text: allowed ? row.content : undefined, expires:allowed ? Date.now()+7*86400000 : undefined,
          attempts:0, due:state === 'pending' ? 0 : -1 } satisfies Receipt);
      }
      finish({id:row.id, inserted:!old});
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
        if (['stored','existing','empty'].includes(state)) {
          delete row.text;
          delete row.expires;
        }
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
