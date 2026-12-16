// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {HydrationPanel, SleepPanel} from '../components/lifeRecord/HydrationSleepSection';
import LifeRecordPanel from '../components/lifeRecord/LifeRecordPanel';
import NowPlayingSquareWidget from '../components/os/NowPlayingSquareWidget';
import UnifiedLifeCalendar from '../components/lifeRecord/UnifiedLifeCalendar';
import TimeContractCalendar from '../components/schedule/TimeContractCalendar';
import AnniversaryChoices from '../components/schedule/AnniversaryChoices';
import ContractEditor from '../components/schedule/ContractEditor';
import {AppID,type Anniversary,type CharacterProfile,type LifeRecord} from '../types';
import {appShortcutLaunch} from './appShortcutLaunch';

const characters = [{id:'c-1',name:'角色旧名'}, {id:'c-2',name:'另一位'}] as CharacterProfile[];
const widget = vi.hoisted(() => ({ openApp: vi.fn(), togglePlay: vi.fn(), current: undefined as {name:string;artists:string} | undefined }));
vi.mock('../context/OSContext',()=>({isPaperWallpaper:()=>false,useOS:()=>({
    characters, groups: [], userProfile: {name: '使用者'}, addToast: vi.fn(),
    theme: {skin: 'ios'}, openApp: widget.openApp,
})}));
vi.mock('../context/MusicContext',()=>({useMusic:()=>({
    current:widget.current, playing:false, progress:0, duration:0, togglePlay:widget.togglePlay,
})}));
vi.mock('../components/launcher/widgets/PhotoWidget',()=>({usePhotoPicker:()=>({input:null,reading:false,open:vi.fn()})}));
vi.mock('../hooks/useLocalDateKey',()=>({useLocalDateKey:()=> '2026-12-20'}));
vi.mock('./analytics',()=>({trackDiaryEvent:vi.fn()}));

let host:HTMLDivElement, root:ReturnType<typeof createRoot>;
const today = '2026-12-20';
beforeEach(()=> {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    host=document.createElement('div'); document.body.append(host); root=createRoot(host);
});
afterEach(()=> {
    act(()=>root.unmount()); host.remove(); vi.unstubAllGlobals();
});
function clickText(text:string) {
    const button=[...host.querySelectorAll('button')].find(node=>node.textContent?.trim()===text)!;
    expect(button).toBeTruthy();
    act(()=>button.click());
}

it('shows Taiwan water and sleep labels and preserves recorded notes and the previous write values',()=>{
    const onAddDrink=vi.fn(async()=>{}),onAddSleep=vi.fn(async()=>{});
    const shared={dateLabel:'今日',settings:null,onSaveSettings:vi.fn(async()=>{}),onDeleteRecord:vi.fn(async()=>{})};
    const drink:LifeRecord={id:'glass-1',recordedBy:'user',kind:'drink',module:'water',date:today,timestamp:0,payload:{amountMl:250,drinkType:'乌龙茶旧名'}};
    act(()=>root.render(React.createElement(HydrationPanel,{...shared,records:[drink],onAddDrink})));
    expect(host.textContent).toContain('今日飲水進度');
    expect(host.textContent).toContain('今日飲水明細（1）');
    expect(host.textContent).toContain('乌龙茶旧名');
    clickText('+200ml 溫水');
    expect(onAddDrink).toHaveBeenCalledWith(200,'温水');
    act(()=>root.render(React.createElement(SleepPanel,{...shared,records:[],onAddSleep,onOpenBandImport:vi.fn()})));
    expect(host.textContent).toContain('今日睡眠與就寢');
    clickText('精神不錯'); clickText('記入睡眠');
    expect(onAddSleep).toHaveBeenCalledWith('sleep_log',expect.objectContaining({note:'精神不错',durationMin:480}));
});

it('opens the monthly calendar and navigates the Taiwan controls without changing date keys',()=>{
    const onSelectDate=vi.fn();
    act(()=>root.render(React.createElement(UnifiedLifeCalendar,{selectedDate:today,today,onSelectDate,records:[],tasks:[],txs:[],settings:null,hiddenModules:[],activeCharacterCount:0})));
    clickText('月曆 ▾');
    expect(host.textContent).toContain('飲食');
    expect(host.textContent).toContain('記帳');
    const previous=host.querySelector<HTMLButtonElement>('[aria-label="上個月"]')!;
    expect(previous).toBeTruthy();
    act(()=>previous.click());
    expect(host.textContent).toContain('2026 年 11 月');
    const next=host.querySelector<HTMLButtonElement>('[aria-label="下個月"]')!;
    act(()=>next.click());
    expect(host.textContent).toContain('2026 年 12 月');
});

