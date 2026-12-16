// @vitest-environment jsdom
import {expect,it,vi} from 'vitest';
import {bindDecorationPreview,type DecorationPreviewState} from './decorationPreviewInteraction';
import {renderChatDecorationSample} from '../components/chat/ChatDecorationSample';
import {CHAT_TYPE_SAMPLES} from './chatPreviewFixtures';
const preset={format:'sullyos-chat-decoration',version:1,name:'预览',parts:{css:''}};
function preview(scene:string){
 const body=document.createElement('div');let state:DecorationPreviewState={};let cleanup=()=>{};
 const render=()=>{cleanup();body.innerHTML=renderChatDecorationSample(preset,scene,undefined,state).markup;cleanup=bindDecorationPreview(body,state,false,next=>{state=next;render();});};render();
 return {body,get state(){return state;},click:(selector:string)=>(body.querySelector(selector) as HTMLElement).click(),close:()=>cleanup()};
}
it.each(['accepted','returned'] as const)('opens transfer details, then shows %s and a receipt without changing fixture data',status=>{
 const fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('no network'));
 const original=JSON.stringify(CHAT_TYPE_SAMPLES.transfer);const p=preview('transfer');
 try{p.click('.sully-chat-transfer-card');expect(p.body.querySelector('.sully-chat-transfer-dialog')).not.toBeNull();p.click(status==='accepted'?'.sully-chat-transfer-accept':'.sully-chat-transfer-return');expect(p.body.querySelector('.sully-chat-transfer-dialog')).toBeNull();expect(p.body.querySelector('.sully-chat-transfer-card')?.getAttribute('data-status')).toBe(status);expect(p.body.querySelector('.sully-chat-transfer-receipt')?.getAttribute('data-status')).toBe(status);expect(JSON.stringify(CHAT_TYPE_SAMPLES.transfer)).toBe(original);expect(fetch).not.toHaveBeenCalled();}finally{fetch.mockRestore();p.close();}
});
it('toggles psyche with click and keyboard',()=>{const p=preview('psyche');try{p.click('.sully-psyche');expect(p.body.querySelector('.sully-psyche')?.getAttribute('aria-expanded')).toBe('true');p.body.querySelector('.sully-psyche')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));expect(p.body.querySelector('.sully-psyche')?.getAttribute('aria-expanded')).toBe('false');}finally{p.close();}});
it('opens and pages the real plus menu, Escape closes, and app actions remain inert',()=>{const p=preview('conversation');try{p.click('.sully-chat-actions-button');expect(p.state.panel).toBe(true);expect(p.body.querySelector('[aria-label="聊天功能第 1 頁"]')).not.toBeNull();const pageTwo=p.body.querySelector('button[data-sully-action-page="2"]')!;expect(pageTwo.getAttribute('aria-label')).toBe('第 2 頁');pageTwo.setAttribute('aria-label','另一個翻譯');p.click('button[data-sully-action-page="2"]');expect(p.state.actionsPage).toBe(1);expect(p.body.querySelector('[aria-label="聊天功能第 2 頁"]')?.className).not.toContain('hidden');const button=p.body.querySelector('[aria-label="聊天功能第 2 頁"] button') as HTMLElement;expect(button.getAttribute('aria-disabled')).toBe('true');button.click();expect(p.state.actionsPage).toBe(1);p.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));expect(p.state.panel).toBe(false);}finally{p.close();}});

it.each(['關閉','关闭','其他文案'])('closes a preview with label %s without dependence on its translation',label=>{
 const body=document.createElement('div');
 const update=vi.fn();
 const marker=label==='其他文案'?' data-sully-transfer-close':'';
 body.innerHTML=`<section data-preview-message="sample"><div class="sully-chat-transfer-dialog"><button${marker}>${label}</button></div></section>`;
 const cleanup=bindDecorationPreview(body,{transferOpen:'sample'},false,update);
 try{const button=body.querySelector('button')!;expect(button.getAttribute('data-preview-action')).toBe('close-transfer');button.click();expect(update).toHaveBeenCalledWith({transferOpen:undefined});}
 finally{cleanup();}
});

it('uses the real localized close control when reopening a transferred preview',()=>{
 const p=preview('transfer');
 try {
  p.click('.sully-chat-transfer-card');
  p.click('.sully-chat-transfer-accept');
  p.click('.sully-chat-transfer-card');
  const close=p.body.querySelector('button[data-sully-transfer-close]');
  expect(close?.textContent).toBe('關閉');
  p.click('button[data-sully-transfer-close]');
  expect(p.body.querySelector('.sully-chat-transfer-dialog')).toBeNull();
  expect(p.body.querySelector('.sully-chat-transfer-card')?.getAttribute('data-status')).toBe('accepted');
 } finally {p.close();}
});
