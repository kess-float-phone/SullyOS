import type { VRRoomId } from '../../types';

export const VR_ROOM_DISPLAY: Partial<Record<VRRoomId, string>> = {
    library: '圖書館',
    music: '聽歌房',
    gym: '娛樂室',
    postoffice: '郵局',
    theater: '劇院',
};
export const vrRoomDisplayName = (room: { id: VRRoomId; name: string }) => VR_ROOM_DISPLAY[room.id] ?? room.name;
