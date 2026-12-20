import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import worker, { processInboxRow } from './index';
import { requestLinePush } from './proactive';
import { deriveActivityScope, ensureActivitySchema, prepareActivityPublication, readActivityFacts } from './activity-store';
import { claimInboxById, ensureSchema, getInboxById, insertInboxIgnore, insertOutbox, markInbox, putSnapshot, setBotConfigFields, type InboxRow, type SqlExecutor } from './db';
import { writeLineProvider } from './provider';
import { withoutSchemaChanges } from './schemaGuard';
import type { ExecutionContext, LineEnv, LineSnapshot } from './types';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const date = '2026-12-16';
const at = (hhmm: string) => Date.parse(`${date}T${hhmm}:00+08:00`);
const owner = 'Ufixture-owner';
const group = 'Cfixture-group';
const char = 'fixture-role';
const context: ExecutionContext = { waitUntil() {}, passThroughOnException() {} };
const begin = '剛沖完澡出來。';
const done = '復測報告也看完了。';

const oldActivityTables = [
  `CREATE TABLE role_activity_v1 (scope TEXT NOT NULL, emission_id TEXT NOT NULL, origin TEXT NOT NULL,
    kind TEXT NOT NULL, occurred_at INTEGER NOT NULL, PRIMARY KEY (scope, emission_id, kind))`,
  'CREATE TABLE role_activity_lease_v1 (scope TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL)',
];

