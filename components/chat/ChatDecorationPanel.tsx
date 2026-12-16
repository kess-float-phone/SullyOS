import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import BeautyConfirmDialog from '../share/BeautyConfirmDialog';
import Switch from '../os/Switch';
import PsycheAppearanceEditor from './PsycheAppearanceEditor';
import {resolvePsycheAppearance} from '../../utils/psycheAppearance';
import React, {useState} from 'react';
import { startBeautyUsage, decorationSourceKey } from '../../utils/beautyUsage';
import {createPortal} from 'react-dom';
import type {CharacterProfile, ChatTheme, OSTheme} from '../../types';
import ChatLayoutSettings from './ChatLayoutSettings';
import ChromeCssEditor from './ChromeCssEditor';
import WhiteboxSoundEditor from './WhiteboxSoundEditor';
import {mergeChatFineTune,CHAT_FINE_TUNE_KEYS} from '../../utils/chatFineTuneCss';
import {parseWhiteboxSound,upsertWhiteboxSound,stripWhiteboxSoundDirective,WhiteboxSound} from '../../utils/whiteboxSound';
import './ChatDecorationPanel.css';
import ChatDecorationPresets from './ChatDecorationPresets';
import {exportDecoration,decorationPatches,resolveDecorationTheme,decorationCssPatch,type DecorationPreset,type DecorationPart} from '../../utils/chatDecoration';
import {useBlobRefUrl,putImageBlob} from '../../utils/blobRef';

