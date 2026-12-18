import { describe, expect, it } from 'vitest';
import { project } from './lineImportScope';
import type { LineOutboxRow } from './types';

const scope = 'a'.repeat(64), owner = 'U-owner';
const row = (over: Partial<LineOutboxRow>): LineOutboxRow => ({
  id: 1, character_id: 'c', role: 'assistant', content: '角色回覆', source: 'line',
  line_event_id: 'ev', line_user_id: owner, created_at: 10, synced: 0, verified_kind: 'user', ...over,
});

describe('project：唯讀顯示原文只給擁有者 1:1，記憶匯入欄位不變', () => {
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
});
