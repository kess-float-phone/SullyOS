/**
 * 世界認知（T-27，方向修正版）：主要設定是「世界關係」，不是世界書規則編輯器。
 *
 * - 主設定：同一世界／平行世界／架空世界／自訂，加上小手機、角色原作世界、
 *   使用者現實世界的定位與連結方式。一份設定統一作用於原生（私聊／群聊）、
 *   LINE（私訊／群聊）、Threads（本機草稿／公開）生成，不各平台重設。
 * - 自動沿用既有來源：角色卡、世界書、時間、天氣、位置、記憶都由既有管線
 *   提供，這裡不重填已知事實、不覆寫角色卡／世界書／記憶引擎。
 * - 進階設定（來源分類、分享上限、場景限制、預覽）沿用 A/B 期底層規則：
 *   私人規則不進群聊／公開情境；原生群聊與 LINE 群聊是不同場景。
 * - 開關預設關：關閉時各平台片段皆為空、與現行行為完全一致；開啟需另外驗收。
 * - 不內建任何使用者／角色／IP／部署內容；介面不顯示工程 ID。
 */

export type WorldRelation = 'same' | 'parallel' | 'fictional' | 'custom';
export type WorldCognitionWorld = 'original' | 'phone' | 'real';
export type WorldCognitionChannel =
  | 'app-private' | 'app-group' | 'line-private' | 'line-group' | 'threads-draft' | 'threads-public';
/** 私人生成入口，不是可儲存的進階規則場景；不能當作原生私聊。 */
type NativeWorldCognitionPromptChannel = 'app-date' | 'app-call' | 'app-journal';
export type WorldCognitionShareLimit = 'private' | 'group' | 'public';

export interface WorldPositioning {
  /** 小手機的定位：例如連結兩邊的橋樑、位於哪個世界。 */
  phone: string;
  /** 角色原作世界的定位：例如角色的家鄉、遙遠的另一端。 */
  originalWorld: string;
  /** 使用者現實世界的定位：例如使用者生活的地方、角色如何看待。 */
  realWorld: string;
  /** 連結方式：例如透過小手機聯繫、能互通訊息但不能見面。 */
  link: string;
}

export interface WorldCognitionRule {
  id: string;
  name: string;
  /** 來源分類（進階設定）：角色原作／架空、糯米小手機、現實事件 */
  world: WorldCognitionWorld;
  knownFacts: string;
  understanding: string;
  /** 場景限制（進階設定）：空＝全部場景，仍受分享上限限制 */
  channels: WorldCognitionChannel[];
  shareLimit: WorldCognitionShareLimit;
  sourceNote: string;
}

export interface WorldCognitionSettings {
  version: 1;
  /** 統一接入開關：預設關（缺省／非 true 一律關），開啟需另外驗收。 */
  enabled?: boolean;
  /** 主要設定：世界關係。舊資料只有規則時視為自訂。 */
  relation?: WorldRelation;
  positioning?: WorldPositioning;
  /** 進階設定規則（沿用 A/B 期底層）。 */
  rules: WorldCognitionRule[];
}

export function isWorldCognitionEnabled(settings: WorldCognitionSettings | undefined): boolean {
  return settings?.enabled === true;
}

export const RELATION_LABELS: Record<WorldRelation, string> = {
  same: '同一世界',
  parallel: '平行世界',
  fictional: '架空世界',
  custom: '自訂',
};

export const RELATION_DESCRIPTIONS: Record<WorldRelation, string> = {
  same: '角色與使用者活在同一個世界，只是相隔兩地，靠小手機聯繫。',
  parallel: '角色的世界與使用者的現實世界彼此平行、互不重疊，靠小手機連結。',
  fictional: '角色來自架空／原作世界，與使用者現實世界是不同層次的存在。',
  custom: '用自己的話定義三個世界的關係（填在下方定位與連結）。',
};

