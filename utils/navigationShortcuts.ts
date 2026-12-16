import { INSTALLED_APPS } from '../constants';
import { AppID } from '../types';
import { SETTINGS_SHORTCUTS as legacySettingsShortcuts, settingsParent, type SettingsShortcutId } from './floatingSettings';
export { settingsShortcutSection, isSettingsShortcut, type SettingsShortcutId } from './floatingSettings';
import { launcherDisplayName } from './launcherDisplayNames';
import { packageHas } from './iosPackage';

// Keep constants/analytics and all stored IDs unchanged. Names here are for display and search only.
export const NAVIGATION_SLOT_APPS = INSTALLED_APPS.filter(app => app.id !== AppID.CharCreatorDev)
  .map(app => ({ ...app, name: launcherDisplayName(app.id, app.name) }));
export const SETTINGS_SHORTCUTS = {
  navigation: '浮動快捷球設定', appearance: '外觀急救', backup: '備份與還原', api: 'API 設定',
  audio: '語音與寫歌', extensions: '擴充連線', amsg2: '主動訊息 2.0',
  'chat-presets': '切換聊天 API 預設', vision: '獨立圖片辨識', video: '影片理解',
  voice: '角色語音', stt: '語音辨識', location: '真實定位',
} as const satisfies Record<SettingsShortcutId, string>;
export const ROOM_SHORTCUT_MODES = [
  { id: 'room', name: '小小窩', detail: '角色的 2D 房間' },
  { id: 'worldHome', name: '家園', detail: '進入一起生活的世界' },
  { id: 'home3D', name: '拜訪 3D', detail: '進入角色的 3D 家園（測試版）' },
] as const;
type Entry = { id: string; name: string; detail: string; parent?: string; target?: 'characters' | 'resources' };
const pages = (...items: [string, string, Entry['target']?][]): Entry[] => items.map(([id, name, target]) => ({ id, name, detail: target === 'characters' ? '繼續選擇角色' : target === 'resources' ? '繼續選擇內容' : '直接開啟這個頁面', target }));
/** Only destinations with a matching App receiver belong here. No App modules are imported.
 * iOS 包不带的页面（docs/ios-package.md）不列出；已保存的这类快捷入口退回到所在 App 的首页。 */
