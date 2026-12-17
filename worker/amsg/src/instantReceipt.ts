/** A successful INSERT and its receipt are one SQLite statement. No reservation
 * can orphan a UUID if an upload or the task transaction fails. */
interface Statement {
  bind(...values: unknown[]): Statement;
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<unknown>;
}
export interface InstantReceiptDb {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown>;
}

const ttlSeconds = 48 * 60 * 60;
const clock = "CAST(strftime('%s','now') AS INTEGER)";
const schema = [
  `CREATE TABLE IF NOT EXISTS sully_instant_receipt_epoch (
    id INTEGER PRIMARY KEY CHECK (id = 1), since INTEGER NOT NULL
  )`,
  `INSERT OR IGNORE INTO sully_instant_receipt_epoch (id, since) VALUES (1, ${clock} * 1000)`,
  `CREATE TABLE IF NOT EXISTS sully_instant_receipts (
    user_id TEXT NOT NULL, uuid TEXT NOT NULL, removed_at INTEGER,
    PRIMARY KEY (user_id, uuid)
  )`,
  `CREATE INDEX IF NOT EXISTS sully_instant_receipts_removed
    ON sully_instant_receipts(removed_at) WHERE removed_at IS NOT NULL`,
  `CREATE TRIGGER IF NOT EXISTS sully_instant_guard_v1
    BEFORE INSERT ON scheduled_messages
    WHEN NEW.message_type = 'instant' AND NEW.uuid IS NOT NULL AND EXISTS (
      SELECT 1 FROM sully_instant_receipts
      WHERE user_id = NEW.user_id AND uuid = NEW.uuid
      AND (removed_at IS NULL OR removed_at > ${clock} - ${ttlSeconds})
    )
    BEGIN
      SELECT RAISE(ABORT, 'UNIQUE constraint failed: sully_instant_receipts.uuid');
    END`,
  `CREATE TRIGGER IF NOT EXISTS sully_instant_accept_v1
    AFTER INSERT ON scheduled_messages
    WHEN NEW.message_type = 'instant' AND NEW.uuid IS NOT NULL
    BEGIN
      INSERT INTO sully_instant_receipts (user_id, uuid, removed_at) VALUES (NEW.user_id, NEW.uuid, NULL)
      ON CONFLICT(user_id, uuid) DO UPDATE SET removed_at = NULL;
    END`,
  `CREATE TRIGGER IF NOT EXISTS sully_instant_remove_v1
    AFTER DELETE ON scheduled_messages
    WHEN OLD.message_type = 'instant' AND OLD.uuid IS NOT NULL
    BEGIN
      INSERT INTO sully_instant_receipts (user_id, uuid, removed_at) VALUES (OLD.user_id, OLD.uuid, ${clock} + 1)
      ON CONFLICT(user_id, uuid) DO UPDATE SET removed_at = excluded.removed_at;
    END`,
];

const initialized = new WeakMap<InstantReceiptDb, Promise<unknown>>();
function ensureReceipts(db: InstantReceiptDb) {
  let ready = initialized.get(db);
  if (!ready) {
    ready = db.batch(schema.map(sql => db.prepare(sql))).catch(error => {
      initialized.delete(db);
      throw error;
    });
    initialized.set(db, ready);
  }
  return ready;
}

export type InstantReplayStatus = 'pending' | 'settled';
export async function readInstantReceipt(db: InstantReceiptDb, userId: string, uuid: string): Promise<InstantReplayStatus | null> {
  await ensureReceipts(db);
  const row = await db.prepare(`SELECT removed_at FROM sully_instant_receipts
    WHERE user_id = ? AND uuid = ? AND (removed_at IS NULL OR removed_at > ${clock} - ?)`)
    .bind(userId, uuid, ttlSeconds).first<{ removed_at: number | null }>();
  return row ? (row.removed_at === null ? 'pending' : 'settled') : null;
}

export async function maintainInstantReceipts(db: InstantReceiptDb): Promise<void> {
  await ensureReceipts(db);
  await db.prepare(`DELETE FROM sully_instant_receipts WHERE rowid IN (
    SELECT rowid FROM sully_instant_receipts WHERE removed_at <= ${clock} - ?
    ORDER BY removed_at LIMIT 500
  )`).bind(ttlSeconds).run();
}

/** Persisted once, independent of App clocks and isolate restarts. */
export async function instantReceiptClock(db: InstantReceiptDb): Promise<{ since: number; serverNow: number }> {
  await ensureReceipts(db);
  const row = await db.prepare(`SELECT since, ${clock} * 1000 AS serverNow FROM sully_instant_receipt_epoch WHERE id = 1`)
    .first<{ since: number; serverNow: number }>();
  if (!row || !Number.isSafeInteger(row.since) || row.since <= 0
    || !Number.isSafeInteger(row.serverNow) || row.serverNow < row.since) throw new Error('Missing instant receipt epoch');
  return row;
}
