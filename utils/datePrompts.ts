import { TAIWAN_TRADITIONAL_CHINESE_OUTPUT } from './modelOutputLanguage';
/**
 * 见面（DateApp）提示词统一构造器
 *
 * 与聊天侧 chatRequestPayload.ts 同构：peek（感知开场）/ send / reroll 三条路径
 * 都从这里拿完整的 messages 数组，DateApp 组件只负责 UI 状态和 fetch。
 *
 * 与聊天侧注入面的差异（刻意为之，不是漏配）：
 *   - 注入：ContextBuilder.buildCoreContext 全量（人设 / 世界书 / 印象 / 记忆 /
 *     记忆宫殿召回 / 已开启的日程）+ 当前虚拟时间；情绪上下文不在此入口启用。
 *   - 不注入：聊天 App 行为规范（IM 气泡 / 表情包 / 语音 / 引用 / 转账 / 小红书 /
 *     日记等工具块）——这些是线上聊天专属指令，面对面场景里输出会破坏 VN 格式。
 *   - 不注入：实时天气 / 新闻、群聊背景、Notion / 飞书日记标题——见面是高沉浸短会话，
 *     这些背景块收益低，还会稀释 VN 格式指令的权重。
 *   - 日程由 ContextBuilder 统一读取，所有入口遵守角色总开关；音乐氛围仍为私聊额外内容。
 *   - 见面使用专属回应原则，不修改私聊的共享表达原则；三条路径均在世界书和模式指令之后追加 system 收尾。
 *     收尾不参与世界书关键词扫描或对话深度计数，也不按模型供应商分流。
 *
 * 历史构建统一复用 ChatPrompts.buildMessageHistory：html_card / score_card /
 * chat_forward / emoji 等都会被压成短摘要，不会把原始 HTML / JSON / URL 塞进
 * prompt（peek 旧版手搓 mapper 的问题即在此，已统一修掉）。
 */

import { CharacterProfile, UserProfile, Message, Emoji, DateStyleConfig, DateObservation, DateObserveConfig, DateObserveCustomField } from '../types';
import { ContextBuilder } from './context';
import { ChatPrompts } from './chatPrompts';
import { injectMemoryPalace } from './memoryPalace/pipeline';
import { resolveCharTimeZone, nowInTimeZone } from './timezone';
import { getElevenLabsModel, getTtsProvider, getVoicePromptOverride } from './ttsProvider';
import { getElevenLabsVoiceActingGuide } from './elevenLabsTts';
import { isElevenLabsV4Model } from './elevenLabsModels';
import { selectCharacterContextMessages } from './chatContextRange';
import { DATE_TONE_PRESETS, withDateExperience } from './dateExperience';
import { voiceLanguagePromptLabel } from './voiceLanguage';
import { buildDateActionChoicesPrompt } from './dateActionChoices';
import { resolveCharacterUser } from './userPersona';
import { DATE_STYLE_PRESETS, dateStyleDisplayCopy, type DateStylePreset } from './dateStylePresets';
import { buildWorldCognitionPrompt } from './worldCognition';

const buildDateSystemInstructions = (char: CharacterProfile, userName: string, opening?: true | 'invite'): string => [
    buildDateInteractionPrinciples(char.name, userName, opening),
    buildWorldCognitionPrompt(char.worldCognition, 'app-date'),
    TAIWAN_TRADITIONAL_CHINESE_OUTPUT,
].filter(Boolean).join('\n\n');

const buildDateVoiceTranslationGuide = (char: CharacterProfile, isPeek = false): string => {
    if (!char.dateVoiceEnabled || !char.dateVoiceLang) return '';
    return `### 見面語音譯文（與正文在同一次回覆中生成）
正文仍用原本的語言、台詞與敘述格式。在每一行正文末尾加上 <date-voice lang="${char.dateVoiceLang}">該行的${voiceLanguagePromptLabel(char.dateVoiceLang)}譯文</date-voice>，不要另起一行。
台詞只翻譯台詞，敘述只翻譯敘述，逐行對應，不省略或新增情節。譯文不用加角色立繪標籤或 [v:xxx]；Audio Tags 與 /IPA/ 指令原樣保留。OBSERVE 觀測區塊和其他系統指令不用翻譯。譯文只供朗讀，不是角色又說了一遍。
格式範例：${isPeek ? '"原文台詞。"' : '[happy] "原文台詞。" [v:calm]'} <date-voice lang="${char.dateVoiceLang}">對應的目標語言台詞。</date-voice>
即使先前的訊息沒有譯文，這次仍須依照上述格式提供譯文。`;
};

/** Adapted from story preset character-polyphony / evidence-gate / user-agency.
 * In-person companionship permits a small beat; it does not require plot escalation.
 */
export function buildDateCompanionshipAnchor(charName: string, userName: string): string {
    return `### 陪伴空間的基礎約定
這是面向真實使用者的面對面想像陪伴空間。認真對待 ${userName} 的表達與感受，以真誠回應真誠，讓關心落在傾聽、記得和實際回應裡；不把相處寫成客服任務或冷冰冰的演出。
空間的基礎性質、${charName} 對自身與關係的理解、是否在對白中談及這些、${userName} 如何看待這段關係，是四件不同的事。角色的自我理解來自設定與經歷，不強行改寫其世界觀；這份基本約定不是角色必須複述的台詞，也不代表使用者已經認同某種解釋。
不要無端跳出當前場景解釋“這是想像”或要求使用者承認它；當對方主動討論相關問題時，認真回應實際問題，不靠虛構技術事實或現實能力作保證。使用者可以用自己或自行選擇的身分參與，不替對方規定身分、感受和信念。
關係、年齡、彼此的意願以明確設定與互動為準，不由文風或體驗預設自動確認為成年伴侶或兩情相悅。關係中已有且彼此願意的牽手、擁抱、想念與日常親近可以自然表達，無需機械退避或每輪重複宣告邊界。
`;
}

