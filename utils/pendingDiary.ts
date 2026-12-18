import { DB } from './db';
import { NotionManager, FeishuManager, type DiaryWriteFailure } from './realtimeContext';
import type { RealtimeConfig } from '../types';

// 待写日记队列 (写 Notion / 飞书).
//
// 为什么需要: 写日记是客户端发起的网络 fetch (NotionManager.createDiaryPage /
// FeishuManager.createDiaryRecord). 云端回复 (主动消息 / 即时对话) 路径下, 如果用户在角色回复到达时把 app
// 切后台 / 浏览器冻结了, 这个 fetch 会被节流/打断而失败, 而 inbox 是"先 ack 后处理"原子消费,
// 失败的写入就永久丢了 (用户现象: 角色说"写好了"但 Notion 里没有). 文字 chunk 因为先落库所以
// 照常显示, 造成假象.
//
// 解法 (用户提的"回前台再补打"思路 + 预写日志): 在真正发请求**之前**先把内容持久化到本地队列
// (localStorage 同步写, 即使随后被冻结/杀进程也已落盘), 然后尝试写; 成功就删除该条, 失败就留着.
// 回到前台 (visibilitychange→visible) / app 启动时 drainPendingDiaries() 排空重试 —— 那时
// 页面可见, fetch 可靠. 这样文字流照常跑, 唯独脆弱的网络副作用走"保证最终一致"的补偿路径.
//
// 只有确认写成才删. 没写成的按 DiaryWriteFailure 分: 暂时失败留着重试; 说不准写没写的留着、
// 标成待核对、不再自动重写 (免得写两份); 明确拒绝的留着并告诉用户原因, 下次排空照样再试 (改好配置就能写进去).

const STORAGE_KEY = 'os_pending_diary_writes';

export interface PendingDiary {
    id: string;
    kind: 'notion' | 'feishu';
    charId: string;
    charName: string;
    title: string;
    content: string;
    mood?: string;
    createdAt: number;
    /** 写成功那条系统消息要带的 metadata（LINE 收件带 source/lineAction，重播靠它认出已写过）。 */
    meta?: Record<string, unknown>;
    /** 没写成时的状态：unverified = 说不准写没写进去，不再自动重写；rejected = 被明确拒绝，已告诉用户原因。 */
    status?: 'unverified' | 'rejected';
    /** 最近一次没写成的原因（同一原因只提示用户一次）。 */
    reason?: string;
}

/** 这种日记本配好了没有（跟写入、补打用同一个判断）。 */
export function diaryServiceReady(kind: PendingDiary['kind'], realtimeConfig: RealtimeConfig | undefined): boolean {
    if (kind === 'notion') return !!(realtimeConfig?.notionEnabled && realtimeConfig.notionApiKey && realtimeConfig.notionDatabaseId);
    return !!(realtimeConfig?.feishuEnabled && realtimeConfig.feishuAppId && realtimeConfig.feishuAppSecret
        && realtimeConfig.feishuBaseId && realtimeConfig.feishuTableId);
}

/** 本机接好的日记本（两个都接了取 Notion，和私聊教的顺序一样）；都没接返回 undefined。 */
export function configuredDiaryKind(realtimeConfig: RealtimeConfig | undefined): PendingDiary['kind'] | undefined {
    return diaryServiceReady('notion', realtimeConfig) ? 'notion'
        : diaryServiceReady('feishu', realtimeConfig) ? 'feishu' : undefined;
}

function read(): PendingDiary[] {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function write(list: PendingDiary[]): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch (e) {
        console.warn('[pendingDiary] persist failed', e);
    }
}

