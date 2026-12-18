import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureSchema, getBotConfig, setBotConfigFields, type SqlExecutor } from './db';
import { ensureScopedMemorySchema, LEGACY_MEMORY_MIGRATION, listScopedMemories, memoryBinding, writeScopedMemory } from './memoryScope';
import { LINE_DERIVED_VISIBILITY_DDL, readLineDerivedVisibility, setLineDerivedVisibility } from './lineDerivedVisibility';
import { LINE_DERIVED_DELETE_GATE_DDL, LINE_DERIVED_PROVENANCE_DDL, LINE_DERIVED_PROVENANCE_EVENT_INDEX, LINE_DERIVED_PROVENANCE_UPDATE_GUARD, deleteVerifiedLineDerivedEvent, listLineDerivedItemIds, writeLineDerivedItem } from './lineDerivedProvenance';
import type { D1Database } from './types';
import { currentScope } from './lineImportScope';
import { handleProactiveRequest, type ProactiveEnv } from './proactive';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const open: Array<{ close(): void }> = [];
afterEach(() => open.splice(0).forEach(db => db.close()));
const first = { id: 'same-id', kind: 'fact', source: 'line', content: 'fixture A' };

function fixture() {
    const sql = new DatabaseSync(':memory:');
    open.push(sql);
    let beforeRun: ((statement: string) => void) | undefined;
    const db: SqlExecutor = {
        prepare(statement) {
            const prepared = sql.prepare(statement);
            return {
                bind(...values: unknown[]) {
                    return {
                        statement,
                        run: async () => {
                            beforeRun?.(statement);
                            return { success: true, meta: { changes: Number(prepared.run(...values).changes) } };
                        },
                        all: async <T>() => ({ results: prepared.all(...values) as T[] }),
                        first: async <T>() => (prepared.get(...values) ?? null) as T | null,
                    };
                },
            };
        },
    };
    const env = { DB: db, LINE_WORKER_TOKEN: 'fixture-token', LINE_MEMORY_GENERATION: 'fixture-deployment' } as ProactiveEnv;
    const auth = 'Bearer fixture-token';
    const request = (path: string, version?: string, items?: unknown[], lineSourceScope?: string) => handleProactiveRequest(
        new Request(`https://fixture.invalid${path}`, {
            method: items ? 'POST' : 'GET',
            headers: { Authorization: auth, ...(version ? { 'X-Memory-Binding': version } : {}) },
            body: items && JSON.stringify({ items, ...(lineSourceScope === undefined ? {} : { lineSourceScope }) }),
        }), env,
    );
    const version = async () => (await (await request('/memory-sync/binding'))!.json()).bindingVersion as string;
    const bind = async (character_id: string, owner_user_id?: string) => {
        await ensureSchema(db);
        await setBotConfigFields(db, { character_id, ...(owner_user_id === undefined ? {} : { owner_user_id }) }, Date.now());
    };
    const get = async (v: string, since = 0) => (await (await request(`/memory-sync?since=${since}`, v))!.json()).items;
    const put = async (v: string, item: unknown) => (await (await request('/memory-sync', v, [item]))!.json());
    const legacy = () => sql.exec(`CREATE TABLE memory_items(id TEXT PRIMARY KEY, content TEXT, status TEXT, updated_at INTEGER);
        CREATE INDEX idx_memory_items_updated ON memory_items(updated_at);
        INSERT INTO memory_items VALUES ('same-id', 'quarantined private text', 'deleted', 1)`);
    return { sql, db, env, request, version, bind, get, put, legacy, onRun: (callback: typeof beforeRun) => { beforeRun = callback; } };
}

