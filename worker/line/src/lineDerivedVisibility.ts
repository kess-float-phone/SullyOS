import type { SqlExecutor } from './db';
import type { MemoryBinding } from './memoryScope';

// T-53 sidecar: an exclusion is a reversible event decision, not a memory_items
// update or a permanent tombstone. Keep it sequestered to its verified binding epoch.
export const LINE_DERIVED_VISIBILITY_DDL = `CREATE TABLE IF NOT EXISTS line_derived_memory_visibility (
    owner_user_id TEXT NOT NULL,
    character_id TEXT NOT NULL,
    memory_epoch TEXT NOT NULL,
    event_id TEXT NOT NULL,
    excluded INTEGER NOT NULL CHECK (excluded IN (0, 1)),
    revision INTEGER NOT NULL CHECK (revision > 0),
    changed_at INTEGER NOT NULL CHECK (changed_at >= 0),
    PRIMARY KEY (owner_user_id, character_id, memory_epoch, event_id)
)`;

type VisibilityDecision = { excluded: boolean; revision: number };
type VisibilityResult = { status: 'applied'; revision: number } | { status: 'conflict' };
const fence = `EXISTS (
    SELECT 1 FROM line_bot_config
    WHERE id = 'default' AND enabled = 1
      AND owner_user_id = ? AND character_id = ? AND memory_epoch = ?
)`;
const scope = ({owner, character, epoch}: MemoryBinding) => [owner, character, epoch] as const;
const validEvent = (id: string) => id.length > 0 && id.length <= 200 && id === id.trim();

export async function readLineDerivedVisibility(db: SqlExecutor, binding: MemoryBinding,
    eventId: string): Promise<VisibilityDecision | null> {
    if (!validEvent(eventId)) return null;
    // One fenced read; return the initial revision only if the binding still exists.
    const result = await db.prepare(`SELECT COALESCE(v.excluded, 0) AS excluded,
        COALESCE(v.revision, 0) AS revision
        FROM (SELECT 1) AS current
        LEFT JOIN line_derived_memory_visibility AS v
          ON v.owner_user_id = ? AND v.character_id = ? AND v.memory_epoch = ? AND v.event_id = ?
        WHERE ${fence}`)
        .bind(...scope(binding), eventId, ...scope(binding)).first<{excluded: number; revision: number}>();
    return result ? { excluded: result.excluded === 1, revision: result.revision } : null;
}

/** Caller must already have verified the exact source event. This module never resolves item IDs. */
export async function setLineDerivedVisibility(db: SqlExecutor, binding: MemoryBinding,
    eventId: string, excluded: boolean, expectedRevision: number, now = Date.now()): Promise<VisibilityResult> {
    if (!validEvent(eventId) || !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER ||
        !Number.isSafeInteger(now) || now < 0) return { status: 'conflict' };
    const next = expectedRevision + 1;
    const value = excluded ? 1 : 0;
    const result = expectedRevision === 0
        ? await db.prepare(`INSERT INTO line_derived_memory_visibility
            (owner_user_id, character_id, memory_epoch, event_id, excluded, revision, changed_at)
            SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${fence}
            ON CONFLICT(owner_user_id, character_id, memory_epoch, event_id) DO NOTHING`)
            .bind(...scope(binding), eventId, value, next, now, ...scope(binding)).run()
        : await db.prepare(`UPDATE line_derived_memory_visibility
            SET excluded = ?, revision = ?, changed_at = MAX(changed_at, ?)
            WHERE owner_user_id = ? AND character_id = ? AND memory_epoch = ?
              AND event_id = ? AND revision = ? AND ${fence}`)
            .bind(value, next, now, ...scope(binding), eventId, expectedRevision, ...scope(binding)).run();
    if (result.meta?.changes === 1) return { status: 'applied', revision: next };
    const current = await readLineDerivedVisibility(db, binding, eventId);
    return current?.revision === next && current.excluded === excluded
        ? { status: 'applied', revision: next }
        : { status: 'conflict' };
}


// Both context and active delta consult this exact item-to-source join, never an item
// ID prefix. A restored item uses the decision time without mutating its original row.
const mappedVisibility = `FROM line_derived_memory_provenance AS p
    JOIN line_derived_memory_visibility AS v ON v.owner_user_id = p.owner_user_id
      AND v.character_id = p.character_id AND v.memory_epoch = p.memory_epoch AND v.event_id = p.event_id
    WHERE p.owner_user_id = memory_items.owner_user_id AND p.character_id = memory_items.character_id
      AND p.memory_epoch = memory_items.memory_epoch AND p.item_id = memory_items.item_id`;
export const LINE_DERIVED_VISIBLE = `NOT EXISTS (SELECT 1 ${mappedVisibility} AND v.excluded = 1)`;
export const LINE_DERIVED_VISIBLE_UPDATED = `MAX(updated_at, COALESCE(
    (SELECT v.changed_at ${mappedVisibility} AND v.excluded = 0), 0))`;
