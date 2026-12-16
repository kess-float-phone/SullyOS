import type { MemoryRoom } from './types';

// Display copy only. Keep engine/serialized/legacy labels in types.ts.
const labels: Record<MemoryRoom, string> = {
    living_room: '客廳',
    bedroom: '臥室',
    study: '書房',
    user_room: '使用者房間',
    self_room: '自我房間',
    attic: '閣樓',
    windowsill: '窗台',
};

export const MEMORY_ROOM_DISPLAY_DESCRIPTIONS: Record<MemoryRoom, string> = {
    living_room: '日常閒聊、近期互動',
    bedroom: '親密情感、深層羈絆',
    study: '工作學習、技能成長',
    user_room: '使用者個人資料、習慣',
    self_room: '角色自我認同、演變',
    attic: '未消化的困惑、潛意識',
    windowsill: '期盼、目標、憧憬',
};

export function getMemoryRoomDisplayLabel(room: MemoryRoom, userName?: string): string {
    if (room === 'user_room' && userName) return `${userName}的房間`;
    return labels[room];
}
