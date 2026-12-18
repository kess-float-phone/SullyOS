import { describe, expect, it } from 'vitest';
import { project } from './lineImportScope';
import type { LineOutboxRow } from './types';

const scope = 'a'.repeat(64), owner = 'U-owner';
const row = (over: Partial<LineOutboxRow>): LineOutboxRow => ({
  id: 1, character_id: 'c', role: 'assistant', content: '角色回覆', source: 'line',
  line_event_id: 'ev', line_user_id: owner, created_at: 10, synced: 0, verified_kind: 'user', ...over,
});

describe('project：唯讀顯示原文只給擁有者 1:1，記憶匯入欄位不變', () => {
  it('T-01-1：原生動作只跟擁有者私聊的角色回覆走；群組、別人、使用者訊息、壞資料都不帶', () => {
    const native_actions = JSON.stringify([{ type: 'add_event', title: '看海', date: '2026-12-24' }]);
    for (const r of [row({ native_actions }), row({ native_actions, memory_scope: scope })])
      expect(project(r, scope, owner).nativeActions).toEqual([{ type: 'add_event', title: '看海', date: '2026-12-24' }]);
    for (const r of [row({ native_actions, verified_kind: 'group' }), row({ native_actions, line_user_id: 'U-friend' }),
      row({ native_actions, role: 'user' }), row({ native_actions: '{bad' }), row({})])
      expect('nativeActions' in project(r, scope, owner)).toBe(false);
  });

  it('擁有者私聊的角色回覆（含主動訊息）帶 displayText，但仍是 excluded、無 scope、無 content', () => {
    for (const r of [row({}), row({ verified_kind: null, audience: 'owner_dm' })])
      expect(project(r, scope, owner)).toMatchObject({ decision: 'excluded', scope: null, content: '', displayText: '角色回覆' });
  });

  it('擁有者私聊裡沒進記憶的使用者訊息也帶原文；進記憶的照舊不重複帶', () => {
    expect(project(row({ role: 'user', content: '[圖片]' }), scope, owner)).toMatchObject({ decision: 'excluded', displayText: '[圖片]' });
    const stored = project(row({ role: 'user', content: '嗨', memory_scope: scope }), scope, owner);
    expect(stored).toMatchObject({ decision: 'owner-text', content: '嗨' });
    expect('displayText' in stored).toBe(false);
  });

  it('群組、別人、沒有擁有者、空內容都不帶原文；過長截斷', () => {
    for (const r of [row({ verified_kind: 'group' }), row({ line_user_id: 'U-friend' }), row({ verified_kind: null }),
      row({ role: 'user', verified_kind: null, audience: 'owner_dm' }), row({ content: '' })])
      expect('displayText' in project(r, scope, owner)).toBe(false);
    expect('displayText' in project(row({}), scope, '')).toBe(false);
    expect(project(row({ content: 'x'.repeat(6000) }), scope, owner).displayText).toHaveLength(5000);
  });

  it('角色回覆只在 Worker 標了同一 scope 時進記憶；proactive、群組、別人、別的 scope 仍排除', () => {
    expect(project(row({ memory_scope: scope }), scope, owner)).toMatchObject({ decision: 'owner-text', scope, content: '角色回覆', role: 'assistant' });
    for (const r of [row({ memory_scope: 'b'.repeat(64) }), row({ verified_kind: null, audience: 'owner_dm', memory_scope: scope }),
      row({ verified_kind: 'group', memory_scope: scope }), row({ line_user_id: 'U-friend', memory_scope: scope }),
      row({ line_event_id: null, memory_scope: scope })])
      expect(project(r, scope, owner)).toMatchObject({ decision: 'excluded', scope: null, content: '' });
    // A scoped reply carries its paired quote's source; an excluded one never does.
    expect(project(row({ memory_scope: scope, memory_replay_source: 'c'.repeat(64) }), scope, owner).replaySource).toBe('c'.repeat(64));
    expect('replaySource' in project(row({ memory_replay_source: 'c'.repeat(64) }), scope, owner)).toBe(false);
  });
});
