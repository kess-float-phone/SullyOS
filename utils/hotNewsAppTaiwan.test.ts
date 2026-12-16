// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import HotNewsApp from '../apps/HotNewsApp';
import {DB} from './db';

const f=vi.hoisted(()=>({onHome:vi.fn(),toast:vi.fn(),config:{newsEnabled:true}}));
vi.mock('../context/OSContext',()=>({useOS:()=>({closeApp:f.onHome,addToast:f.toast,realtimeConfig:f.config})}));
vi.mock('./realtimeContext',()=>({RealtimeContextManager:{
    getSlottedHotNews: vi.fn().mockResolvedValue([]),getHotNewsSlot:()=>({id:'slot',slot:0,date:'2026-12-17',label:'凌晨'}),
}}));
it('keeps the raw Taiwan headline unchanged and reports the actual source instead of the legacy provider',async()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    const raw='原標題：台灣用了「這個字」　不轉換';
    const snap={id:'slot',date:'2026-12-17',slot:0,slotLabel:'凌晨',fetchedAt:1,
        platforms:['google_tw','yahoo_tw'],items:[{title:raw,publisher:'範例報社',source:'Google 新聞（台灣）',url:'https://example.invalid/report'}]};
    const spy=vi.spyOn(DB,'getHotNewsSnapshot').mockResolvedValue(snap);
    const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
    try {
        await act(async()=>root.render(React.createElement(HotNewsApp)));
        expect(host.querySelector('a span')?.textContent).toBe(raw);
        expect(host.textContent).toContain('發布：範例報社');
        expect(host.textContent).toContain('資料來源：Google 新聞（台灣）');
        expect(host.textContent).not.toContain('news.orz.ai');
    } finally {await act(async()=>root.unmount());host.remove();spy.mockRestore();vi.unstubAllGlobals();}
});
