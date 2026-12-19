import type { SqlExecutor } from './db';
import {
  ACTIVITY_KINDS, ACTIVITY_MAX_FACTS, ACTIVITY_ORIGINS, ACTIVITY_TTL_MS, activityPhaseFields, activityUntil, guardActivityReply,
  type ActivityFact, type ActivityKind, type ActivityOrigin,
} from './activity-timeline';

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
      // T-56：舊表補欄；舊列 phase＝complete。新庫也走 ALTER，duplicate column 照 db.ts 的做法接住。
      for (const column of ["phase TEXT NOT NULL DEFAULT 'complete'", 'until_at INTEGER']) {
        try { await db.prepare(`ALTER TABLE role_activity_v1 ADD COLUMN ${column}`).bind().run(); }
        catch (error) { if (!/duplicate column/i.test(String((error as Error)?.message || error))) throw error; }
      }
    })();
    initialized.set(db, ready);
    void ready.catch(() => initialized.delete(db));
  }
  return ready;
};

/** 正式 D1 可能沒有 phase／until_at（結構受保護、不補欄）。 */
const phaseColumns = new WeakMap<object, boolean>();
async function hasPhaseColumns(db: SqlExecutor): Promise<boolean> {
  let has = phaseColumns.get(db);
  if (has === undefined) {
    const { results } = await db.prepare('PRAGMA table_info(role_activity_v1)').bind().all<{ name: string }>();
    has = ['phase', 'until_at'].every(name => results.some(column => column.name === name));
    phaseColumns.set(db, has);
  }
  return has;
}
/**
 * 沒有這兩欄時，「進行中」寫在新列的 kind：「shower:starting:<到期毫秒>」。已完成的列和舊版一模一樣；
 * 舊版 Worker 不認得這種 kind，會略過，回退也安全。
 */
const startingKind = /^([a-z_]+):starting:(\d{1,16})$/;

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
  const columns = await hasPhaseColumns(db) ? 'phase, until_at' : 'NULL AS phase, NULL AS until_at';
  const { results } = await db.prepare(
    `SELECT kind, origin, occurred_at, ${columns} FROM role_activity_v1
     WHERE scope = ? AND occurred_at BETWEEN ? AND ?
     ORDER BY occurred_at DESC, emission_id ASC, kind ASC LIMIT ?`,
  ).bind(scope, now - ACTIVITY_TTL_MS, now, ACTIVITY_MAX_FACTS)
    .all<{ kind: string; origin: ActivityOrigin; occurred_at: number; phase: string | null; until_at: number | null }>();
  return results.map(row => {
    const starting = startingKind.exec(row.kind);
    return { ...row, ...(starting ? { phase: 'starting', until_at: Number(starting[2]) } : {}),
      kind: (starting ? starting[1] : row.kind) as ActivityKind };
  }).filter(f => ACTIVITY_KINDS.includes(f.kind) && ACTIVITY_ORIGINS.includes(f.origin))
    .map(f => ({ kind: f.kind, origin: f.origin, at: f.occurred_at,
      ...activityPhaseFields({ phase: f.phase, until: f.until_at }, f.occurred_at) }));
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

/** Reuse for App/Threads after those trusted senders are wired. Call only after confirmed send.
 *  starting（T-56）：說了要去做的活動與預計結束時刻；同一則也說做完的以做完為準。 */
export async function recordConfirmedActivities(
  db: SqlExecutor, scope: string, origin: ActivityOrigin,
  emissionId: string, kinds: readonly ActivityKind[], confirmedAt: number, leaseToken: string, leaseCheckedAt = confirmedAt,
  starting: readonly { kind: ActivityKind; until: number }[] = [],
): Promise<void> {
  const safeKinds = [...new Set(kinds.filter(kind => ACTIVITY_KINDS.includes(kind)))];
  const entries: Array<{ kind: ActivityKind; phase: 'complete' | 'starting'; until: number | null }> = [
    ...safeKinds.map(kind => ({ kind, phase: 'complete' as const, until: null })),
    ...starting.filter((s, i) => ACTIVITY_KINDS.includes(s.kind) && !safeKinds.includes(s.kind)
      && starting.findIndex(o => o.kind === s.kind) === i && activityPhaseFields({ phase: 'starting', until: s.until }, confirmedAt).phase)
      .map(s => ({ kind: s.kind, phase: 'starting' as const, until: s.until })),
  ];
  if (entries.length === 0) return;
  const withPhase = await hasPhaseColumns(db);
  const rows = entries.map(() => `SELECT ?, ?, ?, ?, ?${withPhase ? ', ?, ?' : ''} WHERE EXISTS (SELECT 1 FROM role_activity_lease_v1 WHERE scope = ? AND token = ? AND expires_at > ?)`);
  const values = entries.flatMap(e => [scope, emissionId, origin,
    ...(withPhase ? [e.kind, confirmedAt, e.phase, e.until] : [e.phase === 'starting' ? `${e.kind}:starting:${e.until}` : e.kind, confirmedAt]),
    scope, leaseToken, leaseCheckedAt]);
  await db.prepare(
    `INSERT OR IGNORE INTO role_activity_v1 (scope, emission_id, origin, kind, occurred_at${withPhase ? ', phase, until_at' : ''}) ${rows.join(' UNION ALL ')}`,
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
  input: {
    scope: string; origin: ActivityOrigin; emissionId: string; draft: string; now: () => number; neutral?: string;
    /** 快照的原生日程換段時刻，決定進行中活動何時到期。 */
    scheduleBoundaries?: readonly unknown[];
  },
) {
  const { scope, origin, emissionId, draft, now, neutral, scheduleBoundaries } = input;
  const at = now();
  const token = await tryAcquireActivityLease(db, scope, at);
  if (!token) return null;
  const close = () => releaseActivityLease(db, scope, token);
  try {
    const result = guardActivityReply(draft, await readActivityFacts(db, scope, at), at, neutral);
    return {
      ...result, close,
      async confirm() {
        if ((!result.completed.length && !result.starting.length) || !result.text) return;
        const confirmedAt = now();
        await recordConfirmedActivities(db, scope, origin, await activityEmissionId(origin, emissionId),
          result.completed, confirmedAt, token, confirmedAt,
          result.starting.map(kind => ({ kind, until: activityUntil(kind, confirmedAt, scheduleBoundaries) })));
      },
    };
  } catch (error) {
    try { await close(); } catch { /* bounded lease expires */ }
    throw error;
  }
}
