// worker/line/src/context.test.ts
// 對照測試：同一份輸入，前端 ContextBuilder 與 Worker 版拼出的 prompt 必須逐字一致。
// 時間用 vi.useFakeTimers({ toFake: ['Date']}) 凍結（只凍 Date，不凍 setTimeout，
// fake-indexeddb 的非同步操作不受影響）。
import { afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import { ContextBuilder} from '../../../utils/context';
import type { CharacterProfile, MountedWorldbook, UserProfile} from '../../../types';
import { buildLineCharacterRequest, buildLineCharacterRequestBare, TAIWAN_TRADITIONAL_CHINESE_OUTPUT, __lineContextInternals} from './context';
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

it('buildCharacterRequest：情緒開啟＋innerState，兩邊逐字一致', async () => {
const char = makeChar({ emotionConfig: { enabled: true}});
const innerState = '（內心：今天想她了）';
const frontend = await ContextBuilder.buildCharacterRequest({
scene: 'chat.private', char, user, timeOptions,
layout: { emotion: { surface: 'chat', innerState}},
}, [...history] as never);
const worker = buildLineCharacterRequestBare(
char as unknown as LineCharacter, user as unknown as { name: string; bio?: string},
[...history], { timeOptions, snapshotText: { innerState}},
);
const f = JSON.stringify(frontend);
const w = JSON.stringify(worker);
expect(w === f, firstDiff(f, w)).toBe(true);
});

it('快照預渲染字串拼在正確位置（日程在核心末尾、紀念日在系統訊息最後、節日在用戶段；定位不帶）', () => {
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
// 舊版快照的定位文字（T-59 起不帶）。
...({ locationContext: '（定位：對方現在在家）\n' } as object),
deviceTimeZone: 'Asia/Taipei',
lastInteractionTs: FIXED_NOW - 3600 * 1000,
};
const messages = buildLineCharacterRequest(snapshot, [
...history.map(m => ({ role: m.role, content: m.content})),
{ role: 'user', content: '在嗎'},
]);
const system = String(messages[0].content);
// 前端同款（utils/context.ts:935 buildCharacterRequest）：系統訊息 =
// coreContext + todayHint + 輸出語言段；coreContext 以日程收尾，紀念日接在
// 核心之後、輸出語言段之前。
expect(system).toContain('\n[今日紀念日] 今天是你們的「相識紀念日」。\n');
expect(system.endsWith('\n\n' + TAIWAN_TRADITIONAL_CHINESE_OUTPUT)).toBe(true);
expect(system).toContain('現在在開會。\n');
// 日程在紀念日之前。
expect(system.indexOf('現在在開會。')).toBeLessThan(system.indexOf('[今日紀念日]'));
expect(system).toContain('明天是冬至。');
expect(system).not.toContain('對方現在在家');
// LINE 平台標註有加進去（在核心之後、紀念日之前）。
expect(system).toContain('你现在是在 LINE 上跟对方一对一私讯');
expect(system).toContain('不要输出 [[RECALL]]');
// 氣泡寫法照 App 主鏈路（chatPrompts.ts TOP 1＋CHAT_BUBBLE_FORMAT_RULES）：
// 模型被教成一個氣泡一行，顯示端只按顯式換行切——2026-12-15 16:29 那則
// 沒換行的長段落就是缺了這段教法才塞在同一顆氣泡。
expect(system).toContain('一个气泡一行');
expect(system).toContain('每行渲染为一个气泡');
expect(system).toContain('不要输出动作描写、神态描写或旁白');
});

it('同批統一回覆：burstCount>1 時系統訊息多教一句一次回覆全部；單則不加', () => {
const char = makeChar();
const snapshot: LineSnapshot = {
version: 1, characterId: char.id, snapshotVersion: 1, uploadedAt: FIXED_NOW,
char: char as unknown as LineCharacter,
user: { name: 'Kess', bio: '住在台南。'},
recentMessages: history.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content})),
lastInteractionTs: FIXED_NOW - 3600 * 1000,
};
const burst = buildLineCharacterRequest(snapshot, [
...history.map(m => ({ role: m.role, content: m.content})),
{ role: 'user', content: '第一句'},
{ role: 'user', content: '第二句'},
{ role: 'user', content: '第三句'},
], { burstCount: 3 });
const burstSystem = String(burst[0].content);
expect(burstSystem).toContain('一次連發了好幾則訊息');
expect(burstSystem).toContain('一次統一回覆');
expect(burst.filter(m => m.role === 'user').slice(-3).map(m => m.content)).toEqual(['第一句', '第二句', '第三句']);
const single = buildLineCharacterRequest(snapshot, [
...history.map(m => ({ role: m.role, content: m.content})),
{ role: 'user', content: '在嗎'},
]);
expect(String(single[0].content)).not.toContain('一次連發了好幾則訊息');
});

