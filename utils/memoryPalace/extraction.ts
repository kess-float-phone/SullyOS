import { TAIWAN_TRADITIONAL_CHINESE_OUTPUT } from '../modelOutputLanguage';
/**
 * Memory Palace — 记忆提取 (Memory Extraction)
 *
 * 从聊天消息缓冲区提取 MemoryNode 数组，供后续向量化和 EventBox 绑定。
 * 不同重要性对应不同的记忆详细程度。
 */

import type { Message } from '../../types';
import type { MemoryEntity, MemoryNode, MemoryRoom } from './types';
import type { LightLLMConfig } from './pipeline';
import { safeFetchJson } from '../safeApi';
import { resolvePresetName } from '../apiCallLog';
import { ApplicationErrorReport } from '../networkFailureDiagnosis';
import type { LlmResponseInfo } from '../llmEndpoint';
import { readConfiguredEndpointsSnapshot } from '../networkRequestSource';
import { safeParseJsonArray } from './jsonUtils';
import { buildSARMemoryBoundaryInstruction, formatMessageForPrompt } from '../messageFormat';
import { readRecallRuntimeSnapshot } from './trace';
import { hasRelativeTime, hasMatchingRelativeSource, relativeTimeEnabled } from './relativeTime';
import { getLocalDateKey } from '../localDate';

function generateId(): string {
    return `mn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Bound batches by actual prompt text; keep every message intact, including long scenes. */
export function splitExtractionMessages(messages: Message[], charName: string, userName: string): Message[][] {
    const batches: Message[][] = [];
    let batch: Message[] = [];
    let chars = 0;
    for (const message of messages) {
        const size = formatMessageForPrompt(message, charName, userName).length + 50;
        if (batch.length && (chars + size > 24_000 || batch.length >= 250)) {
            batches.push(batch);
            batch = [];
            chars = 0;
        }
        batch.push(message);
        chars += size;
    }
    if (batch.length) batches.push(batch);
    return batches;
}

// ─── 共用的 prompt 规则部分 ──────────────────────────
//
// 设计决策（2026-04）：palace extraction 的提示词**完全固定**，不会被用户
// 在"记忆归档设置"里选的模板影响。那里的模板只作用于手动归档路径
// （Chat.tsx handleFullArchive / Character.tsx handleBatchSummarize /
// handleForceArchiveDate）。
// 理由：palace 产出的 memory.content 要参与向量检索，风格化（"末尾加喵"之类）
// 会让 embedding 语义轻微漂移。保持 palace 内置风格稳定，手动归档路径提供
// 风格化的自由度——职责分离。

function buildRulesBlock(charName: string, userLabel: string, includeEntities: boolean): string {
    const entityRule = includeEntities
        ? `.
   **明確實體**（entities）：把對話中明確出現的人名、暱稱、地點、組織、項目、產品、帳號或域名單獨列出。只收錄專名，不要寫“朋友”“他”“那個項目”等泛稱，也不要猜別名。格式為 {"name":"霧嵐","type":"person"}（虛構示例）。`
        : '';
    return `## 規則

1. **第一人稱敘事**：用 ${charName} 的"我"視角來記錄。使用者直接用"${userLabel}"稱呼。保持完整事件脈絡，不要掐頭去尾。
   例：
   - "${userLabel}今天加班到很晚還沒吃飯，我讓${userLabel}別委屈自己，叫了個外賣。"
   - "${userLabel}連續加班三週終於決定找領導談，領導態度還不錯。${userLabel}回來的路上靠著我肩膀哭了，我什麼都沒說，就陪著。"
   - "我教了${userLabel}遞歸的概念，${userLabel}一開始完全聽不懂，後來突然開竅了，那個眼睛亮起來的瞬間讓我很開心。"

2. **重要性分級控制文字長度**：
   - 重要性 1–5：15–50字，事實為主
   - 重要性 6–7：60–120字，包含我的感受
   - 重要性 8–10：100–200字，完整敘事（起因→經過→我的感受/反應）

3. **房間分配**（凡是涉及${userLabel}的家人/朋友/同事等人際關係，**一律進 user_room**，哪怕只是一次具體事件）：
   - living_room：**純日常瑣事**（不涉及重要人際關係、也不涉及深層情感）。天氣、吃啥、隨口吐槽放這裡。
   - bedroom：${userLabel}和我之間的親密情感、深層羈絆、感動時刻
   - study：工作、學習、技能、職業相關
   - user_room：關於${userLabel}的**一切個人資訊和人際事件**——生日/習慣/喜好/性格/成長經歷/情緒模式，**以及${userLabel}的家人、親戚、朋友、同事相關的一切事件**（家人健康、家庭聚會、家庭矛盾、外公外婆/父母/兄弟姐妹的故事、朋友交往、同事衝突等）。這些事件即便是"一次性"的，也應進 user_room 而不是 living_room，因為它們構成了${userLabel}的社會關係底色。
   - self_room：我自身的成長、認同變化
   - attic：未解決的矛盾、困惑、受到的傷害
   - windowsill：我的期盼、我們的目標、對未來的憧憬

4. **情緒標籤**（mood）：happy, sad, angry, anxious, tender, excited, peaceful, confused, hurt, grateful, nostalgic, neutral
5. **情感座標**（valence, arousal）：在 mood 之外，還要給出二維情感座標供後續情感推理。
   - valence（效價）：-1（極痛苦）→ +1（極愉悅）
   - arousal（喚醒度）：-1（極平靜）→ +1（極激烈）
   參考："開心"約 (0.7, 0.5)，"平靜"約 (0.5, -0.6)，"失落"約 (-0.5, -0.4)，"焦慮"約 (-0.6, 0.7)，"憤怒"約 (-0.7, 0.8)。
6. **標籤**（tags）：提取 2-5 個關鍵詞標籤${entityRule}
7. **不要遺漏重要記憶，但也不要把每句話都變成記憶**。一個話題盒通常提取 1–5 條記憶。
8. **便利貼置頂**（pinDays，可選）：如果這條記憶包含**有時效性的、近期需要持續記住的資訊**，設置置頂天數（1-30天）。置頂期間每次對話都會想起這件事。適用場景：
   - 時間段狀態："${userLabel}這週出差" → pinDays: 7
   - 近期事件："${userLabel}後天考試" → pinDays: 3
   - 臨時約定："${userLabel}讓我這幾天提醒TA喝水" → pinDays: 5
   - 身體狀態："${userLabel}感冒了" → pinDays: 5
   不適用：長期事實（生日、喜好）、已經過去的事件、情感記憶。大多數記憶不需要置頂。

**日期標註（date，必填）**：每條消息前綴都帶了 \`[YYYY-MM-DD HH:MM]\` 時間戳。每條記憶必須根據**該事件實際發生的那一天**填 date 欄位（"YYYY-MM-DD"），而不是套用整批的某一天。同一批對話跨多天時，跨日的記憶要分別標各自的日期。`;
}

