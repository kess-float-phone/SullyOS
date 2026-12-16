// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIConfig } from '../types';
import { askSullyHelpDesk, automaticScope, buildHelpDeskKnowledge, helpDeskCatalog } from './sullyHelpDesk';
import { safeFetchJson } from './safeApi';
vi.mock('./safeApi', async load => ({
    ...await load<typeof import('./safeApi')>(), safeFetchJson: vi.fn(),
}));
const transport = vi.mocked(safeFetchJson);
const mockReply = (content: string) => ({ choices: [{ message: { content } }] });
const api = { baseUrl: 'https://example.test/v1', apiKey: 'fake-test-only', model: 'fake' } as APIConfig;
const section = helpDeskCatalog.find(page => page.title === '音乐')!.areas[0].id;
const run = () => askSullyHelpDesk(api, buildHelpDeskKnowledge([], []), [
    { role: 'user', content: '发完消息怎么让角色回复？' },
], null, new AbortController().signal, automaticScope);
beforeEach(() => transport.mockReset());
describe('Sully-11 lookup protocol accepts both spellings', () => {
    it.each(['查手册', '查手冊'])('follows %s rather than displaying the command', async spelling => {
        transport.mockResolvedValueOnce(mockReply(`[[${spelling}：${section}]]`))
            .mockResolvedValueOnce(mockReply('到音樂首頁。'));
        expect(await run()).toBe('到音樂首頁。');
        expect(transport).toHaveBeenCalledTimes(2);
        const body = JSON.parse(transport.mock.calls[1][1]!.body as string);
        expect(JSON.stringify(body.messages)).toContain('本地音乐：导入、播放与删除');
    });
    it('does not expose a repeated Traditional command after the final lookup', async () => {
        transport.mockResolvedValue(mockReply(`[[查手冊:${section}]]`));
        expect(await run()).not.toContain('[[查手冊');
        expect(transport).toHaveBeenCalledTimes(2);
    });
});
