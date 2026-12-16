import { describe, expect, it } from 'vitest';
import { COLLABORATION_UI_THEMES, resolveCollaborationAppearance, validateCollaborationCss } from '../features/collaboration/appearance';
import { CollaborationStore } from '../features/collaboration/store';
import { DEFAULT_COLLABORATION_SETTINGS } from '../features/collaboration/types';

describe('collaboration appearance', () => {
  it('keeps old backups usable and ignores unknown themes', () => {
    expect(resolveCollaborationAppearance({})).toMatchObject({ uiTheme: 'sully', dark: false, customCss: '' });
    expect(resolveCollaborationAppearance({ uiTheme: 'future-theme' as any })).toMatchObject({ uiTheme: 'sully', dark: false });
  });

  it.each(['charcoal', 'warm-night', 'midnight'] as const)('restores %s and custom CSS through backup', async uiTheme => {
    const customCss = '.collab-ui-root { --collab-accent: #b8d8c0; }';
    await CollaborationStore.saveSettings({ ...DEFAULT_COLLABORATION_SETTINGS, uiTheme, customCss });
    const backup = await CollaborationStore.exportBackup(false, true);
    await CollaborationStore.saveSettings({ ...DEFAULT_COLLABORATION_SETTINGS });
    await CollaborationStore.importBackup(backup);
    expect(resolveCollaborationAppearance(await CollaborationStore.loadSettings())).toMatchObject({ uiTheme, dark: true, customCss });
  });

  it('accepts scoped overrides including responsive rules', () => {
    expect(validateCollaborationCss('.collab-ui-root { --collab-bg: #202020; } @media (max-width: 600px) { .collab-ui-root .collab-message-bubble { border-radius: 12px; } }').isValid).toBe(true);
  });

  it.each([
    'body { color: red; }',
    '.collab-ui-root, body { color: red; }',
    '.collab-ui-root + main { display: none; }',
    '.collab-ui-root ~ * { display: none; }',
    '@import url("https://example.com/style.css");',
    '@font-face { font-family: example; src: url(example.woff); }',
    '.collab-ui-root { color: red;',
  ])('rejects invalid or unscoped CSS: %s', css => {
    expect(validateCollaborationCss(css).isValid).toBe(false);
    expect(resolveCollaborationAppearance({ customCss: css }).customCss).toBe('');
  });
});

it('localizes all nine theme cards without changing the matched preset IDs and swatches', () => {
  expect(COLLABORATION_UI_THEMES.map(({id,label,caption,presence,swatches})=>[id,label,caption,presence,swatches])).toEqual([
    ['sully','角色氣泡','SullyOS 原生佈局','預設顯示雙方頭貼',['#f4f6fa','#ffffff','#6366f1']],
    ['gpt','黑白助手','克制的 AI 對話佈局','預設不顯示頭貼',['#ffffff','#f4f4f4','#000000']],
    ['claude','暖紙長文','適合閱讀與寫作','預設不顯示頭貼',['#f7f6f2','#eee9df','#d97757']],
    ['gemini','漸光協作','輕盈的助手工作台','預設只顯示角色頭貼',['#ffffff','#eef3ff','#4d75e8']],
    ['kimi','輕量資料','資料與文件優先','預設不顯示頭貼',['#f6f8fc','#ffffff','#2864ff']],
    ['deepseek','理性工作台','清楚的推理分區','預設不顯示頭貼',['#f5f7fb','#ffffff','#4d6bfe']],
    ['charcoal','炭黑','石墨底色與柔和青綠','預設顯示雙方頭貼',['#171c1b','#232b28','#9fc8b1']],
    ['warm-night','暖灰夜讀','暖灰底色與低亮琥珀','預設不顯示頭貼',['#221f1d','#302b27','#dcb38f']],
    ['midnight','午夜藍','深藍底色與霧紫點綴','預設只顯示角色頭貼',['#171c2b','#242d42','#b5b9e9']],
  ]);
});
