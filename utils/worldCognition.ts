/**
* 世界認知（T-27）：A 期本地表單／範圍解析／唯讀預覽；B 期接入角色提示組裝＋原生私聊。
*
* 邊界（依 docs/SullyOS-world-context-scope-design.md 設計檔）：
* - 只存於當前使用者空間的角色設定欄位。B 期開關預設關：關閉時提示組裝與現行
* 完全一致、不影響線上生成；開啟才把符合範圍的片段接入 App 私聊，開啟需另外驗收。
* - B 期只接 App 私聊一條既有接點；群聊／LINE／Threads 等跨平台屬後續期，尚未接入。
* - 不改原生世界書、角色卡、關係設定與記憶引擎；沒有設定時維持舊行為。
* - 預覽只顯示來源、適用範圍與「將來可能送出的片段」，不含其他角色私聊、
* 憑證或真正要傳給模型的全量提示詞。公開情境預設不帶私人關係／近期對話。
* - 後續 B/C 期（私聊／群聊／跨平台接入）須另行驗收與開關，A 期不等於整體完成。
*/

export type WorldCognitionWorld = 'original' | 'phone' | 'real';
export type WorldCognitionChannel = 'app-private' | 'group' | 'line' | 'threads-draft' | 'threads-public';
export type WorldCognitionShareLimit = 'private' | 'group' | 'public';

export interface WorldCognitionRule {
id: string;
/** 名稱 */
name: string;
/** 世界：角色原作／架空、糯米小手機、現實事件 */
world: WorldCognitionWorld;
/** 已知事實（使用者設定；與已核對來源分開標示，見 sourceNote） */
knownFacts: string;
/** 角色如何理解／不知道什麼 */
understanding: string;
/** 可用場景（平台軸，與世界分開） */
channels: WorldCognitionChannel[];
/** 分享上限 */
shareLimit: WorldCognitionShareLimit;
/** 來源標示：使用者設定或已核對來源的簡短說明；不把想像寫成現實事實 */
sourceNote: string;
}

export interface WorldCognitionSettings {
version: 1;
/** B 期接入開關：預設關（缺省／非 true 一律關），開啟需另外驗收。 */
enabled?: boolean;
rules: WorldCognitionRule[];
}

/** 開關是否開啟：只有明確 true 才算開啟，舊資料缺省為關。 */
export function isWorldCognitionEnabled(settings: WorldCognitionSettings | undefined): boolean {
return settings?.enabled === true;
}

export const WORLD_LABELS: Record<WorldCognitionWorld, string> = {
original: '角色原作／架空世界',
phone: '糯米小手機（含本機社群或虛擬空間）',
real: '現實事件',
};

export const CHANNEL_LABELS: Record<WorldCognitionChannel, string> = {
'app-private': 'App 私聊',
group: '群聊',
line: 'LINE 私訊',
'threads-draft': 'Threads 本機草稿',
'threads-public': 'Threads 公開發文',
};

export const SHARE_LIMIT_LABELS: Record<WorldCognitionShareLimit, string> = {
private: '僅私人對話',
group: '可到群聊',
public: '可公開',
};

const WORLDS = Object.keys(WORLD_LABELS) as WorldCognitionWorld[];
const CHANNELS = Object.keys(CHANNEL_LABELS) as WorldCognitionChannel[];
const SHARE_LIMITS = Object.keys(SHARE_LIMIT_LABELS) as WorldCognitionShareLimit[];

/** 公開／群聊情境的分享上限對照：規則的 shareLimit 必須涵蓋該情境才算適用。 */
const CHANNEL_MIN_SHARE: Record<WorldCognitionChannel, WorldCognitionShareLimit> = {
'app-private': 'private',
line: 'private',
group: 'group',
'threads-draft': 'private',
'threads-public': 'public',
};
const SHARE_RANK: Record<WorldCognitionShareLimit, number> = { private: 0, group: 1, public: 2};

const MAX_RULES = 50;
const MAX_TEXT = 2000;

const text = (v: unknown): string => (typeof v === 'string'? v.slice(0, MAX_TEXT): '');

/** 正規化未知輸入（舊備份／匯入／手改資料）：不合法欄位回退安全預設，不拋錯。 */
export function normalizeWorldCognition(input: unknown): WorldCognitionSettings {
const raw = (input && typeof input === 'object'? input: {}) as { rules?: unknown; enabled?: unknown};
const list = Array.isArray(raw.rules)? raw.rules: [];
const rules: WorldCognitionRule[] = [];
const seen = new Set<string>();
for (const item of list.slice(0, MAX_RULES)) {
if (!item || typeof item!== 'object') continue;
const r = item as Record<string, unknown>;
const id = text(r.id).trim() || `rule-${rules.length + 1}`;
if (seen.has(id)) continue;
seen.add(id);
const channels = Array.isArray(r.channels)
? [...new Set(r.channels.filter((c): c is WorldCognitionChannel => CHANNELS.includes(c as WorldCognitionChannel)))]
: [];
rules.push({
id,
name: text(r.name),
world: WORLDS.includes(r.world as WorldCognitionWorld)? (r.world as WorldCognitionWorld): 'original',
knownFacts: text(r.knownFacts),
understanding: text(r.understanding),
channels,
shareLimit: SHARE_LIMITS.includes(r.shareLimit as WorldCognitionShareLimit)
? (r.shareLimit as WorldCognitionShareLimit)
: 'private',
sourceNote: text(r.sourceNote),
});
}
return { version: 1, enabled: raw.enabled === true, rules};
}

