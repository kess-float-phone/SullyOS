import {CollaborationStore} from '../../features/collaboration/store';
import {COLLABORATION_UI_THEMES,validateCollaborationAppearance,type CollaborationAppearance} from '../../features/collaboration/appearance';
import {localizeCssImages} from '../../utils/cssImageAssets';
import {AVATAR_FRAME_TARGETS,hasAvatarFrameCss,hasSplitAvatarFrames,readAvatarFrameSlots,readAvatarFrameTarget,withAvatarFrameTarget,type AvatarFrameTarget} from '../../utils/avatarFrameTarget';
import {createWardrobeUsageReader} from '../../utils/wardrobeUsage';
import {personalAvatarPatch} from '../../utils/chatFineTuneCss';
import {BUILTIN_SOUNDS} from '../../utils/whiteboxSound';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import {MEETING_APPEARANCES} from '../../utils/meetingAppearance';
import {trackBeauty} from '../../utils/beautyAnalytics';
import {migrateLegacyWhiteboxPresets} from '../../utils/legacyWhiteboxPresets';
import {trackEvent} from '../../utils/analytics';
import {BUILTIN_WHITEBOX_PRESETS} from '../../utils/builtinWhitebox';
import {BUILTIN_APPEARANCE_PRESETS,isBuiltinAppearance} from '../../utils/builtinAppearance';
import DecorationGuide from '../chat/DecorationGuide';
import {needsDecorationGuide,finishDecorationGuide} from '../../utils/decorationGuide';
import {useFirstUseGuideStep} from '../../utils/firstUseGuide';
import {SCHEDULE_CARD_PRESETS} from '../../utils/scheduleAppearance';
import {JOURNAL_APPEARANCE_PRESETS} from '../../utils/journalAppearance';
import {belongsInBeautyLibrary,isAppDecoration} from '../../utils/beautyCategories';
import BeautyImportHub from '../share/BeautyImportHub';
import {stampBeautyCss,isCssImportCandidate,readLegacyWhiteboxShare} from '../../utils/beautyCssAttribution';
import {PROFILE_PRESETS} from '../../presets/chat/profilePresets';
import {PSYCHE_STYLE_LIST} from '../../utils/psycheStyleCatalog';
import React, { useEffect, useState, useRef, useMemo, lazy, Suspense } from 'react';
import {createPortal} from 'react-dom';
import {DecorationTrialContext, type ChatDecorationTrial} from '../chat/ChatDecorationTrial';
import { AppID, type CharacterProfile, type AppearancePreset } from '../../types';
import { useOS, DEFAULT_PAPER_APPEARANCE, DEFAULT_WALLPAPER } from '../../context/OSContext';
import { resetChatDecoration } from '../../utils/decorationReset';
import { DB } from '../../utils/db';
import { validateDecoration, type DecorationPart, type DecorationPreset } from '../../utils/chatDecoration';
import { embeddedWhiteboxParts } from '../../utils/whiteboxParts';
import { prepareDecorationApplication } from '../../utils/decorationApplication';
import { downloadBeauty,readBeautyPackage } from '../../utils/beautyShareClient';
import type { BeautyShare } from '../../utils/beautyShareContract';
import { BEAUTY_CATEGORIES, decorationCategories, decorationContents, type BeautyCategory } from '../../utils/beautyCategories';
import { hasBeautyReceiveRequest, clearBeautyReceiveRequest,readBeautyLibraryRequest,clearBeautyLibraryRequest } from '../../utils/beautyNavigation';
import { rememberBeautySource, decorationSourceKey, startBeautyUsage, readBeautyUsage } from '../../utils/beautyUsage';
import BeautyConfirmDialog from '../share/BeautyConfirmDialog';
import WardrobeConfirmAction from './WardrobeConfirmAction';
import Checkbox from '../os/Checkbox';
import {useModalOpenMarker} from '../../utils/modalOpenMarker';
import {readLibraryDecorations,recoverWhiteboxBackground,deleteLibraryDecoration,replaceReceivedDecoration,remixOrigin,type LibraryDecoration} from '../../utils/decorationLibrary';
import BeautySharePanel from '../share/BeautySharePanel';
import BeautyPresetPicker from '../share/BeautyPresetPicker';
import BeautyShareContents,{BeautyContentsDialog,BEAUTY_CHECKBOX_CLASS} from '../share/BeautyShareContents';
import {presetSelectionAnalytics,selectBeautyShareContents,type BeautyShareSelection} from '../../utils/beautyShareContents';
import { BeautyRepoLibrary } from '../share/BeautyRepoInvitation';
import {useBeautyUpdateHints} from '../../hooks/useBeautyUpdateHints';
import BeautyWardrobe, { type WardrobeEntry } from './BeautyWardrobe';
import DecorationDraftEditor from '../chat/DecorationDraftEditor';
import {readDecorationFile,portableDecoration,readBubbleDecoration} from '../../utils/chatDecoration';
import {readDecorationOrigin,writeDecorationOrigin,saveLibraryDecoration,saveLibraryDecorationWithList,saveLibraryDecorationBatch,canEditDecoration,canUpdateDecorationOriginal,importedOrigin,type DecorationOrigin} from '../../utils/decorationLibrary';
import {shareOrDownloadBlob} from '../../utils/shareExport';
import {safeShareFileName,isPng,pngHasShare,extractShareFromPng} from '../../utils/pngShare';
import {snapshotDecoration} from '../../utils/chatDecoration';
import {PRESET_THEMES} from '../chat/ChatConstants';
import {DECORATION_WORKSHOPS,workshopCss,makeWorkshopPreset,projectWorkshopPreset,type DecorationWorkshop} from '../../utils/decorationWorkshop';
import {combineDecorationOrigins,writeDecorationOrigin as writeOrigin} from '../../utils/decorationLibrary';
import './BeautyCatalog.css';
import {packageHas} from '../../utils/iosPackage';
import OverflowRow from '../os/OverflowRow';
const BeautyCatalog=lazy(()=>import('./BeautyCatalog'));
const BubbleMaker=lazy(()=>import('../chat/BubbleMaker'));