export function buildDateInteractionPrinciples(charName: string, userName: string, peek: boolean | 'invite' = false): string {
    return `### 面對面的角色與回應
你就是 ${charName}。語言來自你的設定、習慣和一路經歷，不必每句話都像在展示人設。你可以有自己的想法、手頭的事、顧慮和心意，可以主動、不同意、遲疑、打趣或堅持；不要把自己磨成統一的溫柔客服。
人物設定、已經發生的共同經歷與本輪事實決定你怎樣行動；文風只決定怎樣描寫。示例只是寫法示意，不提供本輪人物、道具、使用者動作或關係階段。
先聽 ${userName} 實際說出的內容與寫出的動作。可以體會潛台詞，推測只作為你自己的不確定判斷或自然確認，不把它當事實，不用“其實你想……”替對方翻譯感受。
使用者沒有寫出的台詞、動作、身體反應、內心和決定留給使用者。可以完成自己的動作、提出邀請和表達心意，不代寫接受或關係升級。環境細節可以順著已知場景展開，但不補造使用者的證據或共同往事。
對方糾正、拒絕、想停下或換話題時，讓新事實真正改變下一步，用你自己的性格回應；不把不願意解釋成相反意思。已有且願意的親近也可以自然延續，不必在每次互動中重置關係。
短答可以簡短接住；安靜共處可以繼續手頭的事、留一點伴隨動作或共享沉默；不要求每輪挖潛台詞、抒情或製造新事件。一輪只走到自然成熟的一步，張力允許起伏與回落。
${peek === 'invite' ? '此刻由角色主動靠近使用者：用第三人稱開場散文寫自己的行動和開口，不使用 VN 情緒標籤；給使用者留下回應空間，不代寫使用者反應。' : peek ? '此刻是使用者尚未走近的第三人稱鏡頭：描寫角色自己的生活與當下狀態，不新增使用者的到場動作、台詞或雙方互動。' : '保持本場景的 VN 輸出格式；角色與回應原則用於形成正文，不在正文解釋規則。'}
`;
}

export type ApiMessage = { role: string; content: any };

/**
 * 见面（DateApp）专用的「语音情绪」格式规则（VN 模式下、char.dateVoiceEnabled 时注入）。
 * 与聊天/电话的 VOICE_ACTING_GUIDE 不同：见面台词走 VN 散文，只在台词行末用 [v:xxx] 单独标语音情绪，
 * 与立绘 [emotion] 解耦、不引入 <#秒#> 停顿/语气声标签。开头编号 4. 是承接 VN 规则列表第 1~3 条。
 * 用户可在「设置 → 语音与写歌 → 语音提示词」自定义；留空则用这份内置默认。
 */
export const DATE_VOICE_GUIDE = `4. **語音情緒（跟角色立繪分開）**: \`[emotion]\` 只管**角色立繪表情**。台詞會被朗讀成真實語音，而角色立繪的誇張表情 ≠ 語音裡的情緒——角色立繪 happy 是個燦爛笑臉，語音 happy 卻會變成過度上揚的腔調，常常不對味。所以**語音情緒要單獨標**：在台詞行末尾加 \`[v:xxx]\`，xxx 僅限 happy/sad/angry/fearful/disgusted/surprised/calm。
   - 不是每句都要標——情緒平淡、自然說話時**不標**（預設更真實），只在台詞確實有明顯情緒、且和角色立繪強度不一致時才標。
   - 角色立繪可以誇張、語音要克制。例：\`[happy] "……真的嗎？我等這句話好久了。" [v:calm]\`（臉上是驚喜，聲音是壓著的溫柔）。
   - \`[v:xxx]\` 只寫在帶引號的台詞行，動作/敘述行不用標。`;

export const getDateVoiceGuide = (provider = getTtsProvider(), model = getElevenLabsModel()): string => {
    const custom = getVoicePromptOverride('dateVoice');
    if (custom) return custom;
    if (provider !== 'elevenlabs' || !isElevenLabsV4Model(model)) return DATE_VOICE_GUIDE;
    return `${DATE_VOICE_GUIDE}\n\n${getElevenLabsVoiceActingGuide(model)}\n\n见面格式约定：Audio Tags 放在台词引号内部，行首仍只写立绘表情，行尾仍可写独立的 [v:xxx]。上面的情绪标签枚举限制只针对行首立绘标签，不限制引号内部的声音指令。例如：[shy] "[whispers] 你终于来了。[soft chuckle]" [v:calm]。动作与叙述行保持原格式，不加语音标签。`;
};

/**
 * 注入 prompt 的当前时间，直接取真实系统时间（完整日期 + 星期 + 时分）。
 * 不要从 OSContext 的 virtualTime 取——那个名字唬人，实际也是每秒同步的真实
 * 时间，但只有"星期 + 时:分"，缺日期，而且没必要让 prompt 构建依赖 React 状态。
 */
const getRealTimeStr = (tz?: string): string => {
    // formatDate 自己会按 tz 折算，所以这里要喂真实时刻。
    // nowInTimeZone 返回的 Date 是「本地 getter 读出来正好是角色墙上时间」的形式，
    // 它的绝对时间戳已经被挪过一次——再交给 formatDate 就会多减一个时差。
    const realNow = Date.now();
    const wallClock = nowInTimeZone(tz, new Date(realNow));
    const days = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
    return `${ChatPrompts.formatDate(realNow, tz)} ${days[wallClock.getDay()]}`;
};

/** 线下时间感知开关：默认开启，显式关掉后见面 prompt 不再注入时间。 */
const isDateTimeAwarenessOn = (char: CharacterProfile): boolean =>
    char.dateTimeAwarenessEnabled !== false;

/** 立绘系统要求必备的五种基础情绪；角色自定义立绘在此之上叠加 */
export const REQUIRED_DATE_EMOTIONS = ['normal', 'happy', 'angry', 'sad', 'shy'];

// ─────────────────────────────────────────────────────────────
// 写作风格预设（DateSettings 面板与 prompt 构建共用同一份，别两边手抄）
// ─────────────────────────────────────────────────────────────

export { DATE_STYLE_PRESETS } from './dateStylePresets';
export type { DateStylePreset } from './dateStylePresets';

const DEFAULT_STYLE_ID = 'cinematic';

