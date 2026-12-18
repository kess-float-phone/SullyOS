import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildWorldCognitionPreview,
  buildWorldCognitionPrompt,
  isWorldCognitionEnabled,
  diffWorldCognition,
  normalizeWorldCognition,
  resolveWorldCognitionScope,
  type WorldCognitionSettings,
} from './worldCognition';

const settings: WorldCognitionSettings = {
  version: 1,
  relation: 'parallel',
  positioning: {
    phone: '連結兩個世界的橋樑',
    originalWorld: '角色的家鄉',
    realWorld: '使用者生活的地方',
    link: '靠小手機傳訊息',
  },
  rules: [
    { id: 'a', name: '原作設定', world: 'original', knownFacts: '魔法存在', understanding: '不知道手機', channels: [], shareLimit: 'private', sourceNote: '' },
    { id: 'b', name: '公開近況', world: 'real', knownFacts: '今天晴天', understanding: '', channels: ['threads-public'], shareLimit: 'public', sourceNote: '已核對天氣' },
    { id: 'c', name: '小手機日常', world: 'phone', knownFacts: '住在虛擬空間', understanding: '', channels: ['app-private', 'app-group'], shareLimit: 'group', sourceNote: '' },
  ],
};

describe('worldCognition 主設定（世界關係＋定位）', () => {
  it('沒有設定時預覽為空、維持舊行為', () => {
    expect(buildWorldCognitionPreview(undefined, { characterId: 'x', world: 'original', channel: 'app-private' })).toBe('');
    expect(resolveWorldCognitionScope(undefined, { characterId: 'x', world: 'real', channel: 'app-group' })).toEqual([]);
  });

  it('預覽顯示世界關係、定位與自動沿用，不顯示工程 ID', () => {
    const preview = buildWorldCognitionPreview(settings, { characterId: 'x', world: 'original', channel: 'app-private' });
    expect(preview).toContain('世界關係：平行世界');
    expect(preview).toContain('小手機的定位：連結兩個世界的橋樑');
    expect(preview).toContain('自動沿用：角色卡、世界書、時間、天氣、位置、記憶');
    expect(preview).toContain('原作設定');
    expect(preview).toContain('使用者設定（未核對）');
    expect(preview).not.toContain('公開近況');
    expect(preview).toContain('開關關閉，僅預覽、不會送出');
  });

  it('舊資料相容：只有規則視為自訂、舊場景代號對照新場景', () => {
    const normalized = normalizeWorldCognition({
      rules: [
        { id: 'a', name: 'x', world: 'nope', channels: ['group', 'line', 'bad'], shareLimit: 'everyone' },
        { id: 'a', name: 'dup' },
        'junk',
      ],
    });
    expect(normalized.relation).toBe('custom');
    expect(normalized.rules).toHaveLength(1);
    expect(normalized.rules[0].world).toBe('original');
    expect(normalized.rules[0].channels).toEqual(['app-group', 'line-private']);
    expect(normalized.rules[0].shareLimit).toBe('private');
    expect(normalizeWorldCognition({ relation: 'nope', rules: [] }).relation).toBeUndefined();
  });

  it('差異摘要含主設定與進階規則，不顯示工程 ID', () => {
    const after: WorldCognitionSettings = {
      ...settings,
      relation: 'same',
      rules: [
        { ...settings.rules[0], knownFacts: '魔法與龍都存在' },
        { id: 'd', name: '', world: 'real', knownFacts: '', understanding: '', channels: [], shareLimit: 'private', sourceNote: '' },
      ],
    };
    const diff = diffWorldCognition(settings, after);
    expect(diff.added).toEqual(['未命名規則']);
    expect(diff.changed).toEqual(['世界關係', '原作設定']);
    expect(diff.removed).toEqual(['公開近況', '小手機日常']);
  });
});

describe('worldCognition 進階規則範圍', () => {
  it('原生群聊與 LINE 群聊分開，私人規則不進群聊／公開', () => {
    const appGroup = resolveWorldCognitionScope(settings, { characterId: 'x', world: 'phone', channel: 'app-group' });
    expect(appGroup.find((r) => r.rule.id === 'c')?.applicable).toBe(true);
    const lineGroup = resolveWorldCognitionScope(settings, { characterId: 'x', world: 'phone', channel: 'line-group' });
    expect(lineGroup.find((r) => r.rule.id === 'c')?.applicable).toBe(false);
    const pub = resolveWorldCognitionScope(settings, { characterId: 'x', world: 'real', channel: 'threads-public' });
    expect(pub.find((r) => r.rule.id === 'b')?.applicable).toBe(true);
    const privInPublic = resolveWorldCognitionScope(settings, { characterId: 'x', world: 'original', channel: 'threads-public' });
    expect(privInPublic.find((r) => r.rule.id === 'a')?.applicable).toBe(false);
  });
});

