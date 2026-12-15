// worker/line/src/context.test.ts
// 對照測試：同一份輸入，前端 ContextBuilder 與 Worker 版拼出的 prompt 必須逐字一致。
// 時間用 vi.useFakeTimers({ toFake: ['Date']}) 凍結（只凍 Date，不凍 setTimeout，
// fake-indexeddb 的非同步操作不受影響）。
import { afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import { ContextBuilder} from '../../../utils/context';
import type { CharacterProfile, MountedWorldbook, UserProfile} from '../../../types';
import { buildLineCharacterRequest, buildLineCharacterRequestBare} from './context';
import type { LineCharacter, LineSnapshot} from './types';

const FIXED_NOW = new Date('2026-12-15T10:00:00+08:00').getTime();

const user = { name: 'Kess', bio: '住在台南。'} as UserProfile;

const book = (id: string, extra: Partial<MountedWorldbook> = {}): MountedWorldbook => ({
id, title: id, content: `WB_${id}_正文`, constant: true, position: 1, order: 100,...extra,
} as MountedWorldbook);

const makeChar = (extra: Partial<CharacterProfile> = {}): CharacterProfile => ({
id: 'parity-char',
name: '夏以晝',
avatar: '',
description: '哥哥',
systemPrompt: '你是夏以晝，遠空艦隊執艦官。',
worldview: '深空世界觀。',
memories: [{ date: '2026-12-01', summary: '十二月一日：一起吃飯。', mood: '開心'}],
refinedMemories: { '2026-11': '十一月總結：去過海邊。'},
activeMemoryMonths: ['2026-12'],
impression: {
version: 3,
lastUpdated: 1700000000000,
value_map: { likes: ['貓', '蘋果'], dislikes: ['加班'], core_values: '真誠'},
behavior_profile: { tone_style: '直接', emotion_summary: '開心時話多', response_patterns: '先吐槽再關心'},
emotion_schema: {
triggers: { positive: ['誇他'], negative: ['已讀不回']},
comfort_zone: '家裡',
stress_signals: ['沉默'],
},
personality_core: { observed_traits: ['細心'], interaction_style: '彆扭的溫柔', summary: '嘴硬心軟'},
observed_changes: ['最近比較黏人'],
},
selfInsights: ['我明白了要多聽她說話。'],
buffInjection: '（今天心情不錯）',
emotionConfig: { enabled: false},
scheduleFeatureEnabled: true,
memoryPalaceEnabled: true,
roomPlatesInjection: '共同回憶：海邊。',
memoryPalaceInjection: '',
homeDefinition: { kind: 'between-worlds', notes: '家園補充。'},
home3D: { petLife: { pets: [{ name: '恩佐', assetId: 'pet_cat'}]}},
userPersona: { name: '葉安冉', appearance: '黑髮', supplement: '喜歡貓。'},
timeAwarenessEnabled: true,
mountedWorldbooks: [
book('const1', { content: '常駐設定：{{char}}喜歡蘋果。', order: 20}),
book('keyword', { constant: false, key: ['貓'], order: 10, content: '貓的設定。'}),
book('before', { position: 0, order: 5, content: '開頭規則文字。'}),
book('depth', { position: 4, depth: 2, role: 0, content: '深度提醒。'}),
book('scene', { scenes: ['apps.trpg'], content: '跑團限定。'}),
book('disabled', { disable: true, content: '停用的條目。'}),
book('authorsTop', { position: 2, content: '寫作要求。'}),
book('beforeEx', { position: 5, content: '示例前說明。'}),
book('afterEx', { position: 6, content: '示例後補充。'}),
],
...extra,
} as CharacterProfile);

const history = [
{ role: 'user', content: '今天看到一隻貓，好可愛'},
{ role: 'assistant', content: '是嗎？在哪裡看到的？'},
{ role: 'user', content: '在公園，牠一直跟著我。'},
];

const timeOptions = {
lastInteractionTs: FIXED_NOW - 3600 * 1000,
conversational: true,
includeUserClock: false,
};

const firstDiff = (a: string, b: string): string => {
let i = 0;
while (i < Math.min(a.length, b.length) && a[i] === b[i]) i += 1;
return `長度 ${a.length} vs ${b.length}，首異 index=${i}\n前端：…${JSON.stringify(a.slice(Math.max(0, i - 60), i + 120))}\nWorker：…${JSON.stringify(b.slice(Math.max(0, i - 60), i + 120))}`;
};

describe('LINE context 對照測試', () => {
beforeEach(() => {
vi.useFakeTimers({ toFake: ['Date']});
vi.setSystemTime(FIXED_NOW);
});
afterEach(() => {
vi.useRealTimers();
vi.restoreAllMocks();
});

it('buildCharacterRequest：前端與 Worker 逐字一致（情緒關閉）', async () => {
const char = makeChar();
const frontend = await ContextBuilder.buildCharacterRequest(
{ scene: 'chat.private', char, user, timeOptions}, [...history] as never,
);
const worker = buildLineCharacterRequestBare(
char as unknown as LineCharacter, user as unknown as { name: string; bio?: string},
[...history], { timeOptions},
);
const f = JSON.stringify(frontend);
const w = JSON.stringify(worker);
expect(w === f, firstDiff(f, w)).toBe(true);
});

it('buildCharacterContext：情緒開啟＋innerState，兩邊逐字一致', async () => {
const char = makeChar({ emotionConfig: { enabled: true}});
const innerState = '（內心：今天想她了）';
const frontend = await ContextBuilder.buildCharacterContext({
scene: 'chat.private', char, user, history: [...history] as never,
layout: { emotion: { surface: 'chat', innerState}},
timeOptions,
});
const worker = buildLineCharacterRequestBare(
char as unknown as LineCharacter, user as unknown as { name: string; bio?: string},
[...history], { timeOptions, snapshotText: { innerState}},
);
const f = JSON.stringify(frontend.messages);
const w = JSON.stringify(worker);
expect(w === f, firstDiff(f, w)).toBe(true);
});

it('快照預渲染字串拼在正確位置（日程在核心末尾、紀念日在系統訊息最後、節日／定位在用戶段）', () => {
const char = makeChar({ emotionConfig: { enabled: true}});
const snapshot: LineSnapshot = {
version: 1,
characterId: char.id,
snapshotVersion: 7,
uploadedAt: FIXED_NOW,
char: char as unknown as LineCharacter,
user: { name: 'Kess', bio: '住在台南。'},
recentMessages: history.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content})),
dialogueApi: { model: '[薄荷奶绿] gemini-3.1-pro-preview', temperature: 0.9, maxTokens: 4000},
scheduleText: '現在在開會。\n',
anniversaryHint: '\n[今日紀念日] 今天是你們的「相識紀念日」。\n',
innerState: '（內心：今天想她了）',
holidayReminder: '明天是冬至。',
locationContext: '（定位：對方現在在家）\n',
deviceTimeZone: 'Asia/Taipei',
lastInteractionTs: FIXED_NOW - 3600 * 1000,
};
const messages = buildLineCharacterRequest(snapshot, [
...history.map(m => ({ role: m.role, content: m.content})),
{ role: 'user', content: '在嗎'},
]);
const system = String(messages[0].content);
// 前端同款（utils/context.ts:889）：系統訊息 = coreContext + todayHint，
// coreContext 以日程收尾，紀念日接在最後面。
expect(system.endsWith('\n[今日紀念日] 今天是你們的「相識紀念日」。\n')).toBe(true);
expect(system).toContain('現在在開會。\n');
// 日程在紀念日之前。
expect(system.indexOf('現在在開會。')).toBeLessThan(system.indexOf('[今日紀念日]'));
expect(system).toContain('明天是冬至。');
expect(system).toContain('（定位：對方現在在家）');
// LINE 平台標註有加進去（在核心之後、紀念日之前）。
expect(system).toContain('你现在是在 LINE 上跟对方一对一私讯');
expect(system).toContain('不要输出 [[RECALL]]');
});

