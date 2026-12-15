// worker/line/src/worldbook.ts
// 世界書純函式移植：與前端 utils/worldbook.ts + utils/worldbookScenes.ts
// 同一份語意，零依賴、不碰瀏覽器 API，可在 Cloudflare Worker 跑。
//
// 差異（刻意、見設計）：
// - 不帶 deferredRollBooks 推遲抽籤邏輯——LINE 快照不走 fire-pack，
//   機率條目 Worker 每輪現抽，與前端同一函式 rollWorldbookProbability。
// - 沒有推遲標記時，formatWorldbookSection 的輸出與前端逐字一致
//   （對照測試 worker/line/src/context.test.ts 釘住）。

import type { LineWorldbook } from './types';

export type WorldbookLike = LineWorldbook;

export interface WorldbookScanMessage {
  role?: string;
  content: unknown;
}

export interface ResolvedWorldbookEntry {
  book: WorldbookLike;
  content: string;
  position: number;
  order: number;
}

export interface WorldbookSystemSections {
  beforeCharacter: ResolvedWorldbookEntry[];
  afterCharacter: ResolvedWorldbookEntry[];
  authorsNoteTop: ResolvedWorldbookEntry[];
  authorsNoteBottom: ResolvedWorldbookEntry[];
  atDepth: ResolvedWorldbookEntry[];
  beforeExamples: ResolvedWorldbookEntry[];
  afterExamples: ResolvedWorldbookEntry[];
}

// ─── 生效場景（utils/worldbookScenes.ts 的判定部分） ───

const WORLDBOOK_SCENE_CATEGORIES = [
  { id: 'chat', subs: [
    { id: 'chat.private' }, { id: 'chat.collaboration' }, { id: 'chat.qqBridge', hidden: true },
  ] },
  { id: 'proactive', subs: [
    { id: 'proactive.scheduled' }, { id: 'proactive.self' }, { id: 'proactive.away' }, { id: 'proactive.dateLeave' },
  ] },
  { id: 'group', subs: [
    { id: 'group.groupChat' }, { id: 'group.charPrivate' },
  ] },
  { id: 'offline', subs: [
    { id: 'offline.date' }, { id: 'offline.call' }, { id: 'offline.outing' },
    { id: 'offline.home3d' }, { id: 'offline.companion' }, { id: 'offline.room' },
  ] },
  { id: 'apps', subs: [
    { id: 'apps.storyTheater', appManaged: true }, { id: 'apps.trpg' }, { id: 'apps.spark' },
    { id: 'apps.friendFeed' }, { id: 'apps.checkPhone' }, { id: 'apps.personaSim' },
    { id: 'apps.dream' }, { id: 'apps.schedule' }, { id: 'apps.scheduleTheater' },
    { id: 'apps.timeContract' }, { id: 'apps.journal' }, { id: 'apps.study' },
    { id: 'apps.songwriting' }, { id: 'apps.guidebook' }, { id: 'apps.novel' },
    { id: 'apps.lifeSim' }, { id: 'apps.freeRoam' }, { id: 'apps.vrFreeRoam' },
    { id: 'apps.vrTheater' }, { id: 'apps.vrChipNote' }, { id: 'apps.worldHome' },
    { id: 'apps.memoryDive' }, { id: 'apps.like520' }, { id: 'apps.qixi' },
    { id: 'apps.valentine' }, { id: 'apps.whiteDay' }, { id: 'apps.customApps' },
    { id: 'apps.bank', hidden: true }, { id: 'apps.handbook', hidden: true },
  ] },
  { id: 'memory', subs: [
    { id: 'memory.summary' }, { id: 'memory.impression' }, { id: 'memory.style' }, { id: 'memory.palace' },
  ] },
] as const;

type SceneId = (typeof WORLDBOOK_SCENE_CATEGORIES)[number]['subs'][number]['id'];

const CATEGORY_BY_ID = new Map(WORLDBOOK_SCENE_CATEGORIES.map(c => [c.id, c]));
const SUB_BY_ID = new Map(
  WORLDBOOK_SCENE_CATEGORIES.flatMap(c => c.subs.map(s => [s.id, { sub: s, category: c }] as const)),
);

const worldbookSceneCategoryOf = (sceneId: string): string | undefined =>
  SUB_BY_ID.get(sceneId as SceneId)?.category.id;

const isWorldbookSceneEnabled = (scenes: string[] | undefined | null, sceneId: string): boolean => {
  if (scenes == null) return true;
  return scenes.includes(sceneId) || scenes.includes(worldbookSceneCategoryOf(sceneId) ?? '');
};

export const isWorldbookSceneAllowed = (
  book: Pick<WorldbookLike, 'scenes'>,
  scene: string,
): boolean =>
  (SUB_BY_ID.get(scene as SceneId)?.sub as { appManaged?: boolean } | undefined)?.appManaged === true
  || isWorldbookSceneEnabled(book.scenes, scene);

export const filterWorldbooksForScene = <T extends Pick<WorldbookLike, 'scenes'>>(
  books: T[],
  scene?: string,
): T[] => (scene ? books.filter(book => isWorldbookSceneAllowed(book, scene)) : books);

// ─── 關鍵字比對與解析（utils/worldbook.ts） ───