export const APP_SHORTCUT_ENTRIES: Partial<Record<AppID, Entry[]>> = {
  [AppID.Settings]: Object.entries(SETTINGS_SHORTCUTS).map(([id, name]) => ({
    id, name, parent: settingsParent[id as SettingsShortcutId],
    detail: Object.values(settingsParent).includes(id as SettingsShortcutId) ? '選擇這個面板或個別功能' : '在目前頁面開啟',
  })),
  [AppID.Character]: pages(['identity', '角色設定', 'characters'], ['memory', '記憶', 'characters'], ['impression', '印象', 'characters'], ['plates', '門牌', 'characters'], ['chibi', '手辦櫃', 'characters'], ['stats', '角色統計', 'characters']),
  [AppID.Date]: pages(['entry', '見面準備', 'characters'], ['settings', '見面設定', 'characters'], ['history', '見面記錄', 'characters'], ['story', '劇情劇場']),
  [AppID.Call]: pages(['role-select', '通話準備', 'characters'], ['history', '通話記錄']),
  [AppID.CheckPhone]: pages(['home', '手機桌面', 'characters'], ['chat', '聊天記錄', 'characters'], ['contacts', '聯絡人', 'characters'], ['call', '通話記錄', 'characters'], ['taobao', '購物', 'characters'], ['waimai', '外送', 'characters'], ['social', '好友圈', 'characters'], ['aiagent', 'AI 助手', 'characters'], ['persona', '人生模擬', 'characters'], ['lifelog', '生活記錄', 'characters']),
  [AppID.MemoryPalace]: pages(['palace', '記憶房間', 'characters'], ['pixelHome', '像素家園', 'characters'], ['all', '全部記憶', 'characters'], ['boxes', '記憶盒', 'characters'], ['settings', '角色記憶設定', 'characters'], ['globalSettings', '全域記憶設定']),
  [AppID.Music]: pages(['search', '搜尋音樂'], ['player', '正在播放'], ['local', '本機音樂'], ['settings', '音樂設定']),
  [AppID.Novel]: pages(['shelf', '書稿', 'resources'], ['library', '角色創作檔案', 'characters'], ['create', '新增書稿']),
  [AppID.Songwriting]: pages(['shelf', '樂譜', 'resources'], ['create', '新增樂譜', 'characters']),
  [AppID.Appearance]: pages(['theme', '系統主題'], ['icons', 'App 圖示'], ['presets', '外觀預設'], ['sharing', '外觀裝扮']),
  [AppID.Bank]: pages(['game', '存錢小屋'], ['manage', '收支管理'], ['report', '統計報告']),
  [AppID.LifeRecord]: pages(['overview', '速記總覽'], ['diet', '飲食'], ['exercise', '運動與跟練'], ['todo', '個人待辦'], ['water', '飲水'], ['sleep', '睡眠'], ['period', '生理期'], ['med', '藥盒'], ['expense', '記帳']),
  [AppID.Social]: pages(['home', '動態首頁'], ['me', '我的首頁']),
  [AppID.Schedule]: pages(['quest', '任務契約'], ['server_events', '紀念日']),
  [AppID.VRWorld]: pages(['world', '世界大廳'], ['library', '圖書館'], ['music', '聽歌房'], ['guestbook', '留言簿'], ['gym', '娛樂室'], ['postoffice', '郵局'], ['theater', '劇院'], ['signal', '訊號墜落處'], ['sar', 'SAR 活動空間'], ['settings', '連線設定'], ['api', 'API 設定']).filter(entry => (entry.id !== 'postoffice' || packageHas('postOffice')) && (entry.id !== 'signal' || packageHas('signalPoetry'))),
};
export const CHARACTER_SHORTCUT_APPS = [AppID.Chat, AppID.Journal, AppID.Study, AppID.XhsFreeRoam, AppID.Guidebook, AppID.Gallery];
export const RESOURCE_SHORTCUT_APPS = [AppID.GroupChat, AppID.Worldbook];
export const hasShortcutChildren = (appId: AppID) => appId === AppID.Room || !!APP_SHORTCUT_ENTRIES[appId] || CHARACTER_SHORTCUT_APPS.includes(appId) || RESOURCE_SHORTCUT_APPS.includes(appId);
export const getShortcutEntry = (appId: AppID, entryId?: string) => APP_SHORTCUT_ENTRIES[appId]?.find(entry => entry.id === entryId);
export type NavigationShortcut = {
  appId: AppID;
  roomTab?: 'room' | 'worldHome' | 'home3D';
  characterId?: string;
  worldId?: string;
  entryId?: string;
  resourceId?: string;
  /** Display hint only; routing always uses the stable ID. */
  targetName?: string;
};
export type ShortcutCharacter = { id: string; name: string };
export type ShortcutWorld = { id: string; name: string };
export type ShortcutResources = Partial<Record<AppID, readonly ShortcutWorld[]>>;
const plainSearchText = (value: string) => value.normalize('NFKC').toLocaleLowerCase().trim();
// Exact UI-label aliases only. Never change saved target names or names shown on screen.
const shortcutSearchAliases = new Map<string, string>([
  ...Object.entries(legacySettingsShortcuts).map(([id, label]) => [label, SETTINGS_SHORTCUTS[id as SettingsShortcutId]] as const),
  ...INSTALLED_APPS.map(app => [app.name, launcherDisplayName(app.id, app.name)] as const),
  ['小小窝', '小小窩'],
  ['家园', '家園'],
  ['拜访 3D', '拜訪 3D'],
  ['角色设定', '角色設定'],
  ['记忆', '記憶'],
  ['门牌', '門牌'],
  ['手办柜', '手辦櫃'],
  ['角色统计', '角色統計'],
  ['见面准备', '見面準備'],
  ['见面设置', '見面設定'],
  ['见面记录', '見面記錄'],
  ['剧情剧场', '劇情劇場'],
  ['通话准备', '通話準備'],
  ['通话记录', '通話記錄'],
  ['手机桌面', '手機桌面'],
  ['聊天记录', '聊天記錄'],
  ['通讯录', '聯絡人'],
  ['购物', '購物'],
  ['外卖', '外送'],
  ['朋友圈', '好友圈'],
  ['智能体', 'AI 助手'],
  ['人生模拟', '人生模擬'],
  ['生活记录', '生活記錄'],
  ['记忆房间', '記憶房間'],
  ['像素家园', '像素家園'],
  ['全部记忆', '全部記憶'],
  ['记忆盒', '記憶盒'],
  ['角色记忆设置', '角色記憶設定'],
  ['全局记忆设置', '全域記憶設定'],
  ['我的音乐', '我的音樂'],
  ['搜索音乐', '搜尋音樂'],
  ['角色音乐角落', '角色音樂角落'],
  ['音乐设置', '音樂設定'],
  ['书稿', '書稿'],
  ['角色创作档案', '角色創作檔案'],
  ['新建书稿', '新增書稿'],
  ['乐谱', '樂譜'],
  ['新建乐谱', '新增樂譜'],
  ['系统主题', '系統主題'],
  ['应用图标', 'App 圖示'],
  ['外观预设', '外觀預設'],
  ['外观装扮', '外觀裝扮'],
  ['存钱小屋', '存錢小屋'],
  ['统计报告', '統計報告'],
  ['速记总览', '速記總覽'],
  ['饮食', '飲食'],
  ['锻炼与跟练', '運動與跟練'],
  ['个人待办', '個人待辦'],
  ['饮水', '飲水'],
  ['药盒', '藥盒'],
  ['记账', '記帳'],
  ['动态首页', '動態首頁'],
  ['我的主页', '我的首頁'],
  ['任务契约', '任務契約'],
  ['纪念日', '紀念日'],
  ['世界大厅', '世界大廳'],
  ['图书馆', '圖書館'],
  ['听歌房', '聽歌房'],
  ['娱乐室', '娛樂室'],
  ['邮局', '郵局'],
  ['剧院', '劇院'],
  ['信号坠落处', '訊號墜落處'],
  ['SAR 活动空间', 'SAR 活動空間'],
  ['接入设置', '連線設定'],
  ['API 设置', 'API 設定'],
  ['设置', '設定'],
  ['消息', '訊息'],
  ['通訊錄', '聯絡人'],
  ['手機主頁', '手機桌面'],
  ['搜索', '搜尋'],
  ['悬浮球', '浮動快捷球'],
  ['外觀救援', '外觀急救'],
  ['備份與恢復', '備份與還原'],
  ['API配置', 'API 設定'],
  ['扩展连接', '擴充連線'],
  ['视频', '影片'],
  ['識圖', '圖片辨識'],
].map(([legacy, current]) => [plainSearchText(legacy), plainSearchText(current)] as const));
const searchAliasPattern = new RegExp(
  [...shortcutSearchAliases.keys()].filter(Boolean).sort((a, b) => b.length - a.length)
    .map(label => label.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&')).join('|'),
  'gu',
);
export const normalizeShortcutSearchText = (value: string) =>
  plainSearchText(value).replace(searchAliasPattern, match => shortcutSearchAliases.get(match) ?? match);
export const shortcutSearchTerms = (query: string) => normalizeShortcutSearchText(query).split(/\s+/).filter(Boolean);
const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;
export function normalizeNavigationShortcut(value: unknown): NavigationShortcut | null {
  const raw: Record<string, unknown> | null = typeof value === 'string' ? { appId: value } : value && typeof value === 'object' ? value as Record<string, unknown> : null;
  const app = NAVIGATION_SLOT_APPS.find(item => item.id === raw?.appId);
  if (!raw || !app) return null;
  const shortcut: NavigationShortcut = { appId: app.id };
  const entry = getShortcutEntry(app.id, typeof raw.entryId === 'string' ? raw.entryId : undefined);
  if (entry) shortcut.entryId = entry.id;
  const mode = ROOM_SHORTCUT_MODES.find(item => item.id === raw.roomTab);
  if (raw.appId === AppID.Room && mode) shortcut.roomTab = mode.id;
  if (raw.appId === AppID.Room && shortcut.roomTab === 'worldHome') {
    if (validId(raw.worldId)) shortcut.worldId = raw.worldId;
  } else if ((raw.appId === AppID.Room && shortcut.roomTab) || CHARACTER_SHORTCUT_APPS.includes(app.id) || entry?.target === 'characters' || (app.id === AppID.Character && !entry)) {
    if (validId(raw.characterId)) shortcut.characterId = raw.characterId;
  }
  if ((RESOURCE_SHORTCUT_APPS.includes(app.id) || entry?.target === 'resources') && validId(raw.resourceId)) shortcut.resourceId = raw.resourceId;
  if ((shortcut.characterId || shortcut.worldId || shortcut.resourceId) && typeof raw.targetName === 'string') shortcut.targetName = raw.targetName.trim().slice(0, 80);
  return shortcut;
}
export function describeNavigationShortcut(shortcut: NavigationShortcut | null, characters: readonly ShortcutCharacter[] = []) {
  const app = NAVIGATION_SLOT_APPS.find(item => item.id === shortcut?.appId);
  if (!shortcut || !app) return { name: '尚未設定', detail: '選擇 App 或個別入口' };
  const mode = ROOM_SHORTCUT_MODES.find(item => item.id === shortcut.roomTab);
  const entry = getShortcutEntry(shortcut.appId, shortcut.entryId);
  const target = shortcut.characterId ? characters.find(item => item.id === shortcut.characterId)?.name || shortcut.targetName || '指定角色'
    : shortcut.worldId || shortcut.resourceId ? shortcut.targetName || '指定內容' : '';
  const parent = getShortcutEntry(shortcut.appId, entry?.parent);
  return { name: target || mode?.name || entry?.name || app.name, detail: [app.name, parent?.name, mode?.name || entry?.name, target].filter(Boolean).filter((part, index, list) => index === 0 || part !== list[index - 1]).join(' › ') };
}
export function matchesShortcutSearch(text: string, query: string) {
  const haystack = normalizeShortcutSearchText(text);
  return shortcutSearchTerms(query).every(part => haystack.includes(part));
}
