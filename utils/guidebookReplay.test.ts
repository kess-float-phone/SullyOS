// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GuidebookApp from '../apps/GuidebookApp';
import { DB } from './db';

const state = vi.hoisted(() => ({ characters:[{id:'guide-char',name:'角色',avatar:''}],userProfile:{name:'小明'},apiConfig:{},addToast:vi.fn(),closeApp:vi.fn(),updateCharacter:vi.fn() }));
vi.mock('../context/OSContext', () => ({useOS:()=>state}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const scrollTo = vi.fn();
let originalScrollTo: PropertyDescriptor | undefined;
beforeEach(async () => {
    originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
    scrollTo.mockClear();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });
    state.characters=[{id:'guide-char',name:'角色',avatar:''}];state.addToast.mockClear();
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('回放发送不应调用模型'); }));
    await DB.saveGuidebookSession({id:'replay-fixture',charId:'guide-char',status:'ended',initialAffinity:20,currentAffinity:35,currentRound:1,maxRounds:1,
        rounds:[],createdAt:1,lastPlayedAt:1,endCard:{title:'旧存档结局',finalAffinity:35,charVerdict:'很开心',highlights:[]}} as any);
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{
    await act(async()=>root.unmount());host.remove();
    if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScrollTo);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
    vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();
});
async function button(text:string) {
    const node=[...host.querySelectorAll('button')].find(item=>item.textContent?.trim()===text);
    expect(node,text).toBeDefined();await act(async()=>node!.click());
}
async function replay() {
    await act(async()=>root.render(createElement(GuidebookApp)));
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,30));});
    const label=[...host.querySelectorAll('span')].find(item=>item.textContent==='「旧存档结局」');
    expect(label).toBeDefined();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        await act(async()=>(label!.closest('.cursor-pointer') as HTMLElement).click());
        await act(async()=>{ await vi.advanceTimersByTimeAsync(100); });
        expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    } finally {
        vi.useRealTimers();
    }
}
it('重开旧存档可以查看结算再补发，只写入原角色聊天且不重新生成',async()=>{
    const save=vi.spyOn(DB,'saveMessage');
    await replay();await button('檢視結算 · 傳送到聊天');await button('傳送到聊天');
    expect(save).toHaveBeenCalledOnce();
    await act(async()=>{await save.mock.results[0].value;});
    expect(save.mock.calls[0][0]).toMatchObject({charId:'guide-char',role:'system',type:'score_card',metadata:{scoreCard:{type:'guidebook_card',title:'旧存档结局',initialAffinity:20,finalAffinity:35}}});
    expect(fetch).not.toHaveBeenCalled();
    expect(state.addToast).toHaveBeenCalledWith('已发送到聊天','success');
});
it('角色已删除的存档仍可回顾，补发不会误发给其他角色',async()=>{
    state.characters=[];
    const save=vi.spyOn(DB,'saveMessage');
    await replay();await button('檢視結算 · 傳送到聊天');
    expect(save).not.toHaveBeenCalled();
    expect(state.addToast).toHaveBeenCalledWith(expect.stringContaining('角色已不存在'),'error');
});

it('用繁中顯示攻略本玩法和場景選項，選擇仍會填入原場景資料', async () => {
    await act(async()=>root.render(createElement(GuidebookApp)));
    await button('?');
    for (const title of ['基本概念','好感度系統','AI 一鍵填入','點擊選項快速編輯','幻想場景','結算卡片']) {
        expect(host.textContent).toContain(title);
    }
    await button('明白了！開始攻略');
    const roleButton = [...host.querySelectorAll('button')].find(item=>item.textContent?.includes('角色'))!;
    expect(roleButton).toBeDefined();
    await act(async()=>roleButton.click());
    for (const label of ['遊戲世界','小說劇情','校園日常','異世界','自由想像']) {
        expect([...host.querySelectorAll('button')].some(item=>item.textContent?.trim()===label)).toBe(true);
    }
    await button('遊戲世界');
    const field = [...host.querySelectorAll('input')].find(input=>input.placeholder.startsWith('自由描述'))!;
    expect(field.value).toBe('你們在一起玩的遊戲世界裡冒險（RPG/開放世界），角色用遊戲內的方式攻略用戶');
    expect(fetch).not.toHaveBeenCalled();
});