const clamp = (value: unknown, min: number, max: number, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const keywordMatches = (
  text: string,
  keyword: string,
  caseSensitive: boolean,
  wholeWords: boolean,
): boolean => {
  if (!keyword) return false;
  if (!wholeWords) {
    return caseSensitive
      ? text.includes(keyword)
      : text.toLocaleLowerCase().includes(keyword.toLocaleLowerCase());
  }
  const flags = caseSensitive ? 'u' : 'iu';
  const escaped = escapeRegExp(keyword);
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])`, flags).test(text);
};

const messageText = (message: WorldbookScanMessage): string => {
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .map(part => (typeof part === 'string' ? part : (part as { text?: string })?.text || ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
};

const scanTextForBook = (book: WorldbookLike, messages: WorldbookScanMessage[]): string => {
  const depth = Math.max(0, Math.floor(book.scanDepth ?? 4));
  if (depth === 0) return '';
  return messages.slice(-depth).map(messageText).filter(Boolean).join('\n');
};

const secondaryConditionPasses = (
  book: WorldbookLike,
  text: string,
  caseSensitive: boolean,
  wholeWords: boolean,
): boolean => {
  if (!book.selective) return true;
  const secondary = book.keysecondary || [];
  if (secondary.length === 0) return true;
  const matches = secondary.map(key => keywordMatches(text, key, caseSensitive, wholeWords));
  const logic = book.selectiveLogic ?? 0;
  if (logic === 1) return !matches.every(Boolean);
  if (logic === 2) return !matches.some(Boolean);
  if (logic === 3) return matches.every(Boolean);
  return matches.some(Boolean);
};

/** 按概率觸發的世界書條目抽一次籤（概率按 0–100）。與前端同一函式。 */
export const rollWorldbookProbability = (probability: number, random: () => number = Math.random): boolean => {
  if (probability <= 0) return false;
  if (probability >= 100) return true;
  return random() * 100 < probability;
};

export const isWorldbookEntryActive = (
  book: WorldbookLike,
  messages: WorldbookScanMessage[] = [],
): boolean => {
  if (book.disable || book.bookDisabled) return false;

  const primary = book.key || [];
  const isConstant = book.constant ?? primary.length === 0;
  const text = scanTextForBook(book, messages);
  const caseSensitive = book.caseSensitive === true;
  const wholeWords = book.matchWholeWords === true;

  if (!isConstant) {
    if (primary.length === 0) return false;
    if (!primary.some(key => keywordMatches(text, key, caseSensitive, wholeWords))) return false;
    if (!secondaryConditionPasses(book, text, caseSensitive, wholeWords)) return false;
  }

  // LINE 不走 fire-pack 推遲抽籤：這裡現抽，與前端每輪重抽一致。
  if (book.useProbability && !rollWorldbookProbability(clamp(book.probability, 0, 100, 100))) return false;

  return true;
};

export const expandWorldbookMacros = (content: string, charName: string, userName: string): string => {
  let expanded = content;
  if (charName) expanded = expanded.replace(/{{\s*char\s*}}/gi, charName);
  if (userName) expanded = expanded.replace(/{{\s*user\s*}}/gi, userName);
  return expanded;
};

export const resolveWorldbookEntries = (
  books: WorldbookLike[] = [],
  messages: WorldbookScanMessage[] = [],
  charName = '',
  userName = '',
): ResolvedWorldbookEntry[] => books
  .filter(book => isWorldbookEntryActive(book, messages))
  .map(book => ({
    book,
    content: expandWorldbookMacros(book.content || '', charName, userName),
    position: book.position ?? 1,
    order: Number.isFinite(book.order) ? Number(book.order) : 100,
  }))
  .filter(entry => entry.content.trim())
  .sort((a, b) => a.order - b.order);

export const splitWorldbookSections = (entries: ResolvedWorldbookEntry[]): WorldbookSystemSections => ({
  beforeCharacter: entries.filter(entry => entry.position === 0),
  afterCharacter: entries.filter(entry => entry.position === 1),
  authorsNoteTop: entries.filter(entry => entry.position === 2),
  authorsNoteBottom: entries.filter(entry => entry.position === 3),
  atDepth: entries.filter(entry => entry.position === 4),
  beforeExamples: entries.filter(entry => entry.position === 5),
  afterExamples: entries.filter(entry => entry.position === 6),
});

export const formatWorldbookSection = (
  entries: ResolvedWorldbookEntry[],
  heading: string,
): string => {
  if (entries.length === 0) return '';
  // 沒有推遲抽籤的條目時，與前端輸出逐字一致（見本檔檔頭）。
  let output = `### ${heading}\n`;
  let lastLegacyCategory = '';
  for (const entry of entries) {
    let block = '';
    if (entry.book.sourceUid === undefined) {
      const category = entry.book.category || '通用设定 (General)';
      if (category !== lastLegacyCategory) {
        output += `#### [${category}]\n`;
        lastLegacyCategory = category;
      }
      block += `**Title: ${entry.book.title}**\n`;
    }
    output += `${block}${entry.content.trim()}\n---\n`;
  }
  return `${output}\n`;
};

export const injectWorldbookDepthEntries = <T extends WorldbookScanMessage>(
  messages: T[],
  entries: ResolvedWorldbookEntry[],
): Array<T | { role: 'system' | 'user' | 'assistant'; content: string }> => {
  if (entries.length === 0) return [...messages];
  const buckets = new Map<number, ResolvedWorldbookEntry[]>();
  for (const entry of entries) {
    const depth = Math.max(0, Math.floor(entry.book.depth ?? 4));
    const index = Math.max(0, messages.length - depth);
    const bucket = buckets.get(index) || [];
    bucket.push(entry);
    buckets.set(index, bucket);
  }

  const result: Array<T | { role: 'system' | 'user' | 'assistant'; content: string }> = [];
  for (let index = 0; index <= messages.length; index += 1) {
    const bucket = buckets.get(index) || [];
    for (const entry of bucket) {
      const roleValue = entry.book.role ?? 0;
      const role = roleValue === 1 ? 'user' : roleValue === 2 ? 'assistant' : 'system';
      result.push({ role, content: entry.content.trim() });
    }
    if (index < messages.length) result.push(messages[index]);
  }
  return result;
};
