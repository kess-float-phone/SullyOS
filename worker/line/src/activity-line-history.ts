import type { OutboxCursor, SqlExecutor } from './db';
import type { LineOutboxRow } from './types';

// Provenance is the verified webhook envelope already persisted beside the inbox event.
// Sender ID alone is not enough: an owner can also speak in a group.
const verifiedOwnerDm = `
  o.character_id = ? AND o.line_user_id = ? AND (
    o.audience = 'owner_dm' OR (i.user_id = o.line_user_id
      AND (i.target_id IS NULL OR i.target_id = i.user_id) AND
      CASE WHEN json_valid(i.payload) THEN
        json_extract(i.payload, '$.source.type') = 'user'
        AND json_extract(i.payload, '$.source.userId') = o.line_user_id
      ELSE 0 END)
  )
`;

export async function readVerifiedOwnerDmHistory(
  db: SqlExecutor, characterId: string, ownerId: string, excludeEventIds: readonly string[], limit = 30, sinceMs = 0,
): Promise<LineOutboxRow[]> {
  const excluded = excludeEventIds.slice(0, 10);
  const exclusion = excluded.length ? `AND o.line_event_id NOT IN (${excluded.map(() => '?').join(',')})` : '';
  // sinceMs keeps the memory cutover: rows written before it never re-enter a prompt.
  const { results } = await db.prepare(
    `SELECT o.* FROM line_sync_outbox o LEFT JOIN line_inbox i ON i.id = o.line_event_id
     WHERE ${verifiedOwnerDm} AND o.created_at > ? ${exclusion} ORDER BY o.created_at DESC, o.id DESC LIMIT ?`,
  ).bind(characterId, ownerId, sinceMs, ...excluded, limit).all<LineOutboxRow>();
  return results.reverse();
}

const sha256 = async (text: string) => Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
  byte => byte.toString(16).padStart(2, '0')).join('');

/** Drops turns the owner deleted or excluded in the App. A tombstone is the hash of the App's
 *  receipt key, [scope, characterId, kind, eventId], so it can only match a row carrying that
 *  same scope and character; rows without a scope are kept, never guessed. A reply goes with
 *  the quote it answers (same LINE event), or on its own reply tombstone. */
export async function withoutReplayTombstones(
  rows: LineOutboxRow[], characterId: string, tombstones?: readonly string[],
): Promise<LineOutboxRow[]> {
  if (!tombstones?.length) return rows;
  const blocked = new Set(tombstones);
  const hit = async (row: LineOutboxRow, kind: 'event' | 'reply') => !!row.memory_scope && !!row.line_event_id
    && blocked.has(await sha256(JSON.stringify([row.memory_scope, characterId, kind, row.line_event_id])));
  const drop = new Set<number>();
  const droppedEvents = new Set<string>();
  for (const row of rows) if (row.role === 'user' && await hit(row, 'event')) { drop.add(row.id); droppedEvents.add(row.line_event_id!); }
  for (const row of rows) {
    if (row.role !== 'user' && ((row.line_event_id && droppedEvents.has(row.line_event_id)) || await hit(row, 'reply'))) drop.add(row.id);
  }
  return rows.filter(row => !drop.has(row.id));
}

export async function listVerifiedOwnerDmOutbox(
  db: SqlExecutor, characterId: string, ownerId: string, sinceMs: number, limit = 100, after?: OutboxCursor,
): Promise<LineOutboxRow[]> {
  if (after) {
    const { results } = await db.prepare(
      `SELECT o.* FROM line_sync_outbox o LEFT JOIN line_inbox i ON i.id = o.line_event_id
     WHERE ${verifiedOwnerDm} AND o.synced = 0
       AND (o.created_at > ? OR (o.created_at = ? AND o.id > ?))
     ORDER BY o.created_at ASC, o.id ASC LIMIT ?`,
    ).bind(characterId, ownerId, after.createdAt, after.createdAt, after.id, limit).all<LineOutboxRow>();
    return results;
  }
  const { results } = await db.prepare(
    `SELECT o.* FROM line_sync_outbox o LEFT JOIN line_inbox i ON i.id = o.line_event_id
     WHERE ${verifiedOwnerDm} AND o.synced = 0 AND o.created_at > ?
     ORDER BY o.created_at ASC, o.id ASC LIMIT ?`,
  ).bind(characterId, ownerId, sinceMs, limit).all<LineOutboxRow>();
  return results;
}

export async function readActivitySendTime(db: SqlExecutor, inboxId: string): Promise<number | null> {
  const row = await db.prepare(`SELECT MIN(created_at) AS at FROM line_sent_log
    WHERE inbox_id = ? AND send_kind IN ('reply','push')`).bind(inboxId).first<{ at: number | null }>();
  return row?.at ?? null;
}