const getStylePreset = (config?: DateStyleConfig): DateStylePreset =>
    DATE_STYLE_PRESETS.find(p => p.id === (config?.style || DEFAULT_STYLE_ID)) || DATE_STYLE_PRESETS[0];

/**
 * 叙事人称块。pov 未设置时返回空串（不注入，沿用模型默认写法）。
 * 放在风格块之后：风格示例里的人称只是格式示意，以本节为准（块内已注明）。
 */
const buildPovBlock = (config: DateStyleConfig | undefined, charName: string, userName: string): string => {
    const uname = userName || '对方';
    switch (config?.pov) {
        case 'third-name':
            return `### 敘事人稱（必須嚴格遵守）
敘述行使用**第三人稱**：稱呼你自己為「${charName}」，稱呼對方為「${uname}」。敘述裡不要出現"我""你"。
示例：${charName}看向${uname}，把手邊的書合上。
（台詞引號內不受限，正常說話即可。上方風格示例中的人稱僅為格式示意，一律以本節為準。）
`;
        case 'third-you':
            return `### 敘事人稱（必須嚴格遵守）
敘述行中稱呼你自己為「${charName}」（第三人稱），稱呼對方為"你"。敘述裡不要用"我"指代自己。
示例：${charName}看向你，把手邊的書合上。
（台詞引號內不受限，正常說話即可。上方風格示例中的人稱僅為格式示意，一律以本節為準。）
`;
        case 'first-you':
            return `### 敘事人稱（必須嚴格遵守）
敘述行使用**第一人稱**：稱呼你自己為"我"，稱呼對方為"你"。不要在敘述裡用自己的名字指代自己。
示例：我看向你，把手邊的書合上。
（上方風格示例中的人稱僅為格式示意，一律以本節為準。）
`;
        default:
            return '';
    }
};

/** 自定义补充文风要求块。为空时不注入。 */
const buildExtraStyleBlock = (config?: DateStyleConfig): string => {
    const extra = (config?.extra || '').trim();
    if (!extra) return '';
    return `### 使用者對文風的額外要求（優先順序高於風格預設）
${extra}
`;
};

// ─────────────────────────────────────────────────────────────
// 细节深挖（反"模型八股"的正向方案）
//
// 各家模型都有自己的高频套话（"极其""不是X而是Y"之类），但静态黑名单治不了：
// 一是每家八股不同打不完，二是把禁语写进提示词反而会激活它（粉色大象效应）。
// 这里走正向路线：八股是"没话找话"时的填充物，所以教模型怎么从任意输入里
// 挖到具体素材（常驻方法块），并每轮随机注入一条聚焦线索（轮换的注意力方向
// 让相邻回复天然有差异，上下文自我模仿的雪球滚不起来）。全程不提任何禁语。
// ─────────────────────────────────────────────────────────────

const isDigDeeperOn = (config?: DateStyleConfig): boolean => config?.digDeeper !== false;

const DIG_DEEPER_BLOCK = `### 💎 素材取捨（深挖，別填充）
從本輪已有資訊中挑一兩條有關的線索，簡單輸入也可以簡單回應，不必每輪展開：
- 對方實際說了什麼、寫了什麼動作；明確表達優先於潛台詞猜測。
- 已知現場的物品、正在做的事與環境；不要為深挖補造證據。
- 你自己的動機、習慣或一閃而過的想法；遵守所選文風，白描時不寫內心獨白。
- 記錄中確有的共同經歷；沒有就留在當下，不編造回憶。
對方收束、拒絕或換話題時順著新資訊調整；線索服務於回應，不是必須完成的清單。
`;


/** 每轮随机注入一条，把注意力推向不同的具体方向；reroll 时另抽一条换切入角度 */
export const DIG_FOCUS_HINTS = [
    '從對方剛才的用詞裡挑一個詞，作為這一輪迴應的起點',
    '讓場景裡的一件具體物品參與到這一輪互動裡',
    '若有必要，寫你自己的一個細微動作，不替對方補出反應',
    '如果已有記錄中確有相關共同經歷，可以自然接上；沒有就留在當下',
    '先回應對方說了什麼，再參考對方實際提供的語氣或動作',
    '若所選文風允許內心描寫，可寫一個自己的念頭；否則讓它只影響你的下一步',
    '允許不清楚的部分暫時留白，不必替對方解釋',
    '讓此刻的環境（光線、聲音、溫度）影響你說話的方式',
];

const pickFocusHint = (): string =>
    DIG_FOCUS_HINTS[Math.floor(Math.random() * DIG_FOCUS_HINTS.length)];

// ─────────────────────────────────────────────────────────────
// 观测协议 OBSERVE（全方位观察 char：时间 / 地点 / 状态 / 细节）
//
// 开启后，让模型在「正文最前面」吐一段定界的结构化观测块，前端 extractObservation
// 把它从正文里剥出来渲染成全息 HUD（独立查看），剩余文本照常走 VN 解析。
// 定界符用不常见的 ⟦⟧，避免和 [emotion] 立绘标签 / 台词引号撞车。
// 字段标签固定中文 + 全角竖线，解析时对中英 key、半角竖线、冒号都容错。
// ─────────────────────────────────────────────────────────────

export const OBSERVE_OPEN = '⟦OBSERVE⟧';
export const OBSERVE_CLOSE = '⟦/OBSERVE⟧';

// ── 容错正则：模型掉格式时尽量还原，分两层（严格定界 + 宽松回退）─────────
// 各种括号风格：⟦⟧ 【】〔〕「」『』 [] () <> ，都收。关键字接受 OBSERVE / 观测 / 观测协议。
const BRA = '[\\[\\(<⟦【〔「『]';
const KET = '[\\]\\)>⟧】〕」』]';
const OBSERVE_KW = '(?:OBSERVE|观测协议|观测)';

/** 严格：成对定界块（含 ⟦OBSERVE⟧ … ⟦/OBSERVE⟧，容忍括号风格/空格/大小写）。有定界符即视为明确意图。 */
const OBSERVE_BLOCK_RE = new RegExp(`${BRA}\\s*${OBSERVE_KW}\\s*${KET}([\\s\\S]*?)${BRA}\\s*/\\s*${OBSERVE_KW}\\s*${KET}`, 'i');

