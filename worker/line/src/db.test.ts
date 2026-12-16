// worker/line/src/db.test.ts
// D1 層真 SQL 測試：node:sqlite（Node 24 內建）當 D1 adapter，
// 驗去重、擁有者鎖定、領取順序、超時回收、outbox 同步、發送冪等。
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  claimNextPending,
  ensureSchema,
  getBotConfig,
  getSnapshot,
  getSnapshotMeta,
  getStatusSummary,
  hasSentLog,
  insertInboxIgnore,
  insertOutbox,
  insertSentLog,
  listUnsyncedOutbox,
  markInbox,
  markInboxRead,
  markOutboxSynced,
  putSnapshot,
  reclaimStaleProcessing,
  setBotConfigFields,
  tryLockOwner,
  type InboxRow,
  type SqlExecutor,
} from './db';
import type { LineSnapshot } from './types';

// node:sqlite 是 Node 22.5+ 的內建模組，vitest/vite 靜態 import 解析不到，
// 沿用 worker/amsg 既有做法（auditInstant/autoUpdate/chatBlobs.e2e）：createRequire 動態取。
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const makeDb = (): { db: InstanceType<typeof DatabaseSync>; adapter: SqlExecutor } => {
  const db = new DatabaseSync(':memory:');
  const adapter: SqlExecutor = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        bind(...params: unknown[]) {
          return {
            run: async () => {
              const info = stmt.run(...(params as never[]));
              return { success: true, meta: { changes: info.changes } };
            },
            all: async <T>() => ({ results: stmt.all(...(params as never[])) as T[] }),
            first: async <T>() => (stmt.get(...(params as never[])) as T | undefined) ?? null,
          };
        },
      };
    },
    exec: async (sql: string) => { db.exec(sql); },
  };
  return { db, adapter };
};

const NOW = 1765800000000;

const inboxRow = (id: string, ts: number, userId = 'U111'): InboxRow => ({
  id,
  user_id: userId,
  reply_token: `rt-${id}`,
  event_type: 'message',
  message_type: 'text',
  message_text: `訊息 ${id}`,
  media_id: null,
  share_url: null,
  event_timestamp_ms: ts,
  status: 'pending',
  payload: '{}',
  reply_attempts: 0,
  result_note: null,
  mark_as_read_token: `read-${id}`,
  read_at: null,
  read_attempts: 0,
  read_error: null,
  created_at: NOW,
  updated_at: NOW,
});

const testSnapshot = (characterId: string): LineSnapshot => ({
  version: 1,
  characterId,
  snapshotVersion: 3,
  uploadedAt: NOW,
  char: { id: characterId, name: '夏以晝' },
  user: { name: 'Kess' },
  recentMessages: [],
});

