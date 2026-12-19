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

const GROUP_HISTORY_MS = 24 * 60 * 60_000;

/** 同一個群組最近的對話（不跨群、不含私訊），讓角色在群裡接得上前文。只給群組提示詞用，不進 App 也不進記憶。 */
export async function readGroupHistory(
  db: SqlExecutor, targetId: string, excludeIds: readonly string[], nowMs: number, sinceMs: number,
  labelOf: (userId: string, senderName: string | null) => string, limit = 20,
): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
  const { results } = await db.prepare(
    `SELECT id, user_id, sender_name, message_type, message_text, generated_reply, burst_id FROM line_inbox
     WHERE target_id = ? AND target_id <> user_id AND event_type = 'message' AND status = 'done'
       AND event_timestamp_ms > ? AND event_timestamp_ms <= ?
     ORDER BY event_timestamp_ms DESC, id DESC LIMIT ?`,
  ).bind(targetId, Math.max(sinceMs, nowMs - GROUP_HISTORY_MS), nowMs, limit + excludeIds.length)
    .all<{ id: string; user_id: string; sender_name: string | null; message_type: string; message_text: string; generated_reply: string | null; burst_id: string | null }>();
  const rows = results.filter(row => !excludeIds.includes(row.id)).slice(0, limit).reverse();
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  rows.forEach((row, index) => {
    const text = row.message_text.trim().slice(0, 500) || (row.message_type === 'text' ? '' : `（傳了${{ image: '圖片', sticker: '貼圖', video: '影片', audio: '語音' }[row.message_type] ?? '檔案'}）`);
    if (text) out.push({ role: 'user', content: `${labelOf(row.user_id, row.sender_name)}：${text}` });
    // 一批訊息只回一次，回覆存在首列：等這批最後一則之後才放。
    const burst = row.burst_id ?? row.id;
    if ((rows[index + 1]?.burst_id ?? rows[index + 1]?.id) === burst) return;
    const reply = rows.find(other => (other.burst_id ?? other.id) === burst && other.generated_reply?.trim())?.generated_reply;
    if (reply) out.push({ role: 'assistant', content: reply.trim().slice(0, 500) });
  });
  return out;
}

export async function readActivitySendTime(db: SqlExecutor, inboxId: string): Promise<number | null> {
  const row = await db.prepare(`SELECT MIN(created_at) AS at FROM line_sent_log
    WHERE inbox_id = ? AND send_kind IN ('reply','push')`).bind(inboxId).first<{ at: number | null }>();
  return row?.at ?? null;
}