/** 预写: 真正发请求前先落盘. 返回 id, 写成功后用 removePendingDiary(id) 删掉. */
export function enqueuePendingDiary(entry: Omit<PendingDiary, 'id' | 'createdAt'> & { id?: string }): string {
    const id = entry.id ?? `${entry.charId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const list = read();
    // 给了固定 id（重播会再来一次）且已在队列里：不再排第二份。
    if (entry.id && list.some((e) => e.id === id)) return id;
    list.push({ ...entry, id, createdAt: Date.now() });
    write(list);
    return id;
}

/** 確認某條真的落盤了（write 失敗只留 log）：交接方要靠它決定能不能確認收件。 */
export function isPendingDiaryQueued(id: string): boolean {
    return read().some((e) => e.id === id);
}

export function removePendingDiary(id: string): void {
    write(read().filter((e) => e.id !== id));
}

export function hasPendingDiaries(): boolean {
    return read().length > 0;
}

/**
 * 写入没成功：这条一律留在队列（只有确认写成才删），按失败种类标状态。
 * 返回要给用户看的一句提示（落成系统消息）；同一条、同一原因已经提示过就返回 undefined。
 * 没带 failure 的结果当明确拒绝处理：留着、提示、下次再试。
 */
export function keepFailedDiary(
    id: string,
    result: { message: string; failure?: DiaryWriteFailure },
): string | undefined {
    const list = read();
    const entry = list.find((e) => e.id === id);
    if (!entry) return undefined;
    const failure = result.failure ?? 'rejected';
    if (failure === 'retry') return undefined; // 暂时失败：静静留着，下次排空再试
    const status = failure === 'unknown' ? 'unverified' : 'rejected';
    const reason = result.message;
    if (entry.status === status && entry.reason === reason) return undefined;
    entry.status = status;
    entry.reason = reason;
    write(list);
    const icon = entry.kind === 'notion' ? '📔' : '📒';
    const book = entry.kind === 'notion' ? 'Notion' : '飞书';
    return status === 'unverified'
        ? `${icon} ${entry.charName}的日记「${entry.title}」不确定有没有写进${book}（${reason}），为免重复不会自动重写，请到日记本里看一眼`
        : `${icon} ${entry.charName}的日记「${entry.title}」没写进${book}：${reason}。内容还留在本机，下次回到应用会再试`;
}

/**
 * 排空待写日记: 对每条尝试写入对应后端.
 *  - 成功 → 落一条"角色写了日记"系统消息 + 删除该条 + 调 onSaved 刷新 UI.
 *  - 没写成 → 留在队列, 交给 keepFailedDiary 标状态; 要提示用户的落一条系统消息 (同一原因只一次).
 *  - 待核对 (说不准写没写进去) → 跳过, 不自动重写.
 *  - 对应后端没配置 → 跳过 (留着, 等配置好).
 * 仅在前台 (visibilitychange→visible) / app 启动时调用.
 */
// 回前台、启动、LINE 收件都会排空；同时跑两趟会把同一条写两遍，所以一趟接一趟排队。
let draining: Promise<void> = Promise.resolve();

export function drainPendingDiaries(
    realtimeConfig: RealtimeConfig | undefined,
    onSaved?: (charId: string) => void,
): Promise<void> {
    const run = draining.then(() => drainOnce(realtimeConfig, onSaved));
    draining = run.catch(() => {});
    return run;
}

async function drainOnce(
    realtimeConfig: RealtimeConfig | undefined,
    onSaved?: (charId: string) => void,
): Promise<void> {
    const list = read();
    if (list.length === 0) return;

    for (const entry of list) {
        // 读队列之后才轮到这条：期间写入方自己写成删掉了，就别再写一遍。
        if (!read().some((e) => e.id === entry.id)) continue;
        if (entry.status === 'unverified') continue; // 说不准写没写进去：不盲目重写
        try {
            if (entry.kind === 'notion') {
                if (!diaryServiceReady('notion', realtimeConfig) || !realtimeConfig) {
                    continue; // 没配置, 留着
                }
                const r = await NotionManager.createDiaryPage(
                    realtimeConfig.notionApiKey,
                    realtimeConfig.notionDatabaseId,
                    { title: entry.title, content: entry.content, mood: entry.mood || undefined, characterName: entry.charName },
                );
                if (r.success) {
                    await DB.saveMessage({ charId: entry.charId, role: 'system', type: 'text', content: `📔 ${entry.charName}写了一篇日记「${entry.title}」`, ...(entry.meta ? { metadata: entry.meta } : {}) } as any);
                    removePendingDiary(entry.id);
                    onSaved?.(entry.charId);
                } else {
                    console.warn('[pendingDiary] notion 没写成, 留在队列:', r.failure, r.message);
                    await noticeFailedDiary(entry, r);
                }
            } else {
                if (!diaryServiceReady('feishu', realtimeConfig) || !realtimeConfig) {
                    continue;
                }
                const r = await FeishuManager.createDiaryRecord(
                    realtimeConfig.feishuAppId,
                    realtimeConfig.feishuAppSecret,
                    realtimeConfig.feishuBaseId,
                    realtimeConfig.feishuTableId,
                    { title: entry.title, content: entry.content, mood: entry.mood || undefined, characterName: entry.charName },
                );
                if (r.success) {
                    await DB.saveMessage({ charId: entry.charId, role: 'system', type: 'text', content: `📒 ${entry.charName}写了一篇日记「${entry.title}」(飞书)`, ...(entry.meta ? { metadata: entry.meta } : {}) } as any);
                    removePendingDiary(entry.id);
                    onSaved?.(entry.charId);
                } else {
                    console.warn('[pendingDiary] 飞书没写成, 留在队列:', r.failure, r.message);
                    await noticeFailedDiary(entry, r);
                }
            }
        } catch (e) {
            // 网络可恢复错误: 留在队列, 回前台再试.
            console.warn('[pendingDiary] 写入异常, 留待重试:', entry.id, e);
        }
    }
}

async function noticeFailedDiary(entry: PendingDiary, r: { message: string; failure?: DiaryWriteFailure }): Promise<void> {
    const notice = keepFailedDiary(entry.id, r);
    if (notice) await DB.saveMessage({ charId: entry.charId, role: 'system', type: 'text', content: notice } as any);
}
