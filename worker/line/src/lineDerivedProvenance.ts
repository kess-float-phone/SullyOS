import { getBotConfig, type SqlExecutor } from './db';
import { currentScope } from './lineImportScope';
import type { MemoryBinding, ScopedMemoryWrite } from './memoryScope';
import type { LineEnv } from './types';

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

// Install as part of activation, alongside the provenance table. Generic writers
// already treat a skipped UPDATE followed by a conflicting INSERT as unchanged.
export const LINE_DERIVED_PROVENANCE_UPDATE_GUARD = `CREATE TRIGGER IF NOT EXISTS guard_line_derived_memory_update
    BEFORE UPDATE ON memory_items FOR EACH ROW
    WHEN EXISTS (SELECT 1 FROM line_derived_memory_provenance
        WHERE owner_user_id = OLD.owner_user_id AND character_id = OLD.character_id
          AND memory_epoch = OLD.memory_epoch AND item_id = OLD.item_id)
    BEGIN SELECT RAISE(IGNORE); END`;

const scope = ({ owner, character, epoch }: MemoryBinding) => [owner, character, epoch] as const;
const validId = (id: string) => id.length > 0 && id.length <= 200 && id === id.trim();
const fence = `EXISTS (SELECT 1 FROM line_bot_config WHERE id = 'default' AND enabled = 1
    AND owner_user_id = ? AND character_id = ? AND memory_epoch = ?)`;
const noTombstone = `NOT EXISTS (SELECT 1 FROM memory_item_tombstones
    WHERE owner_user_id = ? AND character_id = ? AND id = ?)`;

// Only metadata stamped after LINE signature verification is evidence. The row must
// still carry the current private chat scope inside the same transaction as the writes.
const verifiedEvent = `EXISTS (SELECT 1 FROM line_inbox
    WHERE id = ? AND memory_scope = ? AND user_id = ? AND target_id = ?
      AND verified_kind = 'user' AND event_type = 'message' AND message_type = 'text')`;

/** The derivation caller retains its original binding and may pass only content derived
 * exclusively from this one event. App-supplied classification or an outbox ACK is not proof.
 */
export async function writeLineDerivedItem(
    env: LineEnv, binding: MemoryBinding, eventId: string, item: ScopedMemoryWrite, now: number,
): Promise<boolean> {
    const db = env.DB;
    if (!db.batch || env.LINE_SCOPED_MEMORY_DISABLED === 'true' || !validId(eventId) || !validId(item.id)) return false;
    const config = await getBotConfig(db);
    if (config.owner_user_id !== binding.owner || config.character_id !== binding.character ||
        config.memory_epoch !== binding.epoch) return false;
    const sourceScope = await currentScope(env, config);
    if (!sourceScope) return false;
    const bound = scope(binding);
    const event = [eventId, sourceScope, binding.owner, binding.owner] as const;
    const absent = `NOT EXISTS (SELECT 1 FROM memory_items
        WHERE character_id = ? AND memory_epoch = ? AND item_id = ?)`;
    const map = db.prepare(`INSERT INTO line_derived_memory_provenance
        (owner_user_id, character_id, memory_epoch, item_id, event_id)
        SELECT ?, ?, ?, ?, ? WHERE ${fence} AND ${noTombstone} AND ${verifiedEvent} AND ${absent}
        ON CONFLICT(owner_user_id, character_id, memory_epoch, item_id) DO NOTHING`)
        .bind(...bound, item.id, eventId, ...bound, binding.owner, binding.character, item.id, ...event,
            binding.character, binding.epoch, item.id);
    const write = db.prepare(`INSERT INTO memory_items
        (owner_user_id, character_id, memory_epoch, item_id, content_hash, kind, source,
         content, speaker, related_id, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${fence} AND ${noTombstone} AND ${verifiedEvent}
        AND EXISTS (SELECT 1 FROM line_derived_memory_provenance WHERE owner_user_id = ?
            AND character_id = ? AND memory_epoch = ? AND item_id = ? AND event_id = ?)
        ON CONFLICT(character_id, memory_epoch, item_id) DO NOTHING`)
        .bind(...bound, item.id, item.hash, item.kind, item.source, item.content, item.speaker,
            item.relatedId, now, now, ...bound, binding.owner, binding.character, item.id, ...event,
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
