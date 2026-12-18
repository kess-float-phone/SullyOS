// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import NPCEditorPanel from '../apps/lifesim/NPCEditorPanel';
import NPCGrid from '../apps/lifesim/NPCGrid';
import { createNewLifeSimState, createNPC, getTodayFestival, migrateLifeSimState } from './lifeSimEngine';
import { lifeSimDisplayLabel } from './lifeSimDisplayCopy';

let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('uses Taiwan built-in NPC content for new residents, but never rewrites the existing user fields', () => {
    const random = vi.spyOn(Math, 'random');
    random.mockReturnValue(0.5);
    const state = createNewLifeSimState();
    expect(state.npcs[0].name).toBe('蘇然');
    random.mockReturnValue(0.01);
    expect(createNPC(undefined, undefined, ['爱杠'])).toMatchObject({
        name: '蘇然', bio: expect.stringContaining('鍵盤俠'),
        backstory: expect.stringContaining('論戰對手'),
    });
    expect(lifeSimDisplayLabel(getTodayFestival(state)!.name)).toBe('新年倒計時');
    expect(lifeSimDisplayLabel(state.families[1].name)).toBe('雲頂閣');
    expect(lifeSimDisplayLabel(state.families[2].name)).toBe('都會花園');
    expect(lifeSimDisplayLabel('卷王')).toBe('捲王');
    expect(lifeSimDisplayLabel('暖男/暖女')).toBe('暖男／暖女');
    const supplied = {name: '我起的旧名字', bio: '我写的简介', backstory: '我写的背景'};
    Object.assign(state.npcs[0], supplied);
    expect(migrateLifeSimState(state).npcs[0]).toMatchObject(supplied);
});

it('shows translated NPC traits and status without changing edited fields or trait keys', async () => {
    const state = createNewLifeSimState();
    const npc = {...createNPC('我的旧名字','🙂',['摸鱼','严肃','讲原则']),
        mood:40, bio:'自己写的简介', backstory:'自己写的背景', profession:'internet_troll' as const,
        familyId:state.families[1].id};
    state.npcs=[npc];
    state.families=state.families.map(f=>({...f,memberIds:f.id===npc.familyId?[npc.id]:[]}));
    await act(async () => root.render(createElement(NPCGrid,{gameState:state})));
    for (const label of ['還不錯','互聯網噴子','摸魚','嚴肅','講原則','雲頂閣']) expect(host.textContent).toContain(label);
    const save = vi.fn();
    await act(async () => root.render(createElement(NPCEditorPanel,{npc,onSave:save,onClose:vi.fn()})));
    for (const label of ['摸魚','話題女王','職場精英','精緻','獨立','自戀','消息靈通','目標明確']) expect(host.textContent).toContain(label);
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="簡介"]')?.value).toBe(npc.bio);
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="背景"]')?.value).toBe(npc.backstory);
    const button=[...host.querySelectorAll('button')].find(b=>b.textContent?.includes('儲存設定'))!;
    await act(async () => button.click());
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
        name: npc.name, bio:npc.bio, backstory:npc.backstory, personality:['摸鱼','严肃','讲原则'],
    }));
});