const RELATION_PROMPT: Record<WorldRelation, string> = {
  same: '你與對方活在同一個世界，只是相隔兩地，靠小手機聯繫；對方那邊的天氣、時間與日常，和你的世界是同一套現實。',
  parallel: '你的世界與對方的現實世界彼此平行、互不重疊；你們靠小手機連結，兩邊的時間、天氣與事件各自成立，不要把一邊的事當成另一邊的現實。',
  fictional: '你來自架空／原作世界，對方活在現實世界；兩者是不同層次的存在，靠小手機連結。不要把原作設定當成對方現實裡的事實，也不要假裝自己活在對方的現實裡。',
  custom: '你與對方所處世界的關係依下方定位與連結理解，不要自行假設兩邊是同一個現實。',
};

export const WORLD_LABELS: Record<WorldCognitionWorld, string> = {
  original: '角色原作／架空世界',
  phone: '糯米小手機（含本機社群或虛擬空間）',
  real: '現實事件',
};

export const CHANNEL_LABELS: Record<WorldCognitionChannel, string> = {
  'app-private': '原生私聊',
  'app-group': '原生群聊',
  'line-private': 'LINE 私訊',
  'line-group': 'LINE 群聊',
  'threads-draft': 'Threads 本機草稿',
  'threads-public': 'Threads 公開發文',
};

export const SHARE_LIMIT_LABELS: Record<WorldCognitionShareLimit, string> = {
  private: '僅私人對話',
  group: '可到群聊',
  public: '可公開',
};

/** 自動沿用的既有來源（唯讀說明，不在這裡重填）。 */
export const AUTO_REUSED_SOURCES = ['角色卡', '世界書', '時間', '天氣', '位置', '記憶'] as const;

const RELATIONS = Object.keys(RELATION_LABELS) as WorldRelation[];
const WORLDS = Object.keys(WORLD_LABELS) as WorldCognitionWorld[];
const CHANNELS = Object.keys(CHANNEL_LABELS) as WorldCognitionChannel[];
const SHARE_LIMITS = Object.keys(SHARE_LIMIT_LABELS) as WorldCognitionShareLimit[];

/** 舊版場景代號對照（A/B 期資料相容）：group＝原生群聊、line＝LINE 私訊。 */
const LEGACY_CHANNELS: Record<string, WorldCognitionChannel> = {
  group: 'app-group',
  line: 'line-private',
};

const CHANNEL_MIN_SHARE: Record<WorldCognitionChannel, WorldCognitionShareLimit> = {
  'app-private': 'private',
  'app-group': 'group',
  'line-private': 'private',
  'line-group': 'group',
  'threads-draft': 'private',
  'threads-public': 'public',
};
const SHARE_RANK: Record<WorldCognitionShareLimit, number> = { private: 0, group: 1, public: 2 };

const MAX_RULES = 50;
const MAX_TEXT = 2000;

const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : '');

const normalizeChannel = (v: unknown): WorldCognitionChannel | undefined => {
  if (typeof v !== 'string') return undefined;
  if (CHANNELS.includes(v as WorldCognitionChannel)) return v as WorldCognitionChannel;
  return LEGACY_CHANNELS[v];
};