describe('line db', () => {
  let adapter: SqlExecutor;

  beforeEach(async () => {
    adapter = makeDb().adapter;
    await ensureSchema(adapter);
  });

  it('建表＋預設設定列', async () => {
    const config = await getBotConfig(adapter);
    expect(config).toEqual({ owner_user_id: null, whitelist: [], character_id: null, enabled: true });
  });

  it('L6 去重：同一 webhookEventId 只寫一筆', async () => {
    expect(await insertInboxIgnore(adapter, inboxRow('ev-1', NOW))).toBe(true);
    expect(await insertInboxIgnore(adapter, inboxRow('ev-1', NOW))).toBe(false);
    const summary = await getStatusSummary(adapter, null);
    expect(summary.pending).toBe(1);
  });

  it('擁有者鎖定：條件寫入先搶先贏', async () => {
    expect(await tryLockOwner(adapter, 'U111', NOW)).toBe(true);
    expect(await tryLockOwner(adapter, 'U222', NOW)).toBe(false);
    expect((await getBotConfig(adapter)).owner_user_id).toBe('U111');
    await setBotConfigFields(adapter, { owner_user_id: null }, NOW);
    expect(await tryLockOwner(adapter, 'U222', NOW)).toBe(true);
  });

  it('領取順序：按 event_timestamp_ms 由舊到新，一次一則', async () => {
    await insertInboxIgnore(adapter, inboxRow('ev-new', NOW + 2000));
    await insertInboxIgnore(adapter, inboxRow('ev-old', NOW));
    await insertInboxIgnore(adapter, inboxRow('ev-mid', NOW + 1000));
    expect((await claimNextPending(adapter, NOW))?.id).toBe('ev-old');
    expect((await claimNextPending(adapter, NOW))?.id).toBe('ev-mid');
    expect((await claimNextPending(adapter, NOW))?.id).toBe('ev-new');
    expect(await claimNextPending(adapter, NOW)).toBeNull();
  });

  it('超時回收：processing 超 10 分鐘撈回 pending，滿 3 次改 failed', async () => {
    const stale = inboxRow('ev-stale', NOW - 20 * 60 * 1000);
    await insertInboxIgnore(adapter, stale);
    await markInbox(adapter, 'ev-stale', 'pending', null, NOW, true);
    await markInbox(adapter, 'ev-stale', 'pending', null, NOW, true);
    // 手動改成 processing 且 updated_at 很舊（模擬 Worker 當掉）。
    await adapter.prepare(
      `UPDATE line_inbox SET status = 'processing', updated_at = ? WHERE id = 'ev-stale'`,
    ).bind(NOW - 11 * 60 * 1000).run();
    const first = await reclaimStaleProcessing(adapter, NOW);
    expect(first).toEqual({ failed: 0, requeued: 1 });
    const claimed = await claimNextPending(adapter, NOW);
    expect(claimed?.id).toBe('ev-stale');
    expect(claimed?.reply_attempts).toBe(3);
    // 再卡住一次：嘗試已滿 3 次，這次直接 failed。
    await adapter.prepare(
      `UPDATE line_inbox SET status = 'processing', updated_at = ? WHERE id = 'ev-stale'`,
    ).bind(NOW - 11 * 60 * 1000).run();
    const second = await reclaimStaleProcessing(adapter, NOW);
    expect(second).toEqual({ failed: 1, requeued: 0 });
  });

  it('已讀欄位：遷移補欄＋markInboxRead 成功寫 read_at、失敗記 read_error', async () => {
    // ensureSchema 已跑過遷移：新欄位存在（舊庫靠 ALTER 補，見 db.ts）。
    const row = inboxRow('ev-read', NOW);
    expect(await insertInboxIgnore(adapter, row)).toBe(true);
    const inserted = await adapter.prepare(
      `SELECT mark_as_read_token, read_at, read_attempts, read_error FROM line_inbox WHERE id = 'ev-read'`,
    ).bind().first<{ mark_as_read_token: string | null; read_at: number | null; read_attempts: number; read_error: string | null }>();
    expect(inserted).toEqual({ mark_as_read_token: 'read-ev-read', read_at: null, read_attempts: 0, read_error: null });
    // 失敗一次：read_error 留下，read_at 仍空。
    await markInboxRead(adapter, 'ev-read', false, '400：invalid markAsReadToken', NOW + 1000);
    const failed = await adapter.prepare(
      `SELECT read_at, read_attempts, read_error FROM line_inbox WHERE id = 'ev-read'`,
    ).bind().first<{ read_at: number | null; read_attempts: number; read_error: string | null }>();
    expect(failed).toEqual({ read_at: null, read_attempts: 1, read_error: '400：invalid markAsReadToken' });
    // 成功：read_at 寫入、read_error 清掉、attempts 累計。
    await markInboxRead(adapter, 'ev-read', true, null, NOW + 2000);
    const done = await adapter.prepare(
      `SELECT read_at, read_attempts, read_error FROM line_inbox WHERE id = 'ev-read'`,
    ).bind().first<{ read_at: number | null; read_attempts: number; read_error: string | null }>();
    expect(done).toEqual({ read_at: NOW + 2000, read_attempts: 2, read_error: null });
  });

  it('快照寫入／讀回／版本', async () => {
    await putSnapshot(adapter, testSnapshot('char-1'), NOW);
    expect(await getSnapshot(adapter, 'char-1')).toEqual(testSnapshot('char-1'));
    expect(await getSnapshotMeta(adapter, 'char-1')).toEqual({ snapshot_version: 3, updated_at: NOW });
    expect(await getSnapshot(adapter, 'char-missing')).toBeNull();
  });

  it('outbox：拉回未同步的，標記後不再出現', async () => {
    await insertOutbox(adapter, {
      character_id: 'char-1', role: 'user', content: '嗨', source: 'line',
      line_event_id: 'ev-1', line_user_id: 'U111', created_at: NOW,
    });
    await insertOutbox(adapter, {
      character_id: 'char-1', role: 'assistant', content: '在呢', source: 'line',
      line_event_id: 'ev-1', line_user_id: 'U111', created_at: NOW + 1,
    });
    const rows = await listUnsyncedOutbox(adapter, 'char-1', 0);
    expect(rows).toHaveLength(2);
    expect(rows[0].content).toBe('嗨');
    await markOutboxSynced(adapter, 'char-2', rows.map(r => r.id));
    expect(await listUnsyncedOutbox(adapter, 'char-1', 0)).toHaveLength(2);
    await markOutboxSynced(adapter, 'char-1', rows.map(r => r.id));
    expect(await listUnsyncedOutbox(adapter, 'char-1', 0)).toHaveLength(0);
    // since 過濾：只拉比 since 新的。
    await insertOutbox(adapter, {
      character_id: 'char-1', role: 'user', content: '晚安', source: 'line',
      line_event_id: 'ev-2', line_user_id: 'U111', created_at: NOW + 5000,
    });
    expect(await listUnsyncedOutbox(adapter, 'char-1', NOW + 1000)).toHaveLength(1);
  });

  it('outbox 遊標：同毫秒多則跨分頁不漏；舊 since 模式在同時間戳邊界會漏（保留行為）', async () => {
    // 同一毫秒 5 則＋晚 1 毫秒 1 則（同批寫回就是同一毫秒）。
    for (let i = 0; i < 5; i++) {
      await insertOutbox(adapter, {
        character_id: 'char-1', role: 'user', content: `第${i + 1}則`, source: 'line',
        line_event_id: `ev-same-${i + 1}`, line_user_id: 'U111', created_at: NOW,
      });
    }
    await insertOutbox(adapter, {
      character_id: 'char-1', role: 'assistant', content: '回覆', source: 'line',
      line_event_id: 'ev-same-1', line_user_id: 'U111', created_at: NOW + 1,
    });
    // 舊模式：limit 2 取 2 則後，since 推進到 NOW 就只剩晚 1 毫秒那則，
    // 剩下 3 則同毫秒列被 `created_at > since` 永遠排除（列仍是 synced=0，
    // 之後也拉不到）——這正是遊標要修的問題；舊 App 只送 since，行為保留。
    const legacyPage1 = await listUnsyncedOutbox(adapter, 'char-1', 0, 2);
    expect(legacyPage1.map(r => r.content)).toEqual(['第1則', '第2則']);
    expect((await listUnsyncedOutbox(adapter, 'char-1', NOW, 10)).map(r => r.content)).toEqual(['回覆']);
    // 遊標模式：同樣 limit 2，(created_at, id) 逐頁推進，6 則全取、無重複、順序不變。
    const page1 = await listUnsyncedOutbox(adapter, 'char-1', 0, 2);
    const page2 = await listUnsyncedOutbox(adapter, 'char-1', 0, 2, { createdAt: NOW, id: page1[1].id });
    const page3 = await listUnsyncedOutbox(adapter, 'char-1', 0, 2, { createdAt: NOW, id: page2[1].id });
    const page4 = await listUnsyncedOutbox(adapter, 'char-1', 0, 2, { createdAt: NOW + 1, id: page3[1].id });
    expect([...page1, ...page2, ...page3].map(r => r.content))
      .toEqual(['第1則', '第2則', '第3則', '第4則', '第5則', '回覆']);
    expect(page4).toEqual([]);
    // 遊標有值時忽略 sinceMs（遊標更精確）：即使 since 遠在未來也照遊標取。
    expect((await listUnsyncedOutbox(adapter, 'char-1', NOW + 9999, 10, { createdAt: NOW, id: 0 }))
      .map(r => r.content)).toEqual(['第1則', '第2則', '第3則', '第4則', '第5則', '回覆']);
  });

  it('發送冪等：sent_log 查得到才算發過', async () => {
    expect(await hasSentLog(adapter, 'ev-1', 'reply')).toBe(false);
    await insertSentLog(adapter, 'ev-1', 'reply', NOW);
    expect(await hasSentLog(adapter, 'ev-1', 'reply')).toBe(true);
    expect(await hasSentLog(adapter, 'ev-1', 'push')).toBe(false);
  });
});