it('CPU 實測：大份快照組裝耗時（回報用；10ms 是 Workers 免費方案上限）', () => {
const bigBooks: MountedWorldbook[] = [];
for (let b = 0; b < 17; b += 1) {
for (let e = 0; e < 50; e += 1) {
bigBooks.push(book(`b${b}e${e}`, { content: `第${b}本第${e}條：` + '世界設定文字。'.repeat(20), order: e}));
}
}
const char = makeChar({ mountedWorldbooks: bigBooks});
const snapshot: LineSnapshot = {
version: 1, characterId: char.id, snapshotVersion: 1, uploadedAt: FIXED_NOW,
char: char as unknown as LineCharacter,
user: { name: 'Kess', bio: '住在台南。'},
recentMessages: history.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content})),
scheduleText: '現在在開會。\n',
lastInteractionTs: FIXED_NOW - 3600 * 1000,
};
const messages = [...history.map(m => ({ role: m.role, content: m.content})), { role: 'user', content: '在嗎'}];
const t0 = performance.now();
for (let i = 0; i < 20; i += 1) buildLineCharacterRequest(snapshot, messages);
const ms = (performance.now() - t0) / 20;
// eslint-disable-next-line no-console
console.log(`[line-cpu] buildLineCharacterRequest 大份快照（17 本 × 50 條）：${ms.toFixed(2)} ms/次`);
expect(ms).toBeLessThan(500);
});
});
