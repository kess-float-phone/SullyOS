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
    line_source_scope TEXT NOT NULL,
    PRIMARY KEY (owner_user_id, character_id, memory_epoch, item_id)
)`;
export const LINE_DERIVED_PROVENANCE_EVENT_INDEX = `CREATE INDEX IF NOT EXISTS idx_line_derived_provenance_event
    ON line_derived_memory_provenance(owner_user_id, character_id, memory_epoch, event_id, item_id)`;

// Event gate for a permanent deletion, including when no item exists yet. The
// existing item tombstones below are still the only item-level deletion record.
export const LINE_DERIVED_DELETE_GATE_DDL = `CREATE TABLE IF NOT EXISTS line_derived_event_delete_gate (
    owner_user_id TEXT NOT NULL,
    character_id TEXT NOT NULL,
    memory_epoch TEXT NOT NULL,
    event_id TEXT NOT NULL,
    line_source_scope TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    PRIMARY KEY (owner_user_id, character_id, memory_epoch, event_id, line_source_scope)
)`;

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

const deletedEvent = `EXISTS (SELECT 1 FROM line_derived_event_delete_gate
    WHERE owner_user_id = ? AND character_id = ? AND memory_epoch = ?
      AND event_id = ? AND line_source_scope = ?)`;

async function verifiedBindingScope(env: LineEnv, binding: MemoryBinding): Promise<string | null> {
    if (env.LINE_SCOPED_MEMORY_DISABLED === 'true') return null;
    const config = await getBotConfig(env.DB);
    if (config.owner_user_id !== binding.owner || config.character_id !== binding.character ||
        config.memory_epoch !== binding.epoch) return null;
    return currentScope(env, config);
}

/** The derivation caller retains its original binding and may pass only content derived
 * exclusively from this one event. App-supplied classification or an outbox ACK is not proof.
 */
export async function writeLineDerivedItem(
    env: LineEnv, binding: MemoryBinding, eventId: string, item: ScopedMemoryWrite, now: number,
): Promise<boolean> {
    const db = env.DB;
    if (!db.batch || !validId(eventId) || !validId(item.id)) return false;
    const sourceScope = await verifiedBindingScope(env, binding);
    if (!sourceScope) return false;
    const bound = scope(binding);
    const event = [eventId, sourceScope, binding.owner, binding.owner] as const;
    const gate = [...bound, eventId, sourceScope] as const;
    const absent = `NOT EXISTS (SELECT 1 FROM memory_items
        WHERE character_id = ? AND memory_epoch = ? AND item_id = ?)`;
    const map = db.prepare(`INSERT INTO line_derived_memory_provenance
        (owner_user_id, character_id, memory_epoch, item_id, event_id, line_source_scope)
        SELECT ?, ?, ?, ?, ?, ? WHERE ${fence} AND ${noTombstone} AND ${verifiedEvent}
          AND NOT (${deletedEvent}) AND ${absent}
        ON CONFLICT(owner_user_id, character_id, memory_epoch, item_id) DO NOTHING`)
        .bind(...bound, item.id, eventId, sourceScope, ...bound, binding.owner, binding.character, item.id, ...event, ...gate,
            binding.character, binding.epoch, item.id);
    const write = db.prepare(`INSERT INTO memory_items
        (owner_user_id, character_id, memory_epoch, item_id, content_hash, kind, source,
         content, speaker, related_id, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${fence} AND ${noTombstone} AND ${verifiedEvent}
        AND NOT (${deletedEvent})
        AND EXISTS (SELECT 1 FROM line_derived_memory_provenance WHERE owner_user_id = ?
            AND character_id = ? AND memory_epoch = ? AND item_id = ? AND event_id = ? AND line_source_scope = ?)
        ON CONFLICT(character_id, memory_epoch, item_id) DO NOTHING`)
        .bind(...bound, item.id, item.hash, item.kind, item.source, item.content, item.speaker,
            item.relatedId, now, now, ...bound, binding.owner, binding.character, item.id, ...event, ...gate,
            ...bound, item.id, eventId, sourceScope);
    const [, result] = await db.batch([map, write]);
    return (result as { meta?: { changes?: number } } | undefined)?.meta?.changes === 1;
}

/**
 * An authenticated caller must retain the receipt scope; do not substitute a new
 * one on retry. Resolve item IDs exclusively inside the same transaction.
 */
export async function deleteVerifiedLineDerivedEvent(
    env: LineEnv, binding: MemoryBinding, eventId: string, receiptScope: string, now: number,
): Promise<boolean> {
    const db = env.DB;
    if (!db.batch || !validId(eventId) || !Number.isSafeInteger(now) || now < 0) return false;
    const sourceScope = await verifiedBindingScope(env, binding);
    if (!sourceScope || receiptScope !== sourceScope) return false;
    const bound = scope(binding);
    const gate = [...bound, eventId, sourceScope] as const;
    const mapped = `owner_user_id = ? AND character_id = ? AND memory_epoch = ?
        AND event_id = ? AND line_source_scope = ?`;
    const record = db.prepare(`INSERT INTO line_derived_event_delete_gate
        (owner_user_id, character_id, memory_epoch, event_id, line_source_scope, deleted_at)
        SELECT ?, ?, ?, ?, ?, ? WHERE ${fence} AND (${verifiedEvent}
            OR EXISTS (SELECT 1 FROM line_derived_memory_provenance WHERE ${mapped}))
        ON CONFLICT(owner_user_id, character_id, memory_epoch, event_id, line_source_scope) DO NOTHING`)
        .bind(...gate, now, ...bound, eventId, sourceScope, binding.owner, binding.owner, ...gate);
    const tombstone = db.prepare(`INSERT INTO memory_item_tombstones (owner_user_id, character_id, id, deleted_at)
        SELECT owner_user_id, character_id, item_id, ? FROM line_derived_memory_provenance
        WHERE ${mapped} AND ${fence} AND ${deletedEvent}
        ON CONFLICT(owner_user_id, character_id, id) DO NOTHING`)
        .bind(now, ...gate, ...bound, ...gate);
    const verify = db.prepare(`SELECT 1 AS accepted WHERE ${fence} AND ${deletedEvent}`)
        .bind(...bound, ...gate);
    const [, , result] = await db.batch([record, tombstone, verify]);
    return (result as { results?: Array<{ accepted?: number }> } | undefined)?.results?.[0]?.accepted === 1;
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
