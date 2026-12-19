// @vitest-environment jsdom
import React,{act,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {CharacterLocationAudience,CharacterWeatherPlaces} from '../components/settings/CharacterAwarenessSettings';
const chars=[{id:'a',name:'小白',avatar:'☁️'},{id:'b',name:'小绿',avatar:'🌿'}];
let host:HTMLDivElement,root:ReturnType<typeof createRoot>;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const click=(text:string)=>act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent===text)!.click());
const fill=(input:HTMLInputElement,value:string)=>act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});
it('starts an explicit allowlist empty and keeps selections through filtering',()=>{
    let result:string[]|undefined;
    function App(){const [value,setValue]=useState<string[]>();return React.createElement(CharacterLocationAudience,{characters:chars,value,onChange:v=>{result=v;setValue(v);}});}
    act(()=>root.render(React.createElement(App)));click('只分享給選取的角色');expect(result).toEqual([]);
    act(()=>host.querySelector<HTMLInputElement>('[aria-label="向小白分享定位"]')!.click());expect(result).toEqual(['a']);
    fill(host.querySelector('input[type=search]')!,'小绿');expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(1);
    fill(host.querySelector('input[type=search]')!,'');expect(host.querySelector<HTMLInputElement>('[aria-label="向小白分享定位"]')!.checked).toBe(true);
    click('清空');expect(result).toEqual([]);click('所有角色');expect(result).toBeUndefined();
});
function Places({onState,initial}:{onState:(s:any)=>void;initial:any}){const [s,setS]=useState(initial);const set=(k:string)=>(v:any)=>setS((o:any)=>{const n={...o,[k]:v};onState(n);return n;});
    return React.createElement(CharacterWeatherPlaces,{characters:chars,defaultCity:'北京',own:s.own,onOwn:set('own'),cities:s.cities,onCities:set('cities'),names:s.names,onNames:set('names')});}
it('sets a real city plus a display name for one character, for both places',()=>{
    let result:any;
    act(()=>root.render(React.createElement(Places,{onState:s=>{result=s;},initial:{own:{},cities:{},names:{}}})));act(()=>host.querySelector('summary')!.click());
    act(()=>host.querySelector<HTMLButtonElement>('[aria-label="設定 小白 的地區"]')!.click());
    fill(host.querySelector('[aria-label="小白所在地的實際城市"]')!,'東京');fill(host.querySelector('[aria-label="小白所在地的虛擬地名"]')!,'天行');
    expect(result.own).toEqual({a:{city:'東京',name:'天行'}});expect(host.textContent).toContain('天行 · 實際查東京');
    fill(host.querySelector('[aria-label="小白看到的你的虛擬地名"]')!,'臨空');
    expect(result.names).toEqual({a:'臨空'});expect(host.textContent).toContain('臨空 · 實際查北京');
    click('清除');expect(result.own.a.city).toBe('');expect(result.names).toEqual({});
});
it('edits one city and can restore inheritance without changing another role',()=>{
    let result:any;
    act(()=>root.render(React.createElement(Places,{onState:s=>{result=s;},initial:{own:{},cities:{b:'上海'},names:{}}})));act(()=>host.querySelector('summary')!.click());
    act(()=>host.querySelector<HTMLButtonElement>('[aria-label="設定 小白 的地區"]')!.click());
    fill(host.querySelector('[aria-label="小白看到的你的城市"]')!,'London');expect(result.cities).toEqual({a:'London',b:'上海'});
    click('清除');expect(result.cities).toEqual({b:'上海'});expect(host.textContent).toContain('預設 · 北京');
});