export interface WorldCognitionScope {
characterId: string;
world: WorldCognitionWorld;
channel: WorldCognitionChannel;
}

export interface ResolvedWorldCognitionRule {
rule: WorldCognitionRule;
applicable: boolean;
/** 不適用原因（唯讀預覽顯示）；適用時為空字串 */
reason: string;
}

/**
* 範圍解析：只依世界＋平台＋分享上限判斷，不讀私聊內容、不猜測。
* 公開情境不帶私人規則（shareLimit 未達 public 一律不適用）。
*/
export function resolveWorldCognitionScope(
settings: WorldCognitionSettings | undefined,
scope: WorldCognitionScope,
): ResolvedWorldCognitionRule[] {
const { rules} = normalizeWorldCognition(settings);
return rules.map((rule) => {
if (rule.world!== scope.world) {
return { rule, applicable: false, reason: `屬於「${WORLD_LABELS[rule.world]}」，與目前情境不同`};
}
if (rule.channels.length > 0 &&!rule.channels.includes(scope.channel)) {
return { rule, applicable: false, reason: `未勾選「${CHANNEL_LABELS[scope.channel]}」場景`};
}
if (SHARE_RANK[rule.shareLimit] < SHARE_RANK[CHANNEL_MIN_SHARE[scope.channel]]) {
return { rule, applicable: false, reason: `分享上限為「${SHARE_LIMIT_LABELS[rule.shareLimit]}」，不帶入此情境`};
}
return { rule, applicable: true, reason: ''};
});
}

/**
* B 期提示片段：開關開啟且為 App 私聊時，回傳符合範圍（可用場景＋分享上限）的
* 規則片段供原生私聊提示組裝接入；其餘情況一律回空字串＝與現行行為完全一致。
* 片段只含使用者自己設定的規則與來源標示，不含他角私聊、憑證或全量提示詞；
* 不內建任何使用者／角色／IP／部署內容。群聊／跨平台尚未接入（後續期）。
*/
export function buildWorldCognitionPrompt(
settings: WorldCognitionSettings | undefined,
channel: WorldCognitionChannel = 'app-private',
): string {
if (!isWorldCognitionEnabled(settings) || channel!== 'app-private') return '';
const { rules} = normalizeWorldCognition(settings);
const applicable = rules.filter((rule) =>
(rule.channels.length === 0 || rule.channels.includes(channel))
&& SHARE_RANK[rule.shareLimit] >= SHARE_RANK[CHANNEL_MIN_SHARE[channel]]);
if (applicable.length === 0) return '';
const lines = applicable.map((rule) => {
const parts = [`[${rule.name.trim() || '未命名規則'}（${WORLD_LABELS[rule.world]}）]`];
if (rule.knownFacts.trim()) parts.push(`已知事實：${rule.knownFacts.trim()}`);
if (rule.understanding.trim()) parts.push(`理解／不知道：${rule.understanding.trim()}`);
parts.push(`來源：${rule.sourceNote.trim() || '使用者設定（未核對）'}`);
return parts.join('\n');
});
return `以下是你對不同世界的已知事實與理解邊界，僅在與當前對話相關時自然運用，不要逐條複述，也不要把未核對的設定當成現實事實宣稱。\n${lines.join('\n\n')}`;
}

/**
* 唯讀預覽片段：顯示來源、適用範圍與會送出的片段（開關關閉時僅預覽、不送出）。
* 沒有適用規則時回空字串＝維持舊行為、不自動填私人內容。
*/
export function buildWorldCognitionPreview(
settings: WorldCognitionSettings | undefined,
scope: WorldCognitionScope,
): string {
const applicable = resolveWorldCognitionScope(settings, scope).filter((r) => r.applicable);
if (applicable.length === 0) return '';
const lines = applicable.map(({ rule}) => {
const parts = ['[' + (rule.name.trim() || '未命名規則') + ']'];
if (rule.knownFacts.trim()) parts.push(`已知事實：${rule.knownFacts.trim()}`);
if (rule.understanding.trim()) parts.push(`理解／不知道：${rule.understanding.trim()}`);
parts.push(`來源：${rule.sourceNote.trim() || '使用者設定（未核對）'}`);
return parts.join('\n');
});
const state = isWorldCognitionEnabled(settings) && scope.channel === 'app-private'? '開關已開啟，以下為會送出的片段': '開關關閉，僅預覽、不會送出';
return `世界認知（${WORLD_LABELS[scope.world]}／${CHANNEL_LABELS[scope.channel]}，${state}）\n${lines.join('\n\n')}`;
}

/** 與已存設定比對的唯讀差異摘要（新增／修改／移除），供儲存前預覽。 */
export function diffWorldCognition(
before: WorldCognitionSettings | undefined,
after: WorldCognitionSettings | undefined,
): { added: string[]; changed: string[]; removed: string[]} {
const a = new Map(normalizeWorldCognition(before).rules.map((r) => [r.id, r]));
const b = new Map(normalizeWorldCognition(after).rules.map((r) => [r.id, r]));
const added: string[] = [];
const changed: string[] = [];
const removed: string[] = [];
for (const [id, rule] of b) {
const prev = a.get(id);
if (!prev) added.push(rule.name.trim() || id);
else if (JSON.stringify(prev)!== JSON.stringify(rule)) changed.push(rule.name.trim() || id);
}
for (const [id, rule] of a) if (!b.has(id)) removed.push(rule.name.trim() || id);
return { added, changed, removed};
}
