import { describe, expect, it } from 'vitest';
import {
  buildWorldCognitionPreview,
  diffWorldCognition,
  normalizeWorldCognition,
  resolveWorldCognitionScope,
  type WorldCognitionSettings,
} from './worldCognition';

const settings: WorldCognitionSettings = {
  version: 1,
  rules: [
    { id: 'a', name: '原作設定', world: 'original', knownFacts: '魔法存在', understanding: '不知道手機', channels: [], shareLimit: 'private', sourceNote: '' },
    { id: 'b', name: '公開近況', world: 'real', knownFacts: '今天晴天', understanding: '', channels: ['threads-public'], shareLimit: 'public', sourceNote: '已核對天氣' },
    { id: 'c', name: '小手機日常', world: 'phone', knownFacts: '住在虛擬空間', understanding: '', channels: ['app-private', 'group'], shareLimit: 'group', sourceNote: '' },
  ],
};

describe('worldCognition A 期', () => {
  it('沒有設定時預覽為空、維持舊行為', () => {
    expect(buildWorldCognitionPreview(undefined, { characterId: 'x', world: 'original', channel: 'app-private' })).toBe('');
    expect(resolveWorldCognitionScope(undefined, { characterId: 'x', world: 'real', channel: 'group' })).toEqual([]);
  });

  it('範圍解析分開世界與平台，私人規則不進公開情境', () => {
    const pub = resolveWorldCognitionScope(settings, { characterId: 'x', world: 'real', channel: 'threads-public' });
    expect(pub.find((r) => r.rule.id === 'b')?.applicable).toBe(true);
    const privInPublic = resolveWorldCognitionScope(settings, { characterId: 'x', world: 'original', channel: 'threads-public' });
    expect(privInPublic.find((r) => r.rule.id === 'a')?.applicable).toBe(false);
    const group = resolveWorldCognitionScope(settings, { characterId: 'x', world: 'phone', channel: 'group' });
    expect(group.find((r) => r.rule.id === 'c')?.applicable).toBe(true);
    const line = resolveWorldCognitionScope(settings, { characterId: 'x', world: 'phone', channel: 'line' });
    expect(line.find((r) => r.rule.id === 'c')?.applicable).toBe(false);
  });

  it('預覽只含適用規則並標示來源', () => {
    const preview = buildWorldCognitionPreview(settings, { characterId: 'x', world: 'original', channel: 'app-private' });
    expect(preview).toContain('原作設定');
    expect(preview).toContain('使用者設定（未核對）');
    expect(preview).not.toContain('公開近況');
    expect(preview).toContain('尚未接入生成');
  });

  it('正規化舊資料：不合法值回退安全預設、重複 id 去重', () => {
    const normalized = normalizeWorldCognition({
      rules: [
        { id: 'a', name: 'x', world: 'nope', channels: ['group', 'bad'], shareLimit: 'everyone' },
        { id: 'a', name: 'dup' },
        'junk',
      ],
    });
    expect(normalized.rules).toHaveLength(1);
    expect(normalized.rules[0].world).toBe('original');
    expect(normalized.rules[0].channels).toEqual(['group']);
    expect(normalized.rules[0].shareLimit).toBe('private');
  });

  it('差異摘要分新增／修改／移除', () => {
    const after: WorldCognitionSettings = {
      version: 1,
      rules: [
        { ...settings.rules[0], knownFacts: '魔法與龍都存在' },
        { id: 'd', name: '新規則', world: 'real', knownFacts: '', understanding: '', channels: [], shareLimit: 'private', sourceNote: '' },
      ],
    };
    const diff = diffWorldCognition(settings, after);
    expect(diff.added).toEqual(['新規則']);
    expect(diff.changed).toEqual(['原作設定']);
    expect(diff.removed).toEqual(['公開近況', '小手機日常']);
  });
});