export type DecorationTab = 'library'|'layout'|'bubbles'|'background'|'sound'|'css'|'presets'|'psyche';
const tabs: {id:DecorationTab;name:string}[] = [{id:'layout',name:'布局'},{id:'bubbles',name:'气泡'},{id:'background',name:'背景'},{id:'psyche',name:'心象'},{id:'sound',name:'声音'},{id:'css',name:'白框'},{id:'presets',name:'预设'}];
interface Props {
 character: CharacterProfile; theme: OSTheme; themes: ChatTheme[];
 updateCharacter: (patch:Partial<CharacterProfile>)=>void|Promise<void>;
 onSaveBubble:(bubble:ChatTheme)=>void|Promise<void>;
 updateTheme:(patch:Partial<OSTheme>)=>void|Promise<void>;
 onBgUpload:(file:File)=>void; backgroundUrl?:string|null;
 onOpenWorkshop:()=>void; onClose:()=>void; initialTab?:DecorationTab;
}
export default function ChatDecorationPanel({character:char,theme,themes,updateCharacter,updateTheme,onBgUpload,backgroundUrl,onOpenWorkshop,onClose,onSaveBubble,initialTab='layout'}:Props){
 const [tab,setTab]=useState<DecorationTab>(initialTab);
 const [scope,setScope]=useState<'character'|'global'>('character');
 const [collapsed,setCollapsed]=useState(false);
 const [presetBusy,setPresetBusy]=useState(false);
 const [panelOpacity,setPanelOpacity]=useState(100);
 const [confirmAction,setConfirmAction]=useState<'resetPsyche'|'removeBackground'|null>(null);
 useLocalBackHandler(()=>{if(!presetBusy)onClose();return true;}, 20);
 const global=scope==='global';
 const override=char.chatFineTune;
 const customized=override?.enabled===true;
 const characterTheme=resolveDecorationTheme(theme,char);
 const effective=global?theme:{...characterTheme,...mergeChatFineTune(characterTheme,override)};
 const displayedBackground=useBlobRefUrl(global?theme.chatBackground:(char.chatBackground??theme.chatBackground));
 const css=global?theme.chatChromeCustomCss:char.chromeCustomCss;
 const boundSound=parseWhiteboxSound(css);
 const bound=global?!!boundSound:!!char.chatSoundBound||!!boundSound;
 const sound:WhiteboxSound|null=bound?boundSound:((global?theme.chatSound:char.chatSound)||null);
 const setCss=(value:string,reset=false)=>{const patch=decorationCssPatch(value,scope,char,theme,reset);return global?updateTheme(patch):updateCharacter(patch);};
 const changeSound=(value:WhiteboxSound|null)=>{
   if(global) updateTheme(bound?{chatChromeCustomCss:upsertWhiteboxSound(css||'',value),chatSound:undefined}:{chatSound:value||undefined});
   else updateCharacter(bound?{chromeCustomCss:upsertWhiteboxSound(css||'',value),chatSound:undefined}:{chatSound:value||undefined});
 };
 const changeBound=(value:boolean)=>updateCharacter(value
   ?{chromeCustomCss:upsertWhiteboxSound(css||'',sound),chatSound:undefined,chatSoundBound:true}
   :{chromeCustomCss:stripWhiteboxSoundDirective(css||''),chatSound:sound||undefined,chatSoundBound:false});
 const activeBubble=themes.find(t=>t.id===((global?theme.chatDefaultBubbleStyle:char.bubbleStyle||theme.chatDefaultBubbleStyle)||'default'))||themes[0];
 const applyPreset=async(preset:DecorationPreset,parts:DecorationPart[])=>{
   const changes=await decorationPatches(preset,parts,scope,char,theme,'apply',true,activeBubble);
   if(changes.bubble)await onSaveBubble(changes.bubble);
   if(global)await updateTheme(changes.theme);else await updateCharacter(changes.character);
 };
 const switchTab=(next:DecorationTab)=>setTab(next);
 return createPortal(<>
  {collapsed&&<button type="button" className="chat-decoration-return" onClick={()=>setCollapsed(false)}>返回裝扮</button>}
  <aside className={`chat-decoration ${collapsed?'is-collapsed':''}`} aria-label="ChatApp 裝扮" style={{backgroundColor:`rgba(250,249,252,${panelOpacity/100})`}}>
   <header className="chat-decoration-heading">
    <div><small>CHATAPP</small><h2>裝扮</h2></div>
    <label className="chat-decoration-opacity"><span>透明度 <output>{panelOpacity}%</output></span><input type="range" aria-label="面板透明度" min="30" max="100" step="5" value={panelOpacity} style={{['--slider-fill' as string]:`${(panelOpacity-30)/70*100}%`}} onChange={event=>setPanelOpacity(Number(event.target.value))}/></label>
    <div className="chat-decoration-tools"><button type="button" disabled={presetBusy} onClick={()=>setCollapsed(!collapsed)}>{collapsed?'展開':'看效果'}</button><button type="button" disabled={presetBusy} onClick={onClose}>完成</button></div>
   </header>
   {!collapsed&&<>
    <div className="chat-decoration-scope"><span>正在設定</span><div className="chat-decoration-scope-buttons" role="group" aria-label="正在設定"><button type="button" aria-pressed={!global} disabled={presetBusy} onClick={()=>setScope('character')} title={`${char.name}專屬`}>{char.name}專屬</button><button type="button" aria-pressed={global} disabled={presetBusy} onClick={()=>setScope('global')}>全域預設</button></div></div>
    <p className="chat-decoration-summary">{global?'全域修改會影響未單獨定製的聊天。':`佈局${customized?'已单独定制':'跟随全局'} · 氣泡 ${activeBubble?.name||'默认'}`}</p>
    <nav className="chat-decoration-tabs" aria-label="裝扮分類">{tabs.map(item=><button key={item.id} type="button" aria-pressed={tab===item.id} disabled={presetBusy} onClick={()=>switchTab(item.id)}>{item.name}</button>)}</nav>
    <div className="chat-decoration-body" key={tab}>
     {tab==='presets'&&<ChatDecorationPresets onBusyChange={setPresetBusy} target={global?'全局默认':`${char.name}专属`} scope={scope} currentBubble={activeBubble} exportCurrent={name=>exportDecoration(name,theme,global?undefined:char,activeBubble)} onApply={async(preset,parts)=>{await applyPreset(preset,parts);await startBeautyUsage(await decorationSourceKey(preset),global?'chat:global':'chat:'+char.id);}}/>}
     {tab==='layout'&&<>
      <h3>介面與頭像</h3>
      {!global&&<label className="chat-decoration-toggle"><span>為 {char.name} 单独调整布局<small>關閉後跟隨全域，已調好的內容會保留。</small></span><Switch aria-label={`为 ${char.name} 单独调整布局`} checked={customized} onChange={()=>updateCharacter({chatFineTune:{...override,enabled:!customized}})}/></label>}
      {(global||customized)?<ChatLayoutSettings theme={effective} updateTheme={patch=>{
        if(global){void updateTheme(patch);return;}
        const fine=Object.fromEntries(Object.entries(patch).filter(([key])=>(CHAT_FINE_TUNE_KEYS as readonly string[]).includes(key)));
        void updateCharacter({chatAppearance:{...char.chatAppearance,...patch},chatFineTune:{...override,...fine,enabled:true}});
      }}/>:<p className="chat-decoration-note">想一起調整所有聊天，可以在上方切換到「全域預設」。</p>}
      <p className="chat-decoration-note">單換部件後，聊天會使用最後選擇的樣式。</p>
     </>}
     {tab==='bubbles'&&<>
      <h3>氣泡主題</h3>
      {!global&&<button className="chat-decoration-link" onClick={()=>updateCharacter({bubbleStyle:undefined})}>跟隨全域氣泡</button>}
      {<div className="chat-decoration-bubbles">{themes.map(item=><button key={item.id} type="button" aria-pressed={activeBubble?.id===item.id} onClick={()=>global?updateTheme({chatDefaultBubbleStyle:item.id}):updateCharacter({bubbleStyle:item.id})}><span className="chat-decoration-bubble-sample" style={{background:item.user.backgroundColor,color:item.user.textColor,borderRadius:Math.min(item.user.borderRadius,16)}}>你好呀</span><span>{item.name}</span></button>)}</div>}
      <button className="chat-decoration-link" onClick={onOpenWorkshop}>開啟氣泡製作器 →</button>
     </>}
     {tab==='background'&&<>
      <h3>聊天背景</h3>
      {global&&<label className="chat-decoration-field">預設背景底紋<select value={theme.chatBackgroundStyle||'plain'} onChange={e=>updateTheme({chatBackgroundStyle:e.target.value as OSTheme['chatBackgroundStyle']})}>{[['plain','纯色'],['grid','网格'],['paper','纸张'],['mesh','柔光']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}
       {displayedBackground?<img className="chat-decoration-background" src={displayedBackground} alt="目前聊天背景"/>:<p className="chat-decoration-note">目前使用全域背景；可以為這個角色換一張圖片。</p>}
       <label className="chat-decoration-upload">選擇背景圖片<input aria-label="選擇背景圖片" type="file" accept="image/*" onChange={e=>{const f=e.target.files?.[0];if(f){if(global)void putImageBlob(f).then(ref=>updateTheme({chatBackground:ref}));else onBgUpload(f);}e.target.value='';}}/></label>
       {(global?theme.chatBackground:char.chatBackground!==undefined)&&<button className="chat-decoration-link" onClick={()=>setConfirmAction('removeBackground')}>{global?'移除全域背景圖片':'移除专属背景，跟随全局'}</button>}
     </>}
     {tab==='psyche'&&<> {!global&&<button className="chat-decoration-link" onClick={()=>{if(char?.thinkingChainStyle||char?.thinkingChainCustomColors||char?.thinkingChainCustomCss){setConfirmAction('resetPsyche');}else{void updateCharacter({thinkingChainStyle:undefined,thinkingChainCustomColors:undefined,thinkingChainCustomCss:undefined});}}}>跟隨全域心象</button>}<PsycheAppearanceEditor appearance={resolvePsycheAppearance(theme,global?undefined:char)} onChange={patch=>{const next={...resolvePsycheAppearance(theme,global?undefined:char),...patch};if(global)void updateTheme({chatPsyche:next});else void updateCharacter({thinkingChainStyle:next.styleId,thinkingChainCustomColors:{bg:'#1f2937',accent:'#fbbf24',text:'#f1f5f9',...next.customColors},thinkingChainCustomCss:next.customCss||''});}}/></>}
     {tab==='sound'&&<>
      <h3>訊息提示音</h3>
      <WhiteboxSoundEditor key={scope} sound={sound} bound={bound} showBind={!global} onChangeSound={changeSound} onChangeBound={changeBound} hint={global?'未設定專屬提示音的角色會使用這裡的聲音。':'角色的新回覆到達時響一次。不設定則跟隨全域提示音。'}/>
     </>}
     {tab==='css'&&<>
      <h3>白框 CSS <span className="chat-decoration-former">完整聊天樣式</span></h3>
      <p className="chat-decoration-note">{global?'全域 CSS 先應用，再疊加角色 CSS。':char.chatDecorationCssIsolated?'目前使用匯入預設的獨立 CSS，不疊加全域 CSS。':'角色 CSS 疊加在全域之上；原來的預設與分享檔案仍可使用。'}</p>
      <details className="chat-decoration-sources"><summary>檢視生效來源</summary><p>全域 CSS：{theme.chatChromeCustomCss?.trim()?'已設定':'未設定'}<br/>角色 CSS：{char.chromeCustomCss?.trim()?'已設定':'未設定'}<br/>氣泡主題：{activeBubble?.name||'預設'}{activeBubble?.customCss?'（含 CSS）':''}</p></details>
      <fieldset className="min-w-0 border-0 p-0" disabled={presetBusy} aria-busy={presetBusy}>
       <ChromeCssEditor key={scope} value={css||''} onChange={value=>setCss(value)} onSelectPreset={async value=>{
        setPresetBusy(true);
        try{await applyPreset({format:'sullyos-chat-decoration',version:1,name:'白框',parts:{css:value}},['css']);}
        finally{setPresetBusy(false);}
       }}/>
      </fieldset>
     </>}
    </div>
   </>}
  </aside>
  {confirmAction === 'resetPsyche' && (
   <BeautyConfirmDialog
    title="恢復跟隨全域心象？"
    confirm="确认恢复"
    danger
    onClose={() => setConfirmAction(null)}
    onConfirm={async () => {
     await updateCharacter({ thinkingChainStyle: undefined, thinkingChainCustomColors: undefined, thinkingChainCustomCss: undefined });
    }}
   >
    <p>將清除 {char.name} 的專屬心象風格、配色和自訂 CSS，改用全域預設設定。</p>
   </BeautyConfirmDialog>
  )}
  {confirmAction === 'removeBackground' && (
   <BeautyConfirmDialog
    title="移除聊天背景？"
    confirm="确认移除"
    danger
    onClose={() => setConfirmAction(null)}
    onConfirm={async () => {
     await (global ? updateTheme({ chatBackground: undefined }) : updateCharacter({ chatBackground: undefined }));
    }}
   >
    <p>{global ? '全域預設聊天背景圖片將被移除。' : `${char.name} 的專屬背景圖片將被移除，恢復跟隨全域背景。`}</p>
   </BeautyConfirmDialog>
  )}
  {tab==='css'&&<>
   <style>{`#sully-safe-reset{position:fixed!important;top:calc(var(--chrome-top, var(--safe-top,0px)) + 6px)!important;left:50%!important;transform:translateX(-50%)!important;visibility:visible!important;opacity:1!important;pointer-events:auto!important;display:flex!important;z-index:2147483647!important;}`}</style>
   <button id="sully-safe-reset" style={{padding:'7px 12px',borderRadius:20,background:'#272537',color:'#fff',border:'1px solid #fff6',fontSize:11}} onClick={()=>setCss('',true)}>還原{global?'全域':'此角色'} CSS</button>
  </>}
 </>,document.body);
}