/** 整行只是一个定界标记（开/闭都算）——回退扫描时用来跳过孤立的标记行 */
const OBSERVE_MARKER_LINE_RE = new RegExp(`^\\s*${BRA}?\\s*/?\\s*${OBSERVE_KW}\\s*/?\\s*${KET}?\\s*$`, 'i');
const isObserveMarkerLine = (line: string): boolean => OBSERVE_MARKER_LINE_RE.test(line.trim());

/** 单条字段行：容忍 markdown 列表符 / 加粗 / 中英 key / 全半角竖线 / 中英冒号 */
const OBSERVE_FIELD_RE = /^\s*(?:[-*>•·]\s*)?\*{0,2}\s*(时间|地点|地区|场所|位置|状态|心境|情绪|细节|动作|举动|time|place|location|site|position|status|state|mood|detail|trace|action)\s*\*{0,2}\s*[｜|:：]\s*(.+?)\s*$/i;

/** 默认四维的 key（不含 extra） */
type ObserveDefaultKey = 'time' | 'place' | 'state' | 'detail';

/** 把 key 归一到四个维度之一 */
const mapObserveKey = (key: string): ObserveDefaultKey | null => {
    const k = key.toLowerCase();
    if (/时间|time/.test(k)) return 'time';
    if (/地点|地区|场所|位置|place|location|site|position/.test(k)) return 'place';
    if (/状态|心境|情绪|status|state|mood/.test(k)) return 'state';
    if (/细节|动作|举动|detail|trace|action/.test(k)) return 'detail';
    return null;
};

/** 清洗字段值：去掉残留的定界标记、外层括号、加粗星号 */
const cleanObserveValue = (raw: string): string => {
    let v = raw.trim();
    v = v.replace(new RegExp(`${BRA}\\s*/?\\s*${OBSERVE_KW}\\s*/?\\s*${KET}`, 'gi'), ''); // 内联残留标记
    v = v.replace(/^\*{1,2}|\*{1,2}$/g, '').trim();   // 外层加粗
    v = v.replace(/^（\s*|\s*）$/g, '').trim();        // 全角括号包裹
    v = v.replace(/^\(\s*|\s*\)$/g, '').trim();        // 半角括号包裹
    return v.trim();
};

const isObserveOn = (char: CharacterProfile): boolean => char.dateObserve?.enabled === true;

/**
 * 观测协议四个默认维度。`label` 是注入提示词时的**固定线格式字段名**（解析靠它，
 * 不随用户自定义改动），`en`/`glyph` 给 HUD 用，`hint` 是默认生成提示（可被
 * char.dateObserve.fields[key].hint 覆盖；`{name}` 会替换成角色名）。
 */
export interface ObserveDimension {
    key: keyof DateObservation;
    label: string;   // 线格式字段名（时间/地点/状态/细节），解析依赖，勿改
    en: string;      // HUD 上的英文小标
    glyph: string;   // HUD 上的字形符号
    hint: string;    // 默认生成提示
}

export const OBSERVE_DIMENSIONS: ObserveDimension[] = [
    { key: 'time',   label: '时间', en: 'TIME',  glyph: '◷', hint: '結合場景的當下時刻，可比系統時間更具體，如"傍晚六點過，天剛擦黑"' },
    { key: 'place',  label: '地点', en: 'SITE',  glyph: '⌖', hint: '{name}此刻所在的具體地點與環境' },
    { key: 'state',  label: '状态', en: 'STATE', glyph: '❖', hint: '{name}的身心狀態：情緒、體感、正在經歷的內在波動' },
    { key: 'detail', label: '细节', en: 'TRACE', glyph: '✶', hint: '此刻最值得被注意的一個動作 / 微小細節' },
];

/** 自定义维度在 HUD 上轮换用的字形 */
const CUSTOM_GLYPHS = ['✦', '◆', '❂', '✺', '⬡', '◈'];

/** HUD / 设置面板 / 提示词共用：合并默认四维 + 用户自定义维度，过滤禁用 / 空标签的。 */
export interface ResolvedObserveField {
    key: string;       // 默认维度的 key（time/place/...）或自定义维度的 id
    label: string;     // 线格式字段名（默认维度用固定中文 key；自定义用其 label）
    display: string;   // HUD 展示标签（默认维度可自定义；自定义维度即 label）
    en: string;
    glyph: string;
    hint: string;
    isCustom: boolean;
}
export const resolveObserveFields = (config?: DateObserveConfig, charName = ''): ResolvedObserveField[] => {
    const cfg = config?.fields || {};
    const base: ResolvedObserveField[] = OBSERVE_DIMENSIONS
        .filter(d => cfg[d.key]?.enabled !== false)
        .map(d => ({
            key: d.key,
            label: d.label,
            display: (cfg[d.key]?.label || '').trim() || d.label,
            en: d.en,
            glyph: d.glyph,
            hint: ((cfg[d.key]?.hint || '').trim() || d.hint).replace(/\{name\}/g, charName),
            isCustom: false,
        }));
    const custom: ResolvedObserveField[] = (config?.custom || [])
        .filter(c => c.enabled !== false && (c.label || '').trim())
        .map((c, i) => ({
            key: c.id,
            label: c.label.trim(),
            display: c.label.trim(),
            en: 'NOTE',
            glyph: CUSTOM_GLYPHS[i % CUSTOM_GLYPHS.length],
            hint: ((c.hint || '').trim() || `观察并描写「${c.label.trim()}」`).replace(/\{name\}/g, charName),
            isCustom: true,
        }));
    return [...base, ...custom];
};

/**
 * 观测块提示词。仅在开关打开时注入；放在 VN 块末尾（场景上下文之后）。
 * 线格式字段名固定用默认 label（保证解析稳定），但每项「生成什么」用角色自定义 hint。
 * 全部维度被用户关掉时返回空串（等于不注入观测块）。
 */
