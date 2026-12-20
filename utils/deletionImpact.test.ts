/**
 * 刪除確認視窗寫的範圍必須和實際資料影響一致。
 * 前半用測試資料庫釘住現況，後半確認視窗文字照現況說明。
 * 若日後改了刪除範圍，這裡會失敗，提醒同步修改視窗文字與十一號手冊。
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CharacterProfile, GroupProfile } from '../types';
import { CharacterDeletionImpact } from '../components/os/DeletionImpact';
import { DB, openDB } from './db';
import { deleteGroupMemoriesByGroupId } from './memoryPalace/groupPipeline';

const putNodes = async (...nodes: object[]) => {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('memory_nodes', 'readwrite');
        for (const node of nodes) tx.objectStore('memory_nodes').put(node);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
};
const nodeIds = async (charId: string) =>
    (await DB.getRawStoreData('memory_nodes')).filter((n: any) => n.charId === charId).map((n: any) => n.id).sort();

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const between = (source: string, start: string, end: string) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    expect(from, `找不到 ${start}`).toBeGreaterThan(-1);
    expect(to, `找不到 ${end}`).toBeGreaterThan(from);
    return source.slice(from, to);
};

describe('實際資料影響', () => {
    it('解散群聊：群資料列和群記憶會刪，群訊息原文與成員個人記憶保留', async () => {
        await DB.saveGroup({ id: 'di-g', name: '測試群', members: ['di-m'], avatar: '', createdAt: 1 } as GroupProfile);
        await DB.saveMessage({ charId: 'di-m', groupId: 'di-g', role: 'assistant', type: 'text', content: '群訊息原文' });
        await putNodes(
            { id: 'di-group-node', charId: 'di-m', groupId: 'di-g', content: '群記憶' },
            { id: 'di-own-node', charId: 'di-m', content: '個人記憶' },
        );

        await deleteGroupMemoriesByGroupId('di-g');
        await DB.deleteGroup('di-g');

        expect((await DB.getGroups()).some(g => g.id === 'di-g')).toBe(false);
        expect((await DB.getGroupMessages('di-g')).map(m => m.content)).toEqual(['群訊息原文']);
        expect(await nodeIds('di-m')).toEqual(['di-own-node']);
    });

    it('刪除角色：聊天記錄和記憶宮殿的記憶保留', async () => {
        await DB.saveCharacter({ id: 'di-c', name: '角色', avatar: '', description: '', systemPrompt: '', memories: [] } as unknown as CharacterProfile);
        await DB.saveMessage({ charId: 'di-c', role: 'user', type: 'text', content: '私聊原文' });
        await putNodes({ id: 'di-c-node', charId: 'di-c', content: '宮殿記憶' });

        await DB.deleteCharacter('di-c');

        expect((await DB.getAllCharacters()).some(c => c.id === 'di-c')).toBe(false);
        expect((await DB.getMessagesByCharId('di-c', true)).map(m => m.content)).toContain('私聊原文');
        expect(await nodeIds('di-c')).toEqual(['di-c-node']);
    });

    it('刪除私聊訊息：記憶宮殿的記憶保留', async () => {
        const id = await DB.saveMessage({ charId: 'di-p', role: 'user', type: 'text', content: '要刪的訊息' });
        await putNodes({ id: 'di-p-node', charId: 'di-p', content: '已存入的記憶' });

        await DB.deleteMessages([id]);

        expect(await DB.getMessagesByCharId('di-p', true)).toEqual([]);
        expect(await nodeIds('di-p')).toEqual(['di-p-node']);
    });
});

describe('確認視窗文字', () => {
    it('解散群聊說明訊息原文保留，執行流程也沒有刪群訊息', () => {
        const body = between(read('../apps/GroupChat.tsx'), 'const handleDeleteGroup = async', 'const handleClearHistory = async');
        const kept = between(body, 'kept="', '/>');
        expect(kept).toContain('群聊訊息原文仍留在這台裝置');
        expect(kept).toContain('個人記憶');
        expect(kept).toContain('遠端向量庫');
        expect(body).not.toContain('getGroupMessages');
    });

    it('兩個刪除角色入口共用同一份說明', () => {
        const html = renderToStaticMarkup(createElement(CharacterDeletionImpact));
        expect(html).toMatch(/會保留：<\/b>[^<]*聊天記錄、記憶宮殿裡的記憶和日記/);
        expect(read('../apps/Character.tsx')).toContain('message: <CharacterDeletionImpact />');
        expect(read('../components/AmsgOwnerConflictNotice.tsx')).toContain('message={<CharacterDeletionImpact />}');
    });

    it('私聊刪除與清空群聊說明記憶會保留', () => {
        const chat = read('../apps/Chat.tsx');
        expect(between(chat, 'const handleDeleteMessage = async', 'const confirmEditMessage')).toContain('已存入的記憶會保留');
        expect(between(chat, 'const handleBatchDelete = async', 'const sorted =').match(/已存入的記憶會保留/g)).toHaveLength(2);
        expect(between(read('../components/chat/ChatHistoryCleanupModal.tsx'), 'const summary =', 'const cancelButton')).toContain('已存入的記憶會保留');
        expect(between(read('../apps/GroupChat.tsx'), 'const handleClearHistory = async', 'await DB.deleteMessages')).toContain('已存入的記憶會保留');
    });
});
