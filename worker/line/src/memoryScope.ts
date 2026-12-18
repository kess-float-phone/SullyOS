// T-52: storage fence for Worker memory_items only, independent of the App's native engine.
import type { D1Database } from './types';
import type { BotConfig, SqlExecutor } from './db';
import { LINE_DERIVED_VISIBLE, LINE_DERIVED_VISIBLE_UPDATED } from './lineDerivedVisibility';

export interface MemoryBinding {
    readonly owner: string;
    readonly character: string;
    readonly epoch: string;
}

export function memoryBinding(config: BotConfig, enforcedOwner?: string): MemoryBinding | null {
    const { owner_user_id: owner, character_id: character, memory_epoch: epoch } = config;
    if (!config.enabled || !owner || !character || !epoch || (enforcedOwner && owner !== enforcedOwner)) return null;
    return { owner, character, epoch };
}

export const SCOPED_MEMORY_SCHEMA = [
    `CREATE TABLE memory_items (
        character_id TEXT NOT NULL,
        memory_epoch TEXT NOT NULL,
        owner_user_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        kind TEXT NOT NULL,
        source TEXT NOT NULL,
        content TEXT NOT NULL,
        speaker TEXT,
        related_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (character_id, memory_epoch, item_id)
    )`,
    `CREATE TABLE memory_item_tombstones (
        owner_user_id TEXT NOT NULL,
        character_id TEXT NOT NULL,
        id TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        PRIMARY KEY (owner_user_id, character_id, id)
    )`,
    `CREATE INDEX idx_memory_scope_updated ON memory_items(character_id, memory_epoch, updated_at, item_id)`,
    `CREATE INDEX idx_memory_scope_kind ON memory_items(character_id, memory_epoch, kind, updated_at)`,
] as const;

// Operator-initiated migration only: apply this entire array in one transaction/batch
// with the old Worker disabled. No request or cron calls this, and no legacy row is copied.
export const LEGACY_MEMORY_MIGRATION = [
    'ALTER TABLE memory_items RENAME TO memory_items_legacy_t52',
    ...SCOPED_MEMORY_SCHEMA,
] as const;

const fenced = `EXISTS (
    SELECT 1 FROM line_bot_config AS cfg
    WHERE cfg.id = 'default' AND cfg.enabled = 1
      AND cfg.owner_user_id = ? AND cfg.character_id = ? AND cfg.memory_epoch = ?
)`;
const untombstoned = `NOT EXISTS (
    SELECT 1 FROM memory_item_tombstones AS tomb
    WHERE tomb.owner_user_id = memory_items.owner_user_id
      AND tomb.character_id = memory_items.character_id AND tomb.id = memory_items.item_id
)`;
const inScope = `owner_user_id = ? AND character_id = ? AND memory_epoch = ? AND ${fenced}`;
const vars = ({ owner, character, epoch }: MemoryBinding) => [owner, character, epoch] as const;
const columns = `item_id AS id, content_hash AS contentHash, kind, source, content, speaker,
    related_id AS relatedId, status, created_at AS createdAt, updated_at AS updatedAt`;

export async function currentMemoryBinding(db: SqlExecutor, binding: MemoryBinding): Promise<boolean> {
    return Boolean(await db.prepare(`SELECT 1 AS found WHERE ${fenced}`).bind(...vars(binding)).first());
}

export async function listScopedMemories<T>(
    db: SqlExecutor, binding: MemoryBinding, delta?: { since: number; limit: number },
    // Keep the existing callers unchanged until both sidecars and the App are ready.
    includeDerivedVisibility = false,
): Promise<T[]> {
    const updated = includeDerivedVisibility ? LINE_DERIVED_VISIBLE_UPDATED : 'updated_at';
    const projected = includeDerivedVisibility ? columns.replace('updated_at AS updatedAt', `${updated} AS updatedAt`) : columns;
    const visible = includeDerivedVisibility ? `AND ${LINE_DERIVED_VISIBLE}` : '';
    const tail = delta
        ? `AND ${updated} > ? ORDER BY updatedAt ASC, item_id ASC LIMIT ?`
        : "ORDER BY (kind = 'unfinished') DESC, updatedAt DESC, item_id ASC LIMIT 20";
    const { results } = await db.prepare(`SELECT ${projected} FROM memory_items
        WHERE ${inScope} AND status = 'active' AND ${untombstoned} ${visible} ${tail}`)
        .bind(...vars(binding), ...vars(binding), ...(delta ? [delta.since, delta.limit] : [])).all<T>();
    return results;
}

