import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import worker from './index';
import { protectSchema } from './schemaGuard';
import type { D1Database, ExecutionContext, LineEnv } from './types';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const DDL = /^\s*(CREATE|ALTER|DROP)/i;

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  const log: string[] = [];
  const db = {
    prepare(sql: string) {
      return { bind: (...args: unknown[]) => {
        const run = <T>(fn: (p: ReturnType<typeof sqlite.prepare>) => T) => { log.push(sql); return fn(sqlite.prepare(sql)); };
        return {
          run: async () => ({ success: true, meta: { changes: Number(run(p => p.run(...args as never[])).changes) } }),
          all: async <T>() => ({ results: run(p => p.all(...args as never[])) as T[] }),
          first: async <T>() => (run(p => p.get(...args as never[])) as T | undefined) ?? null,
        };
      } };
    },
    exec: async () => undefined,
    batch: async (list: unknown[]) => Promise.all((list as Array<{ run?(): Promise<unknown>; bind(): { run(): Promise<unknown> } }>).map(s => (s.run ? s.run() : s.bind().run()))),
  } as unknown as D1Database;
  const schema = () => sqlite.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all();
  return { sqlite, db, log, schema };
}
const envFor = (db: D1Database, extra: Partial<LineEnv> = {}): LineEnv => ({ DB: db, LINE_WORKER_TOKEN: 'fixture', ...extra });
const status = (env: LineEnv) => worker.fetch(
  new Request('https://line.example/line-status', { headers: { Authorization: 'Bearer fixture' } }), env,
  { waitUntil() {}, passThroughOnException() {} },
);
const cron = async (env: LineEnv) => {
  const jobs: Promise<unknown>[] = [];
  const ctx: ExecutionContext = { waitUntil: p => { jobs.push(p); }, passThroughOnException() {} };
  await worker.scheduled({ scheduledTime: Date.now(), cron: '* * * * *' }, env, ctx);
  await Promise.all(jobs);
};

describe('installed D1: the Worker never changes the schema', () => {
  it('creates everything once on an empty database; later isolates run no DDL', async () => {
    const f = makeDb();
    expect((await status(envFor(f.db))).status).toBe(200);
    const tables = f.schema().filter(r => r.type === 'table').map(r => r.name);
    for (const name of ['line_inbox', 'line_bot_config', 'line_provider_sealed_v1', 'role_activity_v1', 'role_activity_lease_v1',
      'threads_posts', 'line_threads_state', 'memory_items', 'proactive_log']) expect(tables).toContain(name);
    expect(tables).not.toContain('line_weather_cache_v1');

    // 換一個連線物件＝新的 isolate。
    const before = f.schema();
    f.log.length = 0;
    const next = envFor({ ...f.db }, { LINE_ACTIVITY_ENABLED: 'true' });
    expect((await status(next)).status).toBe(200);
    await cron(next);
    expect(f.log.filter(sql => DDL.test(sql))).toEqual([]);
    expect(f.schema()).toEqual(before);
  });

  it('an older schema with existing rows stays exactly as it was', async () => {
    const f = makeDb();
    await status(envFor(f.db));
    f.sqlite.exec('DROP TABLE role_activity_v1');
    f.sqlite.exec(`CREATE TABLE role_activity_v1 (scope TEXT NOT NULL, emission_id TEXT NOT NULL, origin TEXT NOT NULL,
      kind TEXT NOT NULL, occurred_at INTEGER NOT NULL, PRIMARY KEY (scope, emission_id, kind))`);
    f.sqlite.prepare('INSERT INTO role_activity_v1 VALUES (?, ?, ?, ?, ?)').run('s', 'e', 'line_dm', 'meal', Date.now());
    const before = f.schema(), rows = f.sqlite.prepare('SELECT * FROM role_activity_v1').all();
    const next = envFor({ ...f.db }, { LINE_ACTIVITY_ENABLED: 'true' });
    await status(next);
    await cron(next);
    expect(f.schema()).toEqual(before);
    expect(f.sqlite.prepare('SELECT * FROM role_activity_v1').all()).toEqual(rows);
  });

  it("LINE_SCHEMA_CHANGES='allow' is the explicit way to upgrade", async () => {
    const f = makeDb();
    f.sqlite.exec('CREATE TABLE line_other (id TEXT)');
    await protectSchema(envFor(f.db));
    expect(f.schema()).toHaveLength(1);
    await status(envFor({ ...f.db }, { LINE_SCHEMA_CHANGES: 'allow' }));
    expect(f.schema().map(r => r.name)).toContain('line_inbox');
  });

  it('treats an unreadable schema as installed, and checks again next time', async () => {
    const f = makeDb();
    const prepare = f.db.prepare;
    f.db.prepare = vi.fn(() => { throw new Error('D1 down'); });
    const env = await protectSchema(envFor(f.db));
    f.db.prepare = prepare;
    await env.DB.prepare('-- note\n CREATE TABLE line_x (id TEXT)').bind().run();
    expect(f.schema()).toEqual([]);
    await protectSchema(envFor(f.db));
    expect(f.schema().map(r => r.name)).toContain('line_inbox');
  });

  it('drops only the DDL from a batch; the webhook does not wait for an install', async () => {
    const f = makeDb();
    expect((await protectSchema(envFor(f.db), false)).DB).toBe(f.db);
    expect(f.schema()).toEqual([]);
    f.sqlite.exec('CREATE TABLE line_other (id TEXT)');
    const { DB } = await protectSchema(envFor({ ...f.db }));
    const statements = ['CREATE TABLE line_y (id TEXT)', "INSERT INTO line_other VALUES ('a')"].map(sql => DB.prepare(sql).bind());
    await DB.batch!(statements as never);
    expect(f.schema()).toHaveLength(1);
    expect(f.sqlite.prepare('SELECT id FROM line_other').all()).toEqual([{ id: 'a' }]);
  });
});
