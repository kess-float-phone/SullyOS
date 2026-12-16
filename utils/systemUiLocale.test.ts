// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {AppID} from '../types';
import CustomAppRunner from '../apps/CustomAppRunner';
import OtomeCompanionChrome from '../components/os/OtomeCompanionChrome';
import MagazineCompanionChrome from '../components/os/MagazineCompanionChrome';
const state=vi.hoisted(()=>({ close:vi.fn(),go:vi.fn(),persist:vi.fn(), addToast:vi.fn(), manager:vi.fn(),getApp:vi.fn(),mark:vi.fn(),clear:vi.fn()}));
vi.mock('../context/OSContext',()=>({useOS:()=>({
 activeCustomAppId:'test-installed', closeApp:state.close, addToast:state.addToast, openAppManager:state.manager
})}));
vi.mock('../utils/db',()=>({DB:{getCustomApp:state.getApp}}));
vi.mock('../hooks/useLocalBackHandler',()=>({useLocalBackHandler:vi.fn()}));
vi.mock('../components/customApps/CustomAppSandbox',()=>({default:()=>null}));
vi.mock('../components/customApps/CustomAppSource',()=>({default:()=>null}));
vi.mock('../components/customApps/CustomAppIcon',()=>({default:()=>null}));
vi.mock('../components/customApps/CustomAppPromptLayer',()=>({default:()=>null}));
vi.mock('../utils/customApps/running',()=>({markCustomAppRunning:state.mark,clearCustomAppRunning:state.clear}));
vi.mock('../utils/customApps/installed',()=>({setCustomAppFullscreen:state.persist}));
vi.mock('../utils/customAppAnalytics',()=>({trackCustomAppFullscreen:vi.fn(),trackCustomAppStopped:vi.fn()}));

let host:HTMLDivElement;
let root:ReturnType<typeof createRoot>;
beforeEach(()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 vi.clearAllMocks();host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
const press=async(label:string)=>{
 const button=[...host.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===label||b.textContent?.trim()===label||[...b.querySelectorAll("span, strong")].some(s=>s.textContent?.trim()===label));
 expect(button,label).toBeTruthy();await act(async()=>button!.click());
};
it('opens a locally installed custom app with Taiwan menus but leaves its untrusted name and stored ID exact',async()=>{
 const app={id:'test-installed',manifest:{name:'我的自定义应用'},icon:null,disabled:false,fullscreen:false,source:'file'};
 state.getApp.mockResolvedValue(app);
 state.persist.mockResolvedValue(undefined);
 await act(async()=>root.render(React.createElement(CustomAppRunner)));
 expect(state.getApp).toHaveBeenCalledWith('test-installed');
 expect(state.mark).toHaveBeenCalledWith({id:'test-installed',name:'我的自定义应用'});
 expect(host.textContent).toContain('我的自定义应用');
 await press('更多');
 expect(host.textContent).toContain('檢視原始碼');
 await press('全螢幕');
 expect(state.persist).toHaveBeenCalledWith('test-installed',true);
 await press('更多');
 await press('關閉');
 expect(state.close).toHaveBeenCalledOnce();
});
it.each([OtomeCompanionChrome,MagazineCompanionChrome])('keeps theme navigation unchanged with Traditional labels',async Chrome=>{
 const options={
  character:{id:'x',name:'简体角色名'},
  currentScheduleSlot:null, dayProgress:1, onHome:vi.fn(), openApp:state.go, openCharacterSchedule:vi.fn(),
  openWardrobe:vi.fn(),openTouchSettings:vi.fn(),openAllApps:vi.fn(),
 };
 await act(async()=>root.render(React.createElement(Chrome,options as any)));
 expect(host.textContent).toContain('简体角色名');
 await press('對話');await press('見面');
 expect(state.go.mock.calls.map(x=>x[0])).toEqual([AppID.Chat,AppID.Date]);
});
