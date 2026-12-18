import type { CollaborationAvatarMode, CollaborationSettings, CollaborationUiTheme } from './types';
import { validateScopedCss } from '../../utils/scopedCss';
import { maskCssComments } from '../../utils/cssRuleSelectors';

export const COLLABORATION_UI_THEMES: Array<{
  id: CollaborationUiTheme;
  label: string;
  caption: string;
  presence: string;
  emptyTitle: string;
  emptyDescription: string;
  swatches: [string, string, string];
  dark?: boolean;
}> = [
  { id: 'sully', label: '角色氣泡', caption: 'SullyOS 原生佈局', presence: '預設顯示雙方頭貼', emptyTitle: '從一件具體的事開始', emptyDescription: '上傳資料或參考圖，也可以直接告訴角色想完成什麼。', swatches: ['#f4f6fa', '#ffffff', '#6366f1'] },
  { id: 'gpt', label: '黑白助手', caption: '克制的 AI 對話佈局', presence: '預設不顯示頭貼', emptyTitle: '有什麼可以幫忙完成？', emptyDescription: '輸入任務、上傳檔案或圖片，或者選擇一個製作能力開始。', swatches: ['#ffffff', '#f4f4f4', '#000000'] },
  { id: 'claude', label: '暖紙長文', caption: '適合閱讀與寫作', presence: '預設不顯示頭貼', emptyTitle: '今天想一起做些什麼？', emptyDescription: '把資料和目標交給角色，適合整理、寫作與長文製作。', swatches: ['#f7f6f2', '#eee9df', '#d97757'] },
  { id: 'gemini', label: '漸光協作', caption: '輕盈的助手工作台', presence: '預設只顯示角色頭貼', emptyTitle: '你好，今天一起完成什麼？', emptyDescription: '角色會帶著最近聊天裡的連續感，在這裡專心處理任務。', swatches: ['#ffffff', '#eef3ff', '#4d75e8'] },
  { id: 'kimi', label: '輕量資料', caption: '資料與文件優先', presence: '預設不顯示頭貼', emptyTitle: '嗨，想從什麼任務開始？', emptyDescription: '上傳長文件、參考圖或直接描述目標，角色會整理好再交付。', swatches: ['#f6f8fc', '#ffffff', '#2864ff'] },
  { id: 'deepseek', label: '理性工作台', caption: '清楚的推理分區', presence: '預設不顯示頭貼', emptyTitle: '有什麼可以幫到你？', emptyDescription: '描述問題或上傳資料、圖片，角色會按步驟分析並完成。', swatches: ['#f5f7fb', '#ffffff', '#4d6bfe'] },
  { id: 'charcoal', label: '炭黑', caption: '石墨底色與柔和青綠', presence: '預設顯示雙方頭貼', emptyTitle: '安靜下來，做點什麼', emptyDescription: '把想法或資料交給角色，一起慢慢完成。', swatches: ['#171c1b', '#232b28', '#9fc8b1'], dark: true },
  { id: 'warm-night', label: '暖灰夜讀', caption: '暖灰底色與低亮琥珀', presence: '預設不顯示頭貼', emptyTitle: '留一盞燈，繼續寫', emptyDescription: '適合與角色一起讀資料、理思路和寫長文。', swatches: ['#221f1d', '#302b27', '#dcb38f'], dark: true },
  { id: 'midnight', label: '午夜藍', caption: '深藍底色與霧紫點綴', presence: '預設只顯示角色頭貼', emptyTitle: '夜深了，靈感還在', emptyDescription: '從一個問題開始，和角色一起把想法變成作品。', swatches: ['#171c2b', '#242d42', '#b5b9e9'], dark: true },
];
export type CollaborationUiThemeSpec = (typeof COLLABORATION_UI_THEMES)[number];

export const THEME_AVATAR_MODE: Record<CollaborationUiTheme, Exclude<CollaborationAvatarMode, 'theme'>> = {
  sully: 'both',
  gpt: 'none',
  claude: 'none',
  gemini: 'character',
  kimi: 'none',
  deepseek: 'none',
  charcoal: 'both',
  'warm-night': 'none',
  midnight: 'character',
};

export const COLLABORATION_CSS_EXAMPLE = `.collab-ui-root {
  --collab-accent: #9fc8b1;
}
.collab-ui-root .collab-message-bubble-user {
  border-radius: 14px !important;
}`;

export function validateCollaborationCss(css: string) {
  // Root overrides and descendants are allowed; siblings of the window are not.
  const result = validateScopedCss(css, /^\.collab-ui-root(?:$|\s+(?![+~])(?=\S)|\s*>)/, '.collab-ui-root 或它的子元素');
  const source = maskCssComments(css).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  if (/@(?!media\b|supports\b|container\b)[\w-]+/i.test(source)) {
    result.errors.push('这里只支持 @media、@supports、@container 条件规则，请移除其他 @ 规则。');
    result.isValid = false;
  }
  return result;
}

export function resolveCollaborationAppearance(settings: Partial<CollaborationSettings>) {
  const spec = COLLABORATION_UI_THEMES.find(item => item.id === settings.uiTheme) || COLLABORATION_UI_THEMES[0];
  const css = typeof settings.customCss === 'string' ? settings.customCss : '';
  return { uiTheme: spec.id, dark: !!spec.dark, customCss: validateCollaborationCss(css).isValid ? css : '' };
}

/** The share boundary is deliberately smaller than CollaborationSettings. */
export interface CollaborationAppearance {
  uiTheme: CollaborationUiTheme;
  customCss: string;
  avatarMode: CollaborationAvatarMode;
  avatarStyle: NonNullable<CollaborationSettings['avatarStyle']>;
}
export function validateCollaborationAppearance(value: unknown): CollaborationAppearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('協同工作美化格式無效');
  const v = value as Record<string, unknown>;
  const uiTheme = v.uiTheme ?? 'sully', avatarMode = v.avatarMode ?? 'theme', avatarStyle = v.avatarStyle ?? 'circle';
  if (!COLLABORATION_UI_THEMES.some(item => item.id === uiTheme)
    || !['theme','both','character','user','none'].includes(String(avatarMode))
    || !['circle','rounded','portrait'].includes(String(avatarStyle))) throw Error('協同工作美化選項無效');
  const customCss = v.customCss ?? '';
  if (typeof customCss !== 'string' || customCss.length > 8 * 1024 * 1024) throw Error('協同工作 CSS 無效');
  const check = validateCollaborationCss(customCss);
  if (!check.isValid) throw Error(check.errors.slice(0, 3).join('；'));
  return {uiTheme, customCss, avatarMode, avatarStyle} as CollaborationAppearance;
}
