import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB } from './db';
import { classifyDiaryHttpFailure, FeishuManager, NotionManager } from './realtimeContext';
import { drainPendingDiaries, enqueuePendingDiary, keepFailedDiary } from './pendingDiary';

// T-01-2 補修：日記寫入沒確認成功不得刪佇列（Rafayel 發現 success:false 會被無聲丟掉）。
const NOTION = { notionEnabled: true, notionApiKey: 'fixture-key', notionDatabaseId: 'fixture-db' } as never;
const FEISHU = { feishuEnabled: true, feishuAppId: 'a', feishuAppSecret: 's', feishuBaseId: 'b', feishuTableId: 't' } as never;
type Entry = { id: string; status?: string; reason?: string };
const queue = () => JSON.parse(localStorage.getItem('os_pending_diary_writes') || '[]') as Entry[];
let n = 0;
let charId = '';
const systemMessages = async () => (await DB.getMessagesByCharId(charId)).filter((m) => m.role === 'system').map((m) => m.content);
const enqueue = (kind: 'notion' | 'feishu' = 'notion') =>
    enqueuePendingDiary({ kind, charId, charName: '夏以晝', title: '海邊', content: '她今天笑了很多次。' });

beforeEach(() => {
    charId = `pending-diary-${++n}`;
    localStorage.removeItem('os_pending_diary_writes');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('HTTP 狀態分類', () => {
    it('限流、逾時、衝突、503 可重試；其餘 5xx 說不準；其餘 4xx 是明確拒絕', () => {
        expect([429, 408, 409, 503].map(classifyDiaryHttpFailure)).toEqual(Array(4).fill('retry'));
        expect([500, 502, 504].map(classifyDiaryHttpFailure)).toEqual(Array(3).fill('unknown'));
        expect([400, 401, 403, 404].map(classifyDiaryHttpFailure)).toEqual(Array(4).fill('rejected'));
    });

    it('Notion 真的回 429 時帶回 retry；2xx 回包讀不懂是 unknown；發出後斷線且在線是 unknown', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{"message":"rate limited"}', { status: 429 })));
        expect((await NotionManager.createDiaryPage('k', 'd', { title: 't', content: 'c' })).failure).toBe('retry');
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('not json', { status: 200 })));
        expect((await NotionManager.createDiaryPage('k', 'd', { title: 't', content: 'c' })).failure).toBe('unknown');
        vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')));
        expect((await NotionManager.createDiaryPage('k', 'd', { title: 't', content: 'c' })).failure).toBe('unknown');
    });

    it('離線時發不出去算 retry；飛書 403 是 rejected', async () => {
        vi.stubGlobal('navigator', { onLine: false });
        vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')));
        expect((await NotionManager.createDiaryPage('k', 'd', { title: 't', content: 'c' })).failure).toBe('retry');
        vi.spyOn(FeishuManager, 'getToken').mockResolvedValue({ success: true, token: 'x', message: '' });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{"code":91403,"msg":"forbidden"}', { status: 403 })));
        expect((await FeishuManager.createDiaryRecord('a', 's', 'b', 't', { title: 't', content: 'c' })).failure).toBe('rejected');
    });
});

describe('飛書業務碼', () => {
    it('限流、寫衝突、資料未就緒算 retry；其餘碼是 rejected；拿 token 斷網算 retry', async () => {
        const token = vi.spyOn(FeishuManager, 'getToken').mockResolvedValue({ success: true, token: 'x', message: '' });
        const write = () => FeishuManager.createDiaryRecord('a', 's', 'b', 't', { title: 't', content: 'c' });
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce(new Response('{"code":1254290,"msg":"TooManyRequest"}', { status: 200 }))
            .mockResolvedValueOnce(new Response('{"code":1254291,"msg":"Write conflict"}', { status: 200 }))
            .mockResolvedValueOnce(new Response('{"code":1254607,"msg":"Data not ready"}', { status: 400 }))
            .mockResolvedValueOnce(new Response('{"code":1254302,"msg":"RolePermNotAllow"}', { status: 200 })));
        expect([(await write()).failure, (await write()).failure, (await write()).failure, (await write()).failure])
            .toEqual(['retry', 'retry', 'retry', 'rejected']);
        token.mockResolvedValue({ success: false, token: '', message: '网络错误: x' });
        expect((await write()).failure).toBe('retry');
        token.mockResolvedValue({ success: false, token: '', message: '飞书错误: app secret invalid' });
        expect((await write()).failure).toBe('rejected');
    });
});

describe('排空：只有確認成功才刪佇列', () => {
    it('429 留著不提示，下次排空重寫，寫成才刪並落完成提示', async () => {
        const write = vi.spyOn(NotionManager, 'createDiaryPage')
            .mockResolvedValueOnce({ success: false, failure: 'retry', message: '写入失败: rate limited' })
            .mockResolvedValueOnce({ success: true, message: 'ok' });
        enqueue();
        await drainPendingDiaries(NOTION);
        expect(queue()).toHaveLength(1);
        expect(queue()[0].status).toBeUndefined();
        expect(await systemMessages()).toEqual([]);
        await drainPendingDiaries(NOTION);
        expect(write).toHaveBeenCalledTimes(2);
        expect(queue()).toEqual([]);
        expect(await systemMessages()).toEqual(['📔 夏以晝写了一篇日记「海邊」']);
    });

    it('結果不明：留著、標待核對、提示一次，之後排空不再重送', async () => {
        const write = vi.spyOn(NotionManager, 'createDiaryPage')
            .mockResolvedValue({ success: false, failure: 'unknown', message: '返回格式错误' });
        enqueue();
        await drainPendingDiaries(NOTION);
        await drainPendingDiaries(NOTION);
        expect(write).toHaveBeenCalledTimes(1);
        expect(queue()).toMatchObject([{ status: 'unverified', reason: '返回格式错误' }]);
        const notes = await systemMessages();
        expect(notes).toHaveLength(1);
        expect(notes[0]).toContain('不确定有没有写进Notion');
    });

    it('明確拒絕：留著並提示原因；同原因再拒不重複提示，改好後寫成才刪', async () => {
        const write = vi.spyOn(FeishuManager, 'createDiaryRecord')
            .mockResolvedValueOnce({ success: false, failure: 'rejected', message: '飞书错误: 无权限' })
            .mockResolvedValueOnce({ success: false, failure: 'rejected', message: '飞书错误: 无权限' })
            .mockResolvedValueOnce({ success: true, message: 'ok' });
        enqueue('feishu');
        await drainPendingDiaries(FEISHU);
        await drainPendingDiaries(FEISHU);
        expect(queue()).toMatchObject([{ status: 'rejected', reason: '飞书错误: 无权限' }]);
        expect(await systemMessages()).toEqual(['📒 夏以晝的日记「海邊」没写进飞书：飞书错误: 无权限。内容还留在本机，下次回到应用会再试']);
        await drainPendingDiaries(FEISHU);
        expect(write).toHaveBeenCalledTimes(3);
        expect(queue()).toEqual([]);
        expect((await systemMessages()).at(-1)).toBe('📒 夏以晝写了一篇日记「海邊」(飞书)');
    });

    it('沒帶失敗種類的結果當明確拒絕：留著並提示', () => {
        const id = enqueue();
        expect(keepFailedDiary(id, { message: '写入失败' })).toContain('没写进Notion');
        expect(queue()).toHaveLength(1);
    });
});