describe('T-52 Worker-only memory isolation with real SQLite and authenticated routes', () => {
    it('rejects legacy GET/POST before touching storage, refuses an unverified binding and never exposes its fields', async () => {
        const f = fixture();
        for (const items of [undefined, [first]]) {
            const r = await f.request('/memory-sync', undefined, items);
            expect(r?.status).toBe(428);
            expect(await r!.json()).toMatchObject({ error: { code: 'binding_version_required' } });
        }
        expect((await f.request('/memory-sync/binding'))?.status).toBe(409);
        expect(f.sql.prepare("SELECT name FROM sqlite_master WHERE name = 'memory_items'").get()).toBeUndefined();
        await f.bind('A', 'owner-one');
        const metadata = await f.request('/memory-sync/binding');
        expect(metadata?.headers.get('cache-control')).toBe('no-store');
        expect(await metadata!.json()).toEqual({ ok: true, bindingVersion: expect.stringMatching(/^[a-f0-9]{64}$/) });
        expect((await handleProactiveRequest(new Request('https://fixture.invalid/memory-sync/binding'), f.env))?.status).toBe(401);
    });

    it('pairs memory commands only with the expected receipt scope, even if a fresh token was fetched after rebinding', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        const a = (await currentScope(f.env, await getBotConfig(f.db)))!;
        const bindingPath = (scope: string) => '/memory-sync/binding?lineSourceScope=' + scope;
        const va = await f.version();
        expect(await (await f.request(bindingPath(a)))!.json()).toEqual({
            ok: true, bindingVersion: va, lineSourceScope: a,
        });
        const gone = { id: first.id, status: 'deleted' };
        expect((await f.request('/memory-sync', va, [gone], 'invalid'))?.status).toBe(409);
        await f.put(va, first);
        expect(await f.get(va)).toHaveLength(1);
        expect(await (await f.request('/memory-sync', va, [gone], a))!.json()).toMatchObject({ deleted: 1 });
        await f.bind('A', 'owner-two');
        const vb = await f.version();
        expect((await f.request(bindingPath(a)))?.status).toBe(409);
        expect((await f.request('/memory-sync', vb, [gone], a))?.status).toBe(409);
        expect(await f.put(vb, first)).toMatchObject({ upserted: 1 });
        expect(await f.get(vb)).toHaveLength(1);
    });

    it('scopes caller-supplied IDs, rejects an old cursor/batch and does not reopen A on A → B → A', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        const a1 = await f.version();
        expect(await f.put(a1, { ...first, owner_user_id: 'wrong', character_id: 'B', memory_epoch: 'wrong' })).toMatchObject({ upserted: 1 });
        await f.bind('A');
        expect(await f.version()).toBe(a1);
        await f.bind('B');
        const b = await f.version();
        expect(b).not.toBe(a1);
        expect((await f.request('/memory-sync?since=1', a1))?.status).toBe(409);
        expect((await f.request('/memory-sync', a1, [first]))?.status).toBe(409);
        expect(await f.get(b)).toEqual([]);
        expect(await f.put(b, { ...first, content: 'fixture B' })).toMatchObject({ upserted: 1 });
        await f.bind('A');
        const a2 = await f.version();
        expect(a2).not.toBe(a1);
        expect(await f.get(a2)).toEqual([]);
        expect(await f.put(a2, { ...first, content: 'fixture A second epoch' })).toMatchObject({ upserted: 1 });
        expect(await f.get(a2)).toMatchObject([{ content: 'fixture A second epoch' }]);
        expect(f.sql.prepare('SELECT count(*) AS n FROM memory_items').get()).toMatchObject({ n: 3 });
    });

    it('tombstones survive replays and epoch changes, not other characters or verified owners', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        const a = await f.version();
        await f.put(a, first);
        expect(await f.put(a, { id: first.id, status: 'deleted' })).toMatchObject({ deleted: 1 });
        expect(await f.put(a, { id: first.id, status: 'deleted' })).toMatchObject({ skipped: 1 });
        expect(await f.put(a, { ...first, content: 'must stay hidden' })).toMatchObject({ skipped: 1 });
        expect(await f.get(a)).toEqual([]);
        await f.bind('B');
        expect(await f.put(await f.version(), first)).toMatchObject({ upserted: 1 });
        await f.bind('A');
        const next = await f.version();
        expect(await f.put(next, first)).toMatchObject({ skipped: 1 });
        expect(await f.put(next, { ...first, id: 'new-id' })).toMatchObject({ upserted: 1 });
        await f.bind('A', 'owner-two');
        const other = await f.version();
        expect((await f.request('/memory-sync', next))?.status).toBe(409);
        expect(await f.get(other)).toEqual([]);
        expect(await f.put(other, first)).toMatchObject({ upserted: 1 });
        await f.bind('A', 'owner-one');
        expect(await f.put(await f.version(), first)).toMatchObject({ skipped: 1 });
    });

    it('the SQL itself rejects an update/insert during a bind race, not just HTTP validation', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        const a = await f.version();
        await f.put(a, first);
        const scope = memoryBinding(await getBotConfig(f.db))!;
        const switched = vi.fn((statement: string) => {
            if (!statement.startsWith('UPDATE memory_items')) return;
            f.sql.prepare("UPDATE line_bot_config SET memory_epoch = 'race-epoch', character_id = 'B' WHERE id = 'default'").run();
        });
        f.onRun(switched);
        expect(await writeScopedMemory(f.db, scope, {
            id: first.id, hash: 'modified', kind: 'fact', source: 'line', content: 'must not write', speaker: null, relatedId: null,
        }, 999)).toBe('skipped');
        expect(switched).toHaveBeenCalled();
        expect(await listScopedMemories(f.db, scope)).toEqual([]);
        expect(f.sql.prepare('SELECT content FROM memory_items').all()).toEqual([{ content: first.content }]);
    });

    it('blocks late deletion and hides old memory from both delta and priority context', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        const a = await f.version();
        await f.put(a, first);
        await f.put(a, { ...first, id: 'todo', kind: 'unfinished' });
        const scope = memoryBinding(await getBotConfig(f.db))!;
        expect((await listScopedMemories<{ id: string }>(f.db, scope)).map(row => row.id)).toEqual(['todo', 'same-id']);
        f.onRun(statement => {
            if (statement.startsWith('INSERT INTO memory_item_tombstones')) {
                f.sql.prepare("UPDATE line_bot_config SET memory_epoch = 'rotated' WHERE id = 'default'").run();
            }
        });
        const deleted = await f.request('/memory-sync', a, [{ id: first.id, status: 'deleted' }]);
        expect(deleted?.status).toBe(409);
        expect(await listScopedMemories(f.db, scope)).toEqual([]);
        expect(await f.get(await f.version())).toEqual([]);
        expect(f.sql.prepare('SELECT * FROM memory_item_tombstones').all()).toHaveLength(0);
    });

    it('old schema fails closed; migration preserves unknown old rows and never treats them as scoped tombstones', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        f.legacy();
        expect((await f.request('/memory-sync/binding'))?.status).toBe(503);
        expect(await ensureScopedMemorySchema(f.db)).toBe(false);
        f.sql.exec('BEGIN');
        for (const stmt of LEGACY_MEMORY_MIGRATION) f.sql.exec(stmt);
        f.sql.exec('COMMIT');
        const v = await f.version();
        expect(await f.get(v)).toEqual([]);
        expect(await f.put(v, first)).toMatchObject({ upserted: 1 });
        // Old Worker statements must fail on the new schema, even if misrouted.
        for (const old of [
            'SELECT id, content FROM memory_items',
            "UPDATE memory_items SET status = 'deleted' WHERE id = 'same-id'",
            "INSERT INTO memory_items(id, content) VALUES ('invalid', 'old worker')",
        ]) expect(() => f.sql.exec(old)).toThrow(/id/);
        expect(await f.get(v)).toMatchObject([{ content: first.content }]);
        expect(f.sql.prepare('SELECT id, status FROM memory_items_legacy_t52').all()).toEqual([{ id: first.id, status: 'deleted' }]);
    });

    it('rolls back interrupted migration and refuses a non-atomic partial schema or operator pause', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        f.legacy();
        f.sql.exec('BEGIN');
        f.sql.exec(LEGACY_MEMORY_MIGRATION[0]);
        f.sql.exec('ROLLBACK');
        expect(f.sql.prepare('SELECT count(*) AS n FROM memory_items').get()).toMatchObject({ n: 1 });
        f.sql.exec(LEGACY_MEMORY_MIGRATION[0]);
        expect((await f.request('/memory-sync/binding'))?.status).toBe(503);
        expect(f.sql.prepare("SELECT name FROM sqlite_master WHERE name = 'memory_items'").get()).toBeUndefined();
        f.env.LINE_SCOPED_MEMORY_DISABLED = 'true';
        const disabled = await f.request('/memory-sync/binding');
        expect(await disabled!.json()).toMatchObject({ error: { code: 'memory_scope_disabled' } });
    });

    it('disagreed owner override or disabled LINE never grants access', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        const a = await f.version();
        await f.put(a, first);
        f.env.LINE_OWNER_USER_ID = 'owner-two';
        expect((await f.request('/memory-sync', a))?.status).toBe(409);
        expect((await f.request('/memory-sync/binding'))?.status).toBe(409);
        delete f.env.LINE_OWNER_USER_ID;
        await setBotConfigFields(f.db, { enabled: false }, Date.now());
        expect((await f.request('/memory-sync', a))?.status).toBe(409);
    });
});