describe('worldCognition 統一接入（開關預設關）', () => {
  it('開關預設關：缺省／舊資料／非 true 一律關，各場景片段為空', () => {
    expect(isWorldCognitionEnabled(undefined)).toBe(false);
    expect(isWorldCognitionEnabled(settings)).toBe(false);
    expect(normalizeWorldCognition({ rules: [] }).enabled).toBe(false);
    expect(normalizeWorldCognition({ enabled: 'yes', rules: [] }).enabled).toBe(false);
    for (const channel of ['app-private', 'app-group', 'line-private', 'line-group', 'threads-draft', 'threads-public'] as const) {
      expect(buildWorldCognitionPrompt(settings, channel)).toBe('');
    }
    expect(buildWorldCognitionPrompt(undefined)).toBe('');
  });

  it('開啟後同一份設定作用各平台，進階規則依分享上限過濾', () => {
    const on: WorldCognitionSettings = { ...settings, enabled: true };
    for (const channel of ['app-private', 'app-group', 'line-private', 'line-group', 'threads-draft', 'threads-public'] as const) {
      const fragment = buildWorldCognitionPrompt(on, channel);
      expect(fragment).toContain('世界關係：平行世界');
      expect(fragment).toContain('小手機的定位：連結兩個世界的橋樑');
      expect(fragment).toContain('直接沿用即可');
    }
    // 私人規則只進私人場景；群聊規則不進 LINE 群聊（場景限制）；公開只帶公開規則
    expect(buildWorldCognitionPrompt(on, 'app-private')).toContain('原作設定');
    expect(buildWorldCognitionPrompt(on, 'app-group')).not.toContain('原作設定');
    expect(buildWorldCognitionPrompt(on, 'app-group')).toContain('小手機日常');
    expect(buildWorldCognitionPrompt(on, 'line-group')).not.toContain('小手機日常');
    expect(buildWorldCognitionPrompt(on, 'threads-public')).toContain('公開近況');
    expect(buildWorldCognitionPrompt(on, 'threads-public')).not.toContain('原作設定');
  });

  it('只有世界關係、沒有進階規則也能生成片段', () => {
    const fragment = buildWorldCognitionPrompt(
      { version: 1, enabled: true, relation: 'same', rules: [] }, 'line-private');
    expect(fragment).toContain('世界關係：同一世界');
  });

  it('預覽在開啟時標示會送出的片段', () => {
    const scope = { characterId: 'x', world: 'original' as const, channel: 'app-private' as const };
    expect(buildWorldCognitionPreview({ ...settings, enabled: true }, scope)).toContain('會送出的片段');
  });

  it('接線守衛：原生／LINE／Threads 入口共用同一份設定，編輯器主設定在前、進階收納', () => {
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
    expect(read('./chatPrompts.ts')).toContain("buildWorldCognitionPrompt(char.worldCognition, 'app-private')");
    expect(read('../apps/GroupChat.tsx')).toContain("buildWorldCognitionPrompt(member.worldCognition, 'app-group')");
    expect(read('./threadsLocalReply.ts')).toContain("buildWorldCognitionPrompt(char.worldCognition, 'threads-draft')");
    const snapshot = read('./lineSnapshot.ts');
    expect(snapshot).toContain("buildWorldCognitionPrompt(char.worldCognition, 'line-private')");
    expect(snapshot).toContain("buildWorldCognitionPrompt(char.worldCognition, 'line-group')");
    expect(snapshot).toContain("buildWorldCognitionPrompt(char.worldCognition, 'threads-public')");
    const workerContext = read('../worker/line/src/context.ts');
    expect(workerContext).toContain('snapshot.worldCognitionText?.lineGroup');
    expect(workerContext).toContain('snapshot.worldCognitionText?.threadsPublic');
    const editor = read('../components/character/WorldCognitionEditor.tsx');
    expect(editor).toContain('世界關係');
    expect(editor).toContain('統一接入原生／LINE／Threads 生成（預設關');
    expect(editor).toContain('進階設定（來源分類／分享上限／場景限制／預覽）');
    expect(editor).toContain('自動沿用，不用重填');
    expect(editor).not.toContain('>{rule.id}<'); // key 用法不算顯示工程 ID
  });
});
