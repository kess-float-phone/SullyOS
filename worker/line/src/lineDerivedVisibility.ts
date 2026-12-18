import type { SqlExecutor } from './db';
import type { MemoryBinding } from './memoryScope';

// T-53 sidecar: an exclusion is a reversible event decision, not a memory_items
// update or a permanent tombstone. Keep it sequestered to its verified binding epoch.
export const LINE_DERIVED_VISIBILITY_DDL = `CREATE TABLE IF NOT EXISTS line_derived_memory_visibility (
    owner_user_id TEXT NOT NULL,
    character_id TEXT NOT NULL,
    memory_epoch TEXT NOT NULL,
    event_id TEXT NOT NULL,
    line_source_scope TEXT NOT NULL,
    excluded INTEGER NOT NULL CHECK (excluded IN (0, 1)),
    revision INTEGER NOT NULL CHECK (revision > 0),
    changed_at INTEGER NOT NULL CHECK (changed_at >= 0),
    command_nonce TEXT,
    PRIMARY KEY (owner_user_id, character_id, memory_epoch, event_id, line_source_scope)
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
type EventProof = { receiptScope: string; nonce?: string };

const exactEvent = 'owner_user_id = ? AND character_id = ? AND memory_epoch = ? AND event_id = ? AND line_source_scope = ?';

function verifiedEventEvidence(binding: MemoryBinding, eventId: string, receiptScope: string) {
    const keys = [...scope(binding), eventId, receiptScope] as const;
    return { predicate: `(EXISTS (SELECT 1 FROM line_inbox WHERE id = ? AND memory_scope = ?
        AND user_id = ? AND target_id = ? AND verified_kind = 'user'
        AND event_type = 'message' AND message_type = 'text')
        OR EXISTS (SELECT 1 FROM line_derived_memory_provenance WHERE ${exactEvent}))`,
        values: [eventId, receiptScope, binding.owner, binding.owner, ...keys], keys };
}

// Evidence and the permanent gate are checked in the same statement as the
// reversible decision, not in an earlier read that could race source removal.
function eventProof(binding: MemoryBinding, eventId: string, proof?: EventProof) {
    if (!proof) return { clause: '', values: [] };
    const evidence = verifiedEventEvidence(binding, eventId, proof.receiptScope);
    return { clause: `AND ${evidence.predicate}
        AND NOT EXISTS (SELECT 1 FROM line_derived_event_delete_gate WHERE ${exactEvent})`,
        values: [...evidence.values, ...evidence.keys] };
}

export type LineDerivedReceiverState = { deleted: true } | VisibilityDecision;

/** Recipient needs positive tombstone evidence, not a guessed deletion from 409.
 * The tombstone remains evidence even after the verified inbox row expires.
 */
export async function readLineDerivedReceiverState(db: SqlExecutor, binding: MemoryBinding,
    eventId: string, receiptScope: string): Promise<LineDerivedReceiverState | null> {
    if (!validEvent(eventId) || !/^[a-f0-9]{64}$/.test(receiptScope)) return null;
    const evidence = verifiedEventEvidence(binding, eventId, receiptScope);
    const match = (alias: 'd' | 'v') => `${alias}.owner_user_id = ? AND ${alias}.character_id = ?
        AND ${alias}.memory_epoch = ? AND ${alias}.event_id = ? AND ${alias}.line_source_scope = ?`;
    const row = await db.prepare(`SELECT d.event_id IS NOT NULL AS deleted,
        COALESCE(v.excluded, 0) AS excluded, COALESCE(v.revision, 0) AS revision
        FROM (SELECT 1) AS current
        LEFT JOIN line_derived_event_delete_gate AS d ON ${match('d')}
        LEFT JOIN line_derived_memory_visibility AS v ON ${match('v')}
        WHERE ${fence} AND (d.event_id IS NOT NULL OR ${evidence.predicate})`)
        .bind(...evidence.keys, ...evidence.keys, ...scope(binding), ...evidence.values)
        .first<{ deleted: number; excluded: number; revision: number }>();
    if (!row) return null;
    return row.deleted === 1 ? { deleted: true } : { excluded: row.excluded === 1, revision: row.revision };
}

export async function readLineDerivedVisibility(db: SqlExecutor, binding: MemoryBinding,
    eventId: string, proof?: EventProof): Promise<VisibilityDecision | null> {
    if (!validEvent(eventId)) return null;
    const { clause, values } = eventProof(binding, eventId, proof);
    // One fenced read; return the initial revision only if the binding still exists.
    const result = await db.prepare(`SELECT COALESCE(v.excluded, 0) AS excluded,
        COALESCE(v.revision, 0) AS revision
        FROM (SELECT 1) AS current
        LEFT JOIN line_derived_memory_visibility AS v
          ON v.owner_user_id = ? AND v.character_id = ? AND v.memory_epoch = ? AND v.event_id = ? AND v.line_source_scope = ?
        WHERE ${fence} ${clause}`)
        .bind(...scope(binding), eventId, proof?.receiptScope ?? '', ...scope(binding), ...values).first<{excluded: number; revision: number}>();
    return result ? { excluded: result.excluded === 1, revision: result.revision } : null;
}

/** Caller must already have verified the exact source event. This module never resolves item IDs. */
export async function setLineDerivedVisibility(db: SqlExecutor, binding: MemoryBinding,
    eventId: string, excluded: boolean, expectedRevision: number, now = Date.now(), proof?: EventProof & { nonce: string }): Promise<VisibilityResult> {
    if (!validEvent(eventId) || !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER ||
        !Number.isSafeInteger(now) || now < 0) return { status: 'conflict' };
    const next = expectedRevision + 1;
    const value = excluded ? 1 : 0;
    const { clause, values } = eventProof(binding, eventId, proof);
    const result = expectedRevision === 0
        ? await db.prepare(`INSERT INTO line_derived_memory_visibility
            (owner_user_id, character_id, memory_epoch, event_id, line_source_scope, excluded, revision, changed_at, command_nonce)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${fence} ${clause}
            ON CONFLICT(owner_user_id, character_id, memory_epoch, event_id, line_source_scope) DO NOTHING`)
            .bind(...scope(binding), eventId, proof?.receiptScope ?? '', value, next, now, proof?.nonce ?? null, ...scope(binding), ...values).run()
        : await db.prepare(`UPDATE line_derived_memory_visibility
            SET excluded = ?, revision = ?, changed_at = MAX(changed_at, ?), command_nonce = ?
            WHERE owner_user_id = ? AND character_id = ? AND memory_epoch = ?
              AND event_id = ? AND line_source_scope = ? AND revision = ? AND ${fence} ${clause}`)
            .bind(value, next, now, proof?.nonce ?? null, ...scope(binding), eventId, proof?.receiptScope ?? '', expectedRevision, ...scope(binding), ...values).run();
    if (result.meta?.changes === 1) return { status: 'applied', revision: next };
    if (proof) {
        const replay = await db.prepare(`SELECT 1 AS accepted FROM line_derived_memory_visibility
            WHERE owner_user_id = ? AND character_id = ? AND memory_epoch = ? AND event_id = ?
              AND line_source_scope = ? AND revision = ? AND excluded = ? AND command_nonce = ? AND ${fence} ${clause}`)
            .bind(...scope(binding), eventId, proof.receiptScope, next, value, proof.nonce, ...scope(binding), ...values).first();
        return replay ? { status: 'applied', revision: next } : { status: 'conflict' };
    }
    const current = await readLineDerivedVisibility(db, binding, eventId);
    return current?.revision === next && current.excluded === excluded
        ? { status: 'applied', revision: next }
        : { status: 'conflict' };
}


// Both context and active delta consult this exact item-to-source join, never an item
// ID prefix. A restored item uses the decision time without mutating its original row.
const mappedVisibility = `FROM line_derived_memory_provenance AS p
    JOIN line_derived_memory_visibility AS v ON v.owner_user_id = p.owner_user_id
      AND v.character_id = p.character_id AND v.memory_epoch = p.memory_epoch AND v.event_id = p.event_id AND v.line_source_scope = p.line_source_scope
    WHERE p.owner_user_id = memory_items.owner_user_id AND p.character_id = memory_items.character_id
      AND p.memory_epoch = memory_items.memory_epoch AND p.item_id = memory_items.item_id`;
export const LINE_DERIVED_VISIBLE = `NOT EXISTS (SELECT 1 ${mappedVisibility} AND v.excluded = 1)`;
export const LINE_DERIVED_VISIBLE_UPDATED = `MAX(updated_at, COALESCE(
    (SELECT v.changed_at ${mappedVisibility} AND v.excluded = 0), 0))`;