describe('T-53 reversible event visibility in isolated SQLite', () => {
    it('includes again without deleting its revision or accepting a delayed old exclusion', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        const v = await f.version();
        const binding = memoryBinding(await getBotConfig(f.db))!;
        f.sql.exec(LINE_DERIVED_VISIBILITY_DDL);
        const set = (excluded: boolean, expected: number) =>
            setLineDerivedVisibility(f.db, binding, 'exact', excluded, expected);
        expect(await readLineDerivedVisibility(f.db, binding, 'exact')).toEqual({ excluded: false, revision: 0 });
        expect(await set(true, 0)).toEqual({ status: 'applied', revision: 1 });
        expect(await set(true, 0)).toEqual({ status: 'applied', revision: 1 });
        expect(await set(false, 1)).toEqual({ status: 'applied', revision: 2 });
        expect(await set(true, 0)).toEqual({ status: 'conflict' });
        expect(await readLineDerivedVisibility(f.db, binding, 'exact')).toEqual({ excluded: false, revision: 2 });
        expect(await readLineDerivedVisibility(f.db, binding, 'exact-extra')).toEqual({ excluded: false, revision: 0 });
        // Exclusion and inclusion don't create a #62 permanent tombstone.
        expect(f.sql.prepare('SELECT count(*) AS n FROM memory_item_tombstones').get()).toEqual({ n: 0 });
        // Nor do they clear an existing #62 permanent tombstone.
        await f.put(v, { id: first.id, status: 'deleted' });
        expect(await set(true, 2)).toEqual({ status: 'applied', revision: 3 });
        expect(await set(false, 3)).toEqual({ status: 'applied', revision: 4 });
        expect(await f.put(v, first)).toMatchObject({ skipped: 1 });
        expect(await f.get(v)).toEqual([]);
    });

    it('fences stale commands on rebind without altering another owner or role', async () => {
        const f = fixture();
        await f.bind('A', 'owner-one');
        f.sql.exec(LINE_DERIVED_VISIBILITY_DDL);
        const original = memoryBinding(await getBotConfig(f.db))!;
        await setLineDerivedVisibility(f.db, original, 'exact', true, 0);
        await f.bind('B', 'owner-one');
        const otherRole = memoryBinding(await getBotConfig(f.db))!;
        expect(await setLineDerivedVisibility(f.db, original, 'exact', false, 1)).toEqual({ status: 'conflict' });
        expect(await readLineDerivedVisibility(f.db, otherRole, 'exact')).toEqual({ excluded: false, revision: 0 });
        await f.bind('A', 'owner-two');
        const otherOwner = memoryBinding(await getBotConfig(f.db))!;
        expect(await setLineDerivedVisibility(f.db, original, 'exact', true, 0)).toEqual({ status: 'conflict' });
        expect(await readLineDerivedVisibility(f.db, otherOwner, 'exact')).toEqual({ excluded: false, revision: 0 });
    });
});