it('簡短＋群組：私訊與群組都教「回得像真人傳訊息一樣短」；群組改成群組版教法', () => {
const char = makeChar();
const snapshot: LineSnapshot = {
version: 1, characterId: char.id, snapshotVersion: 1, uploadedAt: FIXED_NOW,
char: char as unknown as LineCharacter,
user: { name: 'Kess', bio: '住在台南。'},
recentMessages: [],
lastInteractionTs: FIXED_NOW - 3600 * 1000,
};
const dm = buildLineCharacterRequest(snapshot, [{ role: 'user', content: '在嗎' }]);
const dmSystem = String(dm[0].content);
expect(dmSystem).toContain('你现在是在 LINE 上跟对方一对一私讯');
expect(dmSystem).toContain('回覆要像真人传讯息一样短');
expect(dmSystem).toContain('闲聊一般 1–3 个短气泡');
expect(dmSystem).toContain('一次最多 5 个短气泡');
// 媒體拿不到時要直說看不到、不憑空猜（2026-12-15 筆照片事件：圖片下載失敗
// 只剩一句佔位描述，模型編出「滿螢幕都是紅字」）。
expect(dmSystem).toContain('不要凭空猜图片、影片或连结里有什么');
const group = buildLineCharacterRequest(snapshot, [
{ role: 'user', content: 'Kess：以晝你在嗎' },
{ role: 'user', content: '阿明：以晝你也看看我這個' },
], { burstCount: 2, group: true });
const groupSystem = String(group[0].content);
expect(groupSystem).toContain('你现在是在 LINE 群组里跟大家聊天');
expect(groupSystem).toContain('只有被点名');
expect(groupSystem).toContain('回覆要像真人传讯息一样短');
expect(groupSystem).not.toContain('一对一私讯');
});