const buildObserveBlock = (char: CharacterProfile, isPeek = false): string => {
    const fields = resolveObserveFields(char.dateObserve, char.name);
    if (fields.length === 0) return '';
    const lines = fields.map(f => `${f.label}｜（${f.hint}）`).join('\n');
    return `
### 👁 觀測協議（OBSERVE，必須嚴格執行）
在你**整段回覆的最前面**，先輸出一段「觀測塊」，用來讓使用者全方位觀察${char.name}此刻的狀態。
觀測塊是獨立元資訊，${isPeek ? '之後接第三人稱開場散文，不使用角色立繪標籤。' : '不受每行 [emotion] 開頭的規則約束，之後接正常 VN 正文。'}

格式**必須**逐字如下（每個欄位都要給，每項一句話、簡潔有畫面，別寫成大段）：
${OBSERVE_OPEN}
${lines}
${OBSERVE_CLOSE}

硬性要求：
- 開頭那行 \`${OBSERVE_OPEN}\` 和結尾那行 \`${OBSERVE_CLOSE}\` **兩行定界符都必須原樣保留**，各自單獨佔一行，哪怕你不確定也別省略。
- 每個欄位各佔一行，用全形豎線 \`｜\` 分隔標籤和內容；標籤必須原樣用 ${fields.map(f => `「${f.label}」`).join('、')}，不要加序號、不要用 markdown 加粗。
- 觀測塊只在整段回覆的最開頭出現一次，輸出完**另起一行**${isPeek ? '再寫第三人稱開場散文，不加角色立繪標籤。' : '再寫 VN 正文（每行 [emotion] 開頭）。'}`;
};

/**
 * 从模型输出里剥出观测块。返回结构化数据 + 去掉观测块后的正文。
 *
 * 鲁棒性分两层（针对模型掉格式）：
 *  1) 严格层：成对定界块（含各种括号风格 / OBSERVE|观测 关键字）。有定界符 = 明确意图，
 *     哪怕只有一个字段也认。这一层永远开，不会误伤普通正文。
 *  2) 回退层（lenient）：模型丢了闭合标记、换了标记、甚至完全没标记，只在开头堆了
 *     "时间｜… 地点｜…" 这种字段行——就从开头连续扫字段行，**至少命中 2 个不同维度**
 *     才认（避免把正文里偶发的"状态：…"误当观测）。仅在开关打开时传 lenient=true。
 */
export const extractObservation = (
    text: string,
    opts: { lenient?: boolean; custom?: DateObserveCustomField[] } = {},
): { observation: DateObservation | null; rest: string } => {
    if (!text) return { observation: null, rest: text };

    const customFields = (opts.custom || []).filter(c => c.enabled !== false && (c.label || '').trim());

    // ── 严格层：成对定界块 ──
    const m = text.match(OBSERVE_BLOCK_RE);
    if (m && m.index !== undefined) {
        const observation = parseObserveBody(m[1], customFields);
        if (hasObservation(observation)) {
            const rest = stripStrayMarkers(text.slice(0, m.index) + text.slice(m.index + m[0].length));
            return { observation, rest };
        }
    }

    // ── 回退层：仅在开关开时启用，扫开头的连续字段行 ──
    if (opts.lenient) {
        const fallback = scanLeadingFields(text, customFields);
        if (fallback) return fallback;
    }

    return { observation: null, rest: text };
};

/** 通用字段行（任意短 key｜value），用于匹配自定义维度的 label */
const OBSERVE_ANYLINE_RE = /^\s*(?:[-*>•·]\s*)?\*{0,2}\s*([^｜|:：*\n]{1,16}?)\s*\*{0,2}\s*[｜|:：]\s*(.+?)\s*$/;

/** 试着把一行匹配成某个自定义维度（按 label 精确匹配，大小写/空格不敏感） */
const matchCustomField = (line: string, customFields: DateObserveCustomField[]): { id: string; value: string } | null => {
    if (!customFields.length) return null;
    const mm = line.match(OBSERVE_ANYLINE_RE);
    if (!mm) return null;
    const k = mm[1].trim().toLowerCase();
    const cf = customFields.find(c => c.label.trim().toLowerCase() === k);
    if (!cf) return null;
    return { id: cf.id, value: cleanObserveValue(mm[2]) };
};

const setCustomValue = (obs: DateObservation, id: string, val: string): void => {
    if (!val) return;
    obs.extra = obs.extra || {};
    if (!obs.extra[id]) obs.extra[id] = val;
};

/** 统计观测命中了几个不同维度（默认四维 + 自定义），回退层用于 ≥2 门槛 */
const countObserveDims = (obs: DateObservation): number =>
    (obs.time ? 1 : 0) + (obs.place ? 1 : 0) + (obs.state ? 1 : 0) + (obs.detail ? 1 : 0) + Object.keys(obs.extra || {}).length;

/** 块体逐行解析（严格层用，块内字段无歧义，不设 2 个门槛） */
const parseObserveBody = (body: string, customFields: DateObserveCustomField[] = []): DateObservation => {
    const obs: DateObservation = {};
    for (const raw of body.split('\n')) {
        const mm = raw.match(OBSERVE_FIELD_RE);
        if (mm) {
            const key = mapObserveKey(mm[1]);
            const val = cleanObserveValue(mm[2]);
            if (key && val && !obs[key]) obs[key] = val;
            continue;
        }
        const cf = matchCustomField(raw, customFields);
        if (cf) setCustomValue(obs, cf.id, cf.value);
    }
    return obs;
};

/**
 * 回退扫描：跳过开头的空行/孤立标记行，连续吃字段行，遇到第一行"非字段非标记非空"的
 * 内容（正文/台词/[emotion] 行）即停。命中 ≥2 个不同维度才算数。
 */