describe('T-53 derived writes and exact provenance, in one SQLite transaction', () => {
    const row = (id: string) => ({ id, hash: 'fixture', kind: 'fact', source: 'line',
        content: 'derived-only test fixture', speaker: null, relatedId: null });

    function derivedFixture() {
        const f = fixture();
        const db = {
            ...f.db,
            batch: async (statements: Array<{ statement: string; run(): Promise<unknown>; all(): Promise<unknown> }>) => {
                f.sql.exec('BEGIN');
                try {
                    const out = [];
                    for (const statement of statements) out.push(await (statement.statement.startsWith('SELECT') ? statement.all() : statement.run()));
                    f.sql.exec('COMMIT');
                    return out;
                } catch (e) {
                    f.sql.exec('ROLLBACK');
                    throw e;
                }
            },
        } as unknown as D1Database;
        const init = async () => {
            await f.bind('A', 'owner-one');
            await ensureScopedMemorySchema(f.db);
            f.sql.exec(LINE_DERIVED_PROVENANCE_DDL);
            f.sql.exec(LINE_DERIVED_DELETE_GATE_DDL);
            f.sql.exec(LINE_DERIVED_PROVENANCE_EVENT_INDEX);
            f.sql.exec(LINE_DERIVED_PROVENANCE_UPDATE_GUARD);
            f.sql.exec(LINE_DERIVED_VISIBILITY_DDL);
            return memoryBinding(await getBotConfig(f.db))!;
        };
        const env = { ...f.env, DB: db };
        const stamp = async (id: string, kind = 'user', target?: string, scope?: string) => {
            const config = await getBotConfig(f.db);
            f.sql.prepare(`INSERT OR REPLACE INTO line_inbox
                (id, user_id, event_type, message_type, event_timestamp_ms, target_id,
                 verified_kind, memory_scope, created_at, updated_at)
                VALUES (?, ?, 'message', 'text', 1, ?, ?, ?, 1, 1)`)
                .run(id, config.owner_user_id, target ?? config.owner_user_id,
                    kind, scope ?? await currentScope(env, config));
        };
        return { ...f, env, stamp, init };
    }

    it('routes only authenticated exact-source events and acknowledges only the same reversible intent', async () => {
        const f = derivedFixture();
        const binding = await f.init();
        await f.stamp('exact');
        await f.stamp('exact-group', 'group');
        const lineSourceScope = (await currentScope(f.env, await getBotConfig(f.db)))!;
        const protocol = 'line-derived-command-v1';
        const nonce = '01234567-89ab-4cde-8fab-0123456789ab';
        const nextNonce = '11234567-89ab-4cde-8fab-0123456789ab';
        const bindingVersion = await f.version();
        const call = (path: string, payload?: object, enabled = true, authorized = true) =>
            handleProactiveRequest(new Request('https://fixture.invalid/memory-sync' + path, {
                method: payload ? 'POST' : 'GET',
                headers: { ...(authorized ? { Authorization: 'Bearer fixture-token' } : {}), 'X-Memory-Binding': bindingVersion },
                body: payload && JSON.stringify(payload),
            }), f.env, enabled ? { testLineDerivedEventRoute: true } : {});
        const command = { protocol, lineSourceScope, eventId: 'exact', action: 'exclude', nonce, expectedRevision: 0 };
        const probe = '/binding?lineSourceScope=' + lineSourceScope;
        expect(await (await call(probe, undefined, false))!.json()).not.toHaveProperty('lineDerivedCommandProtocol');
        expect((await call('/line-event', command, false))?.status).toBe(404);
        expect(await (await call(probe))!.json()).toMatchObject({ lineDerivedCommandProtocol: protocol });
        expect((await call('/line-event', command, true, false))?.status).toBe(401);
        const status = '/line-event?eventId=exact&lineSourceScope=' + lineSourceScope;
        expect(await (await call(status))!.json()).toMatchObject({ excluded: false, revision: 0 });
        expect((await call('/line-event', { ...command, eventId: 'exact-group' }))?.status).toBe(409);
        expect((await call('/line-event', { ...command, lineSourceScope: '0'.repeat(64) }))?.status).toBe(409);
        expect((await call('/line-event', { ...command, content: 'not part of the contract' }))?.status).toBe(400);
        const response = await call('/line-event', command);
        expect(response?.headers.get('cache-control')).toBe('no-store');
        expect(await response!.json()).toEqual({ ok: true, protocol, lineSourceScope, eventId: 'exact', action: 'exclude', nonce, revision: 1 });
        expect((await call('/line-event', command))?.status).toBe(200);
        expect(await (await call(status))!.json()).toMatchObject({ excluded: true, revision: 1 });
        expect((await call('/line-event', { ...command, nonce: nextNonce }))?.status).toBe(409);
        expect((await call('/line-event', { ...command, nonce: nextNonce, action: 'restore', expectedRevision: 1 }))?.status).toBe(200);
        expect((await call('/line-event', command))?.status).toBe(409);
        expect(await (await call(status))!.json()).toMatchObject({ excluded: false, revision: 2 });
        const { expectedRevision: _, ...base } = command;
        const deletion = { ...base, action: 'delete' };
        expect((await call('/line-event', deletion))?.status).toBe(200);
        expect((await call('/line-event', deletion))?.status).toBe(200);
        expect(await writeLineDerivedItem(f.env, binding, 'exact', row('late'), 10)).toBe(false);
        const deletedState = { ok: true, protocol, lineSourceScope, eventId: 'exact', deleted: true };
        expect(await (await call(status))!.json()).toEqual(deletedState);
        f.sql.prepare("DELETE FROM line_inbox WHERE id = ?").run('exact');
        expect(await (await call(status))!.json()).toEqual(deletedState);
        expect((await call(status.replace('eventId=exact', 'eventId=exact-missing')))?.status).toBe(409);
        expect((await call(status.replace('eventId=exact', 'eventId=exact-group')))?.status).toBe(409);
        expect((await call('/line-event', { ...command, action: 'restore', expectedRevision: 2 }))?.status).toBe(409);
        await f.bind('A', 'owner-two');
        expect((await call(status))?.status).toBe(409);
        expect((await call('/line-event', deletion))?.status).toBe(409);
    });

    it('does not carry a reversible event decision into a new source scope with the same DB binding', async () => {
        const f = derivedFixture();
        const binding = await f.init();
        await f.stamp('event');
        const oldScope = (await currentScope(f.env, await getBotConfig(f.db)))!;
        const prior = { receiptScope: oldScope, nonce: 'old-command' };
        expect(await setLineDerivedVisibility(f.db, binding, 'event', true, 0, 20, prior))
            .toEqual({ status: 'applied', revision: 1 });
        f.env.LINE_MEMORY_GENERATION = 'replacement-installation';
        await f.stamp('event');
        const newScope = (await currentScope(f.env, await getBotConfig(f.db)))!;
        expect(newScope).not.toBe(oldScope);
        expect(await readLineDerivedVisibility(f.db, binding, 'event', { receiptScope: newScope }))
            .toEqual({ excluded: false, revision: 0 });
        expect(await writeLineDerivedItem(f.env, binding, 'event', row('current-item'), 30)).toBe(true);
        expect(await listScopedMemories(f.db, binding, undefined, true)).toMatchObject([{ id: 'current-item' }]);
        expect(await readLineDerivedVisibility(f.db, binding, 'event', prior)).toBeNull();
    });

    it('maps only fresh writes; similar IDs, conflicting events, and unknown historical rows remain unrelated', async () => {
        const f = derivedFixture();
        const scope = await f.init();
        await f.stamp('event');
        await f.stamp('event-other');
        expect(await writeScopedMemory(f.db, scope, row('historical'), 1)).toBe('upserted');
        expect(await writeLineDerivedItem(f.env, scope, 'event', row('historical'), 2)).toBe(false);
        expect(await writeLineDerivedItem(f.env, scope, 'event', row('shared'), 2)).toBe(true);
        expect(await writeLineDerivedItem(f.env, scope, 'event', row('second'), 3)).toBe(true);
        expect(await writeLineDerivedItem(f.env, scope, 'event-other', row('shared'), 3)).toBe(false);
        expect(await writeLineDerivedItem(f.env, scope, 'event-other', row('shared-extra'), 3)).toBe(true);
        expect(await listLineDerivedItemIds(f.db, scope, 'event')).toEqual(['second', 'shared']);
        expect(await listLineDerivedItemIds(f.db, scope, 'event-other')).toEqual(['shared-extra']);
        expect(await writeLineDerivedItem(f.env, scope, 'event', row('shared'), 9)).toBe(false);
        await f.bind('B', 'owner-two');
        const next = memoryBinding(await getBotConfig(f.db))!;
        expect(await listLineDerivedItemIds(f.db, scope, 'event')).toEqual([]);
        expect(await listLineDerivedItemIds(f.db, next, 'event')).toEqual([]);
        expect(await writeLineDerivedItem(f.env, scope, 'event', row('stale'), 9)).toBe(false);
        expect(await writeLineDerivedItem(f.env, next, 'event', row('shared'), 9)).toBe(false);
        await f.stamp('next-event');
        expect(await writeLineDerivedItem(f.env, next, 'next-event', row('shared'), 9)).toBe(true);
    });

    it('leaves neither an item nor a mapping after a write failure and never creates a missing historical mapping', async () => {
        const f = derivedFixture();
        const scope = await f.init();
        await f.stamp('event');
        f.onRun(statement => {
            if (statement.startsWith('INSERT INTO memory_items')) throw new Error('synthetic write failure');
        });
        await expect(writeLineDerivedItem(f.env, scope, 'event', row('retry'), 1)).rejects.toThrow('synthetic write failure');
        expect(await listLineDerivedItemIds(f.db, scope, 'event')).toEqual([]);
        expect(await listScopedMemories(f.db, scope)).toEqual([]);
        f.onRun(undefined);
        const v = await f.version();
        expect(await f.put(v, { id: 'retry', status: 'deleted' })).toMatchObject({ deleted: 1 });
        expect(await writeLineDerivedItem(f.env, scope, 'event', row('retry'), 2)).toBe(false);
        expect(await listLineDerivedItemIds(f.db, scope, 'event')).toEqual([]);
        expect(await listScopedMemories(f.db, scope)).toEqual([]);
    });

    it('filters the same exact IDs in active delta and context, and reports a restore without rewriting content', async () => {
        const f = derivedFixture();
        const scope = await f.init();
        await f.stamp('event');
        await f.stamp('event-other');
        await writeScopedMemory(f.db, scope, row('unknown'), 10);
        await writeLineDerivedItem(f.env, scope, 'event', row('shared'), 11);
        await writeLineDerivedItem(f.env, scope, 'event-other', row('shared-extra'), 12);
        const context = () => listScopedMemories<{id: string}>(f.db, scope, undefined, true);
        const delta = (since: number) => listScopedMemories<{id: string; updatedAt: number}>(f.db, scope,
            { since, limit: 50 }, true);
        expect((await delta(0)).map(r => r.id)).toEqual(['unknown', 'shared', 'shared-extra']);
        const receiptScope = (await currentScope(f.env, await getBotConfig(f.db)))!;
        await setLineDerivedVisibility(f.db, scope, 'event', true, 0, 20, { receiptScope, nonce: 'exclude-fixture' });
        expect((await context()).map(r => r.id)).toEqual(['shared-extra', 'unknown']);
        expect((await delta(0)).map(r => r.id)).toEqual(['unknown', 'shared-extra']);
        await setLineDerivedVisibility(f.db, scope, 'event', false, 1, 30, { receiptScope, nonce: 'restore-fixture' });
        expect((await context()).map(r => r.id)).toEqual(['shared', 'shared-extra', 'unknown']);
        expect(await delta(22)).toMatchObject([{ id: 'shared', updatedAt: 30 }]);
        expect(f.sql.prepare("SELECT updated_at FROM memory_items WHERE item_id = 'shared'").get())
            .toMatchObject({ updated_at: 11 });
        const version = await f.version();
        await f.put(version, { id: 'shared', status: 'deleted' });
        expect(await delta(22)).toEqual([]);
    });

    it('does not let an ordinary upsert overwrite an exactly mapped item, but leaves unrelated items writable', async () => {
        const f = derivedFixture();
        const scope = await f.init();
        await f.stamp('event');
        await writeLineDerivedItem(f.env, scope, 'event', row('shared'), 5);
        await writeScopedMemory(f.db, scope, row('shared-extra'), 5);
        const edit = (id: string) => ({ ...row(id), hash: 'new-hash', content: 'changed' });
        expect(await writeScopedMemory(f.db, scope, edit('shared'), 6)).toBe('skipped');
        expect(await writeScopedMemory(f.db, scope, edit('shared-extra'), 6)).toBe('updated');
        expect(await listScopedMemories(f.db, scope)).toMatchObject([
            { id: 'shared-extra', content: 'changed' }, { id: 'shared', content: 'derived-only test fixture' },
        ]);
    });

    it('permanently fences verified events before the first derivation and tombstones only exact surviving mappings', async () => {
        const f = derivedFixture();
        const binding = await f.init();
        const receipt = (await currentScope(f.env, await getBotConfig(f.db)))!;
        for (const id of ['early', 'existing', 'other']) await f.stamp(id);
        expect(await deleteVerifiedLineDerivedEvent(f.env, binding, 'fake', receipt, 5)).toBe(false);
        expect(await deleteVerifiedLineDerivedEvent(f.env, binding, 'early', receipt, 5)).toBe(true);
        expect(await writeLineDerivedItem(f.env, binding, 'early', row('brand-new-id'), 6)).toBe(false);
        expect(await listLineDerivedItemIds(f.db, binding, 'early')).toEqual([]);
        expect(await writeLineDerivedItem(f.env, binding, 'existing', row('same'), 6)).toBe(true);
        expect(await writeLineDerivedItem(f.env, binding, 'other', row('same-extra'), 6)).toBe(true);
        f.sql.prepare("DELETE FROM line_inbox WHERE id = 'existing'").run();
        expect(await deleteVerifiedLineDerivedEvent(f.env, binding, 'existing', 'wrong', 7)).toBe(false);
        expect(await deleteVerifiedLineDerivedEvent(f.env, binding, 'existing', receipt, 7)).toBe(true);
        expect(await deleteVerifiedLineDerivedEvent(f.env, binding, 'existing', receipt, 8)).toBe(true);
        expect(f.sql.prepare('SELECT id, deleted_at FROM memory_item_tombstones').all()).toEqual([{ id: 'same', deleted_at: 7 }]);
        expect(await listScopedMemories(f.db, binding)).toMatchObject([{ id: 'same-extra' }]);
        await f.bind('A', 'owner-two');
        const other = memoryBinding(await getBotConfig(f.db))!;
        expect(await deleteVerifiedLineDerivedEvent(f.env, other, 'other', receipt, 9)).toBe(false);
        await f.stamp('other-owner-event');
        expect(await writeLineDerivedItem(f.env, other, 'other-owner-event', row('same'), 10)).toBe(true);
    });

    it('rolls back the permanent event gate when exact item tombstoning fails', async () => {
        const f = derivedFixture();
        const binding = await f.init();
        await f.stamp('first');
        const receipt = (await currentScope(f.env, await getBotConfig(f.db)))!;
        await writeLineDerivedItem(f.env, binding, 'first', row('item'), 1);
        f.onRun(statement => {
            if (statement.startsWith('INSERT INTO memory_item_tombstones')) throw new Error('test batch failure');
        });
        await expect(deleteVerifiedLineDerivedEvent(f.env, binding, 'first', receipt, 2)).rejects.toThrow('test batch failure');
        expect(f.sql.prepare('SELECT * FROM line_derived_event_delete_gate').all()).toHaveLength(0);
        expect(await listScopedMemories(f.db, binding)).toMatchObject([{ id: 'item' }]);
    });

    it('T-53 rejects unverified, group, mismatched target, and old-generation source metadata inside the write', async () => {
        const f = derivedFixture();
        const scope = await f.init();
        await f.stamp('group', 'group');
        await f.stamp('target', 'user', 'another-target');
        await f.stamp('old-epoch', 'user', undefined, 'old-generation-scope');
        for (const id of ['missing', 'group', 'target', 'old-epoch']) {
            expect(await writeLineDerivedItem(f.env, scope, id, row(id), 1)).toBe(false);
            expect(await listLineDerivedItemIds(f.db, scope, id)).toEqual([]);
        }
        await f.stamp('in-race');
        f.onRun(statement => {
            if (statement.startsWith('INSERT INTO line_derived_memory_provenance')) {
                f.sql.prepare("UPDATE line_inbox SET memory_scope = NULL WHERE id = 'in-race'").run();
            }
        });
        expect(await writeLineDerivedItem(f.env, scope, 'in-race', row('in-race'), 1)).toBe(false);
        expect(await listScopedMemories(f.db, scope)).toEqual([]);
    });
});
