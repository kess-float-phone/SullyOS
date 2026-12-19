// worker/line/src/db.test.ts
// D1 層真 SQL 測試：node:sqlite（Node 24 內建）當 D1 adapter，
// 驗去重、擁有者鎖定、領取順序、超時回收、outbox 同步、發送冪等。
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  claimInboxById,
  claimNextPending,
  ensureSchema,
  getBotConfig,
  getInboxById,
  getSnapshot,
  getSnapshotMeta,
  getStatusSummary,
  hasRecentGroupActivity,
  hasSentLog,
  insertInboxIgnore,
  insertOutbox,
  insertSentLog,
  listBurstRows,
  listPendingBurstCandidates,
  listPendingBurstChainCandidates,
  listUnsyncedOutbox,
  markInbox,
  markInboxRead,
  markOutboxSynced,
  MAX_TOTAL_ATTEMPTS,
  putSnapshot,
  reclaimStaleProcessing,
  setBotConfigFields,
  setBurstId,
  setGeneratedReply,
  setStage,
  tryLockOwner,
  type InboxRow,
  type SqlExecutor,
} from './db';
import type { LineSnapshot } from './types';
import { currentMemoryBinding, memoryBinding } from './memoryScope';
import { writeLineProvider } from './provider';

// index.test.ts 同款 fixture key：32 字元 → 32 bytes AES-GCM key。
const PROVIDER_KEY = btoa('01234567890123456789012345678901');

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