/** protectedSchema：正式 D1 的情況——活動表沒有 phase／until_at，而且 Worker 不得改結構。 */
async function setup(envOverrides: Partial<LineEnv> = {}, protectedSchema = false) {
  const sqlite = new DatabaseSync(':memory:');
  const db: SqlExecutor = {
    prepare(sql) {
      const prepared = sqlite.prepare(sql);
      return { bind(...params: unknown[]) {
        return {
          async run() { return { success: true, meta: { changes: Number(prepared.run(...params as never[]).changes) } }; },
          async all<T>() { return { results: prepared.all(...params as never[]) as T[] }; },
          async first<T>() { return (prepared.get(...params as never[]) as T | undefined) ?? null; },
        };
      } };
    },
  };
  const env: LineEnv = {
    DB: db as LineEnv['DB'], LINE_WORKER_TOKEN: 'local-fixture-token', LINE_CHANNEL_ACCESS_TOKEN: 'fixture-line-token',
    LINE_OWNER_USER_ID: owner, LINE_PROVIDER_ENCRYPTION_KEY: btoa('01234567890123456789012345678901'),
    LINE_PROVIDER_ALLOWED_ORIGINS: 'https://juziqishui.org', LINE_ACTIVITY_ENABLED: 'true',
    LINE_SCHEMA_CHANGES: 'allow',
    LINE_ACTIVITY_GROUP_IDS: group, LINE_ACTIVITY_GROUP_PERSONA: 'PUBLIC-CHARACTER-FIXTURE',
    ...envOverrides,
  };
  await ensureSchema(db);
  await setBotConfigFields(db, { character_id: char }, at('09:00'));
  // BYOK：生成與發送前都要讀 sealed provider；沒有它 callLineChat 會直接拒絕。
  await writeLineProvider(env, char, { baseUrl: 'https://juziqishui.org/v1', apiKey: 'fixture-provider-key', model: '[热红酒]gemini-3.1-pro-preview' });
  await putSnapshot(db, {
    version: 1, characterId: char, snapshotVersion: 1, uploadedAt: at('09:00'),
    char: { id: char, name: '角色', systemPrompt: 'CHARACTER-VOICE-FIXTURE', description: 'PRIVATE-NICKNAME-FIXTURE',
      impression: { personality_core: { summary: 'PRIVATE-IMPRESSION-FIXTURE' } },
      refinedMemories: { '2026-11': 'PRIVATE-MEMORY-FIXTURE' }, selfInsights: ['PRIVATE-INSIGHT-FIXTURE'] },
    scheduleText: 'SCHEDULE-FIXTURE', innerState: 'PRIVATE-INNER-FIXTURE', recallSummary: 'PRIVATE-RECALL-FIXTURE',
    anniversaryHint: 'PRIVATE-ANNIVERSARY-FIXTURE', weatherText: { text: 'PRIVATE-WEATHER-FIXTURE', fetchedAt: at('09:00'), expiresAt: at('23:00') },
    user: { name: 'PRIVATE-OWNER-FIXTURE' }, deviceTimeZone: 'Asia/Taipei',
    recentMessages: [{ role: 'assistant', content: 'PRIVATE-SNAPSHOT-FIXTURE' }],
    // A legacy D1 row from before T-59 may still carry location text.
    locationContext: 'PRIVATE-LOCATION-FIXTURE',
  } as LineSnapshot, at('09:00'));
  if (protectedSchema) {
    for (const ddl of oldActivityTables) sqlite.exec(ddl);
    delete env.LINE_SCHEMA_CHANGES;
    env.DB = withoutSchemaChanges(env.DB);
  }
  const guardLogs: string[] = [];
  const prompts: string[] = [], sent: { to: string; text: string }[] = [];
  const requests: Array<Array<{ role: string; content: unknown }>> = [];
  async function process(id: string, hhmm: string, source: 'user' | 'group', answer: string | ((prompt: string) => string),
    opts: { groupId?: string; legacyTarget?: boolean; pushFail?: boolean; beforeSend?: () => Promise<void>; stage?: 'sending'|'generated'; persisted?: string; scope?: string } = {}) {
    const raw = { source: source === 'user' ? { type: 'user', userId: owner }
      : { type: 'group', userId: owner, groupId: opts.groupId ?? group } };
    const row: InboxRow = {
      id, user_id: owner, reply_token: null,
      event_type: 'message', message_type: 'text', message_text: '合成輸入',
      media_id: null, share_url: null, event_timestamp_ms: at(hhmm) - 60_000,
      status: 'pending', payload: JSON.stringify(raw), reply_attempts: 0,
      result_note: null, mark_as_read_token: null, read_at: null, read_attempts: 0,
      read_error: null, created_at: at(hhmm), updated_at: at(hhmm),
      stage: opts.stage ?? 'pending', claim_id: null, claim_expires_at: null, generated_reply: opts.persisted ?? null,
      push_retry_key: null, burst_id: null, sender_name: null,
      target_id: source === 'user' || opts.legacyTarget ? owner : opts.groupId ?? group,
      ...(opts.scope ? { verified_kind: source, memory_scope: opts.scope } : {}),
    };
    await insertInboxIgnore(db, row);
    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const body = JSON.parse(String(init?.body));
      if (url.pathname.endsWith('/chat/completions')) {
        prompts.push(body.messages[0].content);
        requests.push(body.messages);
        return Response.json({ choices: [{ message: { content: typeof answer === 'function' ? answer(body.messages[0].content) : answer } }] });
      }
      if (url.pathname === '/v2/bot/message/push') {
        await opts.beforeSend?.();
        if (opts.pushFail) return new Response('fixture send failed', { status: 500 });
        sent.push({ to: body.to, text: body.messages.map((m: { text: string }) => m.text).join('\n') });
        return Response.json({});
      }
      throw new Error('Unexpected external call in fixture');
    };
    const claimed = await claimInboxById(db, row.id, at(hhmm));
    if (!claimed) throw new Error('fixture could not claim row');
    const result = await processInboxRow(env, claimed, {
      now: () => at(hhmm), fetchFn, retryDelays: [], log: stage => { if (stage === 'activity_final_guard') guardLogs.push(id); },
    });
    await markInbox(db, row.id, result.ok ? 'done' : 'pending', result.note, at(hhmm), false, claimed.claim_id);
    return result;
  }
  const request = (path: string, body?: unknown, authorized = true) => worker.fetch(
    new Request(`https://fixture.invalid${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: authorized ? { Authorization: 'Bearer local-fixture-token', 'Content-Type': 'application/json' } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env, context,
  );
  return { db, sqlite, process, request, prompts, requests, sent, env, guardLogs };
}

describe('LINE Worker activity continuity, production entrypoint with isolated SQL + mock LINE/LLM', () => {
  it('10:58 group shower + 11:05 report completed → 11:19 DM cannot repeat either contradiction', async () => {
    const f = await setup();
    try {
      expect((await f.process('a', '10:58', 'group', begin)).ok).toBe(true);
      expect((await f.process('b', '11:05', 'group', done)).ok).toBe(true);
      expect((await f.process('c', '11:19', 'user',
        '剛洗完熱水澡出來。我先看眼手邊的復測報告。你慢慢說，我在聽。')).ok).toBe(true);
      expect(f.sent[2].text).toBe('你慢慢說，我在聽。');
      expect(f.guardLogs).toEqual(['c']);
      expect(f.sent.map(s => s.to)).toEqual([group, group, owner]);
      expect(f.prompts[1]).toContain('10:58');
      expect(f.prompts[2]).toMatch(/10:58.*洗完澡/u);
      expect(f.prompts[2]).toMatch(/11:05.*看完復測報告/u);
      expect(f.prompts[0]).toContain('PUBLIC-CHARACTER-FIXTURE');
      // 群組跟私聊是同一個人：角色設定與日程要在，私人內容一項都不能進去。
      expect(f.prompts[0]).toContain('CHARACTER-VOICE-FIXTURE');
      expect(f.prompts[0]).toContain('SCHEDULE-FIXTURE');
      expect(f.prompts[0]).toContain('日程沒寫的聚餐');
      expect(JSON.stringify(f.requests[0])).not.toContain('PRIVATE-');
      const outbox = f.sqlite.prepare('SELECT content FROM line_sync_outbox ORDER BY id').all();
      expect(outbox.map(r => r.content)).toEqual(['合成輸入', '你慢慢說，我在聽。']);
      expect(f.sqlite.prepare('SELECT kind, origin FROM role_activity_v1 ORDER BY occurred_at').all())
        .toEqual([{ kind: 'shower', origin: 'line_group' }, { kind: 'retest_report', origin: 'line_group' }]);
    } finally { f.sqlite.close(); }
  });

  it('gives the group prompt that group\'s own recent turns only: no DM, no other group, nothing older than a day', async () => {
    const f = await setup({ LINE_ACTIVITY_GROUP_IDS: `${group},Cother` });
    try {
      await f.process('g1', '09:30', 'group', '第一句群回覆。');
      await f.process('d1', '09:40', 'user', '私訊回覆不外流。');
      await f.process('o1', '09:50', 'group', '別群的回覆。', { groupId: 'Cother' });
      f.sqlite.prepare("INSERT INTO line_inbox (id,user_id,event_type,message_type,message_text,event_timestamp_ms,status,target_id,sender_name,created_at,updated_at) VALUES ('old','Ufriend','message','text','前天的話',?,'done',?,'阿明',0,0),('pal','Ufriend','message','text','朋友剛說的話',?,'done',?,'阿明',0,0)")
        .run(at('10:00') - 2 * 86_400_000, group, at('09:55'), group);
      await f.process('g2', '10:00', 'group', '接得上。');
      const turns = f.requests.at(-1)!.slice(1);
      expect(turns.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'user']);
      expect(turns[1].content).toBe('第一句群回覆。');
      expect(turns[2].content).toBe('阿明：朋友剛說的話');
      expect(JSON.stringify(f.requests.at(-1))).not.toMatch(/私訊回覆不外流|別群的回覆|前天的話/);
    } finally { f.sqlite.close(); }
  });

  it('passes both completed facts into generation first, so a context-aware stub never needs the guard', async () => {
    const f = await setup();
    try {
      await f.process('gen-shower', '10:58', 'group', begin);
      await f.process('gen-report', '11:05', 'group', done);
      let calls = 0;
      const result = await f.process('gen-dm', '11:19', 'user', prompt => {
        calls++;
        expect(prompt).toMatch(/10:58（LINE 群組）.*洗完澡/u);
        expect(prompt).toMatch(/11:05（LINE 群組）.*看完復測報告/u);
        expect(prompt).toContain('生成正文前先對照');
        return '報告剛才已看完。我晚點再確認一下數字。';
      });
      expect(result.ok).toBe(true);
      expect(calls).toBe(1);
      expect(f.guardLogs).toEqual([]);
      expect(f.sent.at(-1)?.text).toBe('報告剛才已看完。我晚點再確認一下數字。');
    } finally { f.sqlite.close(); }
  });

  it('does not expose private activities to a group prompt but still blocks contradictions at send', async () => {
    const f = await setup();
    try {
      await f.process('private', '10:58', 'user', begin);
      await f.process('public', '11:19', 'group', '我剛洗完熱水澡出來。先聊正事。');
      expect(f.prompts[1]).not.toMatch(/10:58|PRIVATE-/);
      expect(f.sent[1]).toEqual({ to: group, text: '先聊正事。' });
      await f.process('unauthorized', '11:25', 'group', '不能送出。', { groupId: 'Cother' });
      expect(f.sent).toHaveLength(2);
      expect(f.prompts).toHaveLength(2);
    } finally { f.sqlite.close(); }
  });

  it('only projects proven owner DM history to App sync; legacy group and missing source stay out', async () => {
    const f = await setup();
    try {
      await f.process('history-group', '10:58', 'group', '群組內容不可匯回。');
      for (const id of ['history-group', 'unknown-old-event']) await insertOutbox(f.db, {
        character_id: char, role: 'assistant', content: '未核實歷史', source: 'line',
        line_event_id: id, line_user_id: owner, created_at: at('10:58'),
      });
      await f.process('history-dm', '11:05', 'user', '一對一已送達。');
      await f.process('history-dm-next', '11:19', 'user', '延續。');
      const res = await f.request('/line-sync?characterId=' + char);
      const page = await res.json() as { messages: Array<{ content: string; outboxId?: number }> };
      expect(page).toMatchObject({
        messages: [
          { content: '合成輸入' }, { content: '一對一已送達。' },
          { content: '合成輸入' }, { content: '延續。' },
        ],
      });
      const ids = page.messages.flatMap(item => item.outboxId ? [item.outboxId] : []);
      if (ids.length) {
        expect((await f.request('/line-sync/ack', { characterId: char, ids })).status).toBe(200);
      }
      const pending = f.sqlite.prepare('SELECT count(*) AS n FROM line_sync_outbox WHERE synced = 0').get();
      expect(pending?.n).toBe(2);
      expect(await (await f.request('/line-sync?characterId=some-other-character')).json()).toMatchObject({ error: expect.any(String) });
    } finally { f.sqlite.close(); }
  });

  it('does not record an unsent reply; serializes the send boundary across LINE destinations', async () => {
    const f = await setup();
    try {
      expect((await f.process('failed', '10:45', 'group', begin, { pushFail: true })).ok).toBe(false);
      expect(f.sqlite.prepare('SELECT count(*) AS n FROM role_activity_v1').get()?.n).toBe(0);
      let ready!: () => void, release!: () => void;
      const started = new Promise<void>(resolve => { ready = resolve; });
      const blocked = new Promise<void>(resolve => { release = resolve; });
      const first = f.process('in-flight', '10:58', 'group', begin, {
        beforeSend: async () => { ready(); await blocked; },
      });
      await started;
      let attempt: Awaited<ReturnType<typeof f.process>>;
      try {
        attempt = await f.process('concurrent', '10:59', 'user', '我剛洗完澡出來。');
      } finally { release(); }
      expect((await first).ok).toBe(true);
      expect(attempt!).toMatchObject({ ok: false, deferred: true });
      expect((await f.process('concurrent', '11:19', 'user', '我剛洗完澡出來。')).ok).toBe(true);
      expect(f.sent.map(row => row.text)).toEqual([begin, '嗯，我在。你接著說。']);
    } finally { f.sqlite.close(); }
  });

  it('keeps deployed Push routing and does not guess a migrated group target from the sender', async () => {
    const f = await setup();
    try {
      expect((await f.process('old-target', '10:58', 'group', begin, { legacyTarget: true })).ok).toBe(true);
      expect(f.sent[0].to).toBe(group);
      expect((await f.process('recover-generated', '11:19', 'user', '<not regenerated>', {
        stage: 'generated', persisted: '我剛洗完澡出來。還有件事要聊。',
      })).ok).toBe(true);
      expect(f.sent[1].text).toBe('還有件事要聊。');
      expect(f.prompts).toHaveLength(1);
      const conflict = await f.process('recover-uncertain', '11:20', 'user', '<not regenerated>', {
        stage: 'sending', persisted: '我剛洗完澡出來。',
      });
      expect(conflict).toMatchObject({ ok: false });
      expect(f.sent).toHaveLength(2);
    } finally { f.sqlite.close(); }
  });

  it('explicit owner Push rejects contradictory text rather than silently rewriting it', async () => {
    const f = await setup();
    try {
      await f.process('group-prior', '10:58', 'group', begin);
      const fetchFn: typeof fetch = async () => { throw new Error('must not call provider'); };
      const result = await requestLinePush(f.env, { text: '我又洗完澡從浴室出來。', idempotencyKey: 'manual-fixture' },
        { now: () => at('11:19'), fetchFn });
      expect(result).toMatchObject({ ok: false, status: 409, code: 'activity_conflict' });
    } finally { f.sqlite.close(); }
  });

  it('Threads hook records only after a simulated provider confirms, without enabling publication', async () => {
    const f = await setup();
    try {
      await f.process('owner-prior', '10:58', 'user', begin);
      const scope = await deriveActivityScope(owner, char);
      const blocked = await prepareActivityPublication(f.db, {
        scope, origin: 'threads_post', emissionId: 'threads-fake-only', draft: begin, now: () => at('11:10'), neutral: '',
      });
      expect(blocked?.text).toBe('');
      await blocked?.close();
      const confirmed = await prepareActivityPublication(f.db, {
        scope, origin: 'threads_reply', emissionId: 'threads-fake-confirmed', draft: done, now: () => at('11:11'), neutral: '',
      });
      expect(confirmed?.text).toBe(done);
      await confirmed?.confirm(); // Stubbed provider response: no real external publication.
      await confirmed?.close();
      await f.process('owner-later', '11:19', 'user', '我先看眼手邊的復測報告。先說別的。');
      expect(f.sent.at(-1)?.text).toBe('先說別的。');
    } finally { f.sqlite.close(); }
  });

  it('App exchange authenticates the owner, rejects raw payload/origin, and is idempotent', async () => {
    const f = await setup();
    try {
      const path = `/line-activity?characterId=${char}`;
      expect((await f.request(path, undefined, false)).status).toBe(401);
      expect((await f.request('/line-activity?characterId=other')).status).toBe(403);
      expect((await f.request(path, { characterId: char, emissionId: 'app-fake', kinds: ['shower'], text: 'raw' })).status).toBe(400);
      expect((await f.request(path, { characterId: char, emissionId: 'app-fake', kinds: ['shower'], origin: 'threads_post' })).status).toBe(400);
      const body = { characterId: char, emissionId: 'app-fake', kinds: ['retest_report'] };
      expect((await f.request(path, body)).status).toBe(200);
      expect((await f.request(path, body)).status).toBe(200);
      const got = await f.request(path);
      expect(got.headers.get('Cache-Control')).toBe('no-store');
      expect(await got.json()).toEqual({ ok: true, facts: [{ kind: 'retest_report', origin: 'app_private', at: expect.any(Number) }] });
      f.env.LINE_OWNER_USER_ID = 'Ualternate-owner';
      expect(await (await f.request(path)).json()).toEqual({ ok: true, facts: [] });
    } finally { f.sqlite.close(); }
  });

  it('T-57: App POST accepts startingKinds as app_private in-progress; Threads origin/raw still rejected', async () => {
    const f = await setup();
    try {
      const path = `/line-activity?characterId=${char}`;
      // 使用者 Threads 貼文不能借 App 端點冒記：origin 自帶整包拒收。
      expect((await f.request(path, { characterId: char, emissionId: 'threads-user', kinds: [], startingKinds: ['shower'], origin: 'threads_post' })).status).toBe(400);
      expect((await f.request(path, { characterId: char, emissionId: 'app-bad', kinds: [], startingKinds: ['nap'] })).status).toBe(400);
      expect((await f.request(path, { characterId: char, emissionId: 'app-empty', kinds: [], startingKinds: [] })).status).toBe(400);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(at('22:00'));
      const body = { characterId: char, emissionId: 'app-starting', kinds: [], startingKinds: ['shower'] };
      expect((await f.request(path, body)).status).toBe(200);
      expect((await f.request(path, body)).status).toBe(200); // 冪等重送
      const got = await (await f.request(path)).json() as { facts: unknown[] };
      vi.useRealTimers();
      expect(got.facts).toEqual([
        { kind: 'shower', origin: 'app_private', at: at('22:00'), phase: 'starting', until: at('22:30') },
      ]);
      expect(f.sqlite.prepare('SELECT kind, origin, phase, until_at FROM role_activity_v1').all())
        .toEqual([{ kind: 'shower', origin: 'app_private', phase: 'starting', until_at: at('22:30') }]);
      // 同一則也說做完：只記完成，不留進行中。
      expect((await f.request(path, { characterId: char, emissionId: 'app-both', kinds: ['meal'], startingKinds: ['meal'] })).status).toBe(200);
      expect(f.sqlite.prepare("SELECT phase, until_at FROM role_activity_v1 WHERE kind = 'meal'").all())
        .toEqual([{ phase: 'complete', until_at: null }]);
    } finally { vi.useRealTimers(); f.sqlite.close(); }
  });

  describe('T-56: an activity the role says it is starting stays known until it expires', () => {
    const shower = /你現在還在洗澡（預計到 [^）]*(\d\d:\d\d)）/u;

    it('"先去洗澡" in LINE DM: the next turn, a group and the App still know; the constraint ends on expiry', async () => {
      const f = await setup();
      try {
        expect((await f.process('s1', '22:00', 'user', '好，我先去洗澡。')).ok).toBe(true);
        expect(f.sqlite.prepare('SELECT kind, origin, phase, until_at FROM role_activity_v1').all())
          .toEqual([{ kind: 'shower', origin: 'line_dm', phase: 'starting', until_at: at('22:30') }]);
        await f.process('s2', '22:10', 'user', '嗯。');
        expect(f.prompts.at(-1)!.match(shower)?.[1]).toBe('22:30');
        await f.process('s3', '22:12', 'group', '嗯。');
        expect(f.prompts.at(-1)!).toContain('本輪不要寫「正要去洗澡」');
        expect(f.prompts.at(-1)!).not.toMatch(/22:00|22:30|還在洗澡/u);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(at('22:12'));
        const app = await (await f.request(`/line-activity?characterId=${char}`)).json() as { facts: unknown[] };
        vi.useRealTimers();
        expect(app.facts).toEqual([{ kind: 'shower', origin: 'line_dm', at: at('22:00'), phase: 'starting', until: at('22:30') }]);
        await f.process('s4', '22:31', 'user', '嗯。');
        expect(f.prompts.at(-1)!).not.toContain('你現在還在洗澡');
      } finally { vi.useRealTimers(); f.sqlite.close(); }
    });

    it('works the same on a protected table without the phase columns, and never touches the schema', async () => {
      const f = await setup({}, true);
      const schema = () => f.sqlite.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
      const before = schema();
      try {
        await f.process('p1', '21:50', 'user', '我剛吃完飯。');
        await f.process('p2', '22:00', 'user', '好，我先去洗澡。');
        expect(f.sqlite.prepare('SELECT * FROM role_activity_v1 ORDER BY occurred_at').all().map(r => r.kind))
          .toEqual(['meal', `shower:starting:${at('22:30')}`]);
        await f.process('p3', '22:10', 'user', '我先去洗個澡。你慢慢說。');
        expect(f.prompts.at(-1)!.match(shower)?.[1]).toBe('22:30');
        expect(f.sent.at(-1)!.text).toBe('你慢慢說。');
        await f.process('p4', '22:20', 'user', '洗完澡了。');
        await f.process('p5', '22:22', 'user', '嗯。');
        expect(f.prompts.at(-1)!).not.toContain('你現在還在洗澡');
        expect(schema()).toEqual(before);
      } finally { f.sqlite.close(); }
    });

    it('saying it again while still in progress is dropped before sending; finishing it ends the constraint', async () => {
      const f = await setup();
      try {
        await f.process('r1', '22:00', 'user', '我先去洗澡。');
        await f.process('r2', '22:05', 'user', '我先去洗個澡。你慢慢說。');
        expect(f.sent.at(-1)!.text).toBe('你慢慢說。');
        await f.process('r3', '22:20', 'user', '洗完澡了。');
        await f.process('r4', '22:22', 'user', '嗯。');
        expect(f.prompts.at(-1)!).not.toContain('你現在還在洗澡');
        expect(f.prompts.at(-1)!).toMatch(/22:20（LINE 私訊）　洗完澡/u);
      } finally { f.sqlite.close(); }
    });

    it('the expiry follows the native schedule from the snapshot', async () => {
      const f = await setup();
      try {
        await putSnapshot(f.db, {
          version: 1, characterId: char, snapshotVersion: 2, uploadedAt: at('21:00'),
          char: { id: char, name: '角色', systemPrompt: 'P' }, user: { name: 'O' }, recentMessages: [], deviceTimeZone: 'Asia/Taipei',
          scheduleBoundaries: [at('21:00'), at('22:20'), at('23:00')],
        } satisfies LineSnapshot, at('21:00'));
        await f.process('n1', '22:00', 'user', '我先去洗澡。');
        await f.process('n2', '22:10', 'user', '嗯。');
        expect(f.prompts.at(-1)!.match(shower)?.[1]).toBe('22:20');
      } finally { f.sqlite.close(); }
    });

    it('an existing role_activity_v1 table gains the phase columns; old rows read as completed', async () => {
      const sqlite = new DatabaseSync(':memory:');
      sqlite.exec(`CREATE TABLE role_activity_v1 (scope TEXT NOT NULL, emission_id TEXT NOT NULL, origin TEXT NOT NULL,
        kind TEXT NOT NULL, occurred_at INTEGER NOT NULL, PRIMARY KEY (scope, emission_id, kind))`);
      sqlite.prepare('INSERT INTO role_activity_v1 VALUES (?, ?, ?, ?, ?)').run('s', 'e', 'line_dm', 'meal', at('12:00'));
      const db: SqlExecutor = { prepare(sql) { const p = sqlite.prepare(sql); return { bind(...args: unknown[]) { return {
        async run() { return { success: true, meta: { changes: Number(p.run(...args as never[]).changes) } }; },
        async all<T>() { return { results: p.all(...args as never[]) as T[] }; },
        async first<T>() { return (p.get(...args as never[]) as T | undefined) ?? null; },
      }; } }; } };
      try {
        await ensureActivitySchema(db);
        expect(await readActivityFacts(db, 's', at('12:30'))).toEqual([{ kind: 'meal', origin: 'line_dm', at: at('12:00') }]);
      } finally { sqlite.close(); }
    });
  });

  describe('owner 1:1 continuity reads verified LINE history whatever the activity flag', () => {
    const turns = (f: Awaited<ReturnType<typeof setup>>) =>
      f.requests.at(-1)!.slice(1).map(m => String(m.content)).join('\n');

    it('activity off: an hour later the DM prompt still carries the earlier owner turn', async () => {
      const f = await setup({ LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await f.process('k1', '12:11', 'user', '鑰匙放管理室給同事了。');
        await f.process('k2', '13:11', 'user', '在管理室。');
        expect(turns(f)).toContain('鑰匙放管理室給同事了。');
        expect(turns(f)).not.toContain('PRIVATE-SNAPSHOT-FIXTURE');
      } finally { f.sqlite.close(); }
    });

    it('cutover set: rows after it are carried, rows before it never come back', async () => {
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('12:30')) });
      try {
        await f.process('c1', '12:11', 'user', '這句在分界之前。');
        await f.process('c2', '12:41', 'user', '這句在分界之後。');
        await f.process('c3', '13:11', 'user', '好。');
        expect(turns(f)).toContain('這句在分界之後。');
        expect(turns(f)).not.toContain('這句在分界之前。');
      } finally { f.sqlite.close(); }
    });

    it('a malformed cutover keeps history empty rather than guessing a boundary', async () => {
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: 'soon', LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await f.process('m1', '12:11', 'user', '前一輪回覆。');
        await f.process('m2', '13:11', 'user', '好。');
        expect(turns(f)).not.toContain('前一輪回覆。');
      } finally { f.sqlite.close(); }
    });

    it('group text from the owner never enters the private DM history', async () => {
      const f = await setup({ LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await f.process('g1', '12:05', 'group', 'GROUP-ONLY-REPLY');
        await f.process('d1', '12:11', 'user', '私訊回覆。');
        await f.process('d2', '13:11', 'user', '好。');
        expect(turns(f)).toContain('私訊回覆。');
        expect(turns(f)).not.toContain('GROUP-ONLY-REPLY');
      } finally { f.sqlite.close(); }
    });

    it('turns the owner deleted or excluded in the App stay out with their replies; other scopes, roles and unscoped rows stay in', async () => {
      const scope = 'f'.repeat(64), otherScope = 'e'.repeat(64);
      const tombstone = async (s: string, c: string, id: string) => Array.from(new Uint8Array(await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(JSON.stringify([s, c, 'event', id])))), b => b.toString(16).padStart(2, '0')).join('');
      const upload = (replayTombstones: unknown[]) => f.request('/line-snapshot', {
        version: 1, characterId: char, snapshotVersion: 2, uploadedAt: at('12:00'),
        char: { id: char, name: '角色', systemPrompt: 'P' }, user: { name: 'O' }, recentMessages: [], deviceTimeZone: 'Asia/Taipei',
        replayTombstones,
      });
      // A numeric cutover lets character replies carry the owner's scope (#43), so their own key applies.
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await f.process('t1', '12:01', 'user', 'REPLY-ONE', { scope });
        await f.process('t2', '12:02', 'user', 'REPLY-TWO', { scope });
        await f.process('t3', '12:03', 'user', 'REPLY-THREE', { scope: otherScope });
        await f.process('t4', '12:04', 'user', 'REPLY-FOUR');
        expect((await upload([
          await tombstone(scope, char, 't1'),          // deleted in the App
          await tombstone(scope, 'another-role', 't2'), // another character's tombstone
          await tombstone(scope, char, 't3'),          // the row carries another scope
          await tombstone(scope, char, 't4'),          // the row has no scope: never guessed
          'not-a-hash', 42,
        ])).status).toBe(200);
        await f.process('t5', '12:05', 'user', '好。');
        const prompt = turns(f);
        expect(prompt).not.toContain('REPLY-ONE');
        expect(prompt).toMatch(/REPLY-TWO[\s\S]*REPLY-THREE[\s\S]*REPLY-FOUR/);
        // Three history quotes plus the current message: t1's quote went with its reply.
        expect(prompt.match(/合成輸入/g)).toHaveLength(4);
        const stored = f.sqlite.prepare('SELECT snapshot_json FROM line_context_snapshots').get() as { snapshot_json: string };
        expect(JSON.parse(stored.snapshot_json).replayTombstones).toHaveLength(4);

        // Including the quote again in the App drops its tombstone; the turn comes back.
        await upload([]);
        await f.process('t6', '12:06', 'user', '好。');
        expect(turns(f)).toContain('REPLY-ONE');

        // Excluding only the character's reply (its own 'reply' key) keeps the quote it answered.
        const replyKey = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
          new TextEncoder().encode(JSON.stringify([scope, char, 'reply', 't2'])))), b => b.toString(16).padStart(2, '0')).join('');
        await upload([replyKey]);
        await f.process('t7', '12:07', 'user', '好。');
        expect(turns(f)).not.toContain('REPLY-TWO');
        expect(turns(f)).toMatch(/REPLY-ONE[\s\S]*REPLY-THREE/);
      } finally { f.sqlite.close(); }
    });
  });

  describe('character LINE replies join memory only for owner 1:1 bursts without group activity', () => {
    const scope = 'f'.repeat(64);
    const replyScopes = (f: Awaited<ReturnType<typeof setup>>) => f.sqlite
      .prepare("SELECT memory_scope FROM line_sync_outbox WHERE role = 'assistant' ORDER BY id").all().map(r => r.memory_scope);

    it('after the cutover a verified owner DM reply carries its burst scope', async () => {
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await f.process('r1', '12:11', 'user', '好，鑰匙在管理室。', { scope });
        expect(replyScopes(f)).toEqual([scope]);
      } finally { f.sqlite.close(); }
    });

    it('a DM prompt that carried group activity keeps the reply out of memory', async () => {
      const control = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')) });
      try {
        await control.process('d0', '11:19', 'user', '你慢慢說，我在聽。', { scope });
        expect(replyScopes(control)).toEqual([scope]);
      } finally { control.sqlite.close(); }
      // Group replies never reach the owner outbox; only the DM reply row is there.
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')) });
      try {
        await f.process('g', '10:58', 'group', begin);
        await f.process('d', '11:19', 'user', '你慢慢說，我在聽。', { scope });
        expect(replyScopes(f)).toEqual([null]);
      } finally { f.sqlite.close(); }
    });

    it('no cutover, an unscoped user row, or a group burst never scopes the reply', async () => {
      const legacy = await setup({ LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await legacy.process('l', '12:11', 'user', '好。', { scope });
        expect(replyScopes(legacy)).toEqual([null]);
      } finally { legacy.sqlite.close(); }
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await f.process('u', '12:11', 'user', '好。');
        await f.process('gr', '12:20', 'group', '群組回覆。', { scope });
        expect(replyScopes(f)).toEqual([null, null]);
      } finally { f.sqlite.close(); }
    });
  });

  describe('cutover keeps date-proven memory for the owner 1:1 prompt only', () => {
    const withMemories = (f: Awaited<ReturnType<typeof setup>>) => putSnapshot(f.db, {
      version: 1, characterId: char, snapshotVersion: 2, uploadedAt: at('12:00'),
      char: {
        id: char, name: '角色', systemPrompt: 'PRIVATE-PERSONA-FIXTURE',
        memories: [
          { date: '2026-12-15', summary: 'BEFORE-CUTOVER-MEMORY' },
          { date: '2026-12-16', summary: 'CUTOVER-DAY-MEMORY' },
          { date: '2026年12月17日', summary: 'AFTER-CUTOVER-MEMORY' },
        ],
        activeMemoryMonths: ['2026-12'],
        refinedMemories: { '2026-11': 'OLD-MONTH-SUMMARY', '2026-12': 'CUTOVER-MONTH-SUMMARY', '2027-01': 'LATER-MONTH-SUMMARY' },
        impression: { version: 1, lastUpdated: 0, value_map: { likes: ['UNDATED-IMPRESSION'] } } as never,
      },
      user: { name: 'PRIVATE-OWNER-FIXTURE' }, deviceTimeZone: 'Asia/Taipei', recentMessages: [],
    } satisfies LineSnapshot, at('12:00'));

    it('owner DM sees only memory dated after the cutover day; undated and earlier memory stays out', async () => {
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await withMemories(f);
        await f.process('om1', '12:11', 'user', '好。');
        const system = f.prompts.at(-1)!;
        expect(system).toContain('AFTER-CUTOVER-MEMORY');
        expect(system).toContain('LATER-MONTH-SUMMARY');
        expect(system).not.toMatch(/BEFORE-CUTOVER-MEMORY|CUTOVER-DAY-MEMORY|OLD-MONTH-SUMMARY|CUTOVER-MONTH-SUMMARY|UNDATED-IMPRESSION/);
      } finally { f.sqlite.close(); }
    });

    it('a group burst gets none of it', async () => {
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await withMemories(f);
        await f.process('og1', '12:11', 'group', '好。');
        expect(f.prompts.at(-1)!).not.toMatch(/AFTER-CUTOVER-MEMORY|LATER-MONTH-SUMMARY/);
      } finally { f.sqlite.close(); }
    });

    // T-36: what she plays in the App reaches her own 1:1 only, and only while the song lasts.
    const withListening = (f: Awaited<ReturnType<typeof setup>>) => putSnapshot(f.db, {
      version: 1, characterId: char, snapshotVersion: 4, uploadedAt: at('12:10'),
      char: { id: char, name: '角色', systemPrompt: 'P' }, user: { name: 'O' }, recentMessages: [], deviceTimeZone: 'Asia/Taipei',
      listeningNow: { title: 'LISTENING-FIXTURE', together: true, startedAt: at('12:10'), endsAt: at('12:14') },
    } satisfies LineSnapshot, at('12:10'));

    it('owner DM hears what she is playing; a group burst does not; a finished song drops out', async () => {
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await withListening(f);
        await f.process('ol1', '12:11', 'user', '好。');
        expect(f.prompts.at(-1)!).toContain('LISTENING-FIXTURE');
        await f.process('ol2', '12:12', 'group', '好。');
        expect(f.prompts.at(-1)!).not.toContain('LISTENING-FIXTURE');
        await f.process('ol3', '12:16', 'user', '好。');
        expect(f.prompts.at(-1)!).not.toContain('LISTENING-FIXTURE');
      } finally { f.sqlite.close(); }
    });

    it('an uploaded ownerDmMemory field is ignored; only the Worker derives it', async () => {
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await putSnapshot(f.db, {
          version: 1, characterId: char, snapshotVersion: 3, uploadedAt: at('12:00'),
          char: { id: char, name: '角色', systemPrompt: 'P', activeMemoryMonths: ['2026-12'] },
          user: { name: 'O' }, recentMessages: [], deviceTimeZone: 'Asia/Taipei',
          ownerDmMemory: { memories: [{ date: '2026-12-15', summary: 'SMUGGLED-MEMORY' }], activeMemoryMonths: ['2026-12'] },
        } satisfies LineSnapshot, at('12:00'));
        await f.process('os1', '12:11', 'user', '好。');
        expect(f.prompts.at(-1)!).not.toContain('SMUGGLED-MEMORY');
      } finally { f.sqlite.close(); }
    });

    const withPalace = (f: Awaited<ReturnType<typeof setup>>, enabled = true) => putSnapshot(f.db, {
      version: 1, characterId: char, snapshotVersion: 4, uploadedAt: at('12:00'),
      char: { id: char, name: '角色', systemPrompt: 'P', memoryPalaceEnabled: enabled },
      user: { name: 'O' }, recentMessages: [], deviceTimeZone: 'Asia/Taipei',
      ownerDmPalace: [
        { content: 'PALACE-BEFORE-CUTOVER', createdAt: at('09:59'), importance: 10 },
        { content: 'PALACE-AFTER-LOW', createdAt: at('10:30'), importance: 3 },
        { content: 'PALACE-AFTER-HIGH', createdAt: at('11:00'), importance: 9 },
        { content: 'PALACE-NO-DATE', importance: 10 } as never,
        'PALACE-NOT-AN-OBJECT' as never,
      ],
    } satisfies LineSnapshot, at('12:00'));

    it('owner DM sees uploaded palace nodes created after the cutover, most important first, with their day', async () => {
      const f = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await withPalace(f);
        await f.process('op1', '12:11', 'user', '好。');
        const system = f.prompts.at(-1)!;
        expect(system).toContain('- [2026年12月16日] PALACE-AFTER-HIGH');
        expect(system.indexOf('PALACE-AFTER-HIGH')).toBeLessThan(system.indexOf('PALACE-AFTER-LOW'));
        expect(system).not.toMatch(/PALACE-BEFORE-CUTOVER|PALACE-NO-DATE|PALACE-NOT-AN-OBJECT/);
      } finally { f.sqlite.close(); }
    });

    it('palace nodes reach no group burst, no prompt without a cutover, and no character with the palace off', async () => {
      const group = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      const noCutover = await setup({ LINE_ACTIVITY_ENABLED: 'false' });
      const off = await setup({ LINE_MEMORY_CUTOVER_MS: String(at('10:00')), LINE_ACTIVITY_ENABLED: 'false' });
      try {
        await withPalace(group);
        await group.process('pg1', '12:11', 'group', '好。');
        await withPalace(noCutover);
        await noCutover.process('pn1', '12:11', 'user', '好。');
        await withPalace(off, false);
        await off.process('po1', '12:11', 'user', '好。');
        for (const f of [group, noCutover, off]) expect(f.prompts.at(-1)!).not.toContain('PALACE-');
      } finally { group.sqlite.close(); noCutover.sqlite.close(); off.sqlite.close(); }
    });
  });
});


it('群組：他自己先前在群裡編的聚餐不當成事實，沒有前文時不多說', async () => {
  const { buildPublicGroupRequest } = await import('./context');
  const snapshot = { version: 1, characterId: 'c', snapshotVersion: 1, uploadedAt: 0, char: { id: 'c', name: '阿澤' }, user: { name: 'O' }, recentMessages: [], scheduleText: '今日日程：在家看書' } as never;
  const system = (history: Array<{ role: 'user' | 'assistant'; content: string }>) => String(buildPublicGroupRequest(snapshot, [{ role: 'user', content: 'O：你們吃什麼' }], { ownerLabel: 'O', history })[0].content);
  const withOwn = system([{ role: 'assistant', content: '在等他們決定要吃哪一家而已' }]);
  expect(withOwn).toContain('不是事實'); expect(withOwn).toContain('只要日程沒寫');
  expect(system([])).not.toContain('不是事實');
});