it('世界認知（T-27）：快照片段依 LINE 私訊／群聊分場景拼入，無片段不變', () => {
const char = makeChar();
const snapshot: LineSnapshot = {
version: 1, characterId: char.id, snapshotVersion: 1, uploadedAt: FIXED_NOW,
char: char as unknown as LineCharacter,
user: { name: 'Kess', bio: ''},
recentMessages: [],
lastInteractionTs: FIXED_NOW - 3600 * 1000,
worldCognitionText: { linePrivate: '【世界認知】私訊版', lineGroup: '【世界認知】群聊版', threadsPublic: '【世界認知】公開版' },
};
const dmSystem = String(buildLineCharacterRequest(snapshot, [{ role: 'user', content: '在嗎' }])[0].content);
expect(dmSystem).toContain('【世界認知】私訊版');
expect(dmSystem).not.toContain('群聊版');
const groupSystem = String(buildLineCharacterRequest(snapshot, [{ role: 'user', content: 'Kess：在嗎' }], { group: true })[0].content);
expect(groupSystem).toContain('【世界認知】群聊版');
expect(groupSystem).not.toContain('私訊版');
const bareSystem = String(buildLineCharacterRequest({ ...snapshot, worldCognitionText: undefined }, [{ role: 'user', content: '在嗎' }])[0].content);
expect(bareSystem).not.toContain('【世界認知】');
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

describe('时间真实感＋LINE 媒介规则（2026-12-16 08:52–08:53）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const makeSnapshot = (extra: Partial<LineSnapshot> = {}): LineSnapshot => ({
    version: 1,
    characterId: 'parity-char',
    snapshotVersion: 1,
    uploadedAt: FIXED_NOW,
    char: makeChar() as unknown as LineCharacter,
    user: { name: 'Kess', bio: '住在台南。' },
    recentMessages: [],
    deviceTimeZone: 'Asia/Taipei',
    lastInteractionTs: FIXED_NOW - 60 * 1000,
    ...extra,
  });

  const systemOf = (snapshot: LineSnapshot, options?: { group?: boolean }) => {
    const messages = buildLineCharacterRequest(snapshot, [
      ...((snapshot.recentMessages || []).map(m => ({ role: m.role, content: m.content }))),
      { role: 'user', content: '在嗎' },
    ], options);
    return String(messages[0].content);
  };

  it('重現 2 分鐘洗澡：他上一則 2 分鐘前，系統訊息明確給出分鐘數＋不准說已做完', () => {
    const snapshot = makeSnapshot({
      recentMessages: [
        { role: 'user', content: '早安', timestamp: FIXED_NOW - 3 * 60 * 1000 },
        { role: 'assistant', content: '等我回去沖個澡', timestamp: FIXED_NOW - 2 * 60 * 1000 },
      ],
      lastInteractionTs: FIXED_NOW - 60 * 1000,
    });
    const system = systemOf(snapshot);
    expect(system).toContain('你上一则讯息是 2 分钟前发的');
    expect(system).toContain('不可能完成洗澡');
    expect(system).toContain('不要说已经做完了');
  });

  it('沒有他自己的時間戳時退回上次聯繫（同樣給數字）', () => {
    const snapshot = makeSnapshot({
      recentMessages: [
        { role: 'user', content: '早安' },
        { role: 'assistant', content: '等我回去沖個澡' },
      ],
      lastInteractionTs: FIXED_NOW - 2 * 60 * 1000,
    });
    const system = systemOf(snapshot);
    expect(system).toContain('距离你们上次联系才过去 2 分钟');
    expect(system).toContain('不可能完成洗澡');
  });

  it('不到 1 分鐘：寫「不到 1 分鐘」，不寫 0 分鐘', () => {
    const snapshot = makeSnapshot({
      recentMessages: [
        { role: 'assistant', content: '等我回去沖個澡', timestamp: FIXED_NOW - 30 * 1000 },
      ],
      lastInteractionTs: FIXED_NOW - 20 * 1000,
    });
    const system = systemOf(snapshot);
    expect(system).toContain('你上一则讯息是不到 1 分钟前发的');
    expect(system).not.toContain('0 分钟前发的');
  });

  it('間隔 60 分鐘：不加這句（gap 提示的「1 小時」已足夠）', () => {
    const snapshot = makeSnapshot({
      recentMessages: [
        { role: 'assistant', content: '等我回去沖個澡', timestamp: FIXED_NOW - 62 * 60 * 1000 },
      ],
      lastInteractionTs: FIXED_NOW - 60 * 60 * 1000,
    });
    const system = systemOf(snapshot);
    expect(system).not.toContain('不可能完成洗澡');
    expect(system).toContain('1 小时');
  });

  it('媒介規則：私訊與群組都有「沒辦法親自過去找她」', () => {
    const dm = systemOf(makeSnapshot());
    expect(dm).toContain('你们隔着手机用文字聊天');
    expect(dm).toContain('没办法亲自过去找她、敲她家的门');
    expect(dm).toContain('不要说要过去找她');
    const group = systemOf(makeSnapshot(), { group: true });
    expect(group).toContain('没办法亲自过去找她、敲她家的门');
    expect(group).not.toContain('一对一私讯');
  });

  it('媒介規則 09:03：點名 LINE 是他此刻所在的地方、和糯米是兩個地方', () => {
    const dm = systemOf(makeSnapshot());
    expect(dm).toContain('你现在正在 LINE 上回她讯息');
    expect(dm).toContain('LINE 和她手机里的糯米是两个不同的地方');
    expect(dm).toContain('你现在在 LINE 这边，不是在糯米里');
    const group = systemOf(makeSnapshot(), { group: true });
    expect(group).toContain('你现在正在 LINE 上回她讯息');
    expect(group).toContain('LINE 和她手机里的糯米是两个不同的地方');
    expect(group).toContain('你现在在 LINE 这边，不是在糯米里');
  });

  it('ownActionGapLine 邊界：14 分鐘有、15 分鐘沒有、未來時間戳沒有、都沒有也沒有', () => {
    const base: LineSnapshot = makeSnapshot();
    const at = (mins: number) => __lineContextInternals.ownActionGapLine({
      ...base,
      recentMessages: [{ role: 'assistant', content: 'x', timestamp: FIXED_NOW - mins * 60 * 1000 }],
      lastInteractionTs: FIXED_NOW - mins * 60 * 1000,
    });
    expect(at(14)).toContain('14 分钟前发的');
    expect(at(15)).toBe('');
    expect(__lineContextInternals.ownActionGapLine({
      ...base,
      recentMessages: [{ role: 'assistant', content: 'x', timestamp: FIXED_NOW + 60 * 1000 }],
      lastInteractionTs: FIXED_NOW + 60 * 1000,
    })).toBe('');
    expect(__lineContextInternals.ownActionGapLine({ ...base, recentMessages: [], lastInteractionTs: undefined })).toBe('');
  });
});