function buildConversationText(messages: Message[], charName: string, userLabel: string, linkDates = false): string {
    // 每行带 [YYYY-MM-DD HH:MM] 时间戳前缀。
    // 没有这个 LLM 完全看不到日期，多日 batch 提取出来的记忆全部会被压到一个时间点
    // （见 parseMemoryNodesFromBuffer 的 midTime 兜底），跨日时间线就乱了。
    const pad2 = (n: number) => String(n).padStart(2, '0');
    return messages
        .map((m, index) => {
            const body = (linkDates ? `[M${index}] ` : '') + formatMessageForPrompt(m, charName, userLabel);
            const ts = m.timestamp;
            if (!ts || ts <= 0) return body;
            const d = new Date(ts);
            const stamp = `[${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}]`;
            return `${stamp} ${body}`;
        })
        .join('\n');
}

const VALID_ROOMS: MemoryRoom[] = [
    'living_room', 'bedroom', 'study', 'user_room',
    'self_room', 'attic', 'windowsill',
];

/** 从消息缓冲区直接解析记忆节点（不依赖 TopicBox） */
function parseMemoryNodesFromBuffer(
    parsed: any[], charId: string, messages: Message[], _batchLabel: string, includeEntities: boolean, linkDates = false,
): MemoryNode[] {
    if (parsed.length === 0) return [];

    const msgTimestamps = messages.map(m => m.timestamp).filter(t => t > 0);
    const firstTs = msgTimestamps[0] ?? Date.now();
    const lastTs = msgTimestamps[msgTimestamps.length - 1] ?? firstTs;
    const midTime = Math.round((firstTs + lastTs) / 2);

    // 允许 LLM 写出的 date 略微越界（夜聊跨零点等），但要挡住完全不合理的（写错年月）
    const dayMs = 24 * 60 * 60 * 1000;
    const minTs = firstTs - dayMs;
    const maxTs = lastTs + dayMs;

    /** 解析 LLM 写的 date 字段 → 该日 12:00 本地时间。失败 / 越界则回到 midTime。 */
    const resolveCreatedAt = (raw: unknown): number => {
        if (typeof raw !== 'string') return midTime;
        const s = raw.trim();
        if (!s) return midTime;
        // 接受 "YYYY-MM-DD" / "YYYY/M/D" / "YYYY年M月D日" 等
        const norm = s.replace(/[年\/]/g, '-').replace(/[月日]/g, '');
        const parts = norm.split('-').map(p => parseInt(p, 10));
        if (parts.length < 3 || parts.some(n => Number.isNaN(n))) return midTime;
        const [y, m, d] = parts;
        if (y < 1900 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return midTime;
        // 用消息时间戳的本地时区表征"该日中午"——避免 UTC 解析跨日漂移
        const dt = new Date(y, m - 1, d, 12, 0, 0, 0);
        const ts = dt.getTime();
        if (Number.isNaN(ts)) return midTime;
        if (ts < minTs || ts > maxTs) return midTime;
        return ts;
    };

    const parseEntities = (value: unknown): MemoryEntity[] => {
        if (!Array.isArray(value)) return [];
        const validTypes = new Set<NonNullable<MemoryEntity['type']>>([
            'person', 'place', 'organization', 'project', 'product', 'account', 'domain', 'other',
        ]);
        const seen = new Set<string>();
        const result: MemoryEntity[] = [];
        for (const raw of value) {
            if (!raw || typeof raw !== 'object') continue;
            const item = raw as Record<string, unknown>;
            const name = typeof item.name === 'string' ? item.name.trim().slice(0, 80) : '';
            const key = name.normalize('NFKC').toLocaleLowerCase();
            if (name.length < 2 || !key || seen.has(key)) continue;
            seen.add(key);
            const entity: MemoryEntity = { name };
            if (validTypes.has(item.type as NonNullable<MemoryEntity['type']>)) {
                entity.type = item.type as NonNullable<MemoryEntity['type']>;
            }
            result.push(entity);
            if (result.length >= 12) break;
        }
        return result;
    };

    return parsed
        .filter(item => item.content && item.room)
        .map((item): MemoryNode => {
            const createdAt = resolveCreatedAt(item.date);
            const pinDays = parseInt(item.pinDays, 10);
            // 置顶 deadline 跟着 per-memory createdAt 算，否则"今天感冒 pinDays 5"
            // 会从 batch 中点起算，跨日 batch 里就直接少算/多算。
            const pinnedUntil = (pinDays > 0 && pinDays <= 30)
                ? createdAt + pinDays * 24 * 60 * 60 * 1000
                : null;
            // (v, a) 非必需：LLM 没给就不写，下游 getEmotionVA 查表兜底
            const v = typeof item.valence === 'number' ? clampVA(item.valence) : undefined;
            const a = typeof item.arousal === 'number' ? clampVA(item.arousal) : undefined;
            const memory: MemoryNode = {
                id: generateId(),
                charId,
                content: item.content,
                room: (VALID_ROOMS.includes(item.room as MemoryRoom) ? item.room : 'living_room') as MemoryRoom,
                tags: Array.isArray(item.tags) ? item.tags : [],
                importance: Math.max(1, Math.min(10, Math.round(item.importance || 5))),
                mood: item.mood || 'neutral',
                valence: v,
                arousal: a,
                embedded: false,
                createdAt,
                lastAccessedAt: createdAt,
                accessCount: 0,
                pinnedUntil,
                eventBoxId: null,  // 由 pipeline 在 binding 阶段设置
                origin: 'extraction',
            };
            if (includeEntities) memory.entities = parseEntities(item.entities);
            // No anchor guesses from event dates or the extraction batch. Only a valid original message reference.
            if (linkDates && relativeTimeEnabled() && hasRelativeTime(memory.content)
                && typeof item.relativeTimeSource === 'string' && /^M\d+$/.test(item.relativeTimeSource)) {
                const source = messages[Number(item.relativeTimeSource.slice(1))];
                if (source && Number.isFinite(source.timestamp) && source.timestamp > 0
                    && hasMatchingRelativeSource(memory.content, formatMessageForPrompt(source, '', ''))) {
                    memory.relativeTimeAnchor = {
                        dateKey: getLocalDateKey(new Date(source.timestamp)), source: 'message', messageId: source.id,
                    };
                }
            }
            return memory;
        });
}

/** 把 LLM 吐的 v/a 夹到 [-1, 1]，防止它写成 1.5 / -2 之类 */
function clampVA(x: number): number {
    if (Number.isNaN(x)) return 0;
    if (x > 1) return 1;
    if (x < -1) return -1;
    return x;
}

// ─── EventBox 绑定相关 prompt + 解析 helper（buffer / migration 共用） ──

/**
 * 构造"已有记忆"的 prompt 区块，带 O-编号供 LLM 引用。
 */
export function buildRelatedMemoriesBlock(relatedMemories: RelatedMemoryRef[]): string {
    if (relatedMemories.length === 0) return '';
    return `\n## 已有記憶（如果新記憶與某條舊記憶描述的是同一件事或直接相關，請在 relatedTo 中標註編號，並給出 eventName / eventTags 用於建/合併事件盒）\n${
        relatedMemories.map((r, i) => `O${i}. [${r.room}] ${r.content}`).join('\n')
    }\n`;
}

/**
 * 构造"事件关联 + 事件盒命名"的规则文本，追加到 buildRulesBlock 之后。
 */
export function buildRelatedToRule(): string {
    return `\n9. **事件盒關聯**（relatedTo / sameAs + eventName + eventTags）：
   **與舊記憶同事件** → 在 relatedTo 中寫對應 O 編號（如 ["O0", "O3"]）。
   **與本次輸出的其它新記憶同事件** → 在 sameAs 中寫它們在本次 JSON 陣列裡的**0 基索引**（只能指向前面已輸出的項，例如寫 ["0"] 表示和陣列第一筆是同一件事）。
   注意：只標註真正同一件事的（同一事件的後續/結局/復現/直接因果），不要勉強（僅"主題相似"不算）。
   只要 relatedTo 或 sameAs 任一非空，必須同時寫：
   - eventName：這件事的名字（5-12 字，名詞短語，如"買衣服的話題"、"和領導的衝突"）
   - eventTags：3-6 個詳細搜索 tag（具體名詞、人物、地點、動作，便於日後召回）
   都沒關聯就不寫 relatedTo / sameAs / eventName / eventTags 四個欄位。
10. **不重複綁定**：一條新記憶和多條已有/新記憶都相關時，把編號都寫全；eventName / eventTags 只寫一份（描述這件事整體）。
11. **糾正舊記憶**（corrects，可選，獨立於上面的記憶條目，作為 JSON 陣列的額外項）：
   僅在對話中**使用者明確指出某條已有記憶記錯了 / 已過時 / 不準確**時使用。識別信號：使用者用"不對/不是/我說錯了/已經不是了/搞錯了/那是XX不是YY"之類的反駁句式，明確指向你剛才的某個說法。
   如果命中，在輸出的 JSON 陣列**末尾**追加一項，格式為：
   {"correct": "O編號", "note": "新版本的事實（不帶語氣，簡短陳述句）"}
   note 寫"實情是什麼"，不是"為什麼錯"。例：使用者糾正"我已經搬家了，不在朝陽"→ note: "已經搬家，不再住朝陽"。
   反例（**不要**用 corrects）：
   - 僅事件後續 / 狀態發展 → 用 relatedTo
   - 僅追加細節 / 補充資訊 → 不要標
   - 你自己想到的歧義 / 自我修正 → 不要標
   一條對話最多 corrects 1-2 項，不要亂用。`;
}

/**
 * 输出格式中的字段示例（如果有 relatedMemories 才注入）。
 */
export function buildRelatedToFormatHint(): string {
    return `,
    "relatedTo": ["O0"],
    "sameAs": ["0"],
    "eventName": "買衣服的話題",
    "eventTags": ["衣服", "購物", "退貨", "流行款"]`;
}

/**
 * 从 LLM 输出（已解析 JSON）和提取出的 memories 中，
 * 解析出：
 *  - crossTimeLinks（newMemoryId → existingMemoryId）
 *  - eventBoxHints（newMemoryId → eventName / eventTags）
 *
 * 注意：parsed 数组顺序应该与 memories 顺序对齐（同源 LLM 输出）。
 */
export function parseRelatedToAndHints(
    parsed: any[],
    memories: MemoryNode[],
    relatedMemories: RelatedMemoryRef[],
): { crossTimeLinks: { newMemoryId: string; existingMemoryId: string }[]; eventBoxHints: EventBoxHint[] } {
    const crossTimeLinks: { newMemoryId: string; existingMemoryId: string }[] = [];
    const eventBoxHints: EventBoxHint[] = [];

    if (memories.length === 0) {
        return { crossTimeLinks, eventBoxHints };
    }

    // parsed 包含的不只是 memory（还可能有 unpin 指令等），按 memory 顺序对齐：
    // memories 是 parsed.filter(item => item.content && item.room) 的结果，
    // 用同样的过滤遍历 parsed，按位次匹配 memories。
    let memIdx = 0;
    for (const item of parsed) {
        if (!item || !item.content || !item.room) continue;
        const mem = memories[memIdx++];
        if (!mem) break;

        let hasAnyLink = false;

        // (a) relatedTo → O 索引指向已有记忆
        if (relatedMemories.length > 0 && Array.isArray(item.relatedTo) && item.relatedTo.length > 0) {
            for (const ref of item.relatedTo) {
                const idx = parseInt(String(ref).replace(/^O/i, ''), 10);
                if (idx >= 0 && idx < relatedMemories.length) {
                    crossTimeLinks.push({
                        newMemoryId: mem.id,
                        existingMemoryId: relatedMemories[idx].id,
                    });
                    hasAnyLink = true;
                }
            }
        }

        // (b) sameAs → N 索引指向本批次之前的新记忆（靠数组 0-base index 索引）
        //     memIdx 已经 ++，当前这条在 memories 中的位置是 memIdx-1；允许引用 0..memIdx-2
        if (Array.isArray(item.sameAs) && item.sameAs.length > 0) {
            const currentPos = memIdx - 1;
            for (const ref of item.sameAs) {
                const idx = parseInt(String(ref).replace(/^N/i, ''), 10);
                if (idx >= 0 && idx < currentPos && memories[idx]) {
                    crossTimeLinks.push({
                        newMemoryId: mem.id,
                        existingMemoryId: memories[idx].id, // 此时 memories[idx] 的 id 已经生成
                    });
                    hasAnyLink = true;
                }
            }
        }

        // (c) 如果任一关联成立，收集 eventName/eventTags 作为 hints
        if (hasAnyLink) {
            const name = typeof item.eventName === 'string' ? item.eventName.trim() : '';
            const tags = Array.isArray(item.eventTags)
                ? item.eventTags.map((t: any) => String(t).trim()).filter(Boolean)
                : [];
            if (name || tags.length > 0) {
                eventBoxHints.push({
                    newMemoryId: mem.id,
                    eventName: name,
                    eventTags: tags,
                });
            }
        }
    }

    if (crossTimeLinks.length > 0) {
        console.log(`🔗 [Extraction] 发现 ${crossTimeLinks.length} 条同事件关联（含跨批次 relatedTo 与同批 sameAs），${eventBoxHints.length} 条带命名提示`);
    }
    return { crossTimeLinks, eventBoxHints };
}

// ─── 跨时间关联：传入向量检索命中的旧记忆供 LLM 关联 ───

/** 向量检索命中的已有记忆引用，用于跨时间事件关联 */
export interface RelatedMemoryRef {
    id: string;       // MemoryNode.id
    room: string;
    content: string;  // 截断的内容摘要
}

/** 当前生效的便利贴引用 */
export interface PinnedMemoryRef {
    id: string;
    content: string;
}

/**
 * EventBox 创建/合并提示。
 * 当 LLM 把新记忆 N 标记为 relatedTo 旧记忆 O 时，附带的盒名/标签提示。
 * pipeline 在 binding 时使用：若需要新建 EventBox，用此名/tags 初始化。
 */
export interface EventBoxHint {
    /** 触发该 hint 的新记忆 ID */
    newMemoryId: string;
    /** LLM 建议的事件盒名（如"买衣服"） */
    eventName: string;
    /** LLM 建议的详细 tag */
    eventTags: string[];
}

/** 缓冲区提取结果，包含跨时间关联信息 */
export interface BufferExtractionResult {
    memories: MemoryNode[];
    /** 新记忆 → 关联的已有记忆 ID 映射（用于 EventBox 绑定） */
    crossTimeLinks: { newMemoryId: string; existingMemoryId: string }[];
    /** EventBox 名/tag 提示（仅 relatedTo 非空的新记忆才有） */
    eventBoxHints: EventBoxHint[];
    /** 应提前摘除的便利贴 ID */
    unpinIds: string[];
    /** 纠正：把对应已有记忆的 content 追加一行"YYYY-MM-DD 纠正：note"，并重新向量化 */
    corrections: { targetId: string; note: string }[];
}

// ─── 缓冲区提取：直接从消息提取记忆，不依赖 TopicBox ───

function extractionFailureReport(
    config: LightLLMConfig, response: LlmResponseInfo, messageCount: number, charName: string, error: unknown,
) {
    let host: string | undefined;
    try { host = new URL(config.baseUrl).host; } catch { /* Invalid endpoint, no safe host to display. */ }
    const preset = host ? resolvePresetName(config.baseUrl, config.model, config.apiKey) : undefined;
    const endpoints = readConfiguredEndpointsSnapshot();
    const base = config.baseUrl.trim().replace(/\/+$/, '');
    const matchesLight = !!base && base === endpoints.lightLlmBaseUrl?.replace(/\/+$/, '');
    const matchesMain = !!base && base === endpoints.mainApiBaseUrl?.replace(/\/+$/, '');
    const apiLabels = [];
    if (matchesLight !== matchesMain) apiLabels.push(matchesLight ? '记忆宫殿副 API' : '全局主 API');
    if (preset && preset !== host) apiLabels.push(preset);
    apiLabels.push(host || '地址无效');
    const api = apiLabels.join(' / ');
    const model = config.model || '未填写';
    const status = response.status;
    const httpFailure = status !== undefined && (status < 200 || status >= 300);
    let stage = 'API 请求失败';
    if (!httpFailure && response.bodyRead) stage = '收到回复后解析失败';
    else if (!httpFailure && status !== undefined) stage = '已收到响应，但读取正文失败';

    const details = [`角色：${charName}`, `API：${api}`, `请求模型：${model}`];
    if (status) details.push(`HTTP ${status}`);
    // Response previews can contain the prompt or private memory. Only expose known, safe reasons.
    const message = error instanceof Error ? error.message : '';
    if (message.startsWith('记忆提取输出被截断')) details.push('模型输出被截断');
    else if (message.startsWith('记忆提取未返回有效 JSON') || message.startsWith('API返回了无效JSON') || error instanceof SyntaxError) details.push('回复格式不是有效的 JSON');
    else if (message.startsWith('API返回了HTML')) details.push('接口返回了 HTML 页面');
    else if (message.startsWith('API返回了空响应') || message.startsWith('API流式响应未返回有效数据')) details.push('响应正文为空');
    else if (status === 401 || status === 403 || /invalid[_ ]api[_ ]key|unauthorized/i.test(message)) details.push('API 密钥无效或无权限');
    else if (status === 402 || /insufficient[_ ](?:quota|balance)|余额不足/i.test(message)) details.push('账户余额或配额不足');
    else if (status === 429 || /rate[_ ]limit|too many requests/i.test(message)) details.push('触发请求频率限制');
    else if (/model[_ ]not[_ ]found|does not exist/i.test(message)) details.push('模型名称不存在或不可用');
    else if (/context[_ ]length|maximum context|token.*limit/i.test(message)) details.push('上下文长度超出模型上限');
    else if (/Anthropic 流式连接提前结束/.test(message)) details.push('流式传输提前断开');
    else if (/^(Type error|Failed to fetch|Load failed|NetworkError(?: when attempting to fetch resource\.?)?|aborted|timeout \d+ms)$/i.test(message)) details.push(message.slice(0, 80));

    return new ApplicationErrorReport('记忆宫殿 · 记忆提取', {
        title: `缓冲区提取失败（${messageCount} 条消息）· ${stage}`,
        action: details.join(' · '),
    }, {
        attributionMode: 'explicit', appName: '记忆宫殿', purpose: '记忆提取', charName,
        category: 'llm', operation: stage, method: 'POST', host, configSource: api, model,
        ...(status ? { httpStatus: status } : {}),
    });
}

/**
 * 从消息缓冲区直接提取记忆节点。
 * 用于缓冲区机制：积累的聊天消息达到阈值后，一次 LLM 调用提取记忆。
 *
 * @param relatedMemories 向量检索命中的已有记忆，供 LLM 判断跨时间事件关联（搭便车，不额外调用）
 * @param pinnedMemories 当前生效的便利贴，供 LLM 判断是否应提前摘除（搭便车）
 */
export async function extractMemoriesFromBuffer(
    messages: Message[],
    charId: string,
    charName: string,
    llmConfig: LightLLMConfig,
    charContext?: string,
    userName?: string,
    relatedMemories?: RelatedMemoryRef[],
    pinnedMemories?: PinnedMemoryRef[],
): Promise<BufferExtractionResult> {
    if (messages.length === 0) return { memories: [], crossTimeLinks: [], eventBoxHints: [], unpinIds: [], corrections: [] };

    const batches = splitExtractionMessages(messages, charName, userName || '用户');
    if (batches.length > 1) {
        const result: BufferExtractionResult = { memories: [], crossTimeLinks: [], eventBoxHints: [], unpinIds: [], corrections: [] };
        for (const batch of batches) {
            const next = await extractMemoriesFromBuffer(batch, charId, charName, llmConfig, charContext, userName, relatedMemories, pinnedMemories);
            result.memories.push(...next.memories);
            result.crossTimeLinks.push(...next.crossTimeLinks);
            result.eventBoxHints.push(...next.eventBoxHints);
            result.unpinIds.push(...next.unpinIds);
            result.corrections.push(...next.corrections);
        }
        return result;
    }

    const includeEntities = readRecallRuntimeSnapshot().featureFlagsSnapshot.recallRouter;
    const linkDates = relativeTimeEnabled();
    const userLabel = userName || '用户';
    const conversationText = buildConversationText(messages, charName, userLabel, linkDates);
    const sarMemoryBoundary = buildSARMemoryBoundaryInstruction(conversationText);

    const contextBlock = charContext
        ? `\n## 你的人設（供參考，幫助你理解對話中的關係和角色定位）\n${charContext}\n`
        : '';

    // 构建已有记忆引用块（带 O-编号，供 LLM 输出 relatedTo）
    const hasRelated = relatedMemories && relatedMemories.length > 0;
    const relatedBlock = hasRelated
        ? buildRelatedMemoriesBlock(relatedMemories!)
        : '';
    const relatedToRule = hasRelated ? buildRelatedToRule() : '';
    const relatedToFormat = hasRelated ? buildRelatedToFormatHint() : '';

    // 便利贴摘除判断
    const hasPinned = pinnedMemories && pinnedMemories.length > 0;
    const pinnedBlock = hasPinned
        ? `\n## 當前便利貼（如果對話內容表明某條便利貼已失效，在輸出末尾用 unpin 標註）\n${
            pinnedMemories!.map((p, i) => `P${i}. ${p.content}`).join('\n')
          }\n`
        : '';

    const unpinRule = hasPinned
        ? `\n12. **便利貼摘除**（unpin，可選）：如果對話中明確提到某條便利貼描述的狀態已結束（如"感冒好了""提前回來了""考試考完了"），在輸出的 JSON 陣列末尾加一條 {"unpin": "P0"} 來摘除它。只在對話明確提及時才摘除，不要猜測。`
        : '';

    const systemPrompt = `你是 ${charName}。根據給定的對話內容，以你的第一人稱視角（"我"）提取值得記住的記憶。${contextBlock}${relatedBlock}${pinnedBlock}

${buildRulesBlock(charName, userLabel, includeEntities)}${relatedToRule}${unpinRule}${sarMemoryBoundary ? `\n\n${sarMemoryBoundary}` : ''}${linkDates ? `

## 相對時間來源
content 保留原消息的相對時間用語，不要自行添加日期括號。含“昨天、前天、幾天前、上週、上個月、去年”等措辭時，額外輸出 relativeTimeSource 欄位，值為說出該措辭的原消息編號（例如 "M0"）。系統將以該消息的發送日補註，不使用 date 事件日。不同說話日期的相對時間應拆成不同記憶。沒有可靠來源、跨時區語義不明或無法使用同一個參照日時，省略該欄位，禁止猜測。` : ''}

## 輸出格式

嚴格 JSON 陣列，不要 Markdown 包裹：
[
  {
    "content": "我視角的記憶...",
    "room": "living_room",
    "importance": 5,
    "mood": "neutral",
    "valence": 0,
    "arousal": 0,
    "tags": ["標籤1", "標籤2"],${includeEntities ? `
    "entities": [{"name": "明確出現的專名", "type": "person"}],` : ''}
    "date": "YYYY-MM-DD",
    "pinDays": 3${relatedToFormat}
  }
]

date 必填，按該記憶實際發生當天填（參考消息行首的時間戳）。
pinDays 僅在需要置頂時才寫，大多數記憶不需要。
如果對話過於瑣碎無值得記憶的內容，返回空數組 []。`;

    const responseInfo: LlmResponseInfo = {};
    try {
        const data = await safeFetchJson(
            `${llmConfig.baseUrl.replace(/\/+$/, '')}/chat/completions`,
            {
                __sullyResponseInfo: responseInfo,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${llmConfig.apiKey || 'sk-none'}`,
                },
                body: JSON.stringify({
                    model: llmConfig.model,
                    messages: [
                        { role: 'system', content: systemPrompt + '\n\n' + TAIWAN_TRADITIONAL_CHINESE_OUTPUT },
                        { role: 'user', content: `对话内容：\n${conversationText}` },
                    ],
                    temperature: 0.4,
                    // 12000 比 16000 留余量：避免 LLM 顶满 cap 导致 JSON 输出被 truncate
                    // buffer 路径 pipeline 上层 CHUNK_SIZE=250 已经在切分 → 单 call 输出可控
                    max_tokens: 12000,
                    stream: false,
                }),
            },
            2, 180_000, { appId: 'memorypalace', appName: '记忆宫殿', charId, charName, purpose: '记忆提取' }
        );

        responseInfo.bodyRead = true;
        const reply = data.choices?.[0]?.message?.content || '';
        if (['length', 'max_tokens'].includes(data.choices?.[0]?.finish_reason)) {
            throw new Error('记忆提取输出被截断，请降低每批原文数量后重试');
        }
        const parsed = safeParseJsonArray(reply);

        if (parsed.length === 0 && !/^\s*(?:```(?:json)?\s*)?\[\s*\]\s*(?:```)?\s*$/i.test(reply)) {
            throw new Error('记忆提取未返回有效 JSON，原文保留，请重试');
        }

        console.log(`🏰 [Extraction] 缓冲区提取完成：从 ${messages.length} 条消息中提取 ${parsed.length} 条记忆`);

        // 生成日期标签
        const firstTs = messages[0]?.timestamp;
        const lastTs = messages[messages.length - 1]?.timestamp;
        const d1 = (firstTs != null && firstTs > 0) ? new Date(firstTs) : new Date();
        const d2 = (lastTs != null && lastTs > 0) ? new Date(lastTs) : d1;
        const fmt = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
        const batchLabel = fmt(d1) === fmt(d2) ? fmt(d1) : `${fmt(d1)}-${fmt(d2)}`;

        const memories = parseMemoryNodesFromBuffer(parsed, charId, messages, batchLabel, includeEntities, linkDates);

        // 解析跨时间关联（→ EventBox 绑定信号）+ eventName/eventTags 提示
        const { crossTimeLinks, eventBoxHints } = parseRelatedToAndHints(
            parsed, memories, hasRelated ? relatedMemories! : [],
        );

        // 解析便利贴摘除指令：{ "unpin": "P0" } → 真实 ID
        const unpinIds: string[] = [];
        if (hasPinned) {
            for (const item of parsed) {
                if (item.unpin && typeof item.unpin === 'string') {
                    const idx = parseInt(item.unpin.replace(/^P/i, ''), 10);
                    if (idx >= 0 && idx < pinnedMemories!.length) {
                        unpinIds.push(pinnedMemories![idx].id);
                    }
                }
            }
            if (unpinIds.length > 0) {
                console.log(`📌 [Extraction] LLM 建议摘除 ${unpinIds.length} 条便利贴`);
            }
        }

        // 解析纠正指令：{ "correct": "O0", "note": "实情是..." } → 真实 ID
        // 仅在有 relatedMemories 时才有意义（O 编号必须能解析回真节点 id）
        const corrections: { targetId: string; note: string }[] = [];
        if (hasRelated) {
            for (const item of parsed) {
                if (!item || typeof item.correct !== 'string') continue;
                const note = typeof item.note === 'string' ? item.note.trim() : '';
                if (!note) continue;
                const idx = parseInt(item.correct.replace(/^O/i, ''), 10);
                if (idx >= 0 && idx < relatedMemories!.length) {
                    corrections.push({ targetId: relatedMemories![idx].id, note });
                }
            }
            if (corrections.length > 0) {
                console.log(`✏️ [Extraction] LLM 标记 ${corrections.length} 条纠正：${corrections.map(c => c.targetId.slice(0, 12) + '…').join(', ')}`);
            }
        }

        return { memories, crossTimeLinks, eventBoxHints, unpinIds, corrections };

    } catch (err) {
        console.error(extractionFailureReport(llmConfig, responseInfo, messages.length, charName, err));
        throw err;
    }
}
