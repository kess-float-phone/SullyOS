import type { LineNativeAction } from './lineNativeActions';
/** LINE delivery cursor, not a Memory Palace message ID or processing waterline. */
export interface LineOutboxCursor { createdAt: number; id: number }
export interface LineOutboxImportRow extends LineOutboxCursor {
  decision?: 'excluded' | 'owner-text';
  eventId: string | null;
  role: 'user' | 'assistant';
  content: string;
  lineUserId: string | null;
  /** Fingerprint minted by the Worker from a signed, admitted owner DM. */
  replaySource?: string;
  /** Display-only original text of an excluded owner-DM row (either side). Never imported into memory. */
  displayText?: string;
  /** T-01-1: native features the character used in her own 1:1 reply; run once when first received. */
  nativeActions?: LineNativeAction[];
}
export interface LineOutboxPage { rows: LineOutboxImportRow[]; nextCursor: LineOutboxCursor | null }
interface LineOutboxPort {
  fetchPage(cursor: LineOutboxCursor | null): Promise<LineOutboxPage>;
  saveRow(row: LineOutboxImportRow): Promise<{ id: number; inserted: boolean }>;
  acknowledge(ids: number[]): Promise<void>;
  recordImportCursor(cursor: LineOutboxCursor): void;
}

export function isLineOutboxCursor(value: unknown): value is LineOutboxCursor {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<LineOutboxCursor>;
  return Number.isSafeInteger(p.createdAt) && (p.createdAt as number) >= 0
    && Number.isSafeInteger(p.id) && (p.id as number) > 0;
}
export function compareLineOutboxCursor(a: LineOutboxCursor, b: LineOutboxCursor): number {
  return a.createdAt === b.createdAt ? a.id - b.id : a.createdAt - b.createdAt;
}

/** Drain pages; ACK and advance only after every transaction in that page commits. */
export async function importLineOutbox(
  start: LineOutboxCursor | null,
  port: LineOutboxPort,
): Promise<{ pulled: number; saved: number }> {
  let cursor = start;
  let pulled = 0;
  let saved = 0;
  while (true) {
    const page = await port.fetchPage(cursor);
    let last = cursor;
    const ids = new Set<number>();
    // Validate the entire page before any writes/ACK; never advance across unknown rows.
    for (const row of page.rows) {
      if (!isLineOutboxCursor(row) || (last && compareLineOutboxCursor(row, last) <= 0)
        || ids.has(row.id) || (row.role !== 'user' && row.role !== 'assistant')
        || typeof row.content !== 'string' || (!row.content.length && row.decision !== 'excluded')) {
        throw new Error('LINE outbox 內容或排序無效，未確認此頁');
      }
      ids.add(row.id);
      last = { createdAt: row.createdAt, id: row.id };
    }
    if (page.nextCursor !== null && (!isLineOutboxCursor(page.nextCursor) || !ids.size
        || !last || compareLineOutboxCursor(page.nextCursor, last) !== 0)) {
      throw new Error('LINE outbox 下一頁游標與已讀資料不一致，未確認此頁');
    }
    for (const row of page.rows) {
      const result = await port.saveRow(row);
      if (!Number.isSafeInteger(result.id) || result.id <= 0) throw new Error('LINE 訊息未落盤');
      if (result.inserted) saved++;
    }
    if (ids.size && last) {
      await port.acknowledge([...ids]);
      // null is an end marker, not an import checkpoint. A non-empty final page still advances.
      port.recordImportCursor(last);
    }
    pulled += page.rows.length;
    if (page.nextCursor === null) return { pulled, saved };
    cursor = page.nextCursor;
  }
}

export const LINE_OUTBOX_CURSOR_STORAGE_KEY = 'sully_line_outbox_import_cursor_v2';
type CursorStorage = Pick<Storage, 'getItem' | 'setItem'>;

function scopeKey(workerUrl: string, characterId: string): string {
  return JSON.stringify([workerUrl.trim().replace(/\/+$/, ''), characterId]);
}

function readCursorMap(storage: Pick<Storage,'getItem'>): Record<string, unknown> {
  const raw = storage.getItem(LINE_OUTBOX_CURSOR_STORAGE_KEY);
  if (!raw) return {};
  try {
    const map = JSON.parse(raw) as unknown;
    return map && typeof map === 'object' && !Array.isArray(map) ? map as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function getLineImportCursor(workerUrl: string, characterId: string, storage?: CursorStorage): LineOutboxCursor | null {
  try {
    const state = readCursorMap(storage ?? localStorage);
    const cursor = state[scopeKey(workerUrl, characterId)];
    return isLineOutboxCursor(cursor) ? cursor : null;
  } catch { return null; }
}

export function recordLineImportCursor(
  workerUrl: string,
  characterId: string,
  cursor: LineOutboxCursor,
  storage: CursorStorage = localStorage,
): void {
  if (!isLineOutboxCursor(cursor)) throw new Error('LINE 收件游標無效');
  const map = readCursorMap(storage);
  const key = scopeKey(workerUrl, characterId);
  const previous = map[key];
  if (isLineOutboxCursor(previous) && compareLineOutboxCursor(cursor, previous) <= 0) return;
  map[key] = cursor;
  storage.setItem(LINE_OUTBOX_CURSOR_STORAGE_KEY, JSON.stringify(map));
}
