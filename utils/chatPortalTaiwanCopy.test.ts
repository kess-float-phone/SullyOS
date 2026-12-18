// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import VoiceFavoritesPortal from '../components/chat/VoiceFavoritesPortal';
import ThinkingChainSettingsModal from '../components/chat/ThinkingChainSettingsModal';
import { listVoiceFavorites } from './voiceFavorites';
import { getMemoryGuideCopy, formatRepairMemoryDate } from './memoryPalace/memoryRepair';
import { getMemoryRoomDisplayLabel } from './memoryPalace/roomDisplayCopy';

vi.mock('./voiceFavorites', async original => ({ ...await original<typeof import('./voiceFavorites')>(), listVoiceFavorites:vi.fn() }));
vi.mock('./contentFavorites', async original => ({ ...await original<typeof import('./contentFavorites')>(), listContentFavorites:vi.fn(async()=>[]) }));
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
async function click(label:string) {
    const node=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()===label);
    expect(node,label).toBeDefined(); await act(async()=>node!.click());
}

it('switches favorite tabs and call/date filters without rewriting the existing voice or its translation', async () => {
    vi.mocked(listVoiceFavorites).mockResolvedValue([{
        id:'voice',source:'call',sourceKey:'call:1',charId:'role',charName:'舊名',sourceTimestamp:1,favoritedAt:1,
        originalText:'原来是旧的内容',translation:'历史译文保持原样',
    }]);
    await act(async()=>root.render(React.createElement(VoiceFavoritesPortal,{onClose:vi.fn(),inline:true})));
    await click('語音1');
    await click('通話');
    expect(host.textContent).toContain('翻譯');
    expect(host.textContent).toContain('历史译文保持原样');
    await click('見面');
    expect(host.textContent).toContain('這裡還沒有語音');
    expect(host.textContent).toContain('在聊天、通話或見面裡長按語音，就能收藏到這裡');
    expect(host.textContent).not.toContain('历史译文保持原样');
    await click('圖片0');
    expect(host.textContent).toContain('這裡還沒有圖片');
});

it('keeps the thinking prompt mode code after showing the Taiwan label', async () => {
    await act(async()=>root.render(React.createElement(ThinkingChainSettingsModal,{isOpen:true,character:{},
        onClose:vi.fn(),onChangeCharacter:vi.fn(),onChangeSharedPrompt:vi.fn()})));
    expect(host.querySelector('option[value="replace"]')?.textContent).toBe('替換預設提示詞');
    expect(host.querySelector('textarea')?.placeholder).toBe('比如：請用中文概括思考，多寫一些感官細節…');
});

it('wires memory repair into the shared room display and preserves the legacy date and content helpers', () => {
    const app=readFileSync(path.resolve(__dirname,'../components/chat/MemoryRepairPortal.tsx'),'utf8');
    expect(app).toContain('getMemoryRoomDisplayLabel(item.node.room');
    expect(getMemoryRoomDisplayLabel('bedroom')).toBe('臥室');
    expect(app).toContain('沿著微光，記憶正在依次出現……');
    expect(app).toContain(".replace('距今约', '距今約')");
    const ref=Date.parse('2026-12-11T12:00:00+08:00'), day=Date.parse('2026-12-09T12:00:00+08:00');
    expect(formatRepairMemoryDate(day,ref)).toContain('距今约2天');
    const char={id:'a',name:'A',personalityStyle:'narrative'} as Parameters<typeof getMemoryGuideCopy>[0];
    const variants=[char,{...char,id:'b'}].map(c=>getMemoryGuideCopy(c,'舊名'));
    expect(variants.some(copy=>copy.greeting.startsWith('门刚好还没关'))).toBe(true);
});

it('keeps red-envelope IDs and the three game labels while translating visible rules and CSS preset names', () => {
    const read=(file:string)=>readFileSync(path.resolve(__dirname,'..',file),'utf8');
    expect(read('apps/GroupChat.tsx')).toContain("[['lucky', '拼手氣'], ['direct', '專屬']]");
    const games=read('components/chat/GroupMiniGames.tsx');
    for (const rule of ['各選一項，和別人錯開就得分','猜出題人的私藏答案，由 TA 選出最懂的人','看群友畫的草圖，三次機會猜中謎底']) expect(games).toContain(rule);
    const css=read('components/chat/ChromeCssEditor.tsx');
    for (const label of ['薄荷奶綠','極簡白','淡紫毛絨','和風溫泉']) expect(css).toContain(`name: '${label}'`);
    expect(css).toContain('把它給的 CSS 貼回來');
    expect(read('components/date/DateSettings.tsx')).toContain('走開後沒有繼續找 ${char.name}，過一會兒 TA 會來私聊。');
});
