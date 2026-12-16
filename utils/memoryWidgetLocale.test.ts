// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {AppID} from '../types';
import MemoryNoteWidget from '../components/launcher/widgets/MemoryNoteWidget';

const f=vi.hoisted(()=>({open:vi.fn(),select:vi.fn(),character:null as null|{id:string;name:string},data:{status:'off'} as Record<string,unknown>}));
vi.mock('../context/OSContext',()=>({useOS:()=>({openApp:f.open,setActiveCharacterId:f.select})}));
vi.mock('../components/launcher/widgetData',()=>({useWidgetCharacter:()=>f.character}));
vi.mock('../components/launcher/widgetData/archive',()=>({useMemoryNote:()=>f.data}));
vi.mock('../components/launcher/WidgetCard',()=>({
 WidgetCard:({children,label,onClick}:any)=>React.createElement('button',{'aria-label':label,onClick},children),
 WidgetAvatar:()=>null,
 WidgetPlaceholder:({children}:any)=>React.createElement('span',null,children),
 WidgetAppHeader:({title,right}:any)=>React.createElement('span',null,title,right),
 useWidgetAccent:()=> '#000',
}));
it('shows Taiwan Traditional controls without rewriting character names, memory text, or navigation targets',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const mount=document.createElement('div'), root=createRoot(mount);
 const show=()=>act(async()=>root.render(React.createElement(MemoryNoteWidget,{size:{w:2,h:2}} as any)));
 try{
  f.character=null;
  await show();
  expect(mount.textContent).toContain('還沒有角色');
  await act(async()=>mount.querySelector('button')!.click());
  expect(f.open).toHaveBeenLastCalledWith(AppID.Character);
  f.character={id:'role-demo',name:'角色发'};
  await show();
  expect(mount.querySelector('button')!.getAttribute('aria-label')).toBe('角色发的記憶便利貼');
  expect(mount.textContent).toContain('還沒開啟記憶宮殿');
  await act(async()=>mount.querySelector('button')!.click());
  expect(f.select).toHaveBeenLastCalledWith('role-demo');
  expect(f.open).toHaveBeenLastCalledWith(AppID.MemoryPalace);
  f.data={status:'ready',note:{pinned:true,pinnedDaysLeft:2,content:'模拟资料简体原文'}};
  await show();
  expect(mount.textContent).toContain('模拟资料简体原文');
  expect(mount.textContent).toContain('還會置頂 2 天');
 } finally {await act(async()=>root.unmount());}
});