describe('時間觀念：主時鐘用裝置時區兜底（2026-12-15 17:54 台北事件）', () => {
beforeEach(() => {
vi.useFakeTimers({ toFake: ['Date']});
vi.setSystemTime(FIXED_NOW);
});
afterEach(() => {
vi.useRealTimers();
vi.restoreAllMocks();
});

const timeBlock = (charExtra: Partial<CharacterProfile>, deviceTz?: string) =>
__lineContextInternals.buildTimeAwarenessBlock(
makeChar(charExtra) as unknown as LineCharacter,
{ conversational: true, includeUserClock: true, userName: 'Kess' },
deviceTz,
);

it('角色沒設自訂時區＋裝置時區台北：主時鐘是台北時間，不是 UTC', () => {
const b = timeBlock({}, 'Asia/Taipei');
expect(b).toContain('现在是 2026年12月15日 周二 上午 10:00');
expect(b).not.toContain('凌晨 02:00');
expect(b).toContain('台北 (UTC+8)');
// 兩邊同一只鐘，對方時鐘提示要抑制。
expect(b).not.toContain('对方所在时区参考');
});

it('重現 17:54 那則：傍晚 17:54，不是上午 09:54', () => {
vi.setSystemTime(new Date('2026-12-15T17:54:00+08:00').getTime());
const b = timeBlock({}, 'Asia/Taipei');
expect(b).toContain('现在是 2026年12月15日 周二 傍晚 17:54');
expect(b).not.toContain('上午 09:54');
});

it('角色自訂時區優先：設了紐約就用紐約，對方時鐘提示才出現', () => {
const b = timeBlock({ customTimezoneEnabled: true, customTimezone: 'America/New_York' }, 'Asia/Taipei');
expect(b).toContain('现在是 2026年12月14日 周一 晚上 21:00');
expect(b).toContain('纽约 / 多伦多 (UTC-5/-4)');
// 兩邊有時差，對方（台北）那邊幾點要補上。
expect(b).toContain('对方所在时区参考');
expect(b).toContain('上午 10:00');
});

it('沒裝置時區也沒自訂時區：維持舊行為（UTC），不報錯', () => {
const b = timeBlock({});
expect(b).toContain('现在是 2026年12月15日 周二 凌晨 02:00');
});

it('圖片訊息的 prompt 也帶正確的台北時間（整條生成路徑共用同一系統訊息）', () => {
const char = makeChar();
const snapshot: LineSnapshot = {
version: 1, characterId: char.id, snapshotVersion: 1, uploadedAt: FIXED_NOW,
char: char as unknown as LineCharacter,
user: { name: 'Kess', bio: '住在台南。'},
recentMessages: [],
deviceTimeZone: 'Asia/Taipei',
lastInteractionTs: FIXED_NOW - 3600 * 1000,
};
const messages = buildLineCharacterRequest(snapshot, [
{ role: 'user', content: [
{ type: 'text', text: '這張照片裡是什麼？' },
{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/xxxx' } },
] },
]);
const system = String(messages[0].content);
expect(system).toContain('现在是 2026年12月15日 周二 上午 10:00');
expect(system).not.toContain('凌晨 02:00');
// 圖片內容本身有進到使用者訊息裡（messages[1] 可能是世界書深度注入，
// 不要用固定下標找；按 role 找使用者訊息）。
const userMsg = messages.find(m => m.role === 'user');
expect(JSON.stringify(userMsg?.content)).toContain('image_url');
});
});