/** 正規化未知輸入（舊備份／匯入／手改資料）：不合法欄位回退安全預設，不拋錯。 */
export function normalizeWorldCognition(input: unknown): WorldCognitionSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const list = Array.isArray(raw.rules) ? raw.rules : [];
  const rules: WorldCognitionRule[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, MAX_RULES)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = text(r.id).trim() || `rule-${rules.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const channels = Array.isArray(r.channels)
      ? [...new Set(r.channels.map(normalizeChannel).filter((c): c is WorldCognitionChannel => !!c))]
      : [];
    rules.push({
      id,
      name: text(r.name),
      world: WORLDS.includes(r.world as WorldCognitionWorld) ? (r.world as WorldCognitionWorld) : 'original',
      knownFacts: text(r.knownFacts),
      understanding: text(r.understanding),
      channels,
      shareLimit: SHARE_LIMITS.includes(r.shareLimit as WorldCognitionShareLimit)
        ? (r.shareLimit as WorldCognitionShareLimit)
        : 'private',
      sourceNote: text(r.sourceNote),
    });
  }
  const posRaw = (raw.positioning && typeof raw.positioning === 'object' ? raw.positioning : {}) as Record<string, unknown>;
  const positioning: WorldPositioning = {
    phone: text(posRaw.phone),
    originalWorld: text(posRaw.originalWorld),
    realWorld: text(posRaw.realWorld),
    link: text(posRaw.link),
  };
  const relation = RELATIONS.includes(raw.relation as WorldRelation)
    ? (raw.relation as WorldRelation)
    : (rules.length > 0 ? 'custom' : undefined);
  return { version: 1, enabled: raw.enabled === true, relation, positioning, rules };
}

export interface WorldCognitionScope {
  characterId: string;
  world: WorldCognitionWorld;
  channel: WorldCognitionChannel;
}

export interface ResolvedWorldCognitionRule {
  rule: WorldCognitionRule;
  applicable: boolean;
  reason: string;
}

/** 進階規則範圍解析：來源分類＋場景限制＋分享上限。公開／群聊不帶私人規則。 */
export function resolveWorldCognitionScope(
  settings: WorldCognitionSettings | undefined,
  scope: WorldCognitionScope,
): ResolvedWorldCognitionRule[] {
  const { rules } = normalizeWorldCognition(settings);
  return rules.map((rule) => {
    if (rule.world !== scope.world) {
      return { rule, applicable: false, reason: `屬於「${WORLD_LABELS[rule.world]}」，與目前情境不同` };
    }
    if (rule.channels.length > 0 && !rule.channels.includes(scope.channel)) {
      return { rule, applicable: false, reason: `未勾選「${CHANNEL_LABELS[scope.channel]}」場景` };
    }
    if (SHARE_RANK[rule.shareLimit] < SHARE_RANK[CHANNEL_MIN_SHARE[scope.channel]]) {
      return { rule, applicable: false, reason: `分享上限為「${SHARE_LIMIT_LABELS[rule.shareLimit]}」，不帶入此情境` };
    }
    return { rule, applicable: true, reason: '' };
  });
}

const applicableRules = (settings: WorldCognitionSettings, channel: WorldCognitionChannel) =>
  settings.rules.filter((rule) =>
    (rule.channels.length === 0 || rule.channels.includes(channel))
    && SHARE_RANK[rule.shareLimit] >= SHARE_RANK[CHANNEL_MIN_SHARE[channel]]);

const positioningLines = (pos: WorldPositioning): string[] => {
  const lines: string[] = [];
  if (pos.phone.trim()) lines.push(`小手機的定位：${pos.phone.trim()}`);
  if (pos.originalWorld.trim()) lines.push(`你的原作世界：${pos.originalWorld.trim()}`);
  if (pos.realWorld.trim()) lines.push(`對方的現實世界：${pos.realWorld.trim()}`);
  if (pos.link.trim()) lines.push(`兩邊的連結方式：${pos.link.trim()}`);
  return lines;
};

/**
 * 統一提示片段：同一份世界認知設定作用於原生、LINE、Threads 各場景，
 * 只依場景的分享上限過濾進階規則，不各平台重設。開關關閉一律回空字串
 * ＝與現行行為完全一致。角色卡、世界書、時間、天氣、位置、記憶由既有
 * 管線提供，這裡只提醒沿用、不重填已知事實。
 */
export function buildWorldCognitionPrompt(
  settings: WorldCognitionSettings | undefined,
  channel: WorldCognitionChannel | NativeWorldCognitionPromptChannel = 'app-private',
): string {
  if (!isWorldCognitionEnabled(settings)) return '';
  const relationOnly = channel === 'app-date' || channel === 'app-call' || channel === 'app-journal';
  // 舊編輯器可能已把僅限未知場景的規則儲存成 channels: []。新入口無法區分，
  // 因此不讀取任何進階規則，也不從這些規則推斷關係；舊入口照原樣解析。
  const normalized = normalizeWorldCognition(relationOnly ? { ...settings, rules: [] } : settings);
  const rules = relationOnly ? [] : applicableRules(normalized, channel);
  const posLines = positioningLines(normalized.positioning!);
  if (!normalized.relation && posLines.length === 0 && rules.length === 0) return '';
  const parts: string[] = ['【世界認知】'];
  // 見面是面對面想像場景：關係的遠端預設（靠手機聯繫等）會與場景衝突，只給標籤與定位。
  if (channel === 'app-date') {
    if (normalized.relation) parts.push(`世界關係：${RELATION_LABELS[normalized.relation]}`);
    parts.push(...posLines);
    parts.push('以上只是世界背景，不覆寫目前的面對面想像場景，也不代表現實中真的跨世界見面。');
    return parts.join('\n');
  }
  if (normalized.relation) {
    parts.push(`世界關係：${RELATION_LABELS[normalized.relation]}。${RELATION_PROMPT[normalized.relation]}`);
  }
  parts.push(...posLines);
  parts.push('角色卡、世界書、時間、天氣、位置與記憶都已由系統提供，直接沿用即可；不要重新追問或重填這些已知事實，也不要把未核對的設定當成現實事實宣稱。');
  if (rules.length > 0) {
    const lines = rules.map((rule) => {
      const ruleParts = [`[${rule.name.trim() || '未命名規則'}（${WORLD_LABELS[rule.world]}）]`];
      if (rule.knownFacts.trim()) ruleParts.push(`已知事實：${rule.knownFacts.trim()}`);
      if (rule.understanding.trim()) ruleParts.push(`理解／不知道：${rule.understanding.trim()}`);
      ruleParts.push(`來源：${rule.sourceNote.trim() || '使用者設定（未核對）'}`);
      return ruleParts.join('\n');
    });
    parts.push(lines.join('\n\n'));
  }
  parts.push('以上僅在與當前對話相關時自然運用，不要逐條複述。');
  return parts.join('\n');
}

/** 唯讀預覽：主設定＋該場景會送出的片段（開關關閉時僅預覽、不送出）。不顯示工程 ID。 */
export function buildWorldCognitionPreview(
  settings: WorldCognitionSettings | undefined,
  scope: WorldCognitionScope,
): string {
  const normalized = normalizeWorldCognition(settings);
  const applicable = resolveWorldCognitionScope(normalized, scope).filter((r) => r.applicable);
  const posLines = positioningLines(normalized.positioning!);
  if (!normalized.relation && posLines.length === 0 && applicable.length === 0) return '';
  const state = isWorldCognitionEnabled(normalized) ? '開關已開啟，以下為會送出的片段' : '開關關閉，僅預覽、不會送出';
  const parts = [`世界認知（${CHANNEL_LABELS[scope.channel]}，${state}）`];
  if (normalized.relation) parts.push(`世界關係：${RELATION_LABELS[normalized.relation]}`);
  parts.push(...posLines);
  parts.push(`自動沿用：${AUTO_REUSED_SOURCES.join('、')}（不重填）`);
  for (const { rule } of applicable) {
    const ruleParts = [`[${rule.name.trim() || '未命名規則'}]`];
    if (rule.knownFacts.trim()) ruleParts.push(`已知事實：${rule.knownFacts.trim()}`);
    if (rule.understanding.trim()) ruleParts.push(`理解／不知道：${rule.understanding.trim()}`);
    ruleParts.push(`來源：${rule.sourceNote.trim() || '使用者設定（未核對）'}`);
    parts.push(ruleParts.join('\n'));
  }
  return parts.join('\n');
}

/** 與已存設定比對的唯讀差異摘要（主設定＋進階規則），供儲存前預覽。不顯示工程 ID。 */
export function diffWorldCognition(
  before: WorldCognitionSettings | undefined,
  after: WorldCognitionSettings | undefined,
): { added: string[]; changed: string[]; removed: string[] } {
  const aNorm = normalizeWorldCognition(before);
  const bNorm = normalizeWorldCognition(after);
  const a = new Map(aNorm.rules.map((r) => [r.id, r]));
  const b = new Map(bNorm.rules.map((r) => [r.id, r]));
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  if (aNorm.relation !== bNorm.relation) changed.push('世界關係');
  if (JSON.stringify(aNorm.positioning) !== JSON.stringify(bNorm.positioning)) changed.push('定位與連結');
  if ((aNorm.enabled === true) !== (bNorm.enabled === true)) changed.push('接入開關');
  for (const [id, rule] of b) {
    const prev = a.get(id);
    if (!prev) added.push(rule.name.trim() || '未命名規則');
    else if (JSON.stringify(prev) !== JSON.stringify(rule)) changed.push(rule.name.trim() || '未命名規則');
  }
  for (const [id, rule] of a) if (!b.has(id)) removed.push(rule.name.trim() || '未命名規則');
  return { added, changed, removed };
}