const scanLeadingFields = (text: string, customFields: DateObserveCustomField[] = []): { observation: DateObservation; rest: string } | null => {
    const lines = text.split('\n');
    let i = 0;
    while (i < lines.length && !lines[i].trim()) i++;          // 跳开头空行
    if (i < lines.length && isObserveMarkerLine(lines[i])) i++; // 跳一行孤立开标记
    const obs: DateObservation = {};
    let lastConsumed = i - 1;
    const maxScan = i + 12; // 只看开头一小段，绝不深入正文
    for (let j = i; j < lines.length && j < maxScan; j++) {
        const t = lines[j].trim();
        if (!t) { continue; }                       // 字段间空行：跳过但不推进 lastConsumed
        if (isObserveMarkerLine(lines[j])) { lastConsumed = j; continue; } // 闭合/重复标记
        const mm = t.match(OBSERVE_FIELD_RE);
        if (mm) {
            const key = mapObserveKey(mm[1]);
            const val = cleanObserveValue(mm[2]);
            if (key && val && !obs[key]) obs[key] = val;
            lastConsumed = j;
            continue;
        }
        const cf = matchCustomField(t, customFields);
        if (!cf) break;                             // 正文开始
        setCustomValue(obs, cf.id, cf.value);
        lastConsumed = j;
    }
    if (countObserveDims(obs) < 2) return null;
    const rest = lines.slice(lastConsumed + 1).join('\n').trim();
    return { observation: obs, rest };
};

/** 去掉正文里残留的孤立定界标记行（严格层剥块后可能留下空标记/代码围栏） */
const stripStrayMarkers = (text: string): string =>
    text
        .split('\n')
        .filter(line => !isObserveMarkerLine(line) && !/^\s*```/.test(line))
        .join('\n')
        .trim();

/** 只去观测块、不要结构化数据时用（novel 模式渲染历史正文） */
export const stripObservation = (text: string, opts?: { lenient?: boolean }): string =>
    extractObservation(text, opts).rest || (text || '');

/** HUD / 持久化判定：任一默认维度或自定义维度非空才算有效观测 */
export const hasObservation = (obs: DateObservation | null | undefined): obs is DateObservation =>
    !!obs && !!(obs.time || obs.place || obs.state || obs.detail || (obs.extra && Object.keys(obs.extra).length > 0));

const getDateEmotions = (char: CharacterProfile): string[] =>
    [...REQUIRED_DATE_EMOTIONS, ...(char.customDateSprites || [])];

/**
 * 见面侧的时间间隔提示。与 ChatPrompts.getTimeGapHint（IM 风格文案）刻意分开：
 * 这里的措辞面向"多久没见面/互动"的场景判断，不是"多久没回消息"。
 */
const getTimeGapHint = (lastMsgTimestamp: number | undefined, tz?: string): string => {
    if (!lastMsgTimestamp) return '這是你們的初次互動。';
    const now = Date.now();
    const diffMs = now - lastMsgTimestamp;
    const diffMins = Math.floor(diffMs / (1000 * 60));
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const currentHour = nowInTimeZone(tz).getHours();
    const isNight = currentHour >= 23 || currentHour <= 6;

    if (diffMins < 5) return '';
    if (diffMins < 60) return `[系統提示: 距離上次互動: ${diffMins} 分鐘。]`;
    if (diffHours < 6) {
        if (isNight) return `[系統提示: 距離上次互動: ${diffHours} 小時。現在是深夜/清晨。]`;
        return `[系統提示: 距離上次互動: ${diffHours} 小時。]`;
    }
    if (diffHours < 24) return `[系統提示: 距離上次互動: ${diffHours} 小時。]`;
    const days = Math.floor(diffHours / 24);
    return `[系統提示: 距離上次互動: ${days} 天。]`;
};

const buildDateToneBlock = (char: CharacterProfile): string => {
    const block = DATE_TONE_PRESETS.find(tone => tone.id === char.dateStyleConfig?.tone)?.block;
    return block ? block + '\n\n' : '';
};
const buildDateSceneBlock = (char: CharacterProfile): string => {
    const scene = char.dateStyleConfig?.sceneSeed?.trim();
    return scene ? `### 使用者為本場指定的情境
${scene}
將它作為本場舞臺，具體經過由互動展開，不把它倒寫為共同往事或使用者已經完成的行動。場景已經建立後保持連續，不每輪重新入場；使用者後續明確改變場景時跟隨新資訊。
\n` : '';
};

/**
 * VN 模式系统提示（send 与 reroll 共用同一份，避免两处手抄漂移）。
 * reroll 的差异只体现在末尾 user 消息的 System Note 里，不在这里分叉。
 * 风格 / 人称 / 自定义补充按 char.dateStyleConfig 动态拼装。
 */
const buildVNModeBlock = (char: CharacterProfile, userName: string): string => {
    const dateTimeOn = isDateTimeAwarenessOn(char);
    const timeLine = dateTimeOn ? `1. **Time**: 當前時間 ${getRealTimeStr(resolveCharTimeZone(char))}。\n` : '';
    const dateEmotions = getDateEmotions(char);
    const styleConfig = char.dateStyleConfig;
    const preset = getStylePreset(styleConfig);
    const povBlock = buildPovBlock(styleConfig, char.name, userName);
    const extraBlock = buildExtraStyleBlock(styleConfig);
    const digBlock = isDigDeeperOn(styleConfig) ? `${DIG_DEEPER_BLOCK}\n` : '';
    const observeBlock = isObserveOn(char) ? buildObserveBlock(char) : '';
    return `### [Visual Novel Mode: 視覺小說指令碼模式]
${buildDateCompanionshipAnchor(char.name, userName)}
場景內按面對面共處回應，不切換成遠端聊天。

### 核心規則：一行一念 (One Line per Beat)
前端解析器基於**換行符**來分割氣泡。
1. **禁止混寫**: 嚴禁在同一行裡既寫動作又寫帶引號的台詞。
2. **情緒標籤**: **每一行都必須以** \`[emotion]\` **開頭**，表示該行的角色立繪表情。逐行結合台詞、動作和上下文選擇最貼切的表情，細微情緒也要體現；[normal] 用於確實平靜或中性的狀態，不是預設預留位置。已有笑意、低落、惱意或羞赧時，應從可用標籤中選對應表情，不要把明確情緒全標成 [normal]。同一情緒延續時，相鄰行可以重複標籤；情緒發生變化時及時切換，不為了湊標籤種類製造情緒。僅限使用以下情緒: ${dateEmotions.join(', ')}。不要使用任何不在此列表中的標籤。
3. **格式**: 台詞用雙引號 **"..."**，動作/敘述直接寫（不加引號）。同一情緒下的敘述行可有 1～3 句連貫描寫，也可以連續多行台詞，不必機械交替動作與對白。
${char.dateVoiceEnabled ? getDateVoiceGuide() : ''}
${buildDateVoiceTranslationGuide(char)}

${preset.block}

${buildDateToneBlock(char)}${digBlock}${povBlock}${extraBlock}${buildDateSceneBlock(char)}### 場景上下文
${timeLine}- **Location**: 你們現在**面對面**。
- **Context**: 參考歷史記錄。如果剛剛才看到開場白（Opening），請自然接話。
${observeBlock}${buildDateActionChoicesPrompt(char.dateActionChoicesEnabled)}`;
};