const anniversary:Anniversary={id:'event-a',charId:'c-1',title:'旧纪念日原名',date:today,kind:'once'};
it('uses the same Schedule deep link and raw event names from the calendar and picker',()=>{
    const openApp=vi.fn();
    act(()=>root.render(React.createElement(TimeContractCalendar,{contentColor:'',openApp,anniversaries:[anniversary],tasks:[],characters,mode:'system'})));
    const day=host.querySelector<HTMLButtonElement>(`[aria-label="${today} 紀念日"]`)!;
    expect(day).toBeTruthy(); act(()=>day.click());
    const row=host.querySelector<HTMLButtonElement>('.contract-record')!;
    expect(row.textContent).toContain('旧纪念日原名');
    act(()=>row.click());
    expect(openApp).toHaveBeenCalledWith(AppID.Schedule);
    expect(appShortcutLaunch.consume(AppID.Schedule)).toEqual({appId:AppID.Schedule,entryId:'server_events',resourceId:'event-a',characterId:'c-1'});
    const events=[anniversary,...Array.from({length:10},(_,i)=>({...anniversary,id:`c-2-${i}`,title:`其他 ${i}`,charId:'c-2'}))];
    act(()=>root.render(React.createElement(AnniversaryChoices,{events,children:record=>React.createElement('p',{key:record.id},record.title)})));
    expect(host.querySelector('[aria-label="搜尋小卡紀念日"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="篩選紀念日角色"]')).not.toBeNull();
    clickText('角色旧名');
    expect(host.textContent).toContain('旧纪念日原名');
    expect(host.textContent).not.toContain('其他 0');
});

it('edits a fixture anniversary without converting its title, date, role or stored kind code',async()=>{
    const onSave=vi.fn(async()=>true),onClose=vi.fn();
    await act(async()=>root.render(React.createElement(ContractEditor,{
        entry:{type:'anniversary',record:anniversary},characters,groups:[],today,onSave,onClose,
    })));
    expect(host.querySelector('[role=dialog] h3')?.textContent).toBe('編輯紀念日');
    const title=host.querySelector<HTMLInputElement>('[aria-label="紀念日名稱"]')!;
    expect(title.value).toBe('旧纪念日原名');
    clickText('每年這一天');
    await act(async()=>{[...host.querySelectorAll('button')].find(button=>button.textContent==='儲存紀念日')!.click();});
    expect(onSave).toHaveBeenCalledWith({type:'anniversary',record:{...anniversary,kind:'annual',appointment:undefined,coverImage:undefined}},expect.any(Function));
    expect(onClose).toHaveBeenCalledOnce();
});

it('renders the Traditional life tabs and opens the existing water module', async () => {
    await act(async()=>root.render(React.createElement(LifeRecordPanel)));
    const getTablist = () => host.querySelector('[aria-label="生活記錄分冊"]');
    await vi.waitFor(async () => {
        await act(async () => {});
        expect(getTablist(), host.textContent ?? '').not.toBeNull();
    });
    const tablist = getTablist()!;
    for (const label of ['飲食','鍛鍊','待辦','飲水','藥盒','記帳']) expect(tablist.textContent).toContain(label);
    clickText('飲水');
    expect(host.textContent).toContain('今日飲水進度');
});

it('shows the water goal seal only when the unchanged threshold is met', () => {
    const record: LifeRecord = {id:'water',recordedBy:'user',kind:'drink',module:'water',date:today,timestamp:0,payload:{amountMl:1600,drinkType:'温水'}};
    const render = (records: LifeRecord[]) => act(()=>root.render(React.createElement(HydrationPanel,{
        records,dateLabel:'今日',settings:null,onSaveSettings:vi.fn(),onDeleteRecord:vi.fn(),onAddDrink:vi.fn(),
    })));
    render([]);
    expect(host.textContent).not.toContain('飲水達標');
    render([record]);
    expect(host.textContent).toContain('飲水達標');
});

it('localizes the desktop music fallback without changing playback or supplied song data', () => {
    widget.openApp.mockClear(); widget.togglePlay.mockClear(); widget.current = undefined;
    const render = () => act(()=>root.render(React.createElement(NowPlayingSquareWidget,{contentColor:'#000'})));
    try {
        render();
        expect(host.textContent).toContain('抽一張來聽');
        expect(host.textContent).toContain('輕觸，進入');
        act(()=>host.querySelector<HTMLButtonElement>('button[aria-label="Play"]')!.click());
        expect(widget.openApp).toHaveBeenCalledWith(AppID.Music);
        widget.current = {name:'歌曲旧名',artists:'歌手旧名'};
        render();
        expect(host.textContent).toContain('歌曲旧名');
        expect(host.textContent).toContain('歌手旧名');
        act(()=>host.querySelector<HTMLButtonElement>('button[aria-label="Play"]')!.click());
        expect(widget.togglePlay).toHaveBeenCalledOnce();
    } finally { widget.current = undefined; }
});