export interface ScopedMemoryWrite {
    id: string;
    hash: string;
    kind: string;
    source: string;
    content: string;
    speaker: string | null;
    relatedId: string | null;
}

export async function markScopedMemoryDeleted(
    db: SqlExecutor, binding: MemoryBinding, id: string, now: number,
): Promise<boolean> {
    const result = await db.prepare(`INSERT INTO memory_item_tombstones (owner_user_id, character_id, id, deleted_at)
        SELECT ?, ?, ?, ? WHERE ${fenced}
        ON CONFLICT(owner_user_id, character_id, id) DO NOTHING`)
        .bind(binding.owner, binding.character, id, now, ...vars(binding)).run();
    return (result.meta?.changes ?? 0) === 1;
}

export async function writeScopedMemory(
    db: SqlExecutor, binding: MemoryBinding, row: ScopedMemoryWrite, now: number,
): Promise<'upserted' | 'updated' | 'skipped'> {
    const fields = [row.hash, row.kind, row.source, row.content, row.speaker, row.relatedId];
    const updated = await db.prepare(`UPDATE memory_items
        SET content_hash = ?, kind = ?, source = ?, content = ?, speaker = ?, related_id = ?, updated_at = ?
        WHERE ${inScope} AND item_id = ? AND content_hash != ? AND status = 'active' AND ${untombstoned}`)
        .bind(...fields, now, ...vars(binding), ...vars(binding), row.id, row.hash).run();
    if (updated.meta?.changes === 1) return 'updated';
    const inserted = await db.prepare(`INSERT INTO memory_items
        (owner_user_id, character_id, memory_epoch, item_id, content_hash, kind, source, content, speaker, related_id, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${fenced}
        AND NOT EXISTS (SELECT 1 FROM memory_item_tombstones
            WHERE owner_user_id = ? AND character_id = ? AND id = ?)
        ON CONFLICT(character_id, memory_epoch, item_id) DO NOTHING`)
        .bind(...vars(binding), row.id, ...fields, now, now, ...vars(binding), binding.owner, binding.character, row.id).run();
    return inserted.meta?.changes === 1 ? 'upserted' : 'skipped';
}

export async function memoryBindingVersion(binding: MemoryBinding, installationGeneration?: string): Promise<string> {
    const data = new TextEncoder().encode(JSON.stringify([
        'line-worker-memory-items-v1', installationGeneration?.trim() ?? '', ...vars(binding),
    ]));
    const hash = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

const ready = new WeakSet<SqlExecutor>();
export async function ensureScopedMemorySchema(db: SqlExecutor): Promise<boolean> {
    if (ready.has(db)) return true;
    const table = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('memory_items', 'memory_items_legacy_t52')")
        .bind().all<{ name: string }>();
    if (!table.results.some(row => row.name === 'memory_items')) {
        // A quarantined legacy table without the new table is an interrupted cutover, not a fresh install.
        if (table.results.length) return false;
        const statements = SCOPED_MEMORY_SCHEMA.map(ddl => ddl.replace(/^(CREATE (?:TABLE|INDEX)) /, '$1 IF NOT EXISTS '));
        const d1 = db as D1Database;
        if (d1.batch) await d1.batch(statements.map(ddl => d1.prepare(ddl)));
        else for (const ddl of statements) await db.prepare(ddl).bind().run();
    }
    const keys = async (tableName: 'memory_items' | 'memory_item_tombstones') => {
        const { results } = await db.prepare(`PRAGMA table_info(${tableName})`).bind().all<{ name: string; pk: number; notnull: number }>();
        return { columns: results, key: results.filter(c => c.pk > 0 && c.notnull === 1).sort((a, b) => a.pk - b.pk).map(c => c.name).join(',') };
    };
    const item = await keys('memory_items');
    if (item.key !== 'character_id,memory_epoch,item_id'
        || !item.columns.some(c => c.name === 'owner_user_id' && c.notnull === 1)) return false;
    const tombstone = await keys('memory_item_tombstones');
    if (tombstone.key !== 'owner_user_id,character_id,id') return false;
    ready.add(db);
    return true;
}
