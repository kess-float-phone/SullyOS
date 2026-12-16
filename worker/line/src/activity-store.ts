import type { SqlExecutor } from './db';
import { ACTIVITY_KINDS, ACTIVITY_MAX_FACTS, ACTIVITY_ORIGINS, ACTIVITY_TTL_MS, guardActivityReply, type ActivityFact, type ActivityKind, type ActivityOrigin } from './activity-timeline';

const initialized = new WeakMap<object, Promise<void>>();
const LEASE_MS = 90_000;

export const ensureActivitySchema = (db: SqlExecutor): Promise<void> => {
  let ready = initialized.get(db);
  if (!ready) {
    ready = (async () => {
      for (const sql of [
        `CREATE TABLE IF NOT EXISTS role_activity_v1 (
           scope TEXT NOT NULL, emission_id TEXT NOT NULL, origin TEXT NOT NULL,
           kind TEXT NOT NULL, occurred_at INTEGER NOT NULL,
           PRIMARY KEY (scope, emission_id, kind)
         )`,
        'CREATE INDEX IF NOT EXISTS idx_role_activity_scope_date ON role_activity_v1(scope, occurred_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_role_activity_expiry ON role_activity_v1(occurred_at)',
        `CREATE TABLE IF NOT EXISTS role_activity_lease_v1 (
           scope TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL
         )`,
      ]) await db.prepare(sql).bind().run();
    })();
    initialized.set(db, ready);
    void ready.catch(() => initialized.delete(db));
  }
  return ready;
};

/** A re-bound character must not inherit another owner's activity scope. */
export async function deriveActivityScope(ownerId: string, characterId: string): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(['role-activity-v1', ownerId, characterId]));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** Scope derives from trusted routing; emission IDs are hashed, not provider IDs in the ledger. */
export async function activityEmissionId(origin: ActivityOrigin, id: string): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify([origin, id]));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function readActivityFacts(db: SqlExecutor, scope: string, now: number): Promise<ActivityFact[]> {
  const { results } = await db.prepare(
    `SELECT kind, origin, occurred_at FROM role_activity_v1
     WHERE scope = ? AND occurred_at BETWEEN ? AND ?
     ORDER BY occurred_at DESC, emission_id ASC, kind ASC LIMIT ?`,
  ).bind(scope, now - ACTIVITY_TTL_MS, now, ACTIVITY_MAX_FACTS)
    .all<{ kind: ActivityKind; origin: ActivityOrigin; occurred_at: number }>();
  return results.filter(f => ACTIVITY_KINDS.includes(f.kind) && ACTIVITY_ORIGINS.includes(f.origin))
    .map(f => ({ kind: f.kind, origin: f.origin, at: f.occurred_at }));
}

export async function tryAcquireActivityLease(db: SqlExecutor, scope: string, now: number): Promise<string | null> {
  const token = crypto.randomUUID();
  const result = await db.prepare(
    `INSERT INTO role_activity_lease_v1 (scope, token, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
     WHERE role_activity_lease_v1.expires_at <= ?`,
  ).bind(scope, token, now + LEASE_MS, now).run();
  return Number(result.meta?.changes ?? 0) === 1 ? token : null;
}

export async function releaseActivityLease(db: SqlExecutor, scope: string, token: string): Promise<void> {
  await db.prepare('DELETE FROM role_activity_lease_v1 WHERE scope = ? AND token = ?').bind(scope, token).run();
}

/** Reuse for App/Threads after those trusted senders are wired. Call only after confirmed send. */
export async function recordConfirmedActivities(
  db: SqlExecutor, scope: string, origin: ActivityOrigin,
  emissionId: string, kinds: readonly ActivityKind[], confirmedAt: number, leaseToken: string, leaseCheckedAt = confirmedAt,
): Promise<void> {
  const safeKinds = [...new Set(kinds.filter(kind => ACTIVITY_KINDS.includes(kind)))];
  if (safeKinds.length === 0) return;
  const rows = safeKinds.map(() => 'SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM role_activity_lease_v1 WHERE scope = ? AND token = ? AND expires_at > ?)');
  const values = safeKinds.flatMap(kind => [scope, emissionId, origin, kind, confirmedAt, scope, leaseToken, leaseCheckedAt]);
  await db.prepare(
    `INSERT OR IGNORE INTO role_activity_v1 (scope, emission_id, origin, kind, occurred_at) ${rows.join(' UNION ALL ')}`,
  ).bind(...values).run();
}

export async function pruneActivityTimeline(db: SqlExecutor, now: number): Promise<void> {
  await db.prepare('DELETE FROM role_activity_v1 WHERE occurred_at < ?').bind(now - ACTIVITY_TTL_MS).run();
  await db.prepare('DELETE FROM role_activity_lease_v1 WHERE expires_at <= ?').bind(now).run();
}

/**
 * A shared final-send boundary. LINE uses this now. The Threads post/reply
 * adapter can pass its stable publish-attempt ID and neutral: '' (skip if empty).
 * Call confirm only after the provider confirms send, and close in finally.
 */
export async function prepareActivityPublication(
  db: SqlExecutor,
  input: { scope: string; origin: ActivityOrigin; emissionId: string; draft: string; now: () => number; neutral?: string },
) {
  const { scope, origin, emissionId, draft, now, neutral } = input;
  const at = now();
  const token = await tryAcquireActivityLease(db, scope, at);
  if (!token) return null;
  const close = () => releaseActivityLease(db, scope, token);
  try {
    const result = guardActivityReply(draft, await readActivityFacts(db, scope, at), at, neutral);
    return {
      ...result, close,
      async confirm() {
        if (!result.completed.length || !result.text) return;
        await recordConfirmedActivities(db, scope, origin, await activityEmissionId(origin, emissionId),
          result.completed, now(), token);
      },
    };
  } catch (error) {
    try { await close(); } catch { /* bounded lease expires */ }
    throw error;
  }
}
