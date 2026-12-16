import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getRoom } from './constants';
import { vrRoomDisplayName } from './roomDisplayCopy';

it('localizes the five room cards without mutating the room data or analytics', () => {
    const pairs = [
        ['library','图书馆','圖書館'], ['music','听歌房','聽歌房'], ['gym','娱乐室','娛樂室'],
        ['postoffice','邮局','郵局'], ['theater','剧院','劇院'],
    ] as const;
    for (const [id,original,expected] of pairs) {
        const room = getRoom(id);
        expect(room.id).toBe(id);
        expect(room.name).toBe(original);
        expect(vrRoomDisplayName(room)).toBe(expected);
    }
    const app = readFileSync(new URL('../../apps/VRWorldApp.tsx', import.meta.url), 'utf8');
    expect(app).toContain("['library', '書庫']");
    expect(app).toContain('>{vrRoomDisplayName(room)}</span>');
    expect(app).toContain("trackEvent('复制邮局身份码')");
});
