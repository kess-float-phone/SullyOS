import type { SqlExecutor } from './db';
import type { MemoryBinding, ScopedMemoryWrite } from './memoryScope';
import type { D1Database } from './types';

export const LINE_DERIVED_PROVENANCE_DDL = `CREATE TABLE IF NOT EXISTS line_derived_memory_provenance (
    owner_user_id TEXT NOT NULL,
    character_id TEXT NOT NULL,
    memory_epoch TEXT NOT NULL,
    item_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    PRIMARY KEY (owner_user_id, character_id, memory_epoch, item_id)
)`;
export const LINE_DERIVED_PROVENANCE_EVENT_INDEX = `CREATE INDEX IF NOT EXISTS idx_line_derived_provenance_event
    ON line_derived_memory_provenance(owner_user_id, character_id, memory_epoch, event_id, item_id)`;

const scope = ({ owner, character, epoch }: MemoryBinding) => [owner, character, epoch] as const;
const validId = (id: string) => id.length > 0 && id.length <= 200 && id === id.trim();
const fence = `EXISTS (SELECT 1 FROM line_bot_config WHERE id = 'default' AND enabled = 1
    AND owner_user_id = ? AND character_id = ? AND memory_epoch = ?)`;
const noTombstone = `NOT EXISTS (SELECT 1 FROM memory_item_tombstones
    WHERE owner_user_id = ? AND character_id = ? AND id = ?)`;

/** A caller must verify the event itself and retain the original binding before deriving the item.
 * This deliberately has no non-atomic fallback and does not adopt preexisting unmapped rows.
 */
export async function writeLineDerivedItem(
    db: D1Database, binding: MemoryBinding, eventId: string, item: ScopedMemoryWrite, now: number,
): Promise<boolean> {
    if (!db.batch || !validId(eventId) || !validId(item.id)) return false;
    const bound = scope(binding);
    const absent = `NOT EXISTS (SELECT 1 FROM memory_items
        WHERE character_id = ? AND memory_epoch = ? AND item_id = ?)`;
    const map = db.prepare(`INSERT INTO line_derived_memory_provenance
        (owner_user_id, character_id, memory_epoch, item_id, event_id)
        SELECT ?, ?, ?, ?, ? WHERE ${fence} AND ${noTombstone} AND ${absent}
        ON CONFLICT(owner_user_id, character_id, memory_epoch, item_id) DO NOTHING`)
        .bind(...bound, item.id, eventId, ...bound, binding.owner, binding.character, item.id,
            binding.character, binding.epoch, item.id);
    const write = db.prepare(`INSERT INTO memory_items
        (owner_user_id, character_id, memory_epoch, item_id, content_hash, kind, source,
         content, speaker, related_id, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${fence} AND ${noTombstone}
        AND EXISTS (SELECT 1 FROM line_derived_memory_provenance WHERE owner_user_id = ?
            AND character_id = ? AND memory_epoch = ? AND item_id = ? AND event_id = ?)
        ON CONFLICT(character_id, memory_epoch, item_id) DO NOTHING`)
        .bind(...bound, item.id, item.hash, item.kind, item.source, item.content, item.speaker,
            item.relatedId, now, now, ...bound, binding.owner, binding.character, item.id,
            ...bound, item.id, eventId);
    const [, result] = await db.batch([map, write]);
    return (result as { meta?: { changes?: number } } | undefined)?.meta?.changes === 1;
}

/** Exact provenance only; no prefix, heuristic, or legacy backfill. */
export async function listLineDerivedItemIds(db: SqlExecutor, binding: MemoryBinding, eventId: string): Promise<string[]> {
    if (!validId(eventId)) return [];
    const { results } = await db.prepare(`SELECT item_id AS id FROM line_derived_memory_provenance
        WHERE owner_user_id = ? AND character_id = ? AND memory_epoch = ?
        AND event_id = ? AND ${fence} ORDER BY item_id`)
        .bind(...scope(binding), eventId, ...scope(binding)).all<{ id: string }>();
    return results.map(row => row.id);
}