const makeAppPreset=(kind:'schedule'|'journal',name:string,appearance:unknown):DecorationPreset=>validateDecoration({format:'sullyos-chat-decoration',version:1,name,parts:{[kind]:appearance||{preset:'original'}}});
const CHAT_PRESETS = 'chat_decoration_presets_v1';
const CAN_SUBMIT_BEAUTY=packageHas('beautySubmission');
interface Props {
  presets: AppearancePreset[];
  onExport: (id: string) => Promise<Blob>;
  onImport: (file: File) => Promise<string>;
  onBusyChange: (busy: boolean) => void;
  onBack?: () => void;
  targetCharacterId?: string;
  onCustomize?: () => void;
  onApplied?: () => void;
  onCollaborationApplied?: (appearance: CollaborationAppearance) => void;
  createDraft?: () => Promise<DecorationPreset>;
  onOpenWorkshop?:()=>void;
  onTrial?: (trial: ChatDecorationTrial) => void; trialActive?: boolean;
  initialMaker?: DecorationWorkshop; initialCategory?: BeautyCategory;
}
export default function BeautyShareChannel({ presets, onExport, onImport, onBusyChange, onBack, targetCharacterId, onCustomize, onApplied, onCollaborationApplied, createDraft, onOpenWorkshop, initialMaker, initialCategory, onTrial, trialActive }: Props) {
  const { characters, activeCharacterId, theme, updateTheme, customIcons, setCustomIcon, deleteAppearancePreset, removeCustomTheme, replaceAppearancePreset, customThemes=[], applyAppearancePreset, addCustomTheme, updateCharacter, setActiveCharacterId, openApp, closeApp } = useOS();
  const libraryContext=targetCharacterId||initialCategory==='date'||initialCategory==='story'||initialCategory==='collaboration'?'chat':'appearance';
  const updateHints=useBeautyUpdateHints();
  const trackedOpen=useRef(false);
  useEffect(()=>{if(!trackedOpen.current){trackedOpen.current=true;trackBeauty('library',libraryContext==='chat'?'chat':'appearance');if(initialMaker)trackBeauty('maker',initialMaker);}},[]);
  const firstGuideActive=useFirstUseGuideStep()!==null;
  const [guideStep,setGuideStep]=useState<number|null>(()=>!initialMaker&&targetCharacterId&&needsDecorationGuide()?0:null);
  const endGuide=()=>{finishDecorationGuide();setGuideStep(null);};
  const [saveCurrent,setSaveCurrent]=useState<{preset:DecorationPreset;key:string}|null>(null);
  const [received, setReceived] = useState<{ kind: 'appearance'; id: string; name: string } | { kind: 'chat-decoration'; preset: DecorationPreset; name: string; builtinSilverHalo?: boolean } | null>(null);
  // 「是否立即应用」是手写的全屏弹窗，打开时同样要压住悬浮球
  useModalOpenMarker(!!received);
  const [target, setTarget] = useState(targetCharacterId || activeCharacterId || characters[0]?.id || '');
  const targetCharacter = characters.find(character => character.id === target);
  const [collaborationAppearance,setCollaborationAppearance]=useState<CollaborationAppearance>();
  useEffect(()=>{let alive=true;CollaborationStore.loadSettings().then(value=>{if(alive)setCollaborationAppearance(validateCollaborationAppearance(value));}).catch(()=>{});return()=>{alive=false;};},[]);
  const applyCollaboration=async(value:CollaborationAppearance)=>{
    const next={...validateCollaborationAppearance(value),customCss:await localizeCssImages(value.customCss)};
    await CollaborationStore.applyAppearance(next);setCollaborationAppearance(next);onCollaborationApplied?.(next);
  };
  const getUsage=useMemo(()=>createWardrobeUsageReader(theme,targetCharacter,[...customThemes,...Object.values(PRESET_THEMES)].find(item=>item.id===(targetCharacter?.bubbleStyle||theme.chatDefaultBubbleStyle||'default'))||PRESET_THEMES.default,customIcons,undefined,collaborationAppearance),[theme,targetCharacter,customThemes,customIcons,collaborationAppearance]);
  const [avatarTarget,setAvatarTarget]=useState<AvatarFrameTarget>('both');
  useEffect(()=>{setApplySelection({});if(received?.kind==='chat-decoration')setAvatarTarget(readAvatarFrameTarget(received.preset.parts.css||''));},[received]);
  const [applyAll,setApplyAll]=useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');
  const [category, setCategory] = useState<BeautyCategory>(()=>initialCategory||initialMaker|| (targetCharacterId?'all':readBeautyLibraryRequest()||'all'));
  const [searchOpen, setSearchOpen] = useState(false);
  const [chosenShareMethod,setShareMethod]=useState<'file'|'image'|'code'>('file');
  // iOS 包不带美化投稿（原因见 docs/ios-package.md）：码分享这一种方式不存在，选到它也按文件分享处理。
  const shareMethod=chosenShareMethod==='code'&&!CAN_SUBMIT_BEAUTY?'file':chosenShareMethod;
  const [shareSource,setShareSource]=useState('');
  const [sharePack,setSharePack]=useState<unknown>(null);
  const [shareSelection,setShareSelection]=useState<BeautyShareSelection>({});
  const [applySelection,setApplySelection]=useState<BeautyShareSelection>({});
  const [exportPick,setExportPick]=useState<WardrobeEntry|null>(null);
  const presetPack=(id:string)=>{const preset=presets.find(item=>item.id===id);return preset&&{type:'sully_appearance_preset',...preset};};
  const [cssDraft,setCssDraft]=useState<{text:string;name:string}|undefined>();
  const [shareCredit,setShareCredit]=useState(()=>{try{return JSON.parse(localStorage.getItem('sully-beauty-author-defaults-v1')||'{}').credit||'';}catch{return '';}});
  const [page, setPage] = useState<'library' | 'receive' | 'submit' | 'mine' | 'catalog'>(() => hasBeautyReceiveRequest() ? 'receive' : 'library');
  useEffect(()=>{clearBeautyReceiveRequest();if(!targetCharacterId)clearBeautyLibraryRequest();}, []);
  const [saved, setSaved] = useState<LibraryDecoration[]>([]);
  const [legacyCss,setLegacyCss]=useState<DecorationPreset[]>([]);
  useEffect(()=>{let alive=true;migrateLegacyWhiteboxPresets(DB).then(list=>{if(alive&&Array.isArray(list))setLegacyCss(list.filter(item=>typeof item.code==='string').map(item=>validateDecoration({format:'sullyos-chat-decoration',version:1,name:item.name||'白框预设',parts:{css:item.code}})));}).catch(()=>setError('無法讀取舊版白框預設'));return()=>{alive=false;};},[]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice,setNotice]=useState('');
  const restoreCategory = async () => {
    setBusy(true); onBusyChange(true); setError('');
    try {
      if (category === 'collaboration') {await applyCollaboration(validateCollaborationAppearance({}));await DB.saveAsset('decoration_global_collaboration','');}
      else if (category === 'story') await updateTheme({ storyAppearance: { preset: 'none' } });
      else if (category === 'date' && targetCharacter) await updateCharacter(targetCharacter.id, { dateAppearance: { preset: 'none' } });
      else if (category === 'schedule') await updateTheme({ scheduleCardAppearance: { preset: 'original', customCss: '' } });
      else if (category === 'journal') await updateTheme({ journalAppearance: { preset: 'original', customCss: '' } });
      else if (category === 'appearance') {
        await updateTheme({ ...DEFAULT_PAPER_APPEARANCE, wallpaper: DEFAULT_WALLPAPER, skin: 'default', darkMode: false, launcherWidgets: {}, desktopDecorations: [], customFont: '', preserveCustomIconOutlines: false, nowPlayingWidgetLight: true });
        for (const id of Object.keys(customIcons)) await setCustomIcon(id, undefined);
      } else if (targetCharacter) {
        const activeBubble = [...customThemes, ...Object.values(PRESET_THEMES)].find(item => item.id === (targetCharacter.bubbleStyle || theme.chatDefaultBubbleStyle || 'default')) || PRESET_THEMES.default;
        const rawSlots = await DB.getAsset('decoration_slots_' + targetCharacter.id);
        const slots: Record<string, string> = rawSlots ? JSON.parse(rawSlots) : {};
        const backgroundSource = slots['whitebox:background'] || slots.css;
        const recovered = category==='background' && targetCharacter.chatWhiteboxBackground===undefined && backgroundSource
          ? await recoverWhiteboxBackground(backgroundSource, [
              ...[...await readLibraryDecorations(), ...legacyCss].map(preset=>()=>preset),
              ...BUILTIN_WHITEBOX_PRESETS.map(item=>item.read),
            ])
          : undefined;
        const reset = resetChatDecoration(category, targetCharacter, theme, activeBubble, recovered);
        if (reset.bubble) {
          await addCustomTheme(reset.bubble);
          await writeDecorationOrigin('bubble-' + reset.bubble.id, remixOrigin(await readDecorationOrigin('bubble-' + activeBubble.id)));
        }
        await updateCharacter(targetCharacter.id, reset.character);
        if (rawSlots) {
          if (category === 'avatar') { delete slots['css:avatar']; delete slots['css:avatar:user']; delete slots['css:avatar:ai']; }
          else if (category === 'background') {
            delete slots.background; delete slots['css:background'];
            if (backgroundSource && (recovered || slots['whitebox:background']) && reset.character.chatWhiteboxBackground) {
              slots['whitebox:background']=backgroundSource;
              slots.background=backgroundSource;
              if(reset.character.chatWhiteboxBackground.css)slots['css:background']=backgroundSource;
            }
          }
          else if (category === 'whitebox') { delete slots['whitebox:background']; delete slots['css']; delete slots['layout']; delete slots['css:avatar']; delete slots['css:avatar:user']; delete slots['css:avatar:ai']; delete slots['css:background']; }
          else delete slots[category];
          await DB.saveAsset('decoration_slots_' + targetCharacter.id, JSON.stringify(slots));
          if (!Object.keys(slots).length) await DB.saveAsset('decoration_applied_' + targetCharacter.id, '');
        } else if (category === 'whitebox') {
          await DB.saveAsset('decoration_applied_' + targetCharacter.id, '');
        }
      }
      setNotice(category === 'avatar' ? '已移除這位角色的頭像框' : '已還原這個分類的預設樣式');
    } catch(error) { setError(error instanceof Error ? error.message : '無法還原裝扮'); }
    finally { setBusy(false); onBusyChange(false); }
  };
  const [restoreConfirm,setRestoreConfirm]=useState(false);
  const [deleteEntry,setDeleteEntry]=useState<WardrobeEntry|null>(null);
  const [updateEntry,setUpdateEntry]=useState<{entry:WardrobeEntry;share:BeautyShare;previous:string}|null>(null);
  const [desktopEdit,setDesktopEdit]=useState<{entry:WardrobeEntry;name:string;origin:DecorationOrigin;useCurrent:boolean}|null>(null);
  const [draft,setDraft]=useState<{preset:DecorationPreset;origin:DecorationOrigin;initialOrigins?:Record<string,DecorationOrigin>;originalKey?:string;originalEntryId?:string;maker?:DecorationWorkshop}|null>(()=>initialMaker?{preset:makeWorkshopPreset(initialMaker),origin:{kind:'self'},maker:initialMaker}:null);
  const openMaker=(kind:DecorationWorkshop)=>{trackBeauty('maker',kind);setDraft({preset:makeWorkshopPreset(kind),origin:{kind:'self'},maker:kind});};
  const refreshSaved=async()=>setSaved(await readLibraryDecorations());
  const editEntry=async(entry:WardrobeEntry)=>{
    setBusy(true);onBusyChange(true);setError('');
    try{const key=await entry.attributionKey();const origin=await readDecorationOrigin(key);if(!canEditDecoration(origin))throw Error('作者禁止二改，这份作品已锁定编辑');if(entry.kind==='appearance'){setDesktopEdit({entry,name:entry.name,origin,useCurrent:false});return;}const preset=validateDecoration(await (entry.readLocal || entry.read)());const categories=decorationCategories(preset).filter(item=>item!=='chat');const maker=(categories.length===1?categories[0]:'whitebox') as DecorationWorkshop;setDraft({preset:projectWorkshopPreset(preset,maker),origin,originalKey:entry.id.startsWith('local-chat-')?key:undefined,originalEntryId:entry.id,maker});}
    catch(e){setError(e instanceof Error?e.message:'無法開啟編輯');}finally{setBusy(false);onBusyChange(false);}
  };
  const customize=async()=>{setBusy(true);setError('');try{
    if(!targetCharacter)throw Error('请先选择角色');
    const key=await DB.getAsset('decoration_applied_'+target);
    const slots=await DB.getAsset('decoration_slots_'+target);
    const parsedSlots:Record<string,string>|null=slots?JSON.parse(slots):null;
    const slotOrigins:Record<string,DecorationOrigin>|undefined=parsedSlots?Object.fromEntries(await Promise.all(Object.entries(parsedSlots).flatMap(([slotKey,sourceKey])=>{
      if(slotKey==='whitebox:background')return [];
      const mappedKeys=slotKey==='css:avatar'?['avatar:user','avatar:ai']:slotKey.startsWith('css:avatar:')?['avatar:'+slotKey.slice(11)]:slotKey==='css:background'?['background:css']:[slotKey];
      return mappedKeys.map(async mapped=>[mapped,await readDecorationOrigin(sourceKey)] as const);
    }))):undefined;
    const origin:DecorationOrigin=slotOrigins!==undefined?combineDecorationOrigins(Object.values(slotOrigins)):key?await readDecorationOrigin(key):{kind:'self'};
    const bubbleId=targetCharacter.bubbleStyle||theme.chatDefaultBubbleStyle||'default';
    const preset=await snapshotDecoration(`${targetCharacter.name}的搭配`,theme,targetCharacter,customThemes.find(item=>item.id===bubbleId)||PRESET_THEMES[bubbleId]||PRESET_THEMES.default);
    setDraft({preset,origin,initialOrigins:slotOrigins});if(guideStep!==null)setGuideStep(2);
  }catch(e){setError(e instanceof Error?e.message:'無法建立草稿');}finally{setBusy(false);}};
  const importFile=async(file:File)=>{setBusy(true);onBusyChange(true);setError('');setApplyAll(false);setApplyError('');try{
    if(file.size>40*1024*1024)throw Error('檔案超過 40 MB，請縮小檔案後再試一次。');
    const bytes=new Uint8Array(await file.arrayBuffer());
    const pngPackage=isPng(bytes)&&pngHasShare(bytes)?extractShareFromPng(bytes):null;
    if(pngPackage?.metadata.kind==='appearance'){const id=await onImport(new File([new Uint8Array(pngPackage.payload)],pngPackage.metadata.fileName,{type:pngPackage.metadata.mimeType}));setReceived({kind:'appearance',id,name:pngPackage.metadata.title});trackBeauty('import','image');return;}
    const cssText=pngPackage?new TextDecoder().decode(pngPackage.payload):/\.(css|txt)$/i.test(file.name)?await file.text():null;
    if(cssText&&isCssImportCandidate(cssText)){setCssDraft({text:cssText,name:pngPackage?.metadata.title||file.name.replace(/\.[^.]+$/,'')});setPage('receive');return;}
    const legacyText=pngPackage?new TextDecoder().decode(pngPackage.payload):/\.(json|txt|css)$/i.test(file.name)?await file.text():null;
    if(legacyText&&readLegacyWhiteboxShare(legacyText)){setCssDraft({text:legacyText,name:'旧版白框合集'});setPage('receive');return;}
    const desktopJson=/\.json$/i.test(file.name)&&JSON.parse(await file.text())?.type==='sully_appearance_preset';
    if(/\.zip$/i.test(file.name)||desktopJson){const id=await onImport(file);setReceived({kind:'appearance',id,name:file.name});trackBeauty('import','file');return;}
    const item=await readDecorationFile(file);
    const preset=item.kind==='preset'?item.preset:{format:'sullyos-chat-decoration' as const,version:1 as const,name:item.name,parts:{background:{image:item.image,style:'plain' as const}}};
    let origin:DecorationOrigin={kind:'imported'};if(pngPackage||/\.json$/i.test(file.name)){try{origin=importedOrigin(JSON.parse(pngPackage?new TextDecoder().decode(pngPackage.payload):await file.text()));}catch{/* Legacy CSS share images have no structured permissions. */}}
    await saveLibraryDecoration(preset,origin);await refreshSaved();setReceived({kind:'chat-decoration',preset,name:preset.name});trackBeauty('import',pngPackage?'image':'file');
  }catch(e){setError(e instanceof Error?e.message:'匯入失敗');}finally{setBusy(false);onBusyChange(false);}};
  const exportEntry=async(entry:WardrobeEntry,image=false,cssOnly=false,selection:BeautyShareSelection={})=>{setBusy(true);onBusyChange(true);setError('');try{
    const origin=await readDecorationOrigin(await entry.attributionKey());
    if(origin.allowRedistribute===false)throw Error('作者不允許轉分享，無法匯出這份作品。');
    const credit=origin.credit||shareCredit.trim();if(!credit)throw Error('請先填寫分享署名。');
    const publicOrigin={kind:origin.kind,credit,allowRemix:origin.allowRemix,allowRedistribute:origin.allowRedistribute};
    let content:Blob|string;let extension='.json';
    if(cssOnly){const preset=validateDecoration(await entry.read());const category=(entry.categories?.filter(c=>c!=='chat')[0]||'whitebox') as DecorationWorkshop;
      const css=workshopCss(preset,category);
      if(!css?.trim())throw Error('這份裝扮無法單獨複製 CSS，請改用檔案或圖片分享。');
      await navigator.clipboard.writeText(stampBeautyCss(css,{...publicOrigin,name:entry.name,category,...(category==='date'||category==='story'?{readingPreset:preset.parts[category]?.preset}:{})}));setNotice('已複製含作者署名的 CSS。若要分享完整素材，請改用檔案分享。');trackBeauty('share','css');return;
    }
    if(entry.kind==='appearance'){const {default:JSZip}=await import('jszip');const zip=await JSZip.loadAsync(await onExport(entry.id));const presetFile=zip.file('preset.json');if(!presetFile)throw Error('主題檔案缺少預設資料。');const data=selectBeautyShareContents(JSON.parse(await presetFile.async('string')),selection);zip.file('preset.json',JSON.stringify({...data,beautyOrigin:publicOrigin}));content=await zip.generateAsync({type:'blob'});extension='.zip';trackEvent('按内容导出外观预设',presetSelectionAnalytics(presetPack(entry.id),selection,'share'));}
    else content=JSON.stringify({...await portableDecoration(validateDecoration(selectBeautyShareContents(await entry.read(),selection))),beautyOrigin:publicOrigin},null,2);
    trackBeauty('share',image?'image':'file');
    await shareOrDownloadBlob({blob:typeof content==='string'?new Blob([content],{type:'application/json'}):content,fileName:safeShareFileName(entry.name)+extension,...(image?{card:{kind:entry.kind==='appearance'?'appearance' as const:'chat-decoration' as const,title:entry.name,author:credit,restrictions:origin.allowRemix===false?'禁止二改':undefined}}:{})});
  }catch(e){setError(e instanceof Error?e.message:'匯出失敗');}finally{setBusy(false);onBusyChange(false);}};
  useEffect(() => {
    let alive = true;
    readLibraryDecorations().then(list=>{if(alive)setSaved(list);}).catch(() => { if (alive) setError('無法讀取裝扮預設，請重新開啟這一頁。'); });
    return () => { alive = false; };
  }, []);
  const saveReceivedShare = async (data: unknown, share: BeautyShare) => {
    if (share.kind === 'appearance') {
      const id = await onImport(new File([JSON.stringify(data)], 'beauty-preset.json', { type: 'application/json' }));
      await rememberBeautySource(id, share);
      return { kind: 'appearance' as const, id, name: (data as AppearancePreset).name };
    }
    const preset = validateDecoration(data);
    const {list} = await saveLibraryDecorationWithList(preset, {kind:'imported', share});
    setSaved(list);
    return { kind: 'chat-decoration' as const, preset, name: preset.name };
  };
  const receive = async (data: unknown, share: BeautyShare) => {
    const item = await saveReceivedShare(data, share);
    setApplyError('');
    setCategory(item.kind === 'appearance' && !targetCharacterId ? 'appearance' : 'all');
    if (item.kind === 'chat-decoration') setApplyAll(false);
    setReceived(item);
  };
  const collectFromCatalog = async (data: unknown, share: BeautyShare) => {
    await saveReceivedShare(data, share);
    trackBeauty('import', 'catalog');
  };
  const prepareForCharacters = async (preset: DecorationPreset, targets: CharacterProfile[], origin: DecorationOrigin, mode: 'trial'|'apply') => {
    // The wardrobe lists layout-only skins as whiteboxes. An omitted stylesheet there means an empty one.
    const appliedPreset=preset.parts.layout&&preset.parts.css===undefined?{...preset,parts:{...preset.parts,css:''}}:preset;
    const parts = Object.keys(appliedPreset.parts) as DecorationPart[];
    const available = [...customThemes,...Object.values(PRESET_THEMES)];
    const result=await prepareDecorationApplication(appliedPreset,parts,targets,theme,available,origin,
      id=>customThemes.some(b=>b.id===id)?readDecorationOrigin('bubble-'+id):Promise.resolve({kind:'builtin'}),mode);
    return {...result,appliedPreset};
  };
  const applyToCharacters = async (preset: DecorationPreset, targets: CharacterProfile[], origin: DecorationOrigin, frameTarget: AvatarFrameTarget) => {
    const visual=hasAvatarFrameCss(preset)&&!hasSplitAvatarFrames(preset)?withAvatarFrameTarget(preset,frameTarget):preset;
    const key=await decorationSourceKey(preset);
    const {appliedPreset,prepared,bubbles,bubbleOrigins}=await prepareForCharacters(visual,targets,origin,'apply');
    const parts=Object.keys(appliedPreset.parts) as DecorationPart[];
    for(const bubble of bubbles){await addCustomTheme(bubble);await writeDecorationOrigin('bubble-'+bubble.id,bubbleOrigins.get(bubble.id)||origin);}
    for(const {character,changes} of prepared){
      await updateCharacter(character.id,changes.character);
      await DB.saveAsset('decoration_applied_'+character.id,key);
      const rawSlots=await DB.getAsset('decoration_slots_'+character.id);
      const slots:Record<string,string>=rawSlots?JSON.parse(rawSlots):{};
      if(!slots['whitebox:background'] && slots.css && (slots.background===slots.css || slots['css:background']===slots.css)) {
        slots['whitebox:background']=slots.css;
      }
      const css=appliedPreset.parts.css;
      const componentBlocks=css?[...css.matchAll(/\/\* sully-composer:(avatar|background) \*\/[\s\S]*?\/\* end-sully-composer:\1 \*\//g)]:[];
      const extraCss=css?css.replace(/\/\* sully-composer:(avatar|background) \*\/[\s\S]*?\/\* end-sully-composer:\1 \*\//g,'').trim():'';
      const isFullOutfit=Boolean(appliedPreset.parts.layout||extraCss||Object.keys(appliedPreset.parts).filter(k=>k!=='css').length>1);
      const componentOnly=!isFullOutfit&&componentBlocks.length>0;
      if(isFullOutfit && css!==undefined){
        const remaining=embeddedWhiteboxParts(changes.character.chromeCustomCss||'');
        delete slots.layout;
        if(changes.character.chatWhiteboxBackground===null){
          if(slots.background===slots['whitebox:background'])delete slots.background;
          delete slots['whitebox:background'];
        }
        if(!remaining.has('background'))delete slots['css:background'];
        for(const side of ['user','ai'] as const)if(!remaining.has(`avatar:${side}`))delete slots['css:avatar:'+side];
        if(!remaining.has('avatar:user')&&!remaining.has('avatar:ai'))delete slots['css:avatar'];
        if(slots.bubbles){
          const previousBubble=customThemes.find(b=>b.id===(character.bubbleStyle||theme.chatDefaultBubbleStyle));
          for(const side of ['user','ai'] as const){
            if(previousBubble?.[side].avatarDecoration&&!remaining.has(`avatar:${side}`)&&!appliedPreset.parts.bubbles?.[side].avatarDecoration)slots['css:avatar:'+side]=slots.bubbles;
          }
          delete slots.bubbles;
        }
      }
      if(isFullOutfit && (appliedPreset.parts.background || embeddedWhiteboxParts(css||'').has('background')))slots['whitebox:background']=key;
      for(const part of parts){
        if(part==='css'&&componentOnly){
          if(componentBlocks.some(block=>block[1]==='background'))slots['css:background']=key;
          if(componentBlocks.some(block=>block[1]==='avatar')){
            const frameSlots=readAvatarFrameSlots(css!);
            if(frameSlots.shared){
              slots['css:avatar:user']=key;slots['css:avatar:ai']=key;delete slots['css:avatar'];
            }else{
              // Migrate any legacy shared slot before overwriting only one side so the other side's attribution survives.
              if(slots['css:avatar']){slots['css:avatar:user']??=slots['css:avatar'];slots['css:avatar:ai']??=slots['css:avatar'];delete slots['css:avatar'];}
              if(frameSlots.user)slots['css:avatar:user']=key;
              if(frameSlots.ai)slots['css:avatar:ai']=key;
            }
          }
        }else{
          slots[part]=key;
          if(part==='css'){
            const owned=embeddedWhiteboxParts(css||'');
            if(slots['css:avatar']){
              for(const side of ['user','ai'])slots['css:avatar:'+side]??=slots['css:avatar'];
              delete slots['css:avatar'];
            }
            if(appliedPreset.parts.layout && appliedPreset.parts.bubbles && componentBlocks.some(block=>block[1]==='avatar')){
              delete slots['css:avatar:user'];delete slots['css:avatar:ai'];
            }
            for(const part of owned){
              if(part.startsWith('avatar:'))slots['css:'+part]=key;
              else if(part==='background'){slots['css:background']=key;slots.background=key;}
              else slots[part]=key;
            }
          }
          if(part==='background'&&!componentBlocks.some(block=>block[1]==='background')&&!embeddedWhiteboxParts(css||'').has('background'))delete slots['css:background'];
          if(part==='bubbles'&&!appliedPreset.parts.css&&!appliedPreset.parts.layout&&appliedPreset.parts.bubbles){
            for(const side of ['user','ai'] as const)if(appliedPreset.parts.bubbles[side].avatarDecoration){
              if(slots['css:avatar']){slots['css:avatar:user']??=slots['css:avatar'];slots['css:avatar:ai']??=slots['css:avatar'];delete slots['css:avatar'];}
              delete slots['css:avatar:'+side];
            }
          }
        }
      }
      await DB.saveAsset('decoration_slots_'+character.id,JSON.stringify(slots));
      await startBeautyUsage(key,'chat:'+character.id);
    }
  };
  const live = useRef({characters,applyToCharacters});
  live.current = {characters,applyToCharacters};
  const mounted = useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const startTrial = async (preset: DecorationPreset, origin: DecorationOrigin, beforeCommit?: () => Promise<void>) => {
    if (!onTrial || !targetCharacter) throw Error('请选择试用角色');
    const frameTarget = readAvatarFrameTarget(preset.parts.css || '');
    const visual = hasAvatarFrameCss(preset)&&!hasSplitAvatarFrames(preset)?withAvatarFrameTarget(preset,frameTarget):preset;
    const {prepared,bubbles} = await prepareForCharacters(visual,[targetCharacter],origin,'trial');
    if (!mounted.current) return;
    const patch = prepared[0].changes.character;
    onTrial({characterId:targetCharacter.id,patch,bubble:bubbles.find(b=>b.id===patch.bubbleStyle),showProfile:!!preset.parts.profile && Object.keys(preset.parts).length===1,
      commit: async () => {
        await beforeCommit?.();
        const character = live.current.characters.find(item=>item.id===targetCharacter.id);
        if (!character || !mounted.current) throw Error('试用角色已切换，请重新打开预览');
        await writeDecorationOrigin(await decorationSourceKey(preset),origin);
        await live.current.applyToCharacters(preset,[character],origin,frameTarget);
        trackBeauty('apply','chat');
      }});
  };
  const trialContext = onTrial ? {active:!!trialActive,start:startTrial} : null;
  const applyReceived = async () => {
    if (!received || applying) return;
    setApplying(true); onBusyChange(true); setApplyError('');
    try {
      if (received.kind === 'appearance') {
        const pack=presetPack(received.id);
        await applyAppearancePreset(received.id,applySelection);
        trackEvent('按内容应用外观预设',presetSelectionAnalytics(pack,applySelection,'apply'));
        onApplied?.();
        closeApp();
      } else if(received.preset.parts.collaboration){
        await applyCollaboration(received.preset.parts.collaboration);
        const key=await decorationSourceKey(received.preset);await DB.saveAsset('decoration_global_collaboration',key);await startBeautyUsage(key,'collaboration');
        setNotice('已應用到協同工作，所有協同視窗共用此外觀');
      } else if(received.preset.parts.story){
        await updateTheme({storyAppearance:{...received.preset.parts.story,name:received.name}});
        setNotice('已應用劇情介面美化');
      } else if(isAppDecoration(received.preset)){
        const p=validateDecoration(received.preset).parts;await updateTheme({...p.schedule?{scheduleCardAppearance:p.schedule}:{},...p.journal?{journalAppearance:p.journal}:{}});
        const key=await decorationSourceKey(received.preset);for(const part of ['schedule','journal'] as const)if(p[part]){await DB.saveAsset('decoration_global_'+part,key);await startBeautyUsage(key,'appearance:'+part);}setNotice('已同步全域性 App 樣式，內容保持不變');
      } else {
        const targets=applyAll?characters:characters.filter(item=>item.id===target);
        if (!targets.length) throw Error('请选择要应用的角色');
        const origin=await readDecorationOrigin(await decorationSourceKey(received.preset));
        await applyToCharacters(received.preset,targets,origin,avatarTarget);
        setNotice(applyAll?`已應用到全部 ${targets.length} 個角色`:`已應用給 ${targets[0].name}`);
      }
      if (received.kind === 'chat-decoration' && received.builtinSilverHalo) trackEvent('应用内置银晕白框');
      trackBeauty('apply',received.kind==='appearance'?'appearance':received.preset.parts.collaboration?'collaboration':isAppDecoration(received.preset)?(received.preset.parts.schedule?'schedule':'journal'):'chat');
      setReceived(null);
    } catch (error) { setApplyError(error instanceof Error ? error.message : '套用失敗，請重試'); }
    finally { setApplying(false); onBusyChange(false); }
  };
  const entries: (WardrobeEntry & { categories: BeautyCategory[] })[] = [
    ...presets.map(preset => ({ id: preset.id, bindingId:preset.id, name: preset.name, kind: 'appearance' as const, categories: ['appearance'] as BeautyCategory[], contents: '作者保存的桌面主题与搭配', revision: preset, attributionKey: async () => preset.id, read: async () => readBeautyPackage(new File([await onExport(preset.id)], 'preset.zip'), 'appearance') })),
    ...saved.map(preset => ({ id:preset._libraryId,bindingId:preset._libraryId, name: preset.name, kind: 'chat-decoration' as const, categories: decorationCategories(preset), contents: decorationContents(preset), revision: preset, attributionKey: async () => preset._libraryId, readLocal: async()=>preset, read: async()=>portableDecoration(preset), readCurrent: async () => {const latest=(await readLibraryDecorations()).find(item=>item._libraryId===preset._libraryId);if(!latest)throw Error('原裝扮已刪除');return portableDecoration(latest);} })),
    ...legacyCss.map((preset,index)=>({id:`legacy-${index}`,name:preset.name,kind:'chat-decoration' as const,categories:decorationCategories(preset),contents:decorationContents(preset),revision:preset,attributionKey:()=>decorationSourceKey(preset),read:async()=>preset})),
    ...customThemes.map(bubbles=>({id:'bubble-'+bubbles.id,bindingId:'bubble-'+bubbles.id,name:bubbles.name,kind:'chat-decoration' as const,categories:['bubbles'] as BeautyCategory[],contents:'聊天氣泡',revision:bubbles,attributionKey:async()=>'bubble-'+bubbles.id,read:()=>readBubbleDecoration(bubbles)})),
  ];
  const builtinWhitebox: WardrobeEntry[] = BUILTIN_WHITEBOX_PRESETS.map(item=>({id:item.id,name:item.name,kind:'chat-decoration',categories:['chat','whitebox'],contents:'完整聊天裝扮 · 佈局、氣泡、背景與心象',attributionKey:async()=>'',read:async()=>item.read()}));
  const builtinBubbles: WardrobeEntry[] = Object.values(PRESET_THEMES).map(bubbles=>({id:'builtin-bubble-'+bubbles.id,name:bubbles.name,kind:'chat-decoration',categories:['bubbles'],contents:'聊天氣泡',attributionKey:async()=>'',read:async()=>validateDecoration({format:'sullyos-chat-decoration',version:1,name:bubbles.name,parts:{bubbles:structuredClone(bubbles)}})}));
  const builtinSounds:WardrobeEntry[]=[{src:'none',label:'靜音（預設）'},...Object.entries(BUILTIN_SOUNDS).map(([src,item])=>({src,label:item.label}))].map(item=>({id:'builtin-sound-'+item.src,name:item.label,kind:'chat-decoration',categories:['sound'],contents:'訊息提示音',attributionKey:async()=>'',read:async()=>validateDecoration({format:'sullyos-chat-decoration',version:1,name:item.label,parts:{sound:{src:item.src,volume:.6}}})}));
  const builtinAppearance: WardrobeEntry[] = BUILTIN_APPEARANCE_PRESETS.map(item=>({id:item.id,name:item.name,kind:'appearance',categories:['appearance'],contents:'紫色星光桌布、桌面圖示與小元件，含彼方和熱點圖示',attributionKey:async()=>'',read:async()=>structuredClone(item)}));
  const builtinProfiles: WardrobeEntry[] = PROFILE_PRESETS.map(({id,name,customCss})=>({id:'profile-'+id,name,kind:'chat-decoration',categories:['profile'],contents:'角色名片',attributionKey:async()=>'',read:async()=>validateDecoration({format:'sullyos-chat-decoration',version:1,name,parts:{profile:{customCss}}})}));
  const builtinPsyche: WardrobeEntry[] = PSYCHE_STYLE_LIST.filter(style=>style.id!=='custom').map(style=>({id:'psyche-'+style.id,name:style.name,kind:'chat-decoration',categories:['psyche'],contents:style.sub,attributionKey:async()=>'',read:async()=>({format:'sullyos-chat-decoration',version:1,name:style.name,parts:{psyche:{styleId:style.id,customCss:''}}})}));
  const libraryEntries = entries;
  const outfitIds=new Set(saved.filter(p=>p._collection==='outfit').map(p=>p._libraryId));
  const outfitEntries=entries.filter(entry=>outfitIds.has(entry.id));
  const browsingEntries=entries.filter(entry=>!outfitIds.has(entry.id)&&belongsInBeautyLibrary(entry.categories,libraryContext));
  const builtinCollaborations:WardrobeEntry[]=COLLABORATION_UI_THEMES.map(item=>({id:'collaboration-'+item.id,name:item.label,kind:'chat-decoration',categories:['collaboration'],contents:item.caption,attributionKey:async()=>'',read:async()=>({format:'sullyos-chat-decoration',version:1,name:item.label,parts:{collaboration:validateCollaborationAppearance({uiTheme:item.id})}})}));
  const builtinMeetings:WardrobeEntry[]=(['date','story'] as const).flatMap(kind=>MEETING_APPEARANCES.filter(item=>item.id!=='none').map(item=>({id:kind+'-'+item.id,name:item.name,kind:'chat-decoration' as const,categories:[kind],contents:item.description,attributionKey:async()=>'',read:async()=>validateDecoration({format:'sullyos-chat-decoration',version:1,name:item.name,parts:{[kind]:{preset:item.id}}})})));
  const builtinApps:WardrobeEntry[]=[...SCHEDULE_CARD_PRESETS.map(item=>({id:'schedule-'+item.id,name:item.name,kind:'chat-decoration' as const,categories:['schedule'] as BeautyCategory[],contents:'日程表（全域）',attributionKey:async()=>'',read:async()=>makeAppPreset('schedule',item.name,{preset:item.id})})),...JOURNAL_APPEARANCE_PRESETS.map(item=>({id:'journal-'+item.id,name:item.name,kind:'chat-decoration' as const,categories:['journal'] as BeautyCategory[],contents:'交換日記',attributionKey:async()=>'',read:async()=>makeAppPreset('journal',item.name,{preset:item.id})}))];
  const visibleEntries = browsingEntries.filter(entry => category === 'all' || entry.categories.includes(category));
  const shareEntry=libraryEntries.find(entry=>entry.id===shareSource);
  const applyLocal = async (entry: WardrobeEntry) => {
    // 本机存的外观预设先进确认框勾选要换上的内容；内置主题只盖桌面样式、其余本来就沿用本机的，直接应用
    if (entry.kind === 'appearance' && !isBuiltinAppearance(entry.id)) { setReceived({kind:'appearance',id:entry.id,name:entry.name}); return; }
    setBusy(true); onBusyChange(true); setError('');
    try {
      if (entry.kind === 'appearance') { await applyAppearancePreset(entry.id); trackBeauty('apply','appearance'); closeApp(); }
      else {
        const preset = validateDecoration(await (entry.readLocal || entry.read)());
        if(entry.attributionKey){
          const sourceKey=await entry.attributionKey();
          const presetKey=await decorationSourceKey(preset);
          if(sourceKey!==presetKey)await writeDecorationOrigin(presetKey,await readDecorationOrigin(sourceKey));
        }
        setApplyError('');setApplyAll(false);
        setReceived({ kind: 'chat-decoration', preset, name: preset.name, builtinSilverHalo: builtinWhitebox.includes(entry) && entry.id === 'builtin-silver-halo' });
      }
    } catch (e) { setError(e instanceof Error ? e.message : '套用失敗，請重試'); }
    finally { setBusy(false); onBusyChange(false); }
  };
  const checkUpdate=async(entry:WardrobeEntry)=>{setBusy(true);onBusyChange(true);setError('');setNotice('');try{
    const origin=await readDecorationOrigin(await entry.attributionKey());
    if(origin.kind!=='imported'||!origin.share)throw Error('只有用分享碼匯入的原始作品才能檢查更新。');
    if(!entry.kind)throw Error('更新来源不匹配');
    const share=await updateHints.check(origin.share.code,entry.kind,true);
    if(share.revision===origin.share.revision){setNotice('已經是最新審核通過的版本。');return;}
    setUpdateEntry({entry,share,previous:origin.share.revision});
  }catch(e){setError(e instanceof Error?e.message:'無法檢查更新');}finally{setBusy(false);onBusyChange(false);}};
  const removeEntry=async(entry:WardrobeEntry)=>{
    if(entry.kind==='appearance')await deleteAppearancePreset(entry.id);
    else if(saved.some(item=>item._libraryId===entry.id)){await deleteLibraryDecoration(entry.id);await refreshSaved();}
    else if(entry.id.startsWith('bubble-'))await removeCustomTheme(entry.id.slice(7));
    else if(entry.id.startsWith('legacy-')){
      const index=Number(entry.id.slice(7));const raw=await DB.getAssetRaw('chrome_css_presets');
      const list=Array.isArray(raw)?raw:JSON.parse(localStorage.getItem('sully_chrome_css_presets_v1')||'[]');
      const valid=list.filter((item:any)=>typeof item.code==='string');const old=valid[index];
      if(!old||old.code!==validateDecoration(await entry.read()).parts.css)throw Error('預設清單已變更，請重新開啟後再刪除。');
      const next=list.filter((item:any)=>item!==old);await DB.saveAssetRaw('chrome_css_presets',next);localStorage.setItem('sully_chrome_css_presets_v1',JSON.stringify(next));setLegacyCss(items=>items.filter((_,i)=>i!==index));
    } else throw Error('找不到這份收藏，請重新開啟裝扮清單。');
    setNotice('已從本機收藏刪除。');
  };
  const goBack = () => {
    if (busy || applying) return;
    if (restoreConfirm) { setRestoreConfirm(false); return; }
    if (deleteEntry) { setDeleteEntry(null); return; }
    if (updateEntry) { setUpdateEntry(null); return; }
    if (desktopEdit) { setDesktopEdit(null); return; }
    if (saveCurrent) { setSaveCurrent(null); return; }
    if (received) { setReceived(null); return; }
    if (draft) { setDraft(null); if (guideStep === 2 || guideStep === 3) setGuideStep(4); return; }
    if (searchOpen) { setSearchOpen(false); return; }
    if (page !== 'library') { setPage('library'); if (guideStep === 5 || guideStep === 7) setGuideStep(6); return; }
    (onBack || closeApp)();
  };
  useLocalBackHandler(() => { goBack(); return true; }, 20);
  if(page==='catalog')return <DecorationTrialContext.Provider value={trialContext}><Suspense fallback={<p role="status" className="text-slate-700 p-4">正在開啟裝扮庫…</p>}><BeautyCatalog initialCategory={category} onBack={()=>setPage('library')} onReceive={collectFromCatalog}/></Suspense></DecorationTrialContext.Provider>;
  return <DecorationTrialContext.Provider value={trialContext}><div className="beauty-wardrobe">
    <div className="wardrobe-navigation">
      <header className="wardrobe-topline">
        <button className="wardrobe-back" disabled={busy || applying} aria-label={page === 'library' ? initialCategory==='collaboration' ? '返回協同設定' : targetCharacterId ? '返回聊天' : '返回外觀設定' : '返回我的裝扮'} onClick={goBack}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 4-8 8 8 8"/></svg></button>
        <h2>{page === 'library' ? (initialCategory==='collaboration'?'協同工作裝扮':libraryContext==='chat'?'聊天裝扮':'外觀裝扮') : page==='receive'?'匯入裝扮':'分享裝扮'}</h2>
        <div className="wardrobe-header-actions">{page==='library'&&<><button disabled={busy} aria-label="搜尋本機裝扮" onClick={() => { setPage('library'); setSearchOpen(v => !v); }}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/></svg></button>{targetCharacterId&&<button disabled={busy||!targetCharacter} data-dress-guide="mine" aria-label="我 · 目前搭配" onClick={()=>void customize()}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M3 21v-2c0-4 4-6 9-6s9 2 9 6v2z"/></svg></button>}</>}</div>
      </header>
      {page === 'library' && <OverflowRow className="wardrobe-categories" aria-label="按用途瀏覽本機裝扮">
        {BEAUTY_CATEGORIES.filter(([value]) => value==='all'||(value!=='chat'&&belongsInBeautyLibrary([value],libraryContext))).map(([value, label]) => <button key={value} disabled={busy} aria-pressed={category === value} onClick={e => { setCategory(value); e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); }}>{label}</button>)}
      </OverflowRow>}
    </div>
    <div className="wardrobe-content">
    {page==='library'&&targetCharacterId&&<div className="wardrobe-character-context"><label>目前角色：<select aria-label="目前角色" disabled={busy||applying} value={target} onChange={e=>{setTarget(e.target.value);setNotice('');}}>{!characters.length&&<option value="">暫無角色</option>}{characters.map(character=><option key={character.id} value={character.id}>{character.name}</option>)}</select></label></div>}
    {page==='library'&&libraryContext==='chat'&&<button className="wardrobe-catalog-entry" disabled={busy} onClick={()=>{setGuideStep(null);setPage('catalog');}}><span>裝扮庫 <small>測試版</small></span><span aria-hidden="true">↗</span></button>}
    {page === 'library' && <div className="wardrobe-entrypoints">
      <button data-dress-guide="import" disabled={busy} onClick={() => {setPage('receive');if(guideStep!==null)setGuideStep(5);}}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5M8 8h8v8H8z"/></svg><span>匯入裝扮</span><small>›</small></button>
      <button data-dress-guide="share" disabled={busy} onClick={() => {setPage('mine');if(guideStep!==null)setGuideStep(7);}}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M5 14v6h14v-6"/></svg><span>分享裝扮</span><small>›</small></button>
    </div>}
    {page==='library'&&<div className="wardrobe-file-actions">{category==='collaboration'&&<button disabled={busy} onClick={async()=>{setBusy(true);try{const preset=createDraft?await createDraft():{format:'sullyos-chat-decoration' as const,version:1 as const,name:'我的協同工作',parts:{collaboration:validateCollaborationAppearance(await CollaborationStore.loadSettings())}};setSaveCurrent({preset,key:'decoration_global_collaboration'});}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>儲存目前樣式</button>}{category==='avatar' ? <WardrobeConfirmAction key={target} label="摘下頭像框" confirm="確認摘下" disabled={busy||applying||!targetCharacter} onConfirm={restoreCategory}>
      摘下與{targetCharacter?.name}聊天時雙方的頭像框？其他聊天裝扮和收藏會保留。
    </WardrobeConfirmAction> : category!=='all'&&category!=='chat'&&<button disabled={busy||applying|| (!!targetCharacterId&&!targetCharacter)} onClick={()=>setRestoreConfirm(true)}>恢復預設</button>}{!targetCharacterId&&(category==='schedule'||category==='journal')&&<button disabled={busy} onClick={()=>setSaveCurrent({preset:makeAppPreset(category,'我的'+(category==='schedule'?'日程表':'交換日記'),category==='schedule'?theme.scheduleCardAppearance:theme.journalAppearance),key:'decoration_global_'+category})}>儲存目前樣式</button>}{DECORATION_WORKSHOPS.filter(([id])=>id===category&&belongsInBeautyLibrary([id],libraryContext)).map(([id,label])=><button key={id} disabled={busy} onClick={()=>openMaker(id)}>{label}製作器 ＋</button>)}</div>}
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {page === 'library' && <fieldset data-dress-guide="collection" disabled={busy} className="border-0 p-0 m-0 min-w-0">{!(['bubbles','psyche','profile','schedule','journal','date','story'].includes(category) && visibleEntries.length===0) && <BeautyWardrobe getUsage={getUsage} key={category} searchOpen={searchOpen} title={category === 'all' ? '我的收藏' : BEAUTY_CATEGORIES.find(([value]) => value === category)?.[1]} entries={visibleEntries} updateHints={libraryContext==='chat'?updateHints:undefined} onEdit={editEntry} onDelete={setDeleteEntry} onUpdate={checkUpdate} onShare={entry=>{setShareSource(entry.id);setPage('mine');}} onExport={entry=>{if(entry.kind==='appearance')setExportPick(entry);else void exportEntry(entry);}} onApply={entry => { void applyLocal(entry); }}/>}</fieldset>}
    {page==='receive'&&<div data-dress-guide="import-page"><BeautyImportHub key={cssDraft?.text} initialCss={cssDraft} initialCategory={category==='profile'||category==='collaboration'||category==='date'||category==='story'?category:undefined} busy={busy} onFile={file=>{void importFile(file);}} onCssBatch={async items=>{await saveLibraryDecorationBatch(items);trackBeauty('import','css');await refreshSaved();setNotice(`已匯入 ${items.length} 份白框，可到收藏選擇要套用的白框。`);}} onCss={async(preset,origin)=>{await saveLibraryDecoration(preset,origin);trackBeauty('import','css');await refreshSaved();setReceived({kind:'chat-decoration',preset,name:preset.name});setApplyAll(false);}} codePanel={<BeautySharePanel key="receiver" surface="receive" kind="appearance" unified embedded defaultOpen initialTab="receive" sources={[]} onBusyChange={value=>{setBusy(value);onBusyChange(value);}} onReceive={receive} receivedMessage="已儲存到這台裝置，可選擇立即套用。"/>}/></div>}
    {(page==='mine'||page==='submit')&&<section data-dress-guide="share-page" className="wardrobe-share-hub">
      <nav className="wardrobe-share-methods" aria-label="分享方式">{([['file','檔案分享'],['image','圖片分享'],['code','分享碼']] as const).filter(([id])=>id!=='code'||CAN_SUBMIT_BEAUTY).map(([id,label])=><button key={id} disabled={busy} aria-pressed={shareMethod===id} onClick={()=>setShareMethod(id)}>{label}</button>)}</nav>
      {shareMethod==='code'?<BeautySharePanel key="author" surface="author" kind="appearance" unified embedded defaultOpen initialTab="submit" initialSource={shareSource||undefined} onBusyChange={value=>{setBusy(value);onBusyChange(value);}} sources={libraryEntries.map(entry=>({...entry,beforeSubmit:async()=>{const origin=await readDecorationOrigin(await entry.attributionKey());if(origin.allowRedistribute===false)throw Error('作者不允許轉分享，無法投稿這份作品。');}}))} onReceive={receive}/>:<fieldset disabled={busy} className="beauty-share-panel">
        <p>{shareMethod==='image'?'製作可匯入的分享圖片，沿用原來的分享卡形式。':'匯出預設原檔案，接收方可直接匯入。'}</p>
        <BeautyPresetPicker allowFile={false} sources={libraryEntries} source={shareSource} file={null} kind={shareEntry?.kind||'chat-decoration'} onSource={setShareSource} onFile={()=>{}} onPreview={pack=>{setSharePack(pack);setShareSelection({});}}/>
        {!!sharePack&&<BeautyShareContents pack={sharePack} selection={shareSelection} onChange={setShareSelection}/>}
        <label>分享署名<input maxLength={60} value={shareCredit} placeholder="填寫你的作者署名；已有作者署名的作品會保留原署名" onChange={e=>setShareCredit(e.target.value)}/></label>
        {shareEntry?.kind==='chat-decoration'&&<button disabled={busy} onClick={()=>void exportEntry(shareEntry,false,true)}>複製帶署名的 CSS</button>}
        <button disabled={!shareEntry||busy} onClick={()=>{if(shareEntry)void exportEntry(shareEntry,shareMethod==='image',false,shareSelection);}}>{busy?'正在準備…':shareMethod==='image'?'製作分享圖片':'分享預設檔案'}</button>
      </fieldset>}
    </section>}
    {page==='library'&&category==='collaboration'&&<BeautyWardrobe getUsage={getUsage} entries={builtinCollaborations} title="內建協同主題" onEdit={editEntry} onApply={entry=>void applyLocal(entry)}/>}
    {page==='library'&&(category==='date'||category==='story')&&<BeautyWardrobe getUsage={getUsage} entries={builtinMeetings.filter(item=>item.categories?.includes(category))} title={category==='date'?'內建見面美化':'內建劇情美化'} onApply={entry=>{void applyLocal(entry);}}/>}
    {page==='library'&&!targetCharacterId&&(category==='schedule'||category==='journal')&&<BeautyWardrobe getUsage={getUsage} entries={builtinApps.filter(item=>item.categories?.includes(category))} title={category==='schedule'?'內建日程表':'內建日記主題'} onApply={entry=>{void applyLocal(entry);}}/>}
    {saveCurrent&&<BeautyConfirmDialog title="儲存目前樣式" confirm="儲存到裝扮收藏" onClose={()=>setSaveCurrent(null)} onConfirm={async()=>{if(!saveCurrent.preset.name.trim())throw Error('請填寫名稱');const key=await DB.getAsset(saveCurrent.key);const origin=key?await readDecorationOrigin(key):{kind:saveCurrent.preset.parts.collaboration?'self' as const:'legacy' as const};await saveLibraryDecoration(saveCurrent.preset,origin);await refreshSaved();setNotice('已儲存到裝扮收藏');}}><label>美化名稱<input value={saveCurrent.preset.name} maxLength={60} onChange={e=>setSaveCurrent({...saveCurrent,preset:{...saveCurrent.preset,name:e.target.value}})}/></label><p>只儲存樣式，不包含協同任務、檔案、API、日程、日記內容或角色資料。</p></BeautyConfirmDialog>}
    {page === 'library' && libraryContext==='chat' && (category === 'all' || category === 'chat' || category === 'whitebox') && <BeautyWardrobe getUsage={getUsage} entries={builtinWhitebox} title="內建白框" onEdit={editEntry} onApply={entry=>{void applyLocal(entry);}}/>}
    {page === 'library' && libraryContext==='appearance' && (category === 'all' || category === 'appearance') && <BeautyWardrobe getUsage={getUsage} entries={builtinAppearance} title="內建桌面主題" onApply={entry=>{void applyLocal(entry);}}/>}
    {page === 'library' && libraryContext==='chat' && (category === 'all' || category === 'bubbles') && <BeautyWardrobe getUsage={getUsage} entries={builtinBubbles} title="內建氣泡" onApply={entry=>{void applyLocal(entry);}} onEdit={editEntry}/>}
    {page==='library'&&libraryContext==='chat'&&(category==='all'||category==='sound')&&<BeautyWardrobe getUsage={getUsage} entries={builtinSounds} title="內建提示音" onApply={entry=>void applyLocal(entry)}/>}
    {page==='library' && libraryContext==='chat' && (category==='profile'||category==='all') && <BeautyWardrobe getUsage={getUsage} entries={builtinProfiles} title="內建角色名片" onApply={entry=>{void applyLocal(entry);}}/>}
    {page === 'library' && libraryContext==='chat' && category === 'psyche' && <BeautyWardrobe getUsage={getUsage} entries={builtinPsyche} title="內建心象" onApply={entry=>{void applyLocal(entry);}}/>}
    {page === 'library' && <><BeautyRepoLibrary/>{targetCharacterId&&<button className="dress-guide-replay" onClick={()=>setGuideStep(0)}>再看一次使用引導</button>}</>}
    {draft?.maker==='bubbles'?createPortal(<div className="decoration-bubble-maker" role="dialog" aria-modal="true" aria-label="氣泡製作器"><Suspense fallback={<p>正在開啟氣泡製作器…</p>}><BubbleMaker embedded initialTheme={draft.preset.parts.bubbles} onClose={()=>setDraft(null)} onSaveTheme={async bubbles=>{const preset=await portableDecoration({format:'sullyos-chat-decoration',version:1,name:bubbles.name,parts:{bubbles}});if(draft.originalEntryId?.startsWith('bubble-')&&canUpdateDecorationOriginal(draft.origin)){await addCustomTheme({...bubbles,id:draft.originalEntryId.slice(7)});await writeDecorationOrigin(draft.originalEntryId,remixOrigin(draft.origin));}else await saveLibraryDecoration(preset,remixOrigin(draft.origin),draft.originalKey&&canUpdateDecorationOriginal(draft.origin)?draft.originalKey:undefined);trackBeauty('save','bubbles');await refreshSaved();setDraft(null);setReceived({kind:'chat-decoration',preset,name:preset.name});setApplyAll(false);}}/></Suspense></div>,document.body):draft&&<DecorationDraftEditor onPersonalAvatarChange={targetCharacter&&!draft.maker?choice=>updateCharacter(targetCharacter.id,current=>personalAvatarPatch(current,choice)):undefined} getUsage={getUsage} {...draft} outfits={outfitEntries} onOutfitsChange={refreshSaved} characterName={targetCharacter?.name} theme={theme} sources={[...entries.filter(entry=>entry.kind==='chat-decoration'&&!outfitIds.has(entry.id)),...builtinWhitebox,...builtinBubbles,...builtinSounds,...builtinPsyche,...builtinProfiles,...builtinApps,...builtinMeetings]} onOpenWorkshop={()=>openMaker('bubbles')} onClose={()=>{setDraft(null);if(guideStep===2||guideStep===3)setGuideStep(4);}} onApply={async(preset,origin)=>{await writeOrigin(await decorationSourceKey(preset),origin);setDraft(null);if(guideStep===2||guideStep===3)setGuideStep(4);setApplyAll(false);setReceived({kind:'chat-decoration',preset,name:preset.name});}} onShareSaved={CAN_SUBMIT_BEAUTY?async id=>{await refreshSaved();setReceived(null);setShareSource(id);setShareMethod('code');setPage('mine');setDraft(null);}:undefined} onSaved={(preset,list)=>{setDraft(null);setSaved(list);setReceived({kind:'chat-decoration',preset,name:preset.name});setApplyAll(false);}}/>}
    </div>
    {guideStep!==null&&!firstGuideActive&&!draft?.maker&&<DecorationGuide step={guideStep} onSkip={endGuide} onNext={()=>{if(guideStep===7)endGuide();else if(guideStep===5){setPage('library');setGuideStep(6);}else setGuideStep(guideStep+1);}}/>}
    {deleteEntry&&<BeautyConfirmDialog title="刪除這份裝扮？" confirm="刪除" danger onClose={()=>setDeleteEntry(null)} onConfirm={()=>removeEntry(deleteEntry)}><p>「{deleteEntry.name}」將從本機收藏移除。</p><p>{deleteEntry.id.startsWith('bubble-')?'仍在使用這份氣泡的角色將回到預設氣泡。':'已應用的裝扮會保留。'}不會撤下已發布的分享碼。</p></BeautyConfirmDialog>}
    {updateEntry&&<BeautyConfirmDialog title="發現新版裝扮" confirm="同意规范并更新" onClose={()=>setUpdateEntry(null)} onConfirm={async()=>{
      const {entry,share,previous}=updateEntry;
      const pack=await downloadBeauty(share,share.kind);
      if(entry.kind==='appearance'){
        const origin=await readDecorationOrigin(entry.id);if(origin.share?.code!==share.code||origin.share?.revision!==previous)throw Error('這台裝置上的版本已變更，請重新檢查。');
        await replaceAppearancePreset(entry.id,pack,{kind:'imported',share});
      }else{await replaceReceivedDecoration(entry.id,validateDecoration(pack),share,previous);await refreshSaved();}
      trackBeauty('update',entry.kind==='appearance'?'appearance':'chat');setNotice('收藏已更新，角色目前的搭配不變。需要時可重新套用。');
    }}><p>{updateEntry.share.metadata.name} · {updateEntry.share.metadata.credit}</p><p>{updateEntry.share.metadata.message||'作者未填寫更新說明。'}</p><p>{updateEntry.share.metadata.allowRemix?'允許二改':'禁止二改'} · {updateEntry.share.metadata.allowRedistribute?'允許二次傳播':'禁止二次傳播'}</p><p>匯出版本：{updateEntry.share.metadata.exportVersion}</p><p>將替換本機這份收藏，不會自動改變角色的裝扮。</p></BeautyConfirmDialog>}
    {desktopEdit&&<BeautyConfirmDialog title="編輯桌面主題" confirm="儲存預設" onClose={()=>setDesktopEdit(null)} onConfirm={async()=>{
      if(!desktopEdit.name.trim())throw Error('請填寫名稱');
      const original=await desktopEdit.entry.read() as any;
      const currentTheme={...theme};if(currentTheme.wallpaper?.startsWith('blob:'))currentTheme.wallpaper=await DB.getAsset('wallpaper')||'';if(currentTheme.lockWallpaper?.startsWith('blob:'))currentTheme.lockWallpaper=await DB.getAsset('lock_wallpaper')||undefined;
      const pack={...original,name:desktopEdit.name.trim(),...(desktopEdit.useCurrent?{theme:currentTheme}:{})};
      if(canUpdateDecorationOriginal(desktopEdit.origin)){await replaceAppearancePreset(desktopEdit.entry.id,pack,remixOrigin(desktopEdit.origin));}
      else{const id=await onImport(new File([JSON.stringify(pack)],'preset.json'));await writeDecorationOrigin(id,remixOrigin(desktopEdit.origin));}
      setNotice('已儲存桌面主題。');
    }}><label>預設名稱<input value={desktopEdit.name} maxLength={60} onChange={e=>setDesktopEdit({...desktopEdit,name:e.target.value})}/></label><label><Checkbox className={BEAUTY_CHECKBOX_CLASS} checked={desktopEdit.useCurrent} onChange={next=>setDesktopEdit({...desktopEdit,useCurrent:next})}/>用目前桌面外觀替換主題設定</label><p>{canUpdateDecorationOriginal(desktopEdit.origin)?'儲存會更新原預設，保留投稿關聯。':'儲存為二改副本，保留原作者的使用規範。'}</p></BeautyConfirmDialog>}
    {restoreConfirm&&<BeautyConfirmDialog title={category==='appearance'?'恢復全部預設桌面外觀？':`恢復「${BEAUTY_CATEGORIES.find(([value])=>value===category)?.[1]||'目前分類'}」預設樣式？`} confirm="確認還原" danger onClose={()=>setRestoreConfirm(false)} onConfirm={restoreCategory}>{category==='appearance'?<><p>將把主題色、桌布、字型與桌面風格還原為初始預設狀態，清空全部桌面小元件與裝飾貼紙，並刪除所有自訂 App 圖示。</p><p>已儲存的外觀預設與收藏不會被刪除。</p></>:category==='background'?<p>移除單獨設定的聊天背景，恢復目前白框自帶的背景。</p>:<p>將清除「{BEAUTY_CATEGORIES.find(([value])=>value===category)?.[1]||'目前分類'}」的自訂樣式與覆蓋設定{targetCharacter&&category!=='collaboration'&&category!=='story'&&category!=='schedule'&&category!=='journal'?`（僅對 ${targetCharacter.name} 生效）`:''}，不會刪除已收藏的裝扮預設。</p>}</BeautyConfirmDialog>}
    {exportPick&&<BeautyContentsDialog mode="share" title={`匯出「${exportPick.name}」`} confirm="匯出" pack={presetPack(exportPick.id)} onClose={()=>setExportPick(null)} onConfirm={selection=>exportEntry(exportPick,false,false,selection)}/>}
    {received && <div role="dialog" aria-modal="true" aria-labelledby="beauty-apply-title" className="fixed inset-0 z-[100] bg-black/30 flex items-center justify-center p-5">
      <div className="bg-white rounded-2xl p-5 w-full max-w-sm max-h-[85dvh] overflow-y-auto shadow-xl text-slate-700">
        <h3 id="beauty-apply-title" className="text-lg font-medium">是否立即應用？</h3>
        <p className="text-sm mt-3 break-words">應用「{received.name}」</p>
        {received.kind === 'appearance' ? <><p className="text-xs text-slate-500 mt-2">應用後返回桌面，檢視新的主題效果。</p><div className="mt-3 text-sm [&_label]:flex [&_label]:items-start [&_label]:gap-2 [&_label]:my-2 [&_small]:block [&_small]:text-xs [&_small]:text-slate-500"><BeautyShareContents mode="apply" pack={presetPack(received.id)} selection={applySelection} onChange={setApplySelection}/></div></> : received.preset.parts.collaboration?<p className="text-xs text-slate-500 mt-2">應用到所有協同視窗，只替換主題、頭像樣式和 CSS，任務記錄與 API 設定保持不變。</p>:received.preset.parts.story?<p className="text-xs text-slate-500 mt-2">應用到劇情放映廳，不修改劇情內容或提示詞。</p>:isAppDecoration(received.preset)?<p className="text-xs text-slate-500 mt-2">{received.preset.parts.schedule?'同步桌面元件及聊天內日程表的外觀，不修改日程安排。':'同步交換日記 App 的外觀，不修改日記內容。'}已收納到外觀 App。</p>:<>
          <label className="block text-sm mt-4">選擇應用角色<select disabled={applying||applyAll} value={target} onChange={e => setTarget(e.target.value)} className="block w-full mt-2 p-3 border rounded-xl">
            <option value="">請選擇角色</option>{characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
          </select></label>
          {hasAvatarFrameCss(received.preset)&&!hasSplitAvatarFrames(received.preset)&&<label className="block text-sm mt-4">頭像框給誰用<select aria-label="頭像框給誰用" disabled={applying} value={avatarTarget} onChange={e=>setAvatarTarget(e.target.value as AvatarFrameTarget)} className="block w-full mt-2 p-3 border rounded-xl">{AVATAR_FRAME_TARGETS.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>}
          <label className="beauty-share-check"><Checkbox className={BEAUTY_CHECKBOX_CLASS} disabled={applying} checked={applyAll} onChange={next=>setApplyAll(next)}/>應用到所有角色（{characters.length}）</label>
          <p className="text-xs text-slate-500 mt-2">{applyAll?'將替換全部現有角色的對應裝扮。':'只替換所選角色的對應裝扮。'}{!characters.length && '暫無角色，可稍後建立角色再應用。'}</p>
        </>}
        {applyError && <p role="alert" className="text-sm text-red-600 mt-3">{applyError}</p>}
        <div className="flex justify-end gap-3 mt-5">
          <button disabled={applying} onClick={() => setReceived(null)} className="px-3 py-2 text-sm">暫不應用</button>
          <button disabled={applying || (received.kind === 'chat-decoration' && !isAppDecoration(received.preset) && !received.preset.parts.story && !received.preset.parts.collaboration && !target)} onClick={applyReceived} className="px-4 py-2 rounded-xl bg-slate-800 text-white text-sm disabled:opacity-40">{applying ? '正在應用…' : received.kind === 'appearance' ? '應用並檢視桌面' : '立即應用'}</button>
        </div>
      </div>
    </div>}
  </div></DecorationTrialContext.Provider>;
}
