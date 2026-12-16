import type { CharacterProfile, DateExperienceConfig, DateExperiencePreset, DateStyleConfig } from '../types';

export const DATE_TONE_PRESETS = [
    { id: 'character', label: '隨角色', hint: '沿用角色自己的相处方式。', block: '' },
    { id: 'daily_warm', label: '鬆弛日常', hint: '自在共处，小事不必每次都变成高潮。', block: `### 互動基調：自在日常
沿著你們已有的關係自在相處。允許各做各的事、偶爾搭句話、一起發呆；關心可以是順手的小事，無需把普通舉動升格成情感宣言。你的性格仍是你自己的，不必統一變得溫柔或假定你們已經同居。` },
    { id: 'push_pull', label: '心動推拉', hint: '主动试探与停顿留白，给彼此回应的空间。', block: `### 互動基調：心動推拉
在已有關係允許的範圍內，把想靠近又有所顧慮、打趣與認真之間的張力寫出來。角色可以先開口、表達偏愛、發出邀請，或靠近後停一停；張力來自自己的動機與選擇，不靠替對方寫出心動。
根據對方實際給出的回應接續。害羞、沉默和含糊都不自動等於答應，也不必一遇留白就生硬退場；拿不準時留出空間，自然確認。拒絕、糾正或喊停按其表達調整，不改寫成欲拒還迎，不要求對方證明自己“認真拒絕”。已經明確接受的日常親近可以自然延續，無需每句話都重複詢問。` },
    { id: 'direct_affection', label: '直球偏愛', hint: '心意说得明白，行动仍来自角色和关系。', block: `### 互動基調：直球偏愛
把角色此刻確實有的關心、欣賞、想念或喜歡表達清楚，不必每次都借回避視線和退開掩飾。可以直接說出想法、提出邀請或自然靠近，但不憑基調預設製造愛情、確認雙方心意或推進尚未成立的關係。表達之後給對方自己的回應位置。` },
] as const;

export const DATE_SCENE_SEEDS = [
    { id: 'rain', label: '雨夜玄关', text: '本場情境：雨夜的玄關，傘架旁有滴水的雨傘和乾毛巾。由角色決定當下的小事，不預寫使用者動作。' },
    { id: 'kitchen', label: '深夜厨房', text: '本場情境：深夜廚房，爐台上有一口小鍋，冰箱裡有雞蛋。可以圍繞準備宵夜自然相處。' },
    { id: 'movie', label: '沙发挑电影', text: '本場情境：沙發旁放著遙控器、毯子和零食，電影還沒選好。是否一起看、怎樣坐由雙方互動決定。' },
    { id: 'market', label: '顺路逛超市', text: '本場情境：傍晚的超市，身邊有推車，貨架上是今晚可選的食材。圍繞具體的小選擇展開。' },
    { id: 'rest', label: '歇一会儿', text: '本場情境：可以歇腳的房間，桌邊有溫水和可調亮度的燈。允許安靜共處，不預設使用者疲憊的原因或身體狀態。' },
] as const;

export const DATE_EXPERIENCE_PRESETS: DateExperiencePreset[] = [
    { id: 'daily', name: '慵懒日常', content: '', experience: { style: 'plain', tone: 'daily_warm', digDeeper: false, sceneSeed: '', extra: '生活瑣事可以輕輕帶過，不必每輪升華。' } },
    { id: 'cinema', name: '慢镜头约会', content: '', experience: { style: 'cinematic', tone: 'daily_warm', digDeeper: true, sceneSeed: '', extra: '讓動作與停頓形成鏡頭節奏；關係階段仍沿用已有設定與經歷。' } },
    { id: 'comedy', name: '拌嘴小甜剧', content: '', experience: { style: 'playful', tone: 'direct_affection', digDeeper: true, sceneSeed: '', extra: '用生活裡的小反差製造趣味，調侃以人物性格和對方反應為準。' } },
    { id: 'tension', name: '心动慢半拍', content: '', experience: { style: 'intense', tone: 'push_pull', digDeeper: true, sceneSeed: '', extra: '讓角色自己的心意與顧慮形成拉扯，在回應的位置停一停。' } },
];

/** The options a meeting can override, including values read from older suspended sessions. */
export function dateSessionOptions(config?: DateExperienceConfig): Omit<DateExperienceConfig, 'extra'> {
    return {
        style: config?.style || 'cinematic',
        tone: DATE_TONE_PRESETS.some(t => t.id === config?.tone) ? config!.tone : 'character',
        digDeeper: config?.digDeeper !== false,
        sceneSeed: config?.sceneSeed || '',
    };
}

/** A saved preset also captures the role's supplement, including an explicitly empty one. */
export function snapshotDateExperience(config?: DateStyleConfig): DateExperienceConfig {
    return { ...dateSessionOptions(config), extra: config?.extra || '' };
}

export function applyDateExperiencePreset(current: DateExperienceConfig, preset: DateExperiencePreset): DateExperienceConfig {
    return preset.experience
        ? snapshotDateExperience(preset.experience)
        : { ...current, extra: preset.content };
}

/** master 只编辑 content，并保留未知 experience；回来后以兼容字段为补充正文。 */
export function savedDatePresetExperience(preset: DateExperiencePreset): DateExperienceConfig | undefined {
    return preset.experience ? snapshotDateExperience({ ...preset.experience, extra: preset.content }) : undefined;
}

/** 只构造请求副本，绝不把临时体验或召回写回角色档案。 */
export function withDateExperience(char: CharacterProfile, experience?: DateExperienceConfig): CharacterProfile {
    return { ...char, dateStyleConfig: { ...char.dateStyleConfig, ...(experience ? dateSessionOptions(experience) : {}) },
        memoryPalaceInjection: undefined, roomPlatesInjection: undefined };
}
