/**
 * 正式 D1 的結構保護：已經裝好的資料庫，Worker 執行期間一律不建表、不補欄、不加索引或觸發器。
 * 各模組的 ensure*Schema 照舊呼叫，DDL 在這一層被略過；新功能要自己適應舊結構（見 activity-store）。
 * 兩種例外：全新的空資料庫（第一次安裝）一次建齊；LINE_SCHEMA_CHANGES='allow' 由擁有者明確開啟升級。
 */
import { ensureActivitySchema } from './activity-store';
import { ensureEnginesSchema } from './engines';
import { ensureScopedMemorySchema } from './memoryScope';
import { ensureProviderBindingPolicy } from './provider';
import type { D1Database, D1PreparedStatement, LineEnv } from './types';

const DDL = /^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*(?:CREATE|ALTER|DROP|REINDEX|VACUUM)\b/i;
const skippedStatements = new WeakSet<object>();
const skipped: D1PreparedStatement = {
  bind: () => {
    const bound = {
      run: async () => ({ success: true, meta: { changes: 0 } }),
      all: async <T>() => ({ results: [] as T[] }),
      first: async () => null,
    };
    skippedStatements.add(bound);
    return bound;
  },
};
skippedStatements.add(skipped);

const guardedDbs = new WeakMap<object, D1Database>();
/** 同一個 D1 連線永遠回同一個包裝：各模組以 db 實例記住「已確認過結構」。 */
export function withoutSchemaChanges(db: D1Database): D1Database {
  let guarded = guardedDbs.get(db);
  if (!guarded) {
    guarded = {
      prepare: sql => (DDL.test(sql) ? skipped : db.prepare(sql)),
      exec: async () => { throw new Error('exec is disabled while the D1 schema is protected'); },
      ...(db.batch ? {
        batch: async (statements: D1PreparedStatement[]) => {
          const kept = statements.filter(statement => !skippedStatements.has(statement));
          return kept.length ? db.batch!(kept) : [];
        },
      } : {}),
    };
    guardedDbs.set(db, guarded);
  }
  return guarded;
}

async function installFresh(env: LineEnv): Promise<void> {
  await ensureEnginesSchema(env.DB); // 含 LINE 核心、Threads、主動訊息
  await ensureActivitySchema(env.DB);
  await ensureProviderBindingPolicy(env);
  await ensureScopedMemorySchema(env.DB);
}
async function hasTables(db: D1Database): Promise<boolean> {
  const row = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND (substr(name, 1, 5) = 'line_' OR substr(name, 1, 8) = 'threads_' OR substr(name, 1, 14) = 'role_activity_') LIMIT 1",
  ).bind().first();
  return row !== null && row !== undefined;
}

/** 同一個連線只做一次，失敗就忘掉、下次再試。 */
function once<T>(cache: WeakMap<object, Promise<T>>, db: object, run: () => Promise<T>): Promise<T> {
  let job = cache.get(db);
  if (!job) {
    job = run();
    cache.set(db, job);
    void job.catch(() => cache.delete(db));
  }
  return job;
}
const installedChecks = new WeakMap<object, Promise<boolean>>();
const installs = new WeakMap<object, Promise<void>>();

/**
 * Worker 的每個入口都先經過這裡。查不到結構時當作已安裝（不動結構），下次再查。
 * install=false：webhook 要快，空資料庫留給後面的佇列或 App 請求去建。
 */
export async function protectSchema(env: LineEnv, install = true): Promise<LineEnv> {
  if (env.LINE_SCHEMA_CHANGES === 'allow') return env;
  const db = env.DB;
  const installed = await once(installedChecks, db, () => hasTables(db)).catch(() => true);
  if (installed) return { ...env, DB: withoutSchemaChanges(db) };
  if (install) await once(installs, db, () => installFresh(env));
  return env;
}
