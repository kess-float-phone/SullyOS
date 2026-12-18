import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/line/src/index';
import { ensureSchema, insertOutbox, setBotConfigFields, type SqlExecutor } from '../worker/line/src/db';
import type { ExecutionContext, LineEnv } from '../worker/line/src/types';
import { DB } from './db';
import * as inbox from './lineReceipts';
import { currentScope } from '../worker/line/src/lineImportScope';
import { getBotConfig } from '../worker/line/src/db';
import { getLineImportCursor } from './lineOutboxImport';
import { syncLineMessages } from './lineSnapshot';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const now = 1_765_800_000_000;
const context: ExecutionContext = { waitUntil() {}, passThroughOnException() {} };

async function fixture(characterId: string, count: number) {
  const sqlite = new DatabaseSync(':memory:');
  const db: SqlExecutor = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      return {
        bind(...args: unknown[]) {
          // Exercise D1's bind limit even though the SQLite fixture allows more.
          if (args.length > 100) throw new Error('D1 bind limit: 100');
          const params = args as never[];
          return {
            async run() { return { success: true, meta: { changes: Number(stmt.run(...params).changes) } }; },
            async all<T>() { return { results: stmt.all(...params) as T[] }; },
            async first<T>() { return (stmt.get(...params) as T | undefined) ?? null; },
          };
        },
      };
    },
    async exec(sql) { sqlite.exec(sql); },
  };
  const config = { workerUrl: 'https://line-fixture.invalid', token: 'fixture-token', characterId, enabled: true };
  const env = { DB: db as unknown as LineEnv['DB'], LINE_WORKER_TOKEN: config.token, LINE_MEMORY_GENERATION: crypto.randomUUID() } as LineEnv;
  await ensureSchema(db);
  await setBotConfigFields(db, { character_id: characterId, owner_user_id:'fixture-owner' }, now);
  localStorage.setItem('sully_line_channel_v1',JSON.stringify(config));
  const scope = (await currentScope(env,await getBotConfig(db)))!;
  async function enqueue(n: number, createdAt = now) {
    await insertOutbox(db, {
      character_id: characterId, role: n % 2 === 0 ? 'assistant' : 'user',
      content: `fixture ${n}`, source: 'line', line_event_id: `event ${n}`,
      line_user_id: 'fixture-owner', created_at: createdAt,
    });
  }
  for (let n = 1; n <= count; n++) await enqueue(n);
  const fetchWorker = async (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), env, context);
  const pending = () => sqlite.prepare('SELECT id FROM line_sync_outbox WHERE synced = 0 ORDER BY id').all().map(row => row.id);
  const importCursor = () => getLineImportCursor(scope, characterId);
  const sync = () => syncLineMessages(config, characterId);
  const messages = () => inbox.receipts(characterId);
  const insertRow = (row: Parameters<typeof insertOutbox>[1]) => insertOutbox(db, row);
  return { enqueue, insertRow, fetchWorker, pending, importCursor, sync, messages, close: () => sqlite.close() };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('LINE transport: Worker route + SQLite outbox + App IndexedDB transactions', () => {
  it('GET without committing the first line is replayable; all 105 same-ms rows are imported before ACK', async () => {
    const f = await fixture('e2e-outbox-105', 105);
    try {
      const trace: string[] = [];
      const fetchWire = vi.fn(async (url: string, init?: RequestInit) => {
        const parsed = new URL(url);
        if (parsed.pathname.endsWith('/binding')) return f.fetchWorker(url,init);
        if (parsed.pathname.endsWith('/ack')) {
          const ids = (JSON.parse(String(init?.body)) as { ids: number[] }).ids;
          const inDb = await f.messages();
          expect(inDb.length).toBe(ids[ids.length - 1]);
          expect(f.pending()).toEqual(expect.arrayContaining(ids));
          trace.push(`ACK ${ids.length}`);
        } else {
          trace.push(`GET ${parsed.searchParams.get('cursor') ?? 'head'}`);
          expect(parsed.searchParams.get('since')).toBe(parsed.searchParams.has('cursor') ? null : '0');
        }
        return f.fetchWorker(url, init);
      });
      vi.stubGlobal('fetch', fetchWire);
      const save = vi.spyOn(inbox, 'receive').mockRejectedValueOnce(new Error('fixture: first insert aborted'));
      await expect(f.sync()).rejects.toThrow('first insert aborted');
      expect(await f.messages()).toHaveLength(0);
      expect(f.pending()).toHaveLength(105);
      expect(f.importCursor()).toBeNull();
      expect(trace).toEqual(['GET head']);
      save.mockRestore();

      // The next GET must still return the first row, even if old since state
      // would have excluded every row with this timestamp.
      localStorage.setItem('sully_line_sync_watermark_v1', JSON.stringify({ 'e2e-outbox-105': now }));
      expect(await f.sync()).toEqual({ pulled: 105, excluded: 105, saved: 105 });
      expect(trace.slice(1)).toEqual(['GET head', 'ACK 100', `GET ${now}:100`, 'ACK 5']);
      expect(f.pending()).toEqual([]);
      expect(f.importCursor()).toEqual({ createdAt: now, id: 105 });
      const stored = await f.messages();
      expect(new Set(stored.map(row=>row.outboxId)).size).toBe(105);
      expect(stored.every(row=>row.state==='excluded' && !row.text)).toBe(true);
      expect(await DB.getMessagesByCharId('e2e-outbox-105',true)).toHaveLength(0);

      // A late, older timestamp is delivered on the next sweep; checkpoint stays monotone.
      await f.enqueue(106, now - 1);
      expect(await f.sync()).toEqual({ pulled: 1, excluded: 1, saved: 1 });
      expect(f.importCursor()).toEqual({ createdAt: now, id: 105 });
      expect(f.pending()).toEqual([]);
    } finally { f.close(); }
  });

  it('replays after ACK never reached Worker, preserving one browser row and showing zero new writes', async () => {
    const f = await fixture('e2e-outbox-lost-ack', 1);
    try {
      let loseAck = true;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/ack') && loseAck) {
          loseAck = false;
          throw new Error('fixture: ACK request lost');
        }
        return f.fetchWorker(url, init);
      }));
      await expect(f.sync()).rejects.toThrow('ACK request lost');
      expect(await f.messages()).toHaveLength(1);
      expect(f.pending()).toEqual([1]);
      expect(f.importCursor()).toBeNull();
      expect(await f.sync()).toEqual({ pulled: 1, excluded: 1, saved: 0 });
      expect(await f.messages()).toHaveLength(1);
      expect(f.pending()).toEqual([]);
      expect(f.importCursor()).toEqual({ createdAt: now, id: 1 });
    } finally { f.close(); }
  });

  it('exactly 100 rows fetches an empty terminal page without resetting the checkpoint', async () => {
    const f = await fixture('e2e-outbox-full-page', 100);
    try {
      const wire = vi.fn(f.fetchWorker);
      vi.stubGlobal('fetch', wire);
      expect(await f.sync()).toEqual({ pulled: 100, excluded: 100, saved: 100 });
      expect(wire.mock.calls.map(([url]) => new URL(url).searchParams.get('cursor'))).toEqual([null, null, null, `${now}:100`]);
      expect(f.pending()).toEqual([]);
      expect(f.importCursor()).toEqual({ createdAt: now, id: 100 });
    } finally { f.close(); }
  });

  it('T-01-1：角色在 LINE 上加的日程，同步後進時光契約、私聊留 LINE 系統提示；重播不重加', async () => {
    const characterId = 'e2e-native-action';
    const f = await fixture(characterId, 0);
    try {
      await DB.saveCharacter({ id: characterId, name: '夏以晝' } as never);
      const base = { character_id: characterId, source: 'line', line_user_id: 'fixture-owner', verified_kind: 'user' };
      await f.insertRow({ ...base, role: 'user', content: '下個月九號去看海', line_event_id: 'ev-sea', created_at: now });
      await f.insertRow({ ...base, role: 'assistant', content: '好，那天去看海。', line_event_id: 'ev-sea', created_at: now + 1,
        native_actions: JSON.stringify([{ type: 'add_event', title: '一起看海', date: '2027-01-09' }]) });
      let loseAck = true;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/ack') && loseAck) { loseAck = false; throw new Error('fixture: ACK request lost'); }
        return f.fetchWorker(url, init);
      }));
      await expect(f.sync()).rejects.toThrow('ACK request lost');
      const events = (await DB.getAllAnniversaries()).filter(a => a.charId === characterId);
      expect(events).toEqual([expect.objectContaining({ title: '一起看海', date: '2027-01-09' })]);
      const notes = (await DB.getMessagesByCharId(characterId)).filter(m => m.role === 'system');
      expect(notes).toEqual([expect.objectContaining({ content: '[系统: 夏以晝 新增了日程 "一起看海" (2027-01-09)]' })]);
      expect(notes[0].metadata).toMatchObject({ source: 'line' });
      // ACK 沒到 Worker，下一輪整批重播：收據已在，不重加、不重留提示。
      expect(f.pending()).toHaveLength(2);
      await f.sync();
      expect(f.pending()).toEqual([]);
      expect((await DB.getMessagesByCharId(characterId)).filter(m => m.role === 'system')).toHaveLength(1);
      expect((await DB.getAllAnniversaries()).filter(a => a.charId === characterId)).toHaveLength(1);
    } finally {
      f.close();
    }
  });

  async function nativeFixture(characterId: string, date: string) {
    const f = await fixture(characterId, 0);
    await DB.saveCharacter({ id: characterId, name: '夏以晝' } as never);
    const base = { character_id: characterId, source: 'line', line_user_id: 'fixture-owner', verified_kind: 'user' };
    await f.insertRow({ ...base, role: 'user', content: '那天去看海', line_event_id: 'ev-sea', created_at: now });
    await f.insertRow({ ...base, role: 'assistant', content: '好，那天去看海。', line_event_id: 'ev-sea', created_at: now + 1,
      native_actions: JSON.stringify([{ type: 'add_event', title: '一起看海', date }]) });
    vi.stubGlobal('fetch', vi.fn(f.fetchWorker));
    const events = async () => (await DB.getAllAnniversaries()).filter(a => a.charId === characterId);
    const notes = async () => (await DB.getMessagesByCharId(characterId)).filter(m => m.role === 'system');
    return { ...f, events, notes };
  }

  it('T-01-1：日程存檔前失敗不確認收件，重播補上日程與提示，各一份', async () => {
    const f = await nativeFixture('e2e-native-event-fail', '2027-01-09');
    try {
      const write = vi.spyOn(DB, 'addChatCalendarEvent').mockRejectedValueOnce(new Error('fixture: calendar write failed'));
      await expect(f.sync()).rejects.toThrow('沒存進時光契約');
      expect(f.pending()).toHaveLength(2);
      expect(await f.events()).toEqual([]);
      expect(await f.notes()).toEqual([]);
      write.mockRestore();
      await f.sync();
      expect(f.pending()).toEqual([]);
      expect(await f.events()).toEqual([expect.objectContaining({ title: '一起看海', date: '2027-01-09' })]);
      expect(await f.notes()).toEqual([expect.objectContaining({ content: '[系统: 夏以晝 新增了日程 "一起看海" (2027-01-09)]' })]);
      await f.sync();
      expect(await f.events()).toHaveLength(1);
      expect(await f.notes()).toHaveLength(1);
    } finally { f.close(); }
  });

  it('T-01-1：帶時刻的約定已存、提示沒存，重播只補提示，不重加也不蓋掉她已處理的約定', async () => {
    const f = await nativeFixture('e2e-native-note-fail', '2030-01-09 19:30');
    try {
      const save = vi.spyOn(DB, 'saveMessage').mockRejectedValueOnce(new Error('fixture: note write failed'));
      await expect(f.sync()).rejects.toThrow('沒存進時光契約');
      expect(f.pending()).toHaveLength(2);
      const [proposal] = await f.events();
      expect(proposal).toMatchObject({ title: '一起看海', proposedAppointment: expect.objectContaining({ activity: '一起看海' }) });
      expect(await f.notes()).toEqual([]);
      save.mockRestore();
      // 重播前她已在時光契約處理了這則約定提議。
      const handled = { ...proposal, proposedAppointment: undefined };
      await DB.saveAnniversary(handled);
      await f.sync();
      expect(f.pending()).toEqual([]);
      expect(await f.events()).toEqual([expect.objectContaining({ id: proposal.id, proposedAppointment: undefined })]);
      const notes = await f.notes();
      expect(notes).toHaveLength(1);
      expect(notes[0].content).toContain('提议在');
      expect(notes[0].metadata).toMatchObject({ source: 'line' });
    } finally { f.close(); }
  });

  it('T-01-1：失敗後她刪了那則回覆，重播不補做', async () => {
    const f = await nativeFixture('e2e-native-deleted', '2027-01-09');
    try {
      const write = vi.spyOn(DB, 'addChatCalendarEvent').mockRejectedValueOnce(new Error('fixture: calendar write failed'));
      await expect(f.sync()).rejects.toThrow('沒存進時光契約');
      write.mockRestore();
      const reply = (await f.messages()).find(r => r.role === 'assistant')!;
      await inbox.removeLineMemoryReceipt(reply);
      await f.sync();
      expect(f.pending()).toEqual([]);
      expect(await f.events()).toEqual([]);
      expect(await f.notes()).toEqual([]);
    } finally { f.close(); }
  });
});