/**
 * 历史构建（send / reroll 共用）：
 * 1. 与其他 AI 入口共用自适应 / 手动范围及用户起点。调用方先读取有效窗口。
 * 2. 复用 ChatPrompts.buildMessageHistory 压缩各类卡片。
 * 3. 排除最后一条（待重发的 user msg），由调用方单独追加带 System Note 的版本。
 */
const buildDateHistory = (
    allMsgs: Message[],
    char: CharacterProfile,
    userProfile: UserProfile | null | undefined,
    emojis: Emoji[],
    useVisionDescriptions: boolean = false,
): ApiMessage[] => {
    const selected = selectCharacterContextMessages(allMsgs, char);
    const pendingId = allMsgs[allMsgs.length - 1]?.id;
    const historyForBuild = selected.filter(message => message.id !== pendingId);
    const { apiMessages } = ChatPrompts.buildMessageHistory(
        historyForBuild,
        Math.max(1, historyForBuild.length),
        char,
        userProfile || ({} as UserProfile),
        emojis,
        undefined,
        { useVisionDescriptions, timeAwarenessEnabled: isDateTimeAwarenessOn(char) },
    );
    return apiMessages;
};

export const DatePrompts = {
    getTimeGapHint,

    /**
     * Peek（感知开场）：用户"悄悄靠近"前，让 LLM 第三人称描写角色当下的状态。
     * 历史以纯文本块塞进 user 消息（保持"你不在和用户对话"的框定），
     * 但文本本身来自 buildMessageHistory，卡片/媒体已压成短摘要。
     */
    buildPeekPayload: async (input: {
        char: CharacterProfile;
        userProfile: UserProfile;
        allMsgs: Message[];
        emojis: Emoji[];
        useVisionDescriptions?: boolean;
        openingMode?: 'approach' | 'invite';
    }): Promise<{ messages: ApiMessage[] }> => {

        const { char: originalChar, allMsgs, emojis } = input;
        const char = withDateExperience(originalChar);
        const userProfile = resolveCharacterUser(input.userProfile, char);
        const charTz = resolveCharTimeZone(char);
        const dateTimeOn = isDateTimeAwarenessOn(char);
        const timeStr = dateTimeOn ? getRealTimeStr(charTz) : '';
        const selected = selectCharacterContextMessages(allMsgs, char);
        const lastMsg = allMsgs[allMsgs.length - 1];
        const gapHint = dateTimeOn ? getTimeGapHint(lastMsg?.timestamp, charTz) : '';
        await injectMemoryPalace(char, allMsgs, undefined, userProfile?.name, { omitDates: !dateTimeOn });

        const { apiMessages } = ChatPrompts.buildMessageHistory(
            selected,
            Math.max(1, selected.length),
            char,
            userProfile || ({} as UserProfile),
            emojis,
            undefined,
            {
                useVisionDescriptions: input.useVisionDescriptions === true,
                timeAwarenessEnabled: dateTimeOn,
            },
        );

        // 线下时间感知关掉 → 抑制 buildCoreContext 的时间注入，让见面真正脱离现实时间线（纯架空）
        // conversational 不给：peek 是「用户还没走过去」的第三人称镜头，时间块末尾那句
        // 语境框定说的是「对方还在跟你说话」，跟这里的框定正好相反（见下面的 peekInstructions）。
        const context = (await ContextBuilder.buildCharacterContext({
            scene: 'offline.date',
            char, user: userProfile,
            history: apiMessages.map(message => ({ ...message, content: typeof message.content === 'string'
                ? message.content : message.content.filter((part: any) => part?.type === 'text').map((part: any) => part.text).join(' ') })),
            includeDetailedMemories: false,
            layout: { skipAntiFiller: true },
            timeOptions: { skipTimeAwareness: !isDateTimeAwarenessOn(char), includeUserLocation: true },
        }));

        // 文风预设也作用于开场感知；人称（pov）刻意不作用——peek 的设计就是
        // 第三人称旁观镜头（用户还没"走过去"），人称指令只影响 session 内叙述
        const preset = getStylePreset(char.dateStyleConfig);
        const extraBlock = buildExtraStyleBlock(char.dateStyleConfig);

        // 架空模式以剧情衔接，不用现实经过多久判断跳时，也不假定刚刚还在聊天。
        const contextSeparator = !dateTimeOn
            ? `\n\n--- [SCENE CONTINUATION: 按最近記錄中的劇情時間與事件銜接] ---\n\n`
            : gapHint
                ? `\n\n--- [TIME SKIP: ${gapHint}] ---\n\n`
                : `\n\n--- [最近互動見上文，場景關係以具體上下文為準] ---\n\n`;
        const continuityRule = dateTimeOn
            ? '參考 [最近记录]（注意訊息來源標籤：[聊天]是文字聊天、[约会]是面對面、[通话]是語音通話）。地點、正在做的事、話題是否延續，都以具體上下文為準；時間間隔只是參考。選擇開場方式只決定誰主動靠近，不表示關係或話題重新開始，也不強制續接上一句話。'
            : '參考 [最近记录]（注意訊息來源標籤：[聊天]是文字聊天、[约会]是面對面、[通话]是語音通話），沿用其中的劇情時間、地點、事件與情緒狀態。時間推進以劇情明確內容為準。選擇開場方式只決定誰主動靠近，不表示關係或話題重新開始，也不強制續接上一句話。';

        const invite = input.openingMode === 'invite';
        const peekInstructions = `
${buildDateCompanionshipAnchor(char.name, userProfile?.name || '对方')}
${buildDateToneBlock(char)}${buildDateSceneBlock(char)}### 場景：感知 (Sense Presence)
${dateTimeOn ? `當前時間: ${timeStr}\n時間上下文: ${gapHint}\n` : ''}

### 任務
${invite ? `由你主動以合理的方式與 ${userProfile?.name || '对方'} 見面。根據已有上下文中的地點、約定、關係和你自己的動機，寫出你如何走近或來到對方面前；如果已經在一起，就從當前場景自然靠近、開口，不另編一次到訪。未知的地點或安排不要當成已知事實，也不代寫使用者答應、移動或回應。` : '你現在並不在和使用者直接對話。使用者正在悄悄靠近你所在的地點。'}
請用**第三人稱**描寫一段話。
${invite ? '描寫角色自己的到來、動作與必要的開場台詞，停在留給使用者回應的位置。' : `描述：${char.name} 此時此刻正在做什麼？周圍環境是怎樣的？狀態如何？`}

### 邏輯檢查
1. **上下文連貫性**: ${continuityRule}
2. **狀態一致性**: ${!dateTimeOn ? '根據最近記錄中的劇情進展、場景與情緒來決定當前狀態，使角色表現與上一幕自然呼應。' : gapHint.includes('天') ? '如果間隔了很多天，可能在發呆、忙碌或者有點落寞。' : '根據最近的聊天內容和情緒來決定當前狀態。如果剛聊完，角色的狀態應該與聊天內容相呼應。'}
3. **描寫風格（${dateStyleDisplayCopy(preset).label}）**: ${preset.peekRule} ${char.dateStyleConfig?.pov === 'third-name' ? `提及對方時使用名字「${userProfile?.name || '对方'}」。` : char.dateStyleConfig?.pov ? '提及對方時使用“你”；角色自身仍為第三人稱。' : ''}${isObserveOn(char) ? '先按下方「觀測協議」輸出觀測塊，再開始描寫內容（描寫本身不要加任何字首）。' : '不要輸出任何字首，直接輸出描寫內容。'}
${extraBlock ? `\n${extraBlock}` : ''}${isObserveOn(char) ? `\n${buildObserveBlock(char, true)}` : ''}
${buildDateVoiceTranslationGuide(char, true)}${buildDateActionChoicesPrompt(char.dateActionChoicesEnabled)}`;

        return {
            messages: [
                ...context.messages,
                { role: 'user', content: `[最近记录 (Previous Context)] 见以上消息历史。${contextSeparator}${peekInstructions}\n\n(Start sensing...)` },
                { role: 'system', content: buildDateSystemInstructions(char, userProfile?.name || '对方', invite ? 'invite' : true) },
            ],
        };
    },

    /**
     * Session（send / reroll 共用）。
     * allMsgs 须为角色有效上下文窗口，且最后一条是本轮要重新追加的
     * user 消息（send：刚落库的输入；reroll：触发上一条 AI 回复的那条）。
     */
    buildSessionPayload: async (input: {
        char: CharacterProfile;
        userProfile: UserProfile;
        allMsgs: Message[];
        emojis: Emoji[];
        userText: string;
        variant: 'send' | 'reroll';
        useVisionDescriptions?: boolean;
        /** 见面期间作废的主动消息（amsg2TaskContext.buildInPersonNoticesText），可提可不提。 */
        inPersonNotes?: string | null;
    }): Promise<{ messages: ApiMessage[] }> => {

        const { char: originalChar, allMsgs, emojis, userText, variant } = input;
        const char = withDateExperience(originalChar);
        const userProfile = resolveCharacterUser(input.userProfile, char);

        const historyMsgs = buildDateHistory(
            allMsgs,
            char,
            userProfile,
            emojis,
            input.useVisionDescriptions === true,
        );

        const conversation = [...historyMsgs, { role: 'user', content: userText }];

        const dateTimeOn = isDateTimeAwarenessOn(char);
        // 向量召回挂到 char.memoryPalaceInjection，buildCoreContext 会读取
        await injectMemoryPalace(char, allMsgs, undefined, userProfile?.name, { omitDates: !dateTimeOn });
        const context = (await ContextBuilder.buildCharacterContext({
            scene: 'offline.date',
            char, user: userProfile, history: conversation,
            layout: { skipAntiFiller: true },
            timeOptions: { skipTimeAwareness: !dateTimeOn, conversational: true, includeUserLocation: true },
        }));
        const systemPrompt = context.coreContext
            + buildVNModeBlock(char, userProfile?.name || '')
            + ContextBuilder.buildSARModuleContext(char, userProfile, 'date');

        // 每轮轮换的聚焦线索：把注意力推向不同的具体方向，相邻回复天然有差异
        const focusLine = isDigDeeperOn(char.dateStyleConfig) ? ` 可選的本輪線索（與當前互動無關就跳過）：${pickFocusHint()}。` : '';
        const note = variant === 'send'
            ? `(System Note: 嚴格遵守 VN 格式，每一行以 [emotion] 開頭；逐行選擇貼合實際表情的標籤，明確情緒不要一律標 normal，同一情緒延續可重複。篇幅隨本輪實際內容，可以簡短。${focusLine})`
            : `(System Note: Reroll. 保持已有事實、角色性格與關係階段，嘗試另一種自然回應，不必加強情緒或推進關係。嚴格遵守 VN 格式，每一行以 [emotion] 開頭；逐行選擇貼合實際表情的標籤，明確情緒不要一律標 normal，同一情緒延續可重複。${focusLine})`;

        const messagesWithWorldbooks = context.history;
        // depth=0 会在末条用户消息之后插入世界书，不能给数组最后一项追加 VN 指令。
        const pendingMessage = conversation[conversation.length - 1];
        return {
            messages: [
                { role: 'system', content: systemPrompt },
                ...messagesWithWorldbooks.map(message => message === pendingMessage
                    ? { ...message, content: `${userText}\n\n${note}` }
                    : message),
                ...(input.inPersonNotes ? [{ role: 'system', content: input.inPersonNotes }] : []),
                { role: 'system', content: buildDateSystemInstructions(char, userProfile?.name || '对方') },
            ],
        };
    },
};