const inboxRow = (id: string, ts: number, userId = 'U111', targetId?: string): InboxRow => ({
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
  claim_id: null,
  claim_expires_at: null,
  generated_reply: null,
  stage: 'pending',
  push_retry_key: `push-${id}`,
  burst_id: null,
  target_id: targetId ?? userId,
  sender_name: null,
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
    expect(config).toEqual({ memory_epoch:expect.stringMatching(/^[0-9a-f]{32}$/), owner_user_id: null, whitelist: [], character_id: null, enabled: true });
  });

  it('L6 去重：同一 webhookEventId 只寫一筆', async () => {
    expect(await insertInboxIgnore(adapter, inboxRow('ev-1', NOW))).toBe(true);
    expect(await insertInboxIgnore(adapter, inboxRow('ev-1', NOW))).toBe(false);
    const summary = await getStatusSummary(adapter, null);
    expect(summary.pending).toBe(1);
  });

  // Kess 2026-12-16：重新同步成功後，設定頁仍掛著寫入前的舊錯誤
  //（14:22 的 line_provider_not_configured）。寫入新 provider 後 lastError
  // 必須為 null（失敗計數仍留著）；寫入後的新失敗照常顯示。
  it('最近錯誤：provider 重寫後不再顯示寫入前的舊失敗', async () => {
    await insertInboxIgnore(adapter, inboxRow('ev-old', NOW));
    await markInbox(adapter, 'ev-old', 'failed', '舊錯誤：line_provider_not_configured', NOW);
    // 還沒寫過 provider：舊行為，顯示舊錯誤。
    let summary = await getStatusSummary(adapter, 'char-1');
    expect(summary.failed).toBe(1);
    expect(summary.lastError).toBe('舊錯誤：line_provider_not_configured');
    // 寫入新 provider（真的 Date.now，遠晚於固定的 NOW）。
    const wrote = await writeLineProvider(
      { DB: adapter, LINE_PROVIDER_ENCRYPTION_KEY: PROVIDER_KEY } as never,
      'char-1', { baseUrl: 'https://juziqishui.org/v1', apiKey: 'k', model: 'm' });
    expect(wrote).toBe(true);
    summary = await getStatusSummary(adapter, 'char-1');
    expect(summary.failed).toBe(1);
    expect(summary.lastError).toBeNull();
    // 寫入後的新失敗：正常顯示。
    await insertInboxIgnore(adapter, inboxRow('ev-new', NOW + 1000));
    await markInbox(adapter, 'ev-new', 'failed', '新錯誤：upstream 500', Date.now() + 60000);
    summary = await getStatusSummary(adapter, 'char-1');
    expect(summary.failed).toBe(2);
    expect(summary.lastError).toBe('新錯誤：upstream 500');
  });

  it('provider 表遷移：舊表沒有 updated_at 欄時寫入自動補欄', async () => {
    await adapter.prepare(
      'CREATE TABLE line_provider_sealed_v1 (character_id TEXT PRIMARY KEY, sealed TEXT NOT NULL)',
    ).bind().run();
    await adapter.prepare(
      `INSERT INTO line_provider_sealed_v1(character_id, sealed) VALUES ('char-1', 'legacy')`,
    ).bind().run();
    const wrote = await writeLineProvider(
      { DB: adapter, LINE_PROVIDER_ENCRYPTION_KEY: PROVIDER_KEY } as never,
      'char-1', { baseUrl: 'https://juziqishui.org/v1', apiKey: 'k', model: 'm' });
    expect(wrote).toBe(true);
    const row = await adapter.prepare(
      'SELECT updated_at FROM line_provider_sealed_v1 WHERE character_id = ?',
    ).bind('char-1').first<{ updated_at: number }>();
    expect(row && row.updated_at > 0).toBe(true);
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

  it('超時回收：processing 租約到期撈回 pending；嘗試達上限後不再認領、改 failed', async () => {
    const stale = inboxRow('ev-stale', NOW - 20 * 60 * 1000);
    await insertInboxIgnore(adapter, stale);
    // 模擬 1 次失敗（attempts=1）。
    await markInbox(adapter, 'ev-stale', 'pending', null, NOW, true);
    // 手動改成 processing 且租約已到期（模擬 Worker 當掉）。
    await adapter.prepare(
      `UPDATE line_inbox SET status = 'processing', claim_id = 'claim-old', claim_expires_at = ?, updated_at = ? WHERE id = 'ev-stale'`,
    ).bind(NOW - 11 * 60 * 1000, NOW - 11 * 60 * 1000).run();
    const first = await reclaimStaleProcessing(adapter, NOW);
    expect(first).toEqual({ failed: 0, requeued: 1, ids: ['ev-stale'] });
    // 撈回後 attempts=2，未滿上限，可以再認領（第 3 次嘗試）。
    const claimed = await claimNextPending(adapter, NOW);
    expect(claimed?.id).toBe('ev-stale');
    expect(claimed?.reply_attempts).toBe(2);
    // 第 3 次也失敗（attempts=3，達上限），再卡住一次就直接 failed。
    await markInbox(adapter, 'ev-stale', 'pending', null, NOW, true, claimed?.claim_id);
    expect((await adapter.prepare(`SELECT reply_attempts FROM line_inbox WHERE id = 'ev-stale'`).bind().first<{ reply_attempts: number }>())?.reply_attempts).toBe(3);
    expect(await claimNextPending(adapter, NOW)).toBeNull();
    const second = await reclaimStaleProcessing(adapter, NOW);
    expect(second).toEqual({ failed: 1, requeued: 0, ids: [] });
  });

  it('認領圍欄：租約未到期別人搶不到；到期才能接手；耗盡不認領', async () => {
    await insertInboxIgnore(adapter, inboxRow('ev-fence', NOW));
    const first = await claimInboxById(adapter, 'ev-fence', NOW, 'claim-1');
    expect(first?.claim_id).toBe('claim-1');
    expect(first?.status).toBe('processing');
    // 租約未到期：第二個認領者搶不到。
    expect(await claimInboxById(adapter, 'ev-fence', NOW + 1000, 'claim-2')).toBeNull();
    // 租約到期後才能接手，拿到新 claim。
    const second = await claimInboxById(adapter, 'ev-fence', NOW + 11 * 60 * 1000, 'claim-2');
    expect(second?.claim_id).toBe('claim-2');
    expect(second?.stage).toBe('processing');
    // 嘗試耗盡的列不認領。
    await markInbox(adapter, 'ev-fence', 'pending', null, NOW, true, 'claim-2');
    await markInbox(adapter, 'ev-fence', 'pending', null, NOW, true);
    await markInbox(adapter, 'ev-fence', 'pending', null, NOW, true);
    expect((await getInboxById(adapter, 'ev-fence'))?.reply_attempts).toBe(MAX_TOTAL_ATTEMPTS);
    expect(await claimInboxById(adapter, 'ev-fence', NOW)).toBeNull();
    // 回收把耗盡的 pending 改 failed。
    const reclaimed = await reclaimStaleProcessing(adapter, NOW);
    expect(reclaimed.failed).toBe(1);
    expect((await getInboxById(adapter, 'ev-fence'))?.status).toBe('failed');
  });

  it('狀態轉換驗證擁有權：claim 不符寫不進去；生成持久化保留給接手者', async () => {
    await insertInboxIgnore(adapter, inboxRow('ev-own', NOW));
    const claimed = await claimInboxById(adapter, 'ev-own', NOW, 'claim-1');
    expect(claimed?.claim_id).toBe('claim-1');
    // 別人的 claim 寫不進去。
    expect(await markInbox(adapter, 'ev-own', 'done', 'x', NOW, false, 'claim-other', 'done')).toBe(false);
    expect((await getInboxById(adapter, 'ev-own'))?.status).toBe('processing');
    // 生成持久化：正確的 claim 寫得進去，別人的寫不進去。
    expect(await setGeneratedReply(adapter, 'ev-own', 'claim-other', '回覆', NOW)).toBe(false);
    expect(await setGeneratedReply(adapter, 'ev-own', 'claim-1', '回覆', NOW)).toBe(true);
    const row = await getInboxById(adapter, 'ev-own');
    expect(row?.generated_reply).toBe('回覆');
    expect(row?.stage).toBe('generated');
    // 回收保留已生成的回覆與階段，接手者認領後 stage 仍是 generated。
    await adapter.prepare(
      `UPDATE line_inbox SET claim_expires_at = ?, updated_at = ? WHERE id = 'ev-own'`,
    ).bind(NOW - 11 * 60 * 1000, NOW - 11 * 60 * 1000).run();
    const reclaimed = await reclaimStaleProcessing(adapter, NOW);
    expect(reclaimed).toEqual({ failed: 0, requeued: 1, ids: ['ev-own'] });
    const after = await getInboxById(adapter, 'ev-own');
    expect(after?.status).toBe('pending');
    expect(after?.stage).toBe('generated');
    expect(after?.generated_reply).toBe('回覆');
    const next = await claimInboxById(adapter, 'ev-own', NOW, 'claim-2');
    expect(next?.stage).toBe('generated');
    expect(next?.generated_reply).toBe('回覆');
    // stage 轉換也要驗證 claim。
    expect(await setStage(adapter, 'ev-own', 'claim-1', 'sending', NOW)).toBe(false);
    expect(await setStage(adapter, 'ev-own', 'claim-2', 'sending', NOW)).toBe(true);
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

  it('同批候選：只取窗口內、pending、未耗盡的訊息，按時間排序', async () => {
    await insertInboxIgnore(adapter, inboxRow('ev-a', NOW)); // 主列（pending，窗口內）
    await insertInboxIgnore(adapter, inboxRow('ev-b', NOW + 5000)); // 同批
    await insertInboxIgnore(adapter, inboxRow('ev-old', NOW - 60_000)); // 窗口外（60 秒前）
    await insertInboxIgnore(adapter, inboxRow('ev-later', NOW + 60_000)); // 窗口外（60 秒後）
    await insertInboxIgnore(adapter, inboxRow('ev-other', NOW + 1000, 'U999')); // 別人
    const processing = inboxRow('ev-processing', NOW + 2000);
    processing.status = 'processing';
    await insertInboxIgnore(adapter, processing); // 已認領，不算候選
    const exhausted = inboxRow('ev-exhausted', NOW + 3000);
    exhausted.reply_attempts = MAX_TOTAL_ATTEMPTS;
    await insertInboxIgnore(adapter, exhausted); // 耗盡，不算候選
    const follow = inboxRow('ev-follow', NOW + 4000);
    follow.event_type = 'follow';
    await insertInboxIgnore(adapter, follow); // follow 不合併
    const found = await listPendingBurstCandidates(adapter, 'U111', NOW, 30_000);
    expect(found.map(r => r.id)).toEqual(['ev-a', 'ev-b']);
    // limit：最多取 1 則。
    expect((await listPendingBurstCandidates(adapter, 'U111', NOW, 30_000, 1)).map(r => r.id)).toEqual(['ev-a']);
  });

  it('同批編號：claim 驗證擁有權；listBurstRows 按時間取回整批', async () => {
    await insertInboxIgnore(adapter, inboxRow('ev-1', NOW));
    await insertInboxIgnore(adapter, inboxRow('ev-2', NOW + 1000));
    const claimed = await claimInboxById(adapter, 'ev-1', NOW, 'claim-1');
    expect(claimed?.claim_id).toBe('claim-1');
    // 別人的 claim 寫不進去。
    expect(await setBurstId(adapter, 'ev-1', 'claim-other', 'ev-1', NOW)).toBe(false);
    expect(await setBurstId(adapter, 'ev-1', 'claim-1', 'ev-1', NOW)).toBe(true);
    const claimed2 = await claimInboxById(adapter, 'ev-2', NOW, 'claim-2');
    expect(await setBurstId(adapter, 'ev-2', claimed2?.claim_id, 'ev-1', NOW)).toBe(true);
    const group = await listBurstRows(adapter, 'ev-1');
    expect(group.map(r => r.id)).toEqual(['ev-1', 'ev-2']);
    expect(await listBurstRows(adapter, 'no-such-burst')).toEqual([]);
  });

  it('同批鏈式候選：按 target_id 取，不分私訊／群組；只有下限、沒有上限（間隔由呼叫方切）', async () => {
    // 私訊：同一個 user 的兩則在內，不同 user 的不在內。
    await insertInboxIgnore(adapter, inboxRow('ev-a', NOW)); // 主列
    await insertInboxIgnore(adapter, inboxRow('ev-b', NOW + 5000));
    await insertInboxIgnore(adapter, inboxRow('ev-far', NOW + 120_000)); // 很久以後，但仍在候選裡（上限由鏈式切分管）
    await insertInboxIgnore(adapter, inboxRow('ev-other', NOW + 1000, 'U999')); // 別人
    const found = await listPendingBurstChainCandidates(adapter, 'U111', NOW, 30_000);
    expect(found.map(r => r.id)).toEqual(['ev-a', 'ev-b', 'ev-far']);
    // 群組：同一個 groupId 的列（不同傳訊者）都在內，不同群組不在內。
    await insertInboxIgnore(adapter, inboxRow('ev-g1', NOW, 'U111', 'C999'));
    await insertInboxIgnore(adapter, inboxRow('ev-g2', NOW + 2000, 'U999', 'C999'));
    await insertInboxIgnore(adapter, inboxRow('ev-g3', NOW + 3000, 'U111', 'C888'));
    const groupFound = await listPendingBurstChainCandidates(adapter, 'C999', NOW, 30_000);
    expect(groupFound.map(r => r.id)).toEqual(['ev-g1', 'ev-g2']);
    // 下限：30 秒之前的列不在內。
    await insertInboxIgnore(adapter, inboxRow('ev-old', NOW - 31_000));
    expect((await listPendingBurstChainCandidates(adapter, 'U111', NOW, 30_000)).map(r => r.id))
      .toEqual(['ev-a', 'ev-b', 'ev-far']);
  });

  it('群組最近活動：擁有者續聊判定——30 秒內有 pending／processing／done 算有，否則沒有', async () => {
    await insertInboxIgnore(adapter, inboxRow('ev-g1', NOW, 'U111', 'C999'));
    expect(await hasRecentGroupActivity(adapter, 'C999', NOW + 29_000, 30_000)).toBe(true);
    expect(await hasRecentGroupActivity(adapter, 'C999', NOW + 31_000, 30_000)).toBe(false);
    expect(await hasRecentGroupActivity(adapter, 'C888', NOW + 29_000, 30_000)).toBe(false);
    // ignored 不算：沒點名的閒聊不能當成「正在跟他聊」的依據。
    const ignored = inboxRow('ev-ignored', NOW + 1000, 'U999', 'C777');
    ignored.status = 'ignored';
    await insertInboxIgnore(adapter, ignored);
    expect(await hasRecentGroupActivity(adapter, 'C777', NOW + 29_000, 30_000)).toBe(false);
  });

  it('target_id：insert 沒帶時預設等於 user_id（私訊）；群組寫 groupId', async () => {
    const dm = inboxRow('ev-dm', NOW);
    dm.target_id = null;
    await insertInboxIgnore(adapter, dm);
    expect((await getInboxById(adapter, 'ev-dm'))?.target_id).toBe('U111');
    await insertInboxIgnore(adapter, inboxRow('ev-g', NOW, 'U999', 'C999'));
    expect((await getInboxById(adapter, 'ev-g'))?.target_id).toBe('C999');
  });
});

it('啟動遷移不改任何既有資料列：舊私訊與舊設定照樣能用，重跑也不寫', async () => {
  const { adapter, db } = makeDb();
  await ensureSchema(adapter);
  await setBotConfigFields(adapter, { owner_user_id: 'owner', character_id: 'c' }, NOW);
  await insertInboxIgnore(adapter, inboxRow('old-dm', NOW));
  db.exec("UPDATE line_inbox SET target_id = NULL");
  db.exec('UPDATE line_bot_config SET memory_epoch = NULL');
  const dump = () => ['line_inbox', 'line_bot_config', 'line_sync_outbox', 'line_context_snapshots', 'line_sent_log']
    .map(table => db.prepare('SELECT * FROM ' + table).all());
  const before = dump();
  const writes: string[] = [];
  const recording: SqlExecutor = { prepare: sql => {
    const stmt = adapter.prepare(sql);
    return { bind: (...params) => {
      const bound = stmt.bind(...params);
      return { ...bound, run: async () => {
        if (!/^\s*(CREATE|ALTER)/i.test(sql)) writes.push(sql);
        return bound.run();
      } };
    } };
  } };
  await ensureSchema(recording);
  expect(dump()).toEqual(before);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatch(/INSERT OR IGNORE INTO line_bot_config/);

  const { user_id } = inboxRow('old-dm', NOW);
  expect((await listPendingBurstChainCandidates(adapter, user_id, NOW, 1000)).map(row => row.id)).toEqual(['old-dm']);
  expect(await hasRecentGroupActivity(adapter, user_id, NOW, 1000)).toBe(true);
  // 沒有 epoch 的舊設定：綁定穩定可用，換角色才換新值、舊綁定隨即失效。
  const binding = memoryBinding(await getBotConfig(adapter))!;
  expect(binding.epoch).toBe('0'.repeat(32));
  expect(await currentMemoryBinding(adapter, binding)).toBe(true);
  await setBotConfigFields(adapter, { character_id: 'other' }, NOW);
  expect((await getBotConfig(adapter)).memory_epoch).not.toBe(binding.epoch);
  expect(await currentMemoryBinding(adapter, binding)).toBe(false);
});

it('upgrades legacy rows without inventing proof; identical snapshot preserves epoch, owner reset rotates',async()=>{
  const {adapter,db}=makeDb();
  await ensureSchema(adapter);
  await insertInboxIgnore(adapter,inboxRow('legacy',NOW));
  await insertOutbox(adapter,{character_id:'c',role:'user',content:'preserve',source:'line',
    line_event_id:'legacy',line_user_id:'owner',created_at:NOW});
  for(const table of ['line_inbox','line_sync_outbox']){
    db.exec('ALTER TABLE '+table+' DROP COLUMN verified_kind');
    db.exec('ALTER TABLE '+table+' DROP COLUMN memory_scope');
    db.exec('ALTER TABLE '+table+' DROP COLUMN memory_replay_source');
  }
  db.exec('ALTER TABLE line_sync_outbox DROP COLUMN memory_text');
  db.exec('ALTER TABLE line_bot_config DROP COLUMN memory_epoch');
  await ensureSchema({...adapter});
  await ensureSchema({...adapter});
  expect(await getInboxById(adapter,'legacy')).toMatchObject({verified_kind:null,memory_scope:null,memory_replay_source:null});
  expect((await listUnsyncedOutbox(adapter,'c',0))[0]).toMatchObject({content:'preserve',verified_kind:null,memory_scope:null,memory_replay_source:null});
  await setBotConfigFields(adapter,{character_id:'c'},NOW);
  const first=(await getBotConfig(adapter)).memory_epoch;
  await setBotConfigFields(adapter,{character_id:'c'},NOW);
  expect((await getBotConfig(adapter)).memory_epoch).toBe(first);
  await setBotConfigFields(adapter,{owner_user_id:null},NOW);
  expect((await getBotConfig(adapter)).memory_epoch).not.toBe(first);
});
