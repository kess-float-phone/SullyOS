// 世界認知的開關與每個欄位要真的進到各場景的提示詞，不是按了沒作用。
import { describe, expect, it } from 'vitest';
import { ChatPrompts } from './chatPrompts';
import { buildLineCharacterRequest, buildPublicGroupRequest, buildThreadsCharacterRequest } from '../worker/line/src/context';
import { buildWorldCognitionPrompt } from './worldCognition';

const rule = (id: string, shareLimit: 'private' | 'group' | 'public', channels: string[] = []) =>
    ({ id, name: id, world: 'real', knownFacts: `事實${id}`, understanding: `理解${id}`, channels, shareLimit, sourceNote: '' });
const settings = (enabled: boolean) => ({
    version: 1, enabled, relation: 'parallel',
    positioning: { phone: '定位橋樑', originalWorld: '定位艦隊', realWorld: '定位光啟', link: '連結訊息' },
    rules: [rule('甲', 'private'), rule('乙', 'group'), rule('丙', 'public'), rule('丁', 'public', ['line-group'])],
}) as never;
const char = (enabled: boolean) => ({ id: 'c', name: '阿澤', scheduleFeatureEnabled: false, timeAwarenessEnabled: false, worldCognition: settings(enabled) }) as any;
const native = async (enabled: boolean, options: object) => {
    const parts = await ChatPrompts.buildSystemPromptParts(char(enabled), { name: '小雨' } as any, [], [], [], [], undefined, undefined, undefined, undefined, undefined, options as any);
    return JSON.stringify(parts);
};
const snapshot = (enabled: boolean) => ({ version: 1, characterId: 'c', snapshotVersion: 1, uploadedAt: 0, char: { id: 'c', name: '阿澤' }, user: { name: '小雨', bio: '' }, recentMessages: [],
    worldCognitionText: { linePrivate: buildWorldCognitionPrompt(settings(enabled), 'line-private'), lineGroup: buildWorldCognitionPrompt(settings(enabled), 'line-group'), threadsPublic: buildWorldCognitionPrompt(settings(enabled), 'threads-public') } }) as never;
const said = [{ role: 'user', content: '嗨' }] as never;
const scenes: Array<[string, (enabled: boolean) => Promise<string>, string, string]> = [
    ['原生私聊', on => native(on, { scene: 'chat.private' }), '甲乙丙', '丁'],
    ['原生主動訊息', on => native(on, { forFirePack: true }), '甲乙丙', '丁'],
    ['LINE 私訊與 LINE 主動', async on => JSON.stringify(buildLineCharacterRequest(snapshot(on), said)), '甲乙丙', '丁'],
    ['LINE 群聊', async on => JSON.stringify(buildPublicGroupRequest(snapshot(on), said, { ownerLabel: '小雨' })), '乙丙丁', '甲'],
    ['Threads 公開', async on => JSON.stringify(buildThreadsCharacterRequest(snapshot(on), said)), '丙', '甲乙丁'],
];
describe('世界認知真的生效', () => {
    it.each(scenes)('%s：打開才帶，關係、四個定位和該帶的規則都在', async (_name, build, used, skipped) => {
        const on = await build(true), off = await build(false);
        for (const text of ['平行世界', '定位橋樑', '定位艦隊', '定位光啟', '連結訊息', ...[...used].flatMap(id => [`事實${id}`, `理解${id}`])]) expect(on).toContain(text);
        for (const id of skipped) expect(on).not.toContain(`事實${id}`);
        expect(off).not.toMatch(/【世界認知】|定位橋樑|事實/);
    });
});
