import CollaborationBeautyLibrary from './CollaborationBeautyLibrary';
import { packageHas } from '../../utils/iosPackage';
import type {CollaborationAppearance} from './appearance';
import {COLLABORATION_UI_THEME_CSS} from './themeCss';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowCounterClockwise,
  ArrowUUpLeft,
  Briefcase,
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  DownloadSimple,
  Eye,
  FileArrowUp,
  FilePdf,
  FileText,
  Folder,
  GearSix,
  ImageSquare,
  List,
  MagnifyingGlass,
  PaperPlaneRight,
  Plus,
  SpinnerGap,
  Stop,
  Trash,
  X,
} from '@phosphor-icons/react';
import type { APIConfig, ApiPreset, CharacterProfile, ChatTheme, DialogueApiConfig, Emoji, EmojiCategory, GroupProfile, Message, RealtimeConfig, UserProfile } from '../../types';
import { OSPreviewProvider, useOS } from '../../context/OSContext';
import ApiSlotEditor from '../../components/settings/ApiSlotEditor';
import { describeDialogueApi } from '../../utils/characterApi';
import { normalizeApiPreset } from '../../utils/apiConfigNormalize';
import { COLLABORATION_UI_THEMES, THEME_AVATAR_MODE, resolveCollaborationAppearance, validateCollaborationCss, COLLABORATION_CSS_EXAMPLE } from './appearance';
import collaborationAppearanceCss from './appearance.css?inline';
import CssCodeEditor from '../../components/chat/CssCodeEditor';
import BlobRefStyle from '../../components/chat/BlobRefStyle';
import TokenImg from '../../components/os/TokenImg';
import OverflowRow from '../../components/os/OverflowRow';
import { bucketFewCount, trackEvent } from '../../utils/analytics';
import { processImageToBlob } from '../../utils/file';
import { shareOrDownloadBlob } from '../../utils/shareExport';
import { describeImageWithVisionApi } from '../../utils/visionApi';
import { loadCollaborationChatHistory, selectCollaborationTransfer } from './chatBridge';
import {
  collaborationProfileFromSlot,
  collaborationProfileToSlot,
  hydrateCollaborationApiSettings,
} from './api';
import { collaborationThinkingPrompt, buildCollaborationContextSnapshot, buildCollaborationTurnMemoryContext, buildLiveCollaborationChatContext } from './context';
import { runCollaborationTurn, isCollaborationApiConfigured, summarizeCollaborationForMemory } from './engine';
import { collaborationBlobToDataUrl, extractSourceFile, isCollaborationImageFile, materializeArtifact, parseArtifactBlocks } from './files';
import { normalizeCollaborationVisibleText, parseCollaborationMarkdown } from './markdown';
import type { CollaborationInlineSpan } from './markdown';
import { parseCollaborationRichOutput, resolveCollaborationEmoji, sanitizeCollaborationRichOutputSource } from './richOutput';
import { canSynthesizeSpeech, providerUsesRawVoiceMarkup, synthesizeSpeechDetailed } from '../../utils/ttsRouter';
import { CollaborationStore } from './store';
import { changeMakerSelection } from './makerSelection';
import { COLLABORATION_LIBRARY_GROUP_LABELS, collaborationLibraryGroupOf, type CollaborationLibraryGroup } from './chatLibrary';
import {
  buildInstallablePreviewDocument,
  installableToChatTheme,
  COLLABORATION_MAKERS,
  COLLABORATION_MAKER_MAP,
  materializeInstallableArtifact,
  parseInstallableArtifactBlocks,
  validateInstallableArtifact,
} from './makers';
import BeautyPresetPreview from '../../components/share/BeautyPresetPreview';
import BeautyConfirmDialog from '../../components/share/BeautyConfirmDialog';
import { CustomWidgetPreview } from '../../components/launcher/CustomWidgetManager';
import { validateCustomWidget } from '../../utils/launcherWidgetTemplate';
import type {
  CollaborationApiProfile,
  CollaborationArtifactFormat,
  CollaborationAvatarMode,
  CollaborationAvatarStyle,
  CollaborationAttachment,
  CollaborationCategory,
  CollaborationChatContextChoice,
  CollaborationContextMessage,
  CollaborationMessage,
  CollaborationInstallableArtifact,
  CollaborationLibraryFile,
  CollaborationMakerKind,
  CollaborationMode,
  CollaborationSession,
  CollaborationSettings,
  CollaborationTransferMessage,
  CollaborationUiTheme,
} from './types';
import {
  DEFAULT_COLLABORATION_SETTINGS,
  collaborationId,
} from './types';

interface CollaborationWindowProps {
  open: boolean;
  character: CharacterProfile;
  user: UserProfile;
  theme: ChatTheme;
  backgroundUrl?: string;
  chatApi: APIConfig;
  apiPresets: ApiPreset[];
  availableModels: string[];
  characters: CharacterProfile[];
  groups: GroupProfile[];
  emojis: Emoji[];
  emojiCategories: EmojiCategory[];
  recentChatMessages: Message[];
  realtimeConfig?: RealtimeConfig;
  chatCollaborationEnabled: boolean;
  requestedPreviewAssetId?: string | null;
  onRequestedPreviewHandled?: () => void;
  onClose: () => void;
  onSendToChat: (title: string, messages: CollaborationTransferMessage[]) => Promise<void>;
  onInstallArtifact: (artifact: CollaborationInstallableArtifact, targetCharacterId?: string) => Promise<string>;
  onArchiveToMemory: (summary: string, occurredAt: number, sourceId: string) => Promise<string>;
  onToggleChatCollaboration: (enabled: boolean) => void;
  notify: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type PendingAttachment = { attachment: CollaborationAttachment; blob: Blob };
type SessionFilter = 'active' | 'archived';

const OUTPUT_FORMAT_OPTIONS: Array<{ value: '' | CollaborationArtifactFormat; label: string }> = [
  { value: '', label: '格式：自动' },
  { value: 'docx', label: 'Word (.docx)' },
  { value: 'pdf', label: 'PDF (.pdf)' },
  { value: 'md', label: 'Markdown (.md)' },
  { value: 'txt', label: '纯文本 (.txt)' },
  { value: 'html', label: '网页 (.html)' },
  { value: 'json', label: 'JSON (.json)' },
];

const OUTPUT_FORMAT_LABELS = Object.fromEntries(
  OUTPUT_FORMAT_OPTIONS.filter(option => option.value).map(option => [option.value, option.label]),
) as Record<CollaborationArtifactFormat, string>;

// Older sessions store this placeholder as a title and generation still uses it as a sentinel.
const displaySessionTitle = (title: string) => title === '新的协同' ? '新的協同' : title;

const MODE_LABELS: Record<CollaborationMode, string> = {
  immersive: '沉浸式協同',
  focused: '中度協同',
};

const MODE_DESCRIPTIONS: Record<CollaborationMode, string> = {
  immersive: '與日常聊天使用同一整套角色上下文；最近聊天依設定逐輪即時讀取。',
  focused: '保留核心人設、5 條相關記憶；也可只帶 10～20 條最近聊天。',
};

const CHAT_CONTEXT_OPTIONS: Array<{ value: CollaborationChatContextChoice; label: string; hint: string }> = [
  { value: 0, label: '不讀取', hint: '只看協同視窗' },
  { value: 10, label: '最近 10 則', hint: '減少上下文' },
  { value: 20, label: '最近 20 則', hint: '銜接更完整' },
  { value: 'configured', label: '使用者設定範圍', hint: '跟隨 ChatApp' },
];

const ANALYTICS_UI_THEMES: readonly CollaborationUiTheme[] = ['sully', 'gpt', 'claude', 'gemini', 'kimi', 'deepseek'];
const ANALYTICS_AVATAR_MODES: readonly CollaborationAvatarMode[] = ['theme', 'both', 'character', 'user', 'none'];
const ANALYTICS_AVATAR_STYLES: readonly CollaborationAvatarStyle[] = ['circle', 'rounded', 'portrait'];

const analyticsEnum = (value: string | undefined, allowed: readonly string[], fallback: string): string => (
  value && allowed.includes(value) ? value : fallback
);

const analyticsMakerKind = (value: string | undefined): string => (
  value && Object.prototype.hasOwnProperty.call(COLLABORATION_MAKER_MAP, value) ? value : 'unknown'
);



const shortPreview = (value: string, max = 52): string => {
  const compact = value.replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max)}…` : compact;
};

const readableSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

const monthDay = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
};

const collaborationDateRange = (startAt: number, endAt: number): string => {
  const start = monthDay(startAt);
  const end = monthDay(endAt);
  return start === end ? start : `${start}～${end}`;
};

const withAlpha = (color: string | undefined, alpha: number, fallback: string): string => {
  if (!color) return fallback;
  const hex = color.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (!hex) return color;
  const red = parseInt(hex.slice(0, 2), 16);
  const green = parseInt(hex.slice(2, 4), 16);
  const blue = parseInt(hex.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${Math.max(0.18, Math.min(1, alpha))})`;
};

const cloneDefaultSettings = (): CollaborationSettings => ({
  ...DEFAULT_COLLABORATION_SETTINGS,
  immersive: { ...DEFAULT_COLLABORATION_SETTINGS.immersive },
  focused: { ...DEFAULT_COLLABORATION_SETTINGS.focused },
});

const abortCollaborationRequest = (controller: AbortController | null, reason: string): void => {
  if (!controller || controller.signal.aborted) return;
  try {
    controller.abort(new DOMException(reason, 'AbortError'));
  } catch {
    controller.abort();
  }
};

const collaborationMessageTaskText = (message: CollaborationMessage): string => [
  message.content,
  ...(message.attachments || []).map(attachment => attachment.extractedText || ''),
].join('\n').slice(0, 80_000);

const collaborationMessagePreview = (message?: CollaborationMessage): string | undefined => {
  if (!message) return undefined;
  if (message.role === 'assistant') {
    const rich = parseCollaborationRichOutput(message.content);
    const label = rich.text
      || (rich.voice ? '[语音]' : '')
      || (rich.emojiNames.length > 0 ? `[表情包：${rich.emojiNames[0]}]` : '');
    return shortPreview(label || message.attachments?.[0]?.name || '已完成');
  }
  return shortPreview(message.content || message.attachments?.[0]?.name || (message.role === 'system' ? '系统提示' : '上传了文件'));
};

const copyCollaborationText = async (text: string): Promise<boolean> => {
  if (!text.trim()) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Older iOS PWAs may expose clipboard but reject it. Fall through.
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
};

type CollaborationDialogResult = 'confirm' | 'secondary' | 'destructive' | 'cancel';
type CollaborationDialogTone = 'default' | 'danger' | 'warning';

interface CollaborationDialogRequest {
  title: string;
  description: string;
  detail?: string;
  confirmLabel?: string;
  secondaryLabel?: string;
  destructiveLabel?: string;
  cancelLabel?: string;
  tone?: CollaborationDialogTone;
}

interface CollaborationDialogState extends CollaborationDialogRequest {
  resolve: (result: CollaborationDialogResult) => void;
}

const CollaborationActionDialog: React.FC<{
  dialog: CollaborationDialogState | null;
  onResolve: (result: CollaborationDialogResult) => void;
}> = ({ dialog, onResolve }) => {
  useEffect(() => {
    if (!dialog) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onResolve('cancel');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialog, onResolve]);
  if (!dialog) return null;
  const danger = dialog.tone === 'danger';
  const warning = dialog.tone === 'warning';
  return (
    <div className="absolute inset-0 z-[140] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-labelledby="collaboration-dialog-title">
      <button type="button" aria-label="關閉確認彈窗" onClick={() => onResolve('cancel')} className="absolute inset-0 bg-slate-950/35 backdrop-blur-[2px] animate-[collabFade_.16s_ease-out]" />
      <section className="collab-action-dialog relative mx-3 mb-[max(.75rem,env(safe-area-inset-bottom))] w-[calc(100%-1.5rem)] max-w-[430px] overflow-hidden rounded-[26px] border border-white/65 bg-white/96 shadow-[0_28px_90px_rgba(15,23,42,.28)] backdrop-blur-2xl animate-[collabSheetIn_.22s_cubic-bezier(.2,.8,.2,1)] sm:mb-0">
        <div className="px-6 pb-5 pt-6 text-left">
          <span className={`grid h-11 w-11 place-items-center rounded-[15px] ${danger ? 'bg-rose-50 text-rose-600' : warning ? 'bg-amber-50 text-amber-600' : 'bg-slate-100 text-slate-700'}`}>
            {danger ? <Trash size={21} weight="fill" /> : <Archive size={21} weight="duotone" />}
          </span>
          <h2 id="collaboration-dialog-title" className="mt-4 text-[18px] font-semibold tracking-tight text-slate-900">{dialog.title}</h2>
          <p className="mt-2 text-[12px] leading-5 text-slate-500">{dialog.description}</p>
          {dialog.detail && <p className={`mt-3 rounded-[14px] px-3.5 py-3 text-[10px] leading-[1.65] ${danger ? 'bg-rose-50/80 text-rose-700' : warning ? 'bg-amber-50/80 text-amber-800' : 'bg-slate-50 text-slate-500'}`}>{dialog.detail}</p>}
        </div>
        <div className="border-t border-slate-100 px-3 pb-3 pt-2.5">
          {dialog.confirmLabel && (
            <button type="button" onClick={() => onResolve('confirm')} className={`w-full rounded-[16px] px-4 py-3.5 text-[13px] font-semibold text-white transition active:scale-[.985] ${danger ? 'bg-rose-600 active:bg-rose-700' : warning ? 'bg-amber-600 active:bg-amber-700' : 'bg-slate-900 active:bg-slate-800'}`}>
              {dialog.confirmLabel}
            </button>
          )}
          {dialog.secondaryLabel && (
            <button type="button" onClick={() => onResolve('secondary')} className="mt-1.5 w-full rounded-[16px] px-4 py-3 text-[12px] font-semibold text-slate-600 active:bg-slate-50">
              {dialog.secondaryLabel}
            </button>
          )}
          {dialog.destructiveLabel && (
            <button type="button" onClick={() => onResolve('destructive')} className="mt-1 w-full rounded-[16px] px-4 py-3 text-[12px] font-semibold text-rose-600 active:bg-rose-50">
              {dialog.destructiveLabel}
            </button>
          )}
          <button type="button" onClick={() => onResolve('cancel')} className="mt-0.5 w-full rounded-[16px] bg-slate-50 px-4 py-3 text-[12px] font-semibold text-slate-700 active:bg-slate-100">
            {dialog.cancelLabel || '取消'}
          </button>
        </div>
      </section>
    </div>
  );
};

const CollaborationMessageEditor: React.FC<{
  message: CollaborationMessage | null;
  value: string;
  saving: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}> = ({ message, value, saving, onChange, onCancel, onSave }) => {
  if (!message) return null;
  const regenerates = message.role === 'user';
  return (
    <div className="absolute inset-0 z-[140] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-labelledby="collaboration-message-editor-title">
      <button type="button" aria-label="關閉訊息編輯" onClick={onCancel} className="absolute inset-0 bg-slate-950/35 backdrop-blur-[2px]" />
      <section className="relative mx-3 mb-[max(.75rem,env(safe-area-inset-bottom))] w-[calc(100%-1.5rem)] max-w-[520px] rounded-[26px] border border-white/70 bg-white p-5 shadow-[0_28px_90px_rgba(15,23,42,.28)] sm:mb-0">
        <h2 id="collaboration-message-editor-title" className="text-[17px] font-semibold text-slate-900">編輯{regenerates ? '自己的訊息' : '這條回覆'}</h2>
        <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
          {regenerates ? '儲存後會從這裡重新生成，後面的舊回覆與後續分支會移除。' : '只修改顯示內容，不會重新呼叫模型。'}
        </p>
        <textarea
          autoFocus
          value={value}
          onChange={event => onChange(event.target.value)}
          className="mt-4 min-h-40 w-full resize-y rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-800 outline-none focus:border-slate-400"
        />
        <div className="mt-4 flex gap-2.5">
          <button type="button" onClick={onCancel} disabled={saving} className="flex-1 rounded-2xl bg-slate-100 px-4 py-3 text-xs font-semibold text-slate-700 disabled:opacity-45">取消</button>
          <button type="button" onClick={onSave} disabled={saving || !value.trim()} className="flex-[1.5] rounded-2xl bg-slate-900 px-4 py-3 text-xs font-semibold text-white disabled:opacity-45">
            {saving ? '儲存中…' : regenerates ? '儲存並重新生成' : '儲存修改'}
          </button>
        </div>
      </section>
    </div>
  );
};

const CollaborationEntryChooser: React.FC<{
  character: CharacterProfile;
  sessions: CollaborationSession[];
  onNew: () => void;
  onHistory: () => void;
}> = ({ character, sessions, onNew, onHistory }) => {
  const activeCount = sessions.filter(session => !session.archivedAt).length;
  const archivedCount = sessions.length - activeCount;
  return (
    <div className="collab-entry-chooser flex flex-1 flex-col overflow-y-auto px-6 pb-10 pt-12 sm:px-10">
      <div className="mx-auto flex min-h-full w-full max-w-xl flex-col justify-center">
        <div className="collab-entry-hero flex items-center gap-4 animate-[collabRise_.28s_ease-out]">
          <TokenImg value={character.avatar} alt={character.name} className="collab-mode-avatar h-16 w-16 rounded-[22px] object-cover shadow-sm ring-1 ring-black/5" />
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-400">Collaboration</p>
            <h2 className="mt-1 text-2xl font-semibold tracking-tight text-slate-800">這次要做什麼？</h2>
            <p className="mt-1 text-sm text-slate-500">新任務不會繼承舊視窗的上下文。</p>
          </div>
        </div>

        <div className="mt-12 border-y border-slate-200/80 animate-[collabRise_.34s_ease-out]">
          <button type="button" onClick={onNew} className="group flex w-full items-center gap-4 border-b border-slate-200/80 py-6 text-left transition-colors hover:bg-white/55 active:bg-white/80">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-indigo-600 text-white shadow-[0_10px_28px_rgba(79,70,229,.22)]"><Plus size={22} weight="bold" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[17px] font-semibold text-slate-800">新建協同</span>
              <span className="mt-1 block text-sm text-slate-500">從空白視窗開始，再選擇沉浸式或中度協同。</span>
            </span>
            <span className="text-xl text-slate-300 transition-transform group-hover:translate-x-1">→</span>
          </button>
          <button type="button" onClick={onHistory} className="group flex w-full items-center gap-4 py-6 text-left transition-colors hover:bg-white/55 active:bg-white/80">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-slate-200 text-slate-600"><List size={22} weight="bold" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[17px] font-semibold text-slate-800">選擇舊紀錄</span>
              <span className="mt-1 block text-sm text-slate-500">{activeCount} 個進行中{archivedCount > 0 ? ` · ${archivedCount} 個已歸檔` : ''}</span>
            </span>
            <span className="text-xl text-slate-300 transition-transform group-hover:translate-x-1">→</span>
          </button>
        </div>
        <p className="mt-6 text-xs leading-relaxed text-slate-400">只有你親自選擇舊紀錄後，才會重新進入那個視窗。</p>
      </div>
    </div>
  );
};

const ModePicker: React.FC<{
  character: CharacterProfile;
  onChoose: (mode: CollaborationMode) => void;
  onBack?: () => void;
}> = ({ character, onChoose, onBack }) => (
    <div className="collab-mode-picker flex flex-1 flex-col overflow-y-auto px-6 pb-8 pt-10 sm:px-10">
    <div className="mx-auto w-full max-w-xl">
       {onBack && <button type="button" onClick={onBack} className="mb-6 flex items-center gap-1 text-[11px] font-semibold text-slate-400 active:text-slate-700"><CaretLeft size={14} />返回新建 / 舊紀錄</button>}
       <div className="collab-mode-hero flex items-center gap-4">
        <TokenImg value={character.avatar} alt={character.name} className="collab-mode-avatar h-16 w-16 rounded-[22px] object-cover shadow-sm ring-1 ring-black/5" />
        <div className="min-w-0">
          <p className="collab-mode-kicker text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-400">Collaboration</p>
          <h2 className="collab-mode-role-title mt-1 text-2xl font-semibold tracking-tight text-slate-800">和 {character.name} 一起做</h2>
          <p className="collab-mode-subtitle mt-1 text-sm text-slate-500">選擇這個視窗攜帶多少陪伴上下文。</p>
        </div>
       </div>

       <section className="collab-mode-explanation mt-8 border-l-2 border-indigo-200 pl-4 text-left">
         <p className="text-[13px] font-medium leading-6 text-slate-700">「你好。這裡是我和你單獨辦正事的地方，先把規則說直白一點。」</p>
         <dl className="mt-4 space-y-3 text-[11px] leading-5 text-slate-500">
           <div><dt className="font-semibold text-slate-700">這是什麼？</dt><dd>獨立於 ChatApp 外的工作視窗。我仍然是 {character.name}，但會把更多注意力放在拆解、製作、檢查和交付上。</dd></div>
           <div><dt className="font-semibold text-slate-700">兩個模式差在哪裡？</dt><dd><b>沉浸式</b>會帶入與日常聊天相同的完整上下文和最近聊天，就像剛從聊天一起過來；<b>中度</b>只記得我們是誰和最多 5 條相關記憶，更輕量、更專心辦事。</dd></div>
           <div><dt className="font-semibold text-slate-700">會進入角色記憶嗎？</dt><dd>預設不會。你可以手動把內容傳回聊天，讓它走日常聊天自己的記憶流程；也可以在封存視窗時選擇只寫入一條摘要。</dd></div>
           <div><dt className="font-semibold text-slate-700">「讓角色在日常聊天中知道協同功能」有什麼用？</dt><dd>開啟後，{character.name} 會知道你們另有一個獨立工作區，也能讀取並傳送檔案櫃裡已有的檔案。一般聊天不會變成工作模式，不能在那裡新增、修改或整理檔案；實際工作仍要進入這裡。</dd></div>
         </dl>
       </section>

       <div className="collab-mode-options mt-12 border-y border-slate-200/80">
        {(['immersive', 'focused'] as CollaborationMode[]).map((mode, index) => (
          <button
            key={mode}
            type="button"
            onClick={() => onChoose(mode)}
            className={`collab-mode-option group flex w-full items-center gap-4 py-6 text-left transition-colors hover:bg-white/55 active:bg-white/80 ${index === 0 ? 'border-b border-slate-200/80' : ''}`}
          >
            <span className={`collab-mode-option-icon grid h-12 w-12 shrink-0 place-items-center rounded-2xl ${mode === 'immersive' ? 'bg-indigo-100 text-indigo-600' : 'bg-slate-200 text-slate-600'}`}>
              {mode === 'immersive' ? <Briefcase size={23} weight="fill" /> : <FileText size={23} weight="bold" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="collab-mode-option-title block text-[17px] font-semibold text-slate-800">{MODE_LABELS[mode]}</span>
              <span className="collab-mode-option-description mt-1 block text-sm leading-relaxed text-slate-500">{MODE_DESCRIPTIONS[mode]}</span>
            </span>
            <span className="text-xl text-slate-300 transition-transform group-hover:translate-x-1">→</span>
          </button>
        ))}
      </div>

      <p className="collab-mode-footnote mt-6 text-xs leading-relaxed text-slate-400">
        每個視窗都有獨立上下文，不會讀取其他協同視窗，也不會自動寫回日常聊天。
      </p>
    </div>
  </div>
);

const useOptionalOS = () => {
  try {
    return useOS();
  } catch {
    return null;
  }
};

const OptionalOSFallback: React.FC<{
  chatApi: APIConfig;
  apiPresets: ApiPreset[];
  availableModels: string[];
  characters: CharacterProfile[];
  notify: (message: string, type?: 'success' | 'error' | 'info') => void;
  children: React.ReactNode;
}> = ({ chatApi, apiPresets, availableModels, characters, notify, children }) => {
  const existingOS = useOptionalOS();
  const [localPresets, setLocalPresets] = useState<ApiPreset[]>(apiPresets);
  useEffect(() => { setLocalPresets(apiPresets); }, [apiPresets]);
  const fallbackContext = useMemo(() => ({
    apiConfig: chatApi,
    apiPresets: localPresets,
    availableModels,
    characters,
    memoryPalaceConfig: { lightLLM: { baseUrl: '', apiKey: '', model: '' } },
    saveModels: () => {},
    addToast: (msg: string, type?: 'success' | 'error' | 'info') => notify(msg, type),
    addApiPreset: (name: string, config: APIConfig, group?: string) => {
      const created = normalizeApiPreset({ id: collaborationId('preset'), name, config, group: group?.trim() });
      setLocalPresets(prev => [...prev, created]);
      return created;
    },
    updateApiPreset: (id: string, name: string, config: APIConfig, group?: string) => {
      setLocalPresets(prev => prev.map(p => (p.id === id ? normalizeApiPreset({ ...p, name, config, group }) : p)));
    },
    removeApiPreset: (id: string) => {
      setLocalPresets(prev => prev.filter(p => p.id !== id));
    },
  }), [availableModels, characters, chatApi, localPresets, notify]);

  if (existingOS) return <>{children}</>;
  return <OSPreviewProvider value={fallbackContext as any}>{children}</OSPreviewProvider>;
};

const ApiSettingsPanel: React.FC<{
  settings: CollaborationSettings;
  initialMode: CollaborationMode;
  character: CharacterProfile;
  characters: CharacterProfile[];
  user: UserProfile;
  chatCollaborationEnabled: boolean;
  chatApi: APIConfig;
  apiPresets: ApiPreset[];
  availableModels: string[];
  notify: (message: string, type?: 'success' | 'error' | 'info') => void;
  onToggleChatCollaboration: (enabled: boolean) => void;
  onPreviewTheme: (theme: CollaborationUiTheme) => void;
  onAppearanceApplied: (appearance: CollaborationAppearance) => void;
  onSave: (settings: CollaborationSettings, options?: { silent?: boolean }) => Promise<void>;
  onClose: () => void;
}> = ({
  settings,
  initialMode,
  character,
  characters,
  user,
  chatCollaborationEnabled,
  chatApi,
  apiPresets,
  availableModels,
  notify,
  onToggleChatCollaboration,
  onPreviewTheme,
  onAppearanceApplied,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<CollaborationSettings>(() => ({
    ...settings,
    immersive: { ...settings.immersive },
    focused: { ...settings.focused },
  }));
  const [beautyOpen, setBeautyOpen] = useState(false);
  const [mode, setMode] = useState<CollaborationMode>(initialMode);
  const [autoSaveNote, setAutoSaveNote] = useState('');
  const latestDraftRef = useRef<CollaborationSettings>(draft);
  latestDraftRef.current = draft;
  const latestOnSaveRef = useRef(onSave);
  latestOnSaveRef.current = onSave;
  const cssDirtyRef = useRef(false);
  const cssSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 外部预设或全局连接刷新时，同步已关联模式的最新快照（不打断正在输入的自定义 CSS）
  useEffect(() => {
    setDraft(prev => {
      const next: CollaborationSettings = {
        ...prev,
        immersive: settings.immersive,
        focused: settings.focused,
      };
      latestDraftRef.current = next;
      return next;
    });
  }, [settings.immersive, settings.focused]);

  const cssValidation = useMemo(() => validateCollaborationCss(draft.customCss || ''), [draft.customCss]);
  const profile = draft[mode];
  const previewAvatar = user.perCharAvatars?.[character.id] || user.avatar || character.avatar;

  const persistSnapshot = useCallback((nextDraft: CollaborationSettings, note = '已自动保存') => {
    const stamped: CollaborationSettings = { ...nextDraft, id: 'main', updatedAt: Date.now() };
    latestDraftRef.current = stamped;
    setAutoSaveNote(note);
    void latestOnSaveRef.current(stamped, { silent: true });
  }, []);

  const commitDraftChange = useCallback(
    (updater: (previous: CollaborationSettings) => CollaborationSettings, note = '已自动保存') => {
      const next = updater(latestDraftRef.current);
      const stamped: CollaborationSettings = { ...next, id: 'main', updatedAt: Date.now() };
      latestDraftRef.current = stamped;
      setDraft(stamped);
      setAutoSaveNote(note);
      void latestOnSaveRef.current(stamped, { silent: true });
    },
    [],
  );

  const flushCssIfValid = useCallback((cssText: string) => {
    if (cssSaveTimerRef.current) {
      clearTimeout(cssSaveTimerRef.current);
      cssSaveTimerRef.current = null;
    }
    if (!cssDirtyRef.current) return;
    const check = validateCollaborationCss(cssText);
    if (!check.isValid) return;
    cssDirtyRef.current = false;
    persistSnapshot({ ...latestDraftRef.current, customCss: cssText });
  }, [persistSnapshot]);

  useEffect(() => () => {
    if (cssSaveTimerRef.current) {
      clearTimeout(cssSaveTimerRef.current);
      cssSaveTimerRef.current = null;
    }
    if (cssDirtyRef.current) {
      const cssText = latestDraftRef.current.customCss || '';
      if (validateCollaborationCss(cssText).isValid) {
        cssDirtyRef.current = false;
        const stamped: CollaborationSettings = { ...latestDraftRef.current, id: 'main', updatedAt: Date.now() };
        void latestOnSaveRef.current(stamped, { silent: true });
      }
    }
  }, []);

  const handleClose = () => {
    flushCssIfValid(latestDraftRef.current.customCss || '');
    onClose();
  };

  const handleCssChange = (customCss: string) => {
    cssDirtyRef.current = true;
    setDraft(previous => {
      const next = { ...previous, customCss };
      latestDraftRef.current = next;
      return next;
    });
    if (cssSaveTimerRef.current) clearTimeout(cssSaveTimerRef.current);
    cssSaveTimerRef.current = setTimeout(() => {
      cssSaveTimerRef.current = null;
      flushCssIfValid(customCss);
    }, 500);
  };

  const handleCommitSlot = (targetMode: CollaborationMode, nextSlot: DialogueApiConfig | undefined) => {
    commitDraftChange(previous => ({
      ...previous,
      [targetMode]: collaborationProfileFromSlot(nextSlot, previous[targetMode], chatApi, apiPresets),
    }));
  };

  const patchProfileImmediate = (patch: Partial<CollaborationApiProfile>) => {
    commitDraftChange(previous => ({
      ...previous,
      [mode]: {
        ...previous[mode],
        ...patch,
      },
    }));
  };

  const copyModeToPeer = () => {
    const peerMode: CollaborationMode = mode === 'immersive' ? 'focused' : 'immersive';
    commitDraftChange(
      previous => ({
        ...previous,
        [peerMode]: { ...previous[mode] },
      }),
      `已复制到${MODE_LABELS[peerMode]}`,
    );
    notify(`已將當前連線配置複製到${MODE_LABELS[peerMode]}`, 'success');
  };

  return (
    <div className="collab-settings-panel absolute inset-0 z-50 flex flex-col bg-[#f7f8fb] animate-[collabFade_.18s_ease-out]">
      {beautyOpen && (
        <CollaborationBeautyLibrary
          draft={draft}
          onClose={() => setBeautyOpen(false)}
          onApplied={appearance => {
            cssDirtyRef.current = false;
            commitDraftChange(previous => ({ ...previous, ...appearance }));
            onAppearanceApplied(appearance);
            onPreviewTheme(appearance.uiTheme);
          }}
        />
      )}
      <header className="collab-safe-header flex h-16 shrink-0 items-center border-b border-slate-200/80 bg-white/90 px-3 backdrop-blur-xl">
        <button type="button" onClick={handleClose} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 active:bg-slate-100" aria-label="返回">
          <ArrowLeft size={22} />
        </button>
        <div className="min-w-0 flex-1 px-2">
          <h2 className="text-[15px] font-semibold text-slate-800">協同設定</h2>
          <p className="text-[10px] text-slate-400">介面與聊天感知全域性生效；API 按協同模式獨立配置 · 自動儲存</p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1.5 text-[11px] font-medium text-slate-500">
          {autoSaveNote || '自動儲存'}
        </span>
      </header>

      <div className="border-b border-slate-200/70 bg-white px-5 pt-3">
        <div className="flex gap-6">
          {(['immersive', 'focused'] as CollaborationMode[]).map(value => (
            <button
              key={value}
              type="button"
              onClick={() => setMode(value)}
              className={`border-b-2 pb-3 text-sm font-medium transition-colors ${mode === value ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-400'}`}
            >
              {MODE_LABELS[value]}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-6">
        <div className="mx-auto max-w-xl space-y-6">
          <section className="rounded-2xl border border-slate-200/80 bg-white p-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold text-slate-700">{MODE_LABELS[mode]} · API 連線</h3>
                <p className="mt-0.5 text-[10px] text-slate-400">每個模式只儲存自己的選擇，不會修改 ChatApp、見面或通用 API 預設</p>
              </div>
              <span className="max-w-[45%] truncate text-[10px] font-medium text-indigo-500">
                {profile.source === 'chat' ? '跟隨當前聊天 API' : (profile.sourceName || '協同專用配置')}
              </span>
            </div>

            <OptionalOSFallback
              chatApi={chatApi}
              apiPresets={apiPresets}
              availableModels={availableModels}
              characters={characters}
              notify={notify}
            >
              <ApiSlotEditor
                key={mode}
                slotName="协同工作"
                value={collaborationProfileToSlot(profile)}
                onCommit={(nextSlot) => handleCommitSlot(mode, nextSlot)}
                followButtonLabel="跟随当前聊天 API"
                followSummary={describeDialogueApi(chatApi, apiPresets)}
                helperText={`${MODE_LABELS[mode]}独立记录连接选择；未单独设置时自动跟随当前 ChatApp 使用的对话 API。`}
                meta={{
                  appId: 'collaboration',
                  appName: '协同工作',
                  charId: character.id,
                  charName: character.name,
                }}
              />
            </OptionalOSFallback>

            <div className="border-t border-slate-100 pt-4 space-y-3">
              <div className="grid grid-cols-2 gap-4">
                <label className="block">
                  <span className="mb-2 block text-xs font-semibold text-slate-500">協同回覆溫度</span>
                  <input
                    type="number"
                    min="0"
                    max="2"
                    step="0.05"
                    value={profile.temperature}
                    onChange={event => {
                      const parsed = Number(event.target.value);
                      if (Number.isFinite(parsed)) {
                        patchProfileImmediate({ temperature: Math.max(0, Math.min(2, parsed)) });
                      }
                    }}
                    className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 outline-none focus:border-slate-400"
                  />
                </label>
                <label className="flex items-end">
                  <button
                    type="button"
                    onClick={() => patchProfileImmediate({ stream: !profile.stream })}
                    className="flex h-[46px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 text-sm text-slate-600"
                  >
                    流式輸出
                    <span className={`grid h-5 w-5 place-items-center rounded-md ${profile.stream ? 'bg-slate-900 text-white' : 'bg-slate-100 text-transparent'}`}>
                      <Check size={13} weight="bold" />
                    </span>
                  </button>
                </label>
              </div>
              <button
                type="button"
                onClick={copyModeToPeer}
                className="text-xs font-medium text-indigo-600 active:opacity-75"
              >
                將此配置複製到{mode === 'immersive' ? '中度協同' : '沉浸式協同'}
              </button>
            </div>
          </section>

          <section>
            <div className="mb-3">
              <h3 className="text-xs font-semibold text-slate-600">協同介面</h3>
              <p className="mt-0.5 text-[10px] text-slate-400">只改變這個工作視窗，不影響 ChatApp 和角色資料</p>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {COLLABORATION_UI_THEMES.map(item => {
                const active = draft.uiTheme === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      commitDraftChange(previous => ({ ...previous, uiTheme: item.id }));
                      onPreviewTheme(item.id);
                    }}
                    className={`rounded-2xl border px-3 py-3 text-left transition-all active:scale-[.98] ${active ? 'collab-theme-selected border-slate-800 bg-white shadow-sm' : 'border-slate-200 bg-white/65'}`}
                  >
                    <span className="mb-2.5 flex gap-1">
                      {item.swatches.map(color => <span key={color} className="h-4 flex-1 rounded-full border border-black/5" style={{ background: color }} />)}
                    </span>
                    <span className="flex items-center justify-between gap-2">
                      <span>
                        <span className="block text-[11px] font-semibold text-slate-700">{item.label}</span>
                        <span className="mt-0.5 block text-[9px] text-slate-400">{item.caption}</span>
                        <span className="mt-1 block text-[8px] text-slate-400/80">{item.presence}</span>
                      </span>
                      {active && <Check size={14} weight="bold" className="text-slate-800" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section>
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold text-slate-600">自定義 CSS</h3>
                <p className="mt-0.5 text-[10px] leading-5 text-slate-400">疊加在所選風格之上，合法後自動儲存應用。設定頁保留官方樣式，方便修改和恢復。</p>
              </div>
              <button
                type="button"
                disabled={!draft.customCss}
                onClick={() => {
                  cssDirtyRef.current = false;
                  if (cssSaveTimerRef.current) {
                    clearTimeout(cssSaveTimerRef.current);
                    cssSaveTimerRef.current = null;
                  }
                  commitDraftChange(previous => ({ ...previous, customCss: '' }));
                }}
                className="shrink-0 text-xs text-slate-500 disabled:opacity-35"
              >
                清空 CSS
              </button>
            </div>
            <button type="button" onClick={() => setBeautyOpen(true)} className="mb-3 w-full rounded-2xl border border-slate-200 bg-white p-3 text-left text-sm text-slate-700">裝扮收藏與分享 <span className="float-right">›</span><small className="mt-1 block text-slate-400">{packageHas('beautySubmission') ? '儲存多套樣式、切換、投稿或用分享碼領取' : '儲存多套樣式、切換或用分享碼領取'}</small></button>
            <CssCodeEditor
              aria-label="協同自定義 CSS"
              aria-invalid={!cssValidation.isValid}
              aria-describedby="collab-css-help"
              spellCheck={false}
              value={draft.customCss || ''}
              onChange={handleCssChange}
              placeholder={COLLABORATION_CSS_EXAMPLE}
              className="collab-css-editor min-h-48 w-full resize-y rounded-2xl border border-slate-200 bg-white p-3 font-mono text-xs leading-6 text-slate-700 outline-none"
            />
            <p id="collab-css-help" className="mt-2 text-[10px] leading-5 text-slate-400">選擇器以 .collab-ui-root 開頭，只修改協同視窗。可覆蓋 --collab-bg、--collab-ink、--collab-accent 等顏色變數。</p>
            {!cssValidation.isValid && <p role="alert" className="mt-2 text-[11px] leading-5 text-rose-600">{cssValidation.errors.join('；')}</p>}
            <details className="mt-2 text-[10px] leading-5 text-slate-500">
              <summary className="cursor-pointer">檢視範例和常用選擇器</summary>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-xl bg-slate-100 p-3">{COLLABORATION_CSS_EXAMPLE}</pre>
              <p className="mt-2">頂欄 .collab-ui-header · 輸入區 .collab-ui-composer · 使用者氣泡 .collab-message-bubble-user · 角色氣泡 .collab-message-bubble-assistant</p>
            </details>
          </section>

          <section>
            <div className="mb-3">
              <h3 className="text-xs font-semibold text-slate-600">頭像顯示</h3>
              <p className="mt-0.5 text-[10px] text-slate-400">獨立於介面風格；可以保留角色感，也可以排成純 AI 對話</p>
            </div>
            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
              <div className="grid grid-cols-5 border-b border-slate-100">
                {([
                  ['theme', '跟隨風格'],
                  ['both', '雙方'],
                  ['character', '只角色'],
                  ['user', '只自己'],
                  ['none', '不顯示'],
                ] as Array<[CollaborationAvatarMode, string]>).map(([value, label]) => {
                  const active = (draft.avatarMode || 'theme') === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => commitDraftChange(previous => ({ ...previous, avatarMode: value }))}
                      className={`min-w-0 px-1 py-3 text-[10px] font-semibold transition-colors ${active ? 'bg-slate-900 text-white' : 'text-slate-500 active:bg-slate-50'}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-3 gap-px bg-slate-100">
                {([
                  ['circle', '圓形', 'rounded-full', 'h-8 w-8'],
                  ['rounded', '圓角', 'rounded-[9px]', 'h-8 w-8'],
                  ['portrait', '半身卡面', 'rounded-[9px]', 'h-10 w-8'],
                ] as Array<[CollaborationAvatarStyle, string, string, string]>).map(([value, label, radius, size]) => {
                  const active = (draft.avatarStyle || 'circle') === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      disabled={(draft.avatarMode || 'theme') === 'none'}
                      onClick={() => commitDraftChange(previous => ({ ...previous, avatarStyle: value }))}
                      className={`flex min-h-[76px] flex-col items-center justify-center gap-1.5 bg-white py-2 transition-colors disabled:opacity-35 ${active ? 'text-slate-900' : 'text-slate-400 active:bg-slate-50'}`}
                    >
                      <span className={`overflow-hidden ring-2 ${size} ${radius} ${active ? 'ring-slate-800' : 'ring-slate-200'}`}>
                        <TokenImg value={value === 'portrait' ? character.avatar : previewAvatar} alt="" className="h-full w-full object-cover" />
                      </span>
                      <span className="text-[10px] font-semibold">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <p className="mt-2 text-[9px] leading-4 text-slate-400">“跟隨風格”只決定預設顯示誰；頭像形狀仍由你選擇。介面內不會顯示第三方品牌 Logo。</p>
          </section>

          <section>
            <div className="mb-3">
              <h3 className="text-xs font-semibold text-slate-700">ChatApp 最近聊天</h3>
              <p className="mt-0.5 text-[10px] leading-relaxed text-slate-600">每次生成前重新讀取當前角色的最新私聊，不會凍結在剛進入協同工作時。只讀取你選擇的數量，避免無關閒聊長期佔用上下文。</p>
            </div>
            <div className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-2">
              {CHAT_CONTEXT_OPTIONS.map(option => {
                const active = (draft.recentChatContextCount ?? 'configured') === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => commitDraftChange(previous => ({ ...previous, recentChatContextCount: option.value }))}
                    className={`rounded-xl px-2 py-3 text-center transition-colors ${active ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 active:bg-slate-50'}`}
                  >
                    <span className="block text-[11px] font-semibold">{option.label}</span>
                    <span className={`mt-1 block text-[9px] ${active ? 'text-white/70' : 'text-slate-500'}`}>{option.hint}</span>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-slate-600">“使用者設定範圍”會直接讀取 ChatApp 當前實際使用的上下文範圍（含自適應範圍和手動斷點）。最近 10／20 條也只在這個範圍內選取，不會越過手動斷點或記憶水位。沉浸式會沿用 ChatApp 的完整角色上下文；中度協同只附加這些最新對話。修改後會從下一次生成開始生效，包括已有視窗。</p>
          </section>

          <section>
            <div className="mb-3">
              <h3 className="text-xs font-semibold text-slate-600">日常聊天感知</h3>
              <p className="mt-0.5 text-[10px] text-slate-400">決定角色在普通聊天裡是否知道協同入口和檔案櫃</p>
            </div>
            <button
              type="button"
              onClick={() => onToggleChatCollaboration(!chatCollaborationEnabled)}
              className="flex w-full items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white px-4 py-4 text-left active:bg-slate-50"
            >
              <span>
                <span className="block text-sm font-semibold text-slate-700">讓角色知道自己有協同功能</span>
                <span className="mt-1 block text-[10px] leading-relaxed text-slate-500">開啟後，角色會知道可以引導你從 ChatApp 加號頁進入協同工作，也能讀取、傳送檔案櫃裡已有的檔案。不會向普通聊天注入製作規則，也不能在那裡幹活。</span>
              </span>
              <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${chatCollaborationEnabled ? 'bg-indigo-600' : 'bg-slate-200'}`}>
                <span className={`collab-switch-thumb absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${chatCollaborationEnabled ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
              </span>
            </button>
          </section>
        </div>
      </div>
    </div>
  );
};

const AttachmentButton: React.FC<{
  attachment: CollaborationAttachment;
  onOpen: () => void;
}> = ({ attachment, onOpen }) => {
  const isImage = /^image\//i.test(attachment.mimeType);
  const isPdf = attachment.format === 'pdf' || /pdf/i.test(attachment.mimeType);
  return (
  <button type="button" onClick={onOpen} className="mt-2 flex w-full min-w-[210px] items-center gap-3 rounded-2xl border border-black/8 bg-white/72 px-3 py-2.5 text-left text-slate-700 shadow-sm backdrop-blur-sm active:scale-[.99]">
    <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${isImage ? 'bg-sky-100 text-sky-600' : isPdf ? 'bg-rose-100 text-rose-600' : 'bg-indigo-100 text-indigo-600'}`}>
      {attachment.kind === 'installable' ? <Briefcase size={21} weight="fill" /> : isImage ? <ImageSquare size={21} weight="fill" /> : isPdf ? <FilePdf size={21} weight="fill" /> : <FileText size={21} weight="fill" />}
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-xs font-semibold">{attachment.name}</span>
      <span className="mt-0.5 block text-[10px] text-slate-400">{attachment.kind === 'installable' ? `${attachment.installableKind ? COLLABORATION_MAKER_MAP[attachment.installableKind].label : '可安装作品'} · 點選預覽` : `${isImage ? '参考图 · ' : ''}${readableSize(attachment.size)}${attachment.pageCount ? ` · ${attachment.pageCount} 页` : ''}`}</span>
    </span>
    {attachment.kind === 'installable' ? <Eye size={17} className="shrink-0 text-slate-400" /> : <DownloadSimple size={17} className="shrink-0 text-slate-400" />}
  </button>
  );
};

const MakerStudio: React.FC<{
  activeKind?: CollaborationMakerKind;
  onChoose: (kind?: CollaborationMakerKind) => void;
  onClose: () => void;
}> = ({ activeKind, onChoose, onClose }) => (
  <div className="absolute inset-0 z-[70] flex flex-col bg-[#f7f8fb] animate-[collabFade_.18s_ease-out]">
    <header className="collab-safe-header flex h-16 shrink-0 items-center border-b border-slate-200/80 bg-white/90 px-3 backdrop-blur-xl">
      <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 active:bg-slate-100" aria-label="返回"><ArrowLeft size={22} /></button>
      <div className="min-w-0 flex-1 px-2"><h2 className="text-[15px] font-semibold text-slate-800">和角色一起製作</h2><p className="text-[10px] text-slate-400">選擇後只給當前協同視窗注入對應製作規範</p></div>
    </header>
    <div className="flex-1 overflow-y-auto px-5 pb-10 pt-7">
      <div className="mx-auto max-w-xl">
        <p className="text-[11px] font-semibold uppercase tracking-[.18em] text-slate-400">Beautification & Assets</p>
        {activeKind && <button type="button" onClick={() => onChoose(undefined)} className="mt-3 flex items-center gap-2 rounded-full bg-white px-4 py-2 text-xs text-slate-600"><X size={14} />取消製作，回到普通協同</button>}
        <div className="mt-4 border-y border-slate-200/80">
          {COLLABORATION_MAKERS.map((maker, index) => (
            <button key={maker.kind} type="button" aria-pressed={activeKind === maker.kind} onClick={() => onChoose(maker.kind)} className={`group flex w-full items-center gap-4 py-4 text-left transition-colors active:bg-white ${index < COLLABORATION_MAKERS.length - 1 ? 'border-b border-slate-200/70' : ''}`}>
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl text-sm font-bold text-white shadow-sm" style={{ background: maker.accent }}>{maker.shortLabel.slice(0, 1)}</span>
              <span className="min-w-0 flex-1"><span className="flex items-center gap-2 text-sm font-semibold text-slate-800">{maker.label}{activeKind === maker.kind && <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[9px] text-indigo-600">當前</span>}</span><span className="mt-1 block text-[11px] leading-relaxed text-slate-400">{maker.description}</span></span>
              <span className="text-slate-300 transition-transform group-hover:translate-x-1">→</span>
            </button>
          ))}
        </div>
        <p className="mt-5 text-[10px] leading-relaxed text-slate-400">作品會先留在協同窗口裡。只有你點「預覽」並確認「使用該作品」後，才會寫入角色或對應的原生預設。</p>
      </div>
    </div>
  </div>
);

const CHARACTER_PICKER_PAGE_SIZE = 5;

const CharacterTargetPicker: React.FC<{
  open: boolean;
  characters: CharacterProfile[];
  selectedId: string;
  allowEmpty: boolean;
  onChoose: (id: string) => void;
  onClose: () => void;
}> = ({ open, characters, selectedId, allowEmpty, onChoose, onClose }) => {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const filteredCharacters = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return characters;
    return characters.filter(item => (
      item.name.toLocaleLowerCase().includes(normalized)
      || String(item.description || '').toLocaleLowerCase().includes(normalized)
    ));
  }, [characters, query]);
  const pageCount = Math.max(1, Math.ceil(filteredCharacters.length / CHARACTER_PICKER_PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const shownCharacters = filteredCharacters.slice(
    safePage * CHARACTER_PICKER_PAGE_SIZE,
    (safePage + 1) * CHARACTER_PICKER_PAGE_SIZE,
  );

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setPage(0);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="absolute inset-0 z-[100] flex items-end justify-center bg-slate-950/55 px-3 pt-10 backdrop-blur-[2px] animate-[collabFade_.16s_ease-out]" role="dialog" aria-modal="true" aria-label="選擇角色">
      <button type="button" className="absolute inset-0" onClick={onClose} aria-label="關閉角色選擇" />
      <section className="relative z-10 flex max-h-[88%] w-full max-w-[520px] flex-col overflow-hidden rounded-t-[28px] bg-[#f8f9fc] text-slate-800 shadow-2xl animate-[collabEnter_.2s_ease-out]">
        <header className="flex shrink-0 items-center gap-3 border-b border-slate-200/80 px-4 py-3.5">
          <div className="min-w-0 flex-1"><h3 className="text-[16px] font-semibold">選擇角色</h3><p className="mt-0.5 text-[10px] text-slate-400">每頁顯示 5 位，可按名字或簡介搜尋</p></div>
          <button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full text-slate-400 active:bg-slate-200/70" aria-label="關閉"><X size={19} /></button>
        </header>

        <div className="shrink-0 px-4 pb-2 pt-3">
          <label className="flex h-11 items-center gap-2 rounded-2xl bg-slate-100 px-3 ring-1 ring-transparent focus-within:bg-white focus-within:ring-slate-300">
            <MagnifyingGlass size={17} className="shrink-0 text-slate-400" />
            <input value={query} onChange={event => { setQuery(event.target.value); setPage(0); }} placeholder="搜尋角色" className="min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none placeholder:text-slate-400" />
            {query && <button type="button" onClick={() => { setQuery(''); setPage(0); }} className="grid h-7 w-7 place-items-center rounded-full text-slate-400 active:bg-slate-200" aria-label="清空搜尋"><X size={14} /></button>}
          </label>
          {allowEmpty && (
            <button type="button" onClick={() => onChoose('')} className={`mt-2 flex h-10 w-full items-center justify-between rounded-xl px-3 text-left text-xs transition-colors ${!selectedId ? 'bg-emerald-50 font-semibold text-emerald-700' : 'text-slate-500 active:bg-slate-100'}`}>
              <span>只儲存到作品庫，不掛載角色</span>{!selectedId && <Check size={16} weight="bold" />}
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-1">
          {shownCharacters.map(item => {
            const selected = item.id === selectedId;
            return (
              <button key={item.id} type="button" onClick={() => onChoose(item.id)} className={`flex h-[62px] w-full items-center gap-3 rounded-2xl px-3 text-left transition-colors ${selected ? 'bg-white shadow-sm ring-1 ring-slate-200/80' : 'active:bg-slate-100'}`} aria-current={selected ? 'true' : undefined}>
                <TokenImg value={item.avatar} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-black/5" />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-700">{item.name}</span><span className="mt-0.5 block truncate text-[10px] text-slate-400">{item.description || '暫無角色簡介'}</span></span>
                <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full ${selected ? 'bg-slate-900 text-white' : 'border border-slate-200 text-transparent'}`}><Check size={13} weight="bold" /></span>
              </button>
            );
          })}
          {shownCharacters.length === 0 && <div className="grid h-[180px] place-items-center text-xs text-slate-400">沒有找到匹配的角色</div>}
        </div>

        <footer className="flex shrink-0 items-center justify-between border-t border-slate-200/80 bg-white/80 px-4 pb-[max(.9rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl">
          <span className="text-[10px] tabular-nums text-slate-400">{filteredCharacters.length} 位角色 · 第 {safePage + 1}/{pageCount} 頁</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => setPage(value => Math.max(0, value - 1))} disabled={safePage === 0} className="grid h-9 w-9 place-items-center rounded-full bg-slate-100 text-slate-600 disabled:opacity-30" aria-label="上一頁"><CaretLeft size={17} /></button>
            <button type="button" onClick={() => setPage(value => Math.min(pageCount - 1, value + 1))} disabled={safePage >= pageCount - 1} className="grid h-9 w-9 place-items-center rounded-full bg-slate-900 text-white disabled:opacity-30" aria-label="下一頁"><CaretRight size={17} /></button>
          </div>
        </footer>
      </section>
    </div>
  );
};

const InstallablePreview: React.FC<{
  artifact: CollaborationInstallableArtifact;
  characters: CharacterProfile[];
  currentCharacterId: string;
  onInstall: (targetCharacterId?: string) => Promise<void>;
  onClose: () => void;
}> = ({ artifact, characters, currentCharacterId, onInstall, onClose }) => {
  const definition = COLLABORATION_MAKER_MAP[artifact.kind];
  const chatPreview = useMemo(()=> {
    if(!['whitebox-css','bubble-theme','psyche-css'].includes(artifact.kind))return null;
    try{return {format:'sullyos-chat-decoration',version:1,name:artifact.title,parts:artifact.kind==='bubble-theme'?{bubbles:installableToChatTheme(artifact)}:artifact.kind==='psyche-css'?{psyche:{styleId:'echo',customCss:String(artifact.payload.css||'')}}:{css:String(artifact.payload.css||'')}};}catch{return null;}
  },[artifact]);
  const errors = useMemo(() => validateInstallableArtifact(artifact), [artifact]);
  // 桌面组件模板不能进下面那个 sandbox="" 的预览文档（文档的 CSP 禁止再嵌 iframe），改走和桌面同一套隔离的 TemplateWidgetFrame
  const launcherWidget = useMemo(() => {
    if (artifact.kind !== 'launcher-widget') return null;
    const result = validateCustomWidget(artifact.payload);
    return result.ok ? result.widget : null;
  }, [artifact]);
  // 会覆盖桌面上已有内容的两种作品，安装前先确认
  const os = useOptionalOS();
  const replaceNotice = useMemo(() => {
    const theme = os?.theme;
    if (artifact.kind === 'launcher-widget') {
      const id = artifact.payload.id;
      return Array.isArray(theme?.launcherCustomWidgets) && theme.launcherCustomWidgets.some(item => item?.id === id)
        ? `组件库里已经有 id 为「${String(id)}」的模板。替换后，桌面上已经放着的这个组件会跟着变成新模板。`
        : '';
    }
    if (artifact.kind === 'launcher-widget-css') {
      return typeof theme?.launcherWidgetCss === 'string' && theme.launcherWidgetCss.trim() ? '现在的桌面组件样式会被这件作品整段替换。' : '';
    }
    return '';
  }, [artifact, os?.theme]);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [targetId, setTargetId] = useState(definition.target === 'optional-character' ? '' : currentCharacterId);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  const selectedCharacter = characters.find(item => item.id === targetId);
  const closeTargetPicker = useCallback(() => setTargetPickerOpen(false), []);
  const install = async () => {
    setInstalling(true);
    try { await onInstall(targetId || undefined); } finally { setInstalling(false); }
  };
  return (
    <div className="absolute inset-0 z-[80] flex flex-col bg-[#11131a] text-white animate-[collabFade_.18s_ease-out]">
      <header className="collab-safe-header flex h-16 shrink-0 items-center border-b border-white/10 px-3">
        <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full text-white/75 active:bg-white/10" aria-label="關閉預覽"><X size={21} /></button>
        <div className="min-w-0 flex-1 px-2"><p className="text-[9px] uppercase tracking-[.18em] text-white/40">{definition.label} · Preview</p><h2 className="truncate text-sm font-semibold">{artifact.title}</h2></div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto bg-[#1a1d26] p-3 sm:p-5">
        {artifact.kind === 'launcher-widget'
          ? (launcherWidget ? <div className="mx-auto max-w-sm"><CustomWidgetPreview widget={launcherWidget} cell={64} /></div> : null)
          : chatPreview ? <div className="mx-auto max-w-sm rounded-2xl bg-white p-3 text-slate-700"><BeautyPresetPreview data={chatPreview}/></div> : <iframe title={`${artifact.title}預覽`} sandbox="" srcDoc={buildInstallablePreviewDocument(artifact)} className="h-full w-full rounded-[24px] border-0 bg-white shadow-2xl" />}
      </div>
      <div className="shrink-0 border-t border-white/10 bg-[#11131a] px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
        {errors.length > 0 ? <div className="mb-3 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] leading-relaxed text-rose-200">{errors[0]}</div> : null}
        {(definition.target === 'character' || definition.target === 'optional-character') && (
          <div className="mb-3">
            <span className="mb-1.5 block text-[10px] text-white/45">{definition.target === 'optional-character' ? '掛載給角色（可選）' : '使用這件作品的角色'}</span>
            <button type="button" onClick={() => setTargetPickerOpen(true)} className="flex h-12 w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/8 px-3 text-left transition-colors active:bg-white/12">
              {selectedCharacter ? <TokenImg value={selectedCharacter.avatar} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-white/15" /> : <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/8 text-xs text-white/35">＋</span>}
              <span className={`min-w-0 flex-1 truncate text-sm ${selectedCharacter ? 'text-white' : 'text-white/50'}`}>{selectedCharacter?.name || (definition.target === 'optional-character' ? '點選選擇角色，或只儲存到作品庫' : '點選選擇角色')}</span>
              <CaretRight size={16} className="shrink-0 text-white/35" />
            </button>
          </div>
        )}
        <button type="button" onClick={() => { if (replaceNotice) setConfirmReplace(true); else void install(); }} disabled={errors.length > 0 || installing || (definition.target === 'character' && !targetId)} className="flex h-12 w-full items-center justify-center rounded-2xl bg-white text-sm font-semibold text-slate-950 disabled:opacity-35 active:scale-[.99]">{installing ? '正在儲存…' : definition.target === 'new-character' ? '建立這個角色' : '使用該作品'}</button>
      </div>
      <CharacterTargetPicker
        open={targetPickerOpen}
        characters={characters}
        selectedId={targetId}
        allowEmpty={definition.target === 'optional-character'}
        onChoose={id => { setTargetId(id); setTargetPickerOpen(false); }}
        onClose={closeTargetPicker}
      />
      {confirmReplace && (
        <BeautyConfirmDialog title="替換現有內容？" confirm="替换" onClose={() => setConfirmReplace(false)} onConfirm={() => onInstall(targetId || undefined)}>
          <p>{replaceNotice}</p>
        </BeautyConfirmDialog>
      )}
    </div>
  );
};

const CollaborationInline: React.FC<{ spans: CollaborationInlineSpan[] }> = ({ spans }) => (
  <>
    {spans.map((span, index) => {
      const key = `${span.kind}-${index}`;
      if (span.kind === 'bold') return <strong key={key} className="font-semibold">{span.text}</strong>;
      if (span.kind === 'italic') return <em key={key}>{span.text}</em>;
      if (span.kind === 'code') return <code key={key} className="rounded bg-black/7 px-1.5 py-0.5 font-mono text-[.88em]">{span.text}</code>;
      if (span.kind === 'link' && span.href && /^(https?:|mailto:)/i.test(span.href)) {
        return <a key={key} href={span.href} target="_blank" rel="noreferrer" className="font-medium underline decoration-current/35 underline-offset-2">{span.text}</a>;
      }
      return <React.Fragment key={key}>{span.text}</React.Fragment>;
    })}
  </>
);

const CollaborationMarkdownView: React.FC<{ content: string }> = ({ content }) => (
  <div className="min-w-0 max-w-full overflow-hidden break-words [overflow-wrap:anywhere]">
    {parseCollaborationMarkdown(normalizeCollaborationVisibleText(content)).map((block, index) => {
      const key = `${block.type}-${index}`;
      if (block.type === 'blank') return <div key={key} className="h-3" aria-hidden="true" />;
      if (block.type === 'divider') return <hr key={key} className="my-4 border-current/15" />;
      if (block.type === 'code') {
        return (
          <pre key={key} className="my-2 max-w-full overflow-x-auto rounded-xl bg-black/7 px-3 py-2 font-mono text-[12px] leading-5">
            <code>{block.text}</code>
          </pre>
        );
      }
      if (block.type === 'heading') {
        const headingClass = block.level === 1
          ? 'mb-2 mt-1 text-[1.24em] font-bold leading-snug'
          : block.level === 2
            ? 'mb-1.5 mt-1 text-[1.12em] font-bold leading-snug'
            : 'mb-1 mt-0.5 font-semibold leading-snug';
        return <div key={key} role="heading" aria-level={block.level} className={headingClass}><CollaborationInline spans={block.spans} /></div>;
      }
      if (block.type === 'bullet') {
        return <div key={key} className="flex gap-2 pl-1"><span aria-hidden="true">•</span><span className="min-w-0"><CollaborationInline spans={block.spans} /></span></div>;
      }
      if (block.type === 'ordered') {
        return <div key={key} className="flex gap-2 pl-1"><span className="tabular-nums opacity-65">{block.ordinal}.</span><span className="min-w-0"><CollaborationInline spans={block.spans} /></span></div>;
      }
      if (block.type === 'check') {
        return <div key={key} className="flex gap-2 pl-1"><span aria-hidden="true" className="font-semibold opacity-75">{block.checked ? '☒' : '☐'}</span><span className="min-w-0"><CollaborationInline spans={block.spans} /></span></div>;
      }
      if (block.type === 'quote') {
        return <blockquote key={key} className="my-1 border-l-2 border-current/20 pl-3 italic opacity-80"><CollaborationInline spans={block.spans} /></blockquote>;
      }
      return <p key={key} className="whitespace-pre-wrap"><CollaborationInline spans={block.spans} /></p>;
    })}
  </div>
);

const CollaborationThinkingBlock: React.FC<{ chain: string }> = ({ chain }) => {
  const [expanded, setExpanded] = useState(false);
  const text = chain.trim();
  if (!text) return null;
  const preview = text.replace(/\s+/g, ' ').slice(0, 44);
  return (
    <div className="collab-thinking mb-2.5 overflow-hidden rounded-[15px] border border-slate-200/80 bg-slate-50/80 text-slate-600">
      <button type="button" onClick={() => setExpanded(value => !value)} aria-expanded={expanded} className="flex w-full items-center gap-2 px-3 py-2.5 text-left active:bg-slate-100/80">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-white text-[12px] shadow-sm">💭</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[10px] font-semibold tracking-[.08em] text-slate-500">思考過程</span>
          {!expanded && <span className="mt-0.5 block truncate text-[10px] text-slate-400">{preview}{text.length > 44 ? '…' : ''}</span>}
        </span>
        <CaretDown size={14} className={`shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>
      {expanded && <div className="max-h-72 overflow-y-auto border-t border-slate-200/70 px-3.5 py-3 text-[11px] leading-[1.75] whitespace-pre-wrap break-words">{text}</div>}
    </div>
  );
};

interface CollaborationVoiceUiState {
  loading?: boolean;
  playing?: boolean;
  url?: string;
}

const CollaborationVoiceBar: React.FC<{
  speech: string;
  subtitle?: string;
  state?: CollaborationVoiceUiState;
  onPlay: () => void;
}> = ({ speech, subtitle, state, onPlay }) => {
  const [showText, setShowText] = useState(false);
  return (
    <div className="collab-voice mt-2.5 max-w-[280px] overflow-hidden rounded-[17px] border border-black/5 bg-black/[.035]">
      <div className="flex w-full items-center gap-2 px-2.5 py-2">
        <button type="button" onClick={onPlay} disabled={state?.loading} aria-label={state?.playing ? '暫停語音' : '播放語音'} className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/85 text-[12px] text-slate-600 shadow-sm active:scale-95 disabled:opacity-70">
          {state?.loading ? <SpinnerGap size={15} className="animate-spin" /> : state?.playing ? 'Ⅱ' : '▶'}
        </button>
        <button type="button" onClick={onPlay} disabled={state?.loading} aria-label={state?.playing ? '暫停語音' : '播放語音'} className="flex h-8 min-w-0 flex-1 items-center gap-[3px] disabled:opacity-70">
          {[5, 11, 7, 16, 9, 13, 6, 15, 8, 12, 5, 10, 7, 14, 6, 9].map((height, index) => (
            <span key={index} className={`w-[2.5px] rounded-full bg-current opacity-35 ${state?.playing ? 'animate-pulse' : ''}`} style={{ height, animationDelay: `${index * 55}ms` }} />
          ))}
        </button>
        <button type="button" onClick={() => setShowText(value => !value)} className="shrink-0 rounded-lg bg-black/[.045] px-2 py-1 text-[9px] font-medium text-slate-500">{showText ? '收起' : '轉文字'}</button>
      </div>
      {showText && (
        <div className="border-t border-black/5 px-3.5 py-3 text-[11px] leading-relaxed text-slate-600">
          <div className="whitespace-pre-wrap">{speech}</div>
          {subtitle && <div className="mt-1.5 border-t border-current/10 pt-1.5 opacity-65">{subtitle}</div>}
        </div>
      )}
    </div>
  );
};

const CollaborationEmojiCard: React.FC<{ name: string; emoji?: Emoji }> = ({ name, emoji }) => (
  emoji
    ? <TokenImg value={emoji.url} alt={emoji.name} title={emoji.name} className="collab-emoji mt-2 max-h-36 max-w-36 object-contain" />
    : <div className="mt-2 rounded-xl border border-dashed border-current/15 px-3 py-2 text-[10px] opacity-55">表情包未找到：{name}</div>
);

const useCollaborationLongPress = (onLongPress: () => void) => {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressedRef = useRef(false);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  const clearTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    originRef.current = null;
  }, []);
  useEffect(() => clearTimer, [clearTimer]);
  const isInteractiveTarget = (target: EventTarget | null) => (
    target instanceof Element && !!target.closest('button, a, input, textarea, select, label')
  );
  return {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || isInteractiveTarget(event.target)) return;
      clearTimer();
      longPressedRef.current = false;
      originRef.current = { x: event.clientX, y: event.clientY };
      timerRef.current = setTimeout(() => {
        longPressedRef.current = true;
        originRef.current = null;
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(12);
        onLongPress();
      }, 520);
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      const origin = originRef.current;
      if (origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 10) clearTimer();
    },
    onPointerUp: clearTimer,
    onPointerCancel: clearTimer,
    onPointerLeave: clearTimer,
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      if (isInteractiveTarget(event.target)) return;
      event.preventDefault();
      clearTimer();
      if (longPressedRef.current) return;
      onLongPress();
    },
    onClickCapture: (event: React.MouseEvent<HTMLElement>) => {
      if (!longPressedRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      longPressedRef.current = false;
    },
  };
};

const MessageBubble: React.FC<{
  message: CollaborationMessage;
  character: CharacterProfile;
  user: UserProfile;
  theme: ChatTheme;
  uiTheme: CollaborationUiTheme;
  emojis: Emoji[];
  emojiCategories: EmojiCategory[];
  voiceState?: CollaborationVoiceUiState;
  onPlayVoice: (message: CollaborationMessage) => void;
  onOpenAttachment: (attachment: CollaborationAttachment) => void;
  onLongPress: (message: CollaborationMessage) => void;
}> = ({ message, character, user, theme, uiTheme, emojis, emojiCategories, voiceState, onPlayVoice, onOpenAttachment, onLongPress }) => {
  const longPressHandlers = useCollaborationLongPress(() => onLongPress(message));
  if (message.role === 'system') {
    return <div {...longPressHandlers} className="collab-message-system mx-auto my-3 max-w-[82%] rounded-full bg-slate-900/6 px-4 py-2 text-center text-[11px] leading-relaxed text-slate-500">{message.content}</div>;
  }
  const isUser = message.role === 'user';
  const richOutput = isUser ? null : parseCollaborationRichOutput(message.content);
  const style = isUser ? theme.user : theme.ai;
  const avatar = isUser ? (user.perCharAvatars?.[character.id] || user.avatar) : character.avatar;
  return (
    <div {...longPressHandlers} className={`collab-message-row ${isUser ? 'collab-message-row-user flex-row-reverse' : 'collab-message-row-assistant'} flex items-end gap-2.5 px-4 py-2`}>
      <TokenImg value={avatar} alt={isUser ? user.name : character.name} className={`collab-message-avatar ${isUser ? 'collab-message-avatar-user' : 'collab-message-avatar-assistant'} h-8 w-8 shrink-0 rounded-full object-cover shadow-sm ring-1 ring-black/5`} />
      <div className={`collab-message-stack min-w-0 max-w-[78%] ${isUser ? 'items-end' : 'items-start'} flex flex-col`} data-ui-theme={uiTheme}>
        <div
          className={`collab-message-bubble min-w-0 max-w-full ${isUser ? 'collab-message-bubble-user' : 'collab-message-bubble-assistant'} px-4 py-3 text-[15px] leading-7 shadow-sm`}
          style={{
            color: style.textColor || (isUser ? '#fff' : '#1e293b'),
            backgroundColor: withAlpha(style.backgroundColor, style.opacity ?? 1, isUser ? '#6366f1' : '#fff'),
            borderRadius: style.borderRadius ?? 20,
          }}
        >
          {!isUser && message.thinkingChain && <CollaborationThinkingBlock chain={message.thinkingChain} />}
          {isUser && message.requestedFormat && <div className="mb-1.5 text-[9px] font-semibold opacity-65">交付格式 · {OUTPUT_FORMAT_LABELS[message.requestedFormat]}</div>}
          {isUser && message.content && <CollaborationMarkdownView content={message.content} />}
          {!isUser && richOutput?.text && <CollaborationMarkdownView content={richOutput.text} />}
          {!isUser && richOutput?.voice && (
            <CollaborationVoiceBar
              speech={richOutput.voice.speech || richOutput.voice.rawSpeech}
              subtitle={richOutput.voice.subtitle}
              state={voiceState}
              onPlay={() => onPlayVoice(message)}
            />
          )}
          {!isUser && richOutput?.emojiNames.map((name, index) => (
            <CollaborationEmojiCard key={`${name}-${index}`} name={name} emoji={resolveCollaborationEmoji(name, emojis, emojiCategories)} />
          ))}
          {(message.attachments || []).map(attachment => (
            <AttachmentButton key={attachment.id} attachment={attachment} onOpen={() => onOpenAttachment(attachment)} />
          ))}
        </div>
        <span className="collab-message-time mt-1 px-1 text-[9px] text-slate-400">{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
      </div>
    </div>
  );
};

const collaborationFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
};

const CollaborationLibraryRow: React.FC<{
  file: CollaborationLibraryFile;
  onOpen: () => void;
  onLongPress: () => void;
}> = ({ file, onOpen, onLongPress }) => {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressedRef = useRef(false);
  const clearTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  const startPress = () => {
    clearTimer();
    longPressedRef.current = false;
    timerRef.current = setTimeout(() => {
      longPressedRef.current = true;
      onLongPress();
    }, 520);
  };
  useEffect(() => clearTimer, []);
  return (
    <button
      type="button"
      onPointerDown={startPress}
      onPointerUp={clearTimer}
      onPointerCancel={clearTimer}
      onPointerLeave={clearTimer}
      onContextMenu={event => { event.preventDefault(); clearTimer(); onLongPress(); }}
      onClick={event => {
        if (longPressedRef.current) {
          event.preventDefault();
          longPressedRef.current = false;
          return;
        }
        onOpen();
      }}
      className="collab-library-row flex w-full items-center gap-3 border-b border-slate-200/65 px-4 py-3.5 text-left transition-colors active:bg-slate-100"
    >
      <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-[14px] ${file.kind === 'installable' ? 'bg-violet-50 text-violet-500' : /^image\//i.test(file.mimeType) ? 'bg-sky-50 text-sky-500' : file.format === 'pdf' ? 'bg-rose-50 text-rose-500' : 'bg-indigo-50 text-indigo-500'}`}>
        {file.kind === 'installable' ? <Briefcase size={22} weight="duotone" /> : /^image\//i.test(file.mimeType) ? <ImageSquare size={22} weight="duotone" /> : file.format === 'pdf' ? <FilePdf size={22} weight="duotone" /> : <FileText size={22} weight="duotone" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold text-slate-700">{file.name}</span>
        <span className="mt-1 block truncate text-[10px] text-slate-400">{file.kind === 'installable' && file.installableKind ? COLLABORATION_MAKER_MAP[file.installableKind]?.label || '可安裝作品' : file.sessionTitle} · {collaborationFileSize(file.size)} · {new Date(file.createdAt).toLocaleDateString()}</span>
      </span>
      {file.kind === 'installable' ? <Eye size={18} className="shrink-0 text-slate-300" /> : <DownloadSimple size={18} className="shrink-0 text-slate-300" />}
    </button>
  );
};

const CollaborationFileLibrary: React.FC<{
  open: boolean;
  files: CollaborationLibraryFile[];
  loading: boolean;
  onClose: () => void;
  onOpen: (file: CollaborationLibraryFile) => void;
  onDelete: (file: CollaborationLibraryFile) => void;
}> = ({ open, files, loading, onClose, onOpen, onDelete }) => {
  const [query, setQuery] = useState('');
  const [actionFile, setActionFile] = useState<CollaborationLibraryFile | null>(null);
  useEffect(() => {
    if (!open) {
      setQuery('');
      setActionFile(null);
    }
  }, [open]);
  if (!open) return null;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const shown = normalizedQuery
    ? files.filter(file => `${file.name} ${file.sessionTitle} ${file.format || ''} ${file.installableKind || ''} ${COLLABORATION_LIBRARY_GROUP_LABELS[collaborationLibraryGroupOf(file)]}`.toLocaleLowerCase().includes(normalizedQuery))
    : files;
  const grouped = (['beautification', 'character', 'app', 'document'] as CollaborationLibraryGroup[])
    .map(group => ({ group, files: shown.filter(file => collaborationLibraryGroupOf(file) === group) }))
    .filter(section => section.files.length > 0);
  return (
    <div className="collab-file-library absolute inset-0 z-[70] flex flex-col bg-[#f8f9fc]">
      <header className="collab-safe-header flex h-16 shrink-0 items-center gap-2 border-b border-slate-200/80 bg-white/92 px-3 backdrop-blur-xl">
        <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 active:bg-slate-100" aria-label="關閉檔案庫"><ArrowLeft size={21} /></button>
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] font-semibold text-slate-800">協同檔案與作品</h2>
          <p className="text-[10px] text-slate-400">{files.length} 份 · 來自全部協同視窗</p>
        </div>
      </header>

      <div className="border-b border-slate-200/70 bg-white px-4 py-3">
        <label className="flex items-center gap-2 rounded-[14px] bg-slate-100 px-3 py-2.5">
          <MagnifyingGlass size={16} className="text-slate-400" />
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜尋檔名或協同視窗" className="min-w-0 flex-1 bg-transparent text-[13px] text-slate-700 outline-none placeholder:text-slate-400" />
          {query && <button type="button" onClick={() => setQuery('')} className="text-slate-400" aria-label="清空搜尋"><X size={15} /></button>}
        </label>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        {loading ? (
          <div className="flex items-center justify-center gap-2 px-6 py-20 text-xs text-slate-400"><SpinnerGap size={17} className="animate-spin" />正在讀取檔案庫</div>
        ) : shown.length > 0 ? (
          <div>
            {grouped.map(section => (
              <section key={section.group}>
                <h3 className="border-y border-slate-200/70 bg-slate-50 px-4 py-2 text-[10px] font-semibold tracking-[.12em] text-slate-400">{COLLABORATION_LIBRARY_GROUP_LABELS[section.group]} · {section.files.length}</h3>
                <div className="bg-white">
                  {section.files.map(file => <CollaborationLibraryRow key={file.assetId} file={file} onOpen={() => onOpen(file)} onLongPress={() => setActionFile(file)} />)}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="px-8 py-20 text-center">
            <Folder size={38} weight="duotone" className="mx-auto text-slate-300" />
            <p className="mt-4 text-sm font-semibold text-slate-500">{query ? '沒有找到對應內容' : '還沒有協同檔案或作品'}</p>
            <p className="mt-1 text-[11px] leading-5 text-slate-400">製作或上傳併發送後的文件、美化和角色資料會收在這裡。</p>
          </div>
        )}
        {!loading && files.length > 0 && <p className="px-5 py-4 text-center text-[10px] text-slate-400">點選預覽 / 分享 / 匯出 · 長按管理檔案或作品</p>}
      </div>

      {actionFile && (
        <>
          <button type="button" aria-label="關閉檔案操作" onClick={() => setActionFile(null)} className="absolute inset-0 z-10 bg-slate-950/25" />
          <div className="absolute inset-x-3 bottom-[max(.75rem,env(safe-area-inset-bottom))] z-20 overflow-hidden rounded-[22px] bg-white shadow-[0_20px_60px_rgba(15,23,42,.22)]">
            <div className="border-b border-slate-100 px-5 py-4">
              <p className="truncate text-[12px] font-semibold text-slate-700">{actionFile.name}</p>
              <p className="mt-1 text-[10px] text-slate-400">刪除後，聊天裡已經發出的同一檔案或作品也將無法再次開啟。</p>
            </div>
            <button type="button" onClick={() => { const file = actionFile; setActionFile(null); onDelete(file); }} className="flex w-full items-center justify-center gap-2 px-4 py-4 text-[13px] font-semibold text-rose-600 active:bg-rose-50"><Trash size={17} />刪除這項內容</button>
            <button type="button" onClick={() => setActionFile(null)} className="w-full border-t border-slate-100 px-4 py-3.5 text-[12px] font-semibold text-slate-500 active:bg-slate-50">取消</button>
          </div>
        </>
      )}
    </div>
  );
};

const SessionDrawer: React.FC<{
  open: boolean;
  sessions: CollaborationSession[];
  categories: CollaborationCategory[];
  activeSessionId: string | null;
  filter: SessionFilter;
  categoryFilter: string;
  onFilter: (filter: SessionFilter) => void;
  onCategoryFilter: (id: string) => void;
  onChoose: (id: string) => void;
  onNew: () => void;
  onClose: () => void;
  onArchive: (session: CollaborationSession, archived: boolean) => void;
  onDelete: (session: CollaborationSession) => void;
  onMove: (session: CollaborationSession, categoryId?: string) => void;
  onCreateCategory: (name: string) => void;
  onDeleteCategory: (category: CollaborationCategory) => void;
}> = ({
  open, sessions, categories, activeSessionId, filter, categoryFilter,
  onFilter, onCategoryFilter, onChoose, onNew, onClose, onArchive, onDelete,
  onMove, onCreateCategory, onDeleteCategory,
}) => {
  const [categoryName, setCategoryName] = useState('');
  const shown = sessions.filter(session => {
    if (filter === 'active' && session.archivedAt) return false;
    if (filter === 'archived' && !session.archivedAt) return false;
    return categoryFilter === 'all' || session.categoryId === categoryFilter;
  });
  return (
    <>
      <button type="button" aria-label="關閉會話列表" onClick={onClose} className={`absolute inset-0 z-40 bg-slate-950/25 transition-opacity ${open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'}`} />
      <aside className={`absolute inset-y-0 left-0 z-50 flex w-[88%] max-w-[340px] flex-col bg-[#f8f9fc] transition-transform duration-300 ease-out ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <header className="collab-safe-header flex h-16 shrink-0 items-center border-b border-slate-200/80 bg-white/85 px-4 backdrop-blur-xl">
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-semibold text-slate-800">協同視窗</h2>
            <p className="text-[10px] text-slate-400">每個視窗的上下文彼此獨立</p>
          </div>
          <button type="button" onClick={onNew} className="grid h-9 w-9 place-items-center rounded-full bg-slate-900 text-white active:scale-95" aria-label="新建視窗"><Plus size={18} weight="bold" /></button>
        </header>

        <div className="flex gap-5 border-b border-slate-200/70 bg-white px-4 pt-3">
          {(['active', 'archived'] as SessionFilter[]).map(value => (
            <button key={value} type="button" onClick={() => onFilter(value)} className={`border-b-2 pb-2.5 text-xs font-semibold ${filter === value ? 'border-slate-900 text-slate-800' : 'border-transparent text-slate-400'}`}>
              {value === 'active' ? '進行中' : '已歸檔'}
            </button>
          ))}
        </div>

        <div className="flex gap-2 overflow-x-auto border-b border-slate-200/60 px-4 py-3 no-scrollbar">
          <button type="button" onClick={() => onCategoryFilter('all')} className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] ${categoryFilter === 'all' ? 'bg-slate-900 text-white' : 'bg-white text-slate-500'}`}>全部</button>
          {categories.map(category => (
            <button key={category.id} type="button" onClick={() => onCategoryFilter(category.id)} onContextMenu={event => { event.preventDefault(); onDeleteCategory(category); }} className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] ${categoryFilter === category.id ? 'bg-slate-900 text-white' : 'bg-white text-slate-500'}`}>{category.name}</button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto">
          {shown.map(session => (
            <div key={session.id} className={`group border-b border-slate-200/60 px-4 py-3 ${activeSessionId === session.id ? 'bg-white' : ''}`}>
              <button type="button" onClick={() => onChoose(session.id)} className="w-full text-left">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${session.mode === 'immersive' ? 'bg-indigo-500' : 'bg-slate-400'}`} />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-700">{displaySessionTitle(session.title)}</span>
                  <span className="text-[9px] text-slate-400">{new Date(session.updatedAt).toLocaleDateString([], { month: 'numeric', day: 'numeric' })}</span>
                </div>
                <p className="mt-1 truncate pl-4 text-[11px] text-slate-400">{session.lastMessagePreview || MODE_LABELS[session.mode]}</p>
              </button>
              <div className="mt-2 flex items-center gap-2 pl-4">
                <select value={session.categoryId || ''} onChange={event => onMove(session, event.target.value || undefined)} className="max-w-[120px] bg-transparent text-[10px] text-slate-400 outline-none">
                  <option value="">未分類</option>
                  {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
                </select>
                <span className="flex-1" />
                <button type="button" onClick={() => onArchive(session, !session.archivedAt)} className="text-[10px] text-slate-400 hover:text-slate-700">{session.archivedAt ? '撤銷歸檔' : '歸檔'}</button>
                <button type="button" onClick={() => onDelete(session)} className="text-[10px] text-rose-400 hover:text-rose-600">刪除</button>
              </div>
            </div>
          ))}
          {shown.length === 0 && <div className="px-6 py-16 text-center text-xs text-slate-400">這裡還沒有視窗</div>}
        </div>

        <form onSubmit={event => { event.preventDefault(); const value = categoryName.trim(); if (!value) return; onCreateCategory(value); setCategoryName(''); }} className="flex shrink-0 gap-2 border-t border-slate-200 bg-white p-3">
          <input value={categoryName} onChange={event => setCategoryName(event.target.value)} placeholder="新分類" className="min-w-0 flex-1 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 outline-none" />
          <button type="submit" className="rounded-xl px-3 text-xs font-semibold text-slate-600">新增</button>
        </form>
      </aside>
    </>
  );
};

const CollaborationWindow: React.FC<CollaborationWindowProps> = ({
  open,
  character,
  user,
  theme,
  backgroundUrl,
  chatApi,
  apiPresets,
  availableModels,
  characters,
  groups,
  emojis,
  emojiCategories,
  recentChatMessages,
  realtimeConfig,
  chatCollaborationEnabled,
  requestedPreviewAssetId,
  onRequestedPreviewHandled,
  onClose,
  onSendToChat,
  onInstallArtifact,
  onArchiveToMemory,
  onToggleChatCollaboration,
  notify,
}) => {
  const [sessions, setSessions] = useState<CollaborationSession[]>([]);
  const [categories, setCategories] = useState<CollaborationCategory[]>([]);
  const [savedSettings, setSettings] = useState<CollaborationSettings>(() => cloneDefaultSettings());
  // The sidecar stays mounted while closed. Resolve linked sources from current
  // props so changing the shared API also updates the next collaboration turn.
  // Explicit mode overrides are detached (`custom`) and remain untouched.
  const settings = useMemo(
    () => hydrateCollaborationApiSettings(savedSettings, chatApi, apiPresets),
    [savedSettings, chatApi, apiPresets],
  );
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<CollaborationMessage[]>([]);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferIds, setTransferIds] = useState<Set<string>>(new Set());
  const [transferring, setTransferring] = useState(false);
  const [chatReadReceipt, setChatReadReceipt] = useState<{ sessionId: string; count: number } | null>(null);
  useEffect(() => { setTransferOpen(false); setTransferIds(new Set()); setChatReadReceipt(null); }, [activeSessionId, character.id]);
  const [showModePicker, setShowModePicker] = useState(false);
  const [showEntryChooser, setShowEntryChooser] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryFiles, setLibraryFiles] = useState<CollaborationLibraryFile[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [previewTheme, setPreviewTheme] = useState<CollaborationUiTheme | null>(null);
  const [makerOpen, setMakerOpen] = useState(false);
  const [previewArtifact, setPreviewArtifact] = useState<CollaborationInstallableArtifact | null>(null);
  const [sessionFilter, setSessionFilter] = useState<SessionFilter>('active');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [draft, setDraft] = useState('');
  const [makerSaving, setMakerSaving] = useState(false);
  const makerSavingRef = useRef(false);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [requestedOutputFormat, setRequestedOutputFormat] = useState<CollaborationArtifactFormat | null>(null);
  const [uploadStatus, setUploadStatus] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [toolStatus, setToolStatus] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [actionDialog, setActionDialog] = useState<CollaborationDialogState | null>(null);
  const [editingMessage, setEditingMessage] = useState<CollaborationMessage | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [voiceAudioUrls, setVoiceAudioUrls] = useState<Record<string, string>>({});
  const [voiceLoadingIds, setVoiceLoadingIds] = useState<Set<string>>(() => new Set());
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const notifyRef = useRef(notify);
  const actionDialogRef = useRef<CollaborationDialogState | null>(null);
  const collaborationAudioRef = useRef<HTMLAudioElement | null>(null);
  const collaborationVoiceBlobUrlsRef = useRef<Set<string>>(new Set());
  const previousOpenRef = useRef(false);

  const requestActionDialog = useCallback((request: CollaborationDialogRequest): Promise<CollaborationDialogResult> => (
    new Promise(resolve => {
      actionDialogRef.current?.resolve('cancel');
      const next = { ...request, resolve };
      actionDialogRef.current = next;
      setActionDialog(next);
    })
  ), []);

  const resolveActionDialog = useCallback((result: CollaborationDialogResult) => {
    const current = actionDialogRef.current;
    actionDialogRef.current = null;
    setActionDialog(null);
    current?.resolve(result);
  }, []);

  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  // The sidecar stays mounted (and preloaded) while ChatApp is open. Reset the
  // route before paint on every re-entry so the previous thread never flashes
  // for one frame before the new/old-session chooser appears.
  useLayoutEffect(() => {
    const justOpened = open && !previousOpenRef.current;
    previousOpenRef.current = open;
    if (!justOpened || !loaded) return;
    setActiveSessionId(null);
    setMessages([]);
    setDrawerOpen(false);
    setLibraryOpen(false);
    setSettingsOpen(false);
    setMakerOpen(false);
    setPreviewArtifact(null);
    setEditingMessage(null);
    setEditDraft('');
    setShowEntryChooser(sessions.length > 0);
    setShowModePicker(sessions.length === 0);
  }, [loaded, open, sessions.length]);

  // A work delivered in ordinary ChatApp opens the same full-screen preview
  // used by the collaboration cabinet. The asset remains canonical in the
  // sidecar DB; this bridge passes only its id.
  useEffect(() => {
    if (!open || !loaded || !requestedPreviewAssetId) return;
    let cancelled = false;
    const openRequestedWork = async () => {
      try {
        const blob = await CollaborationStore.getAsset(requestedPreviewAssetId);
        if (!blob) throw new Error('原始作品已不存在');
        const parsed = JSON.parse(await blob.text()) as CollaborationInstallableArtifact;
        if (!COLLABORATION_MAKER_MAP[parsed.kind]) throw new Error('未知作品类型');
        if (!cancelled) {
          setPreviewArtifact(parsed);
          trackEvent('预览协同作品', { 类型: analyticsMakerKind(parsed.kind), 来源: '普通聊天' });
        }
      } catch (error: any) {
        if (!cancelled) notifyRef.current(`作品無法預覽：${error?.message || '数据损坏'}`, 'error');
      } finally {
        if (!cancelled) onRequestedPreviewHandled?.();
      }
    };
    void openRequestedWork();
    return () => { cancelled = true; };
  }, [loaded, onRequestedPreviewHandled, open, requestedPreviewAssetId]);

  useEffect(() => {
    if (open) return;
    abortCollaborationRequest(abortRef.current, '协同窗口已关闭');
    collaborationAudioRef.current?.pause();
    setPlayingVoiceId(null);
    actionDialogRef.current?.resolve('cancel');
    actionDialogRef.current = null;
    setActionDialog(null);
  }, [open]);

  // Only an actual character switch / sidecar unmount may stop an in-flight
  // request. Ordinary OSContext rerenders (including API call logging) must not.
  useEffect(() => () => {
    abortCollaborationRequest(abortRef.current, '协同窗口已关闭');
    actionDialogRef.current?.resolve('cancel');
    actionDialogRef.current = null;
  }, [character.id]);

  useEffect(() => () => {
    collaborationAudioRef.current?.pause();
    collaborationVoiceBlobUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
    collaborationVoiceBlobUrlsRef.current.clear();
  }, []);

  const activeSession = useMemo(
    () => sessions.find(session => session.id === activeSessionId) || null,
    [sessions, activeSessionId],
  );

  const visibleEmojiLibrary = useMemo(() => {
    const visibleCategories = emojiCategories.filter(category => (
      !category.personalOnly && (!category.allowedCharacterIds?.length || category.allowedCharacterIds.includes(character.id))
    ));
    const visibleIds = new Set(visibleCategories.map(category => category.id));
    const hasDefaultGroup = emojiCategories.some(category => category.id === 'default');
    return {
      categories: visibleCategories,
      emojis: emojis.filter(emoji => visibleIds.has(emoji.categoryId || 'default') || (!emoji.categoryId && !hasDefaultGroup)),
    };
  }, [character.id, emojiCategories, emojis]);

  const playCollaborationVoice = async (message: CollaborationMessage) => {
    const parsed = parseCollaborationRichOutput(message.content).voice;
    if (!parsed?.hasVoiceTag) return;
    if (!collaborationAudioRef.current) collaborationAudioRef.current = new Audio();
    const audio = collaborationAudioRef.current;
    const existingUrl = voiceAudioUrls[message.id];
    if (existingUrl) {
      if (playingVoiceId === message.id) {
        audio.pause();
        setPlayingVoiceId(null);
        return;
      }
      audio.src = existingUrl;
      audio.onended = () => setPlayingVoiceId(null);
      try {
        await audio.play();
        setPlayingVoiceId(message.id);
      } catch {
        notify('語音播放被瀏覽器攔截，請再點一次', 'info');
      }
      return;
    }
    if (voiceLoadingIds.has(message.id)) return;
    if (!canSynthesizeSpeech(character, chatApi)) {
      notify('這個角色還沒有配好當前語音服務的音色或 API Key，可點“轉文字”查看臺詞', 'info');
      return;
    }
    setVoiceLoadingIds(previous => new Set(previous).add(message.id));
    try {
      const spokenText = providerUsesRawVoiceMarkup(chatApi) ? parsed.rawSpeech : parsed.speech;
      const result = await synthesizeSpeechDetailed(spokenText, character, chatApi, {
        languageBoost: character.chatVoiceLang || undefined,
        groupId: chatApi.minimaxGroupId || undefined,
        emotion: parsed.emotion,
      });
      if (result.url.startsWith('blob:')) collaborationVoiceBlobUrlsRef.current.add(result.url);
      setVoiceAudioUrls(previous => ({ ...previous, [message.id]: result.url }));
      audio.src = result.url;
      audio.onended = () => setPlayingVoiceId(null);
      await audio.play();
      setPlayingVoiceId(message.id);
      trackEvent('播放协同语音条');
    } catch (error: any) {
      notify(`語音生成失敗：${error?.message || '请检查语音设置'}`, 'error');
    } finally {
      setVoiceLoadingIds(previous => {
        const next = new Set(previous);
        next.delete(message.id);
        return next;
      });
    }
  };

  const refreshLibrary = useCallback(async () => {
    setLibraryLoading(true);
    try {
      setLibraryFiles(await CollaborationStore.listLibraryFiles(character.id));
    } catch (error) {
      console.error('[Collaboration] file library load failed', error);
      notifyRef.current('協同檔案庫讀取失敗', 'error');
    } finally {
      setLibraryLoading(false);
    }
  }, [character.id]);

  useEffect(() => {
    if (libraryOpen) void refreshLibrary();
  }, [libraryOpen, refreshLibrary]);

  const refreshSessions = useCallback(async (preferredId?: string | null) => {
    const next = await CollaborationStore.listSessions(character.id);
    setSessions(next);
    const preferred = preferredId === undefined ? activeSessionId : preferredId;
    if (preferred && next.some(session => session.id === preferred)) setActiveSessionId(preferred);
    else setActiveSessionId(next.find(session => !session.archivedAt)?.id || null);
    return next;
  }, [character.id, activeSessionId]);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    Promise.all([
      CollaborationStore.listSessions(character.id),
      CollaborationStore.listCategories(),
      CollaborationStore.loadSettings(),
    ]).then(([sessionRows, categoryRows, savedSettings]) => {
      if (cancelled) return;
      const hydratedSettings = hydrateCollaborationApiSettings(savedSettings, chatApi, apiPresets);
      setSessions(sessionRows);
      setCategories(categoryRows);
      setSettings(hydratedSettings);
      if (JSON.stringify(hydratedSettings) !== JSON.stringify(savedSettings)) {
        void CollaborationStore.saveSettings({ ...hydratedSettings, updatedAt: Date.now() }).catch(error => {
          console.warn('[Collaboration] default API migration failed', error);
        });
      }
      setActiveSessionId(null);
      setShowEntryChooser(sessionRows.length > 0);
      setShowModePicker(sessionRows.length === 0);
      setLoaded(true);
    }).catch(error => {
      console.error('[Collaboration] load failed', error);
      notifyRef.current('協同工作資料載入失敗', 'error');
      setLoaded(true);
      setShowEntryChooser(false);
      setShowModePicker(true);
    });
    return () => { cancelled = true; };
    // Load stored data once per character; linked API sources are resolved above
    // on every prop change without resetting the active session or its messages.
  }, [character.id]);

  useEffect(() => {
    setEditingMessage(null);
    setEditDraft('');
    if (!activeSessionId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    CollaborationStore.listMessages(activeSessionId).then(rows => {
      if (!cancelled) setMessages(rows);
    }).catch(error => {
      console.error('[Collaboration] messages load failed', error);
      notifyRef.current('這個協同視窗暫時無法讀取', 'error');
    });
    return () => { cancelled = true; };
  }, [activeSessionId]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    requestAnimationFrame(() => node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' }));
  }, [messages.length, streamingText, activeSessionId]);

  const createSession = async (mode: CollaborationMode) => {
    const now = Date.now();
    const session: CollaborationSession = {
      id: collaborationId('session'),
      charId: character.id,
      title: '新的协同',
      mode,
      createdAt: now,
      updatedAt: now,
    };
    await CollaborationStore.saveSession(session);
    setSessions(previous => [session, ...previous]);
    setActiveSessionId(session.id);
    setMessages([]);
    setDraft('');
    setPendingAttachments([]);
    setShowModePicker(false);
    setShowEntryChooser(false);
    setDrawerOpen(false);
    trackEvent('新建协同窗口', { 模式: mode });
  };

  const updateSession = async (session: CollaborationSession) => {
    await CollaborationStore.saveSession(session);
    setSessions(previous => previous.map(item => item.id === session.id ? session : item).sort((a, b) => b.updatedAt - a.updatedAt));
  };

  const archiveSession = async (session: CollaborationSession, archived: boolean) => {
    let memoryAction = archived ? (session.memoryArchivedAt ? '已有' : '跳过') : '不适用';
    let memoryArchivePatch: Pick<CollaborationSession, 'memoryArchivedAt' | 'memoryArchiveSummary'> = {
      memoryArchivedAt: session.memoryArchivedAt,
      memoryArchiveSummary: session.memoryArchiveSummary,
    };
    if (archived && !session.memoryArchivedAt) {
      const sessionMessages = await CollaborationStore.listMessages(session.id);
      const semanticMessages = sessionMessages.filter(message => message.role === 'user' || message.role === 'assistant');
      if (semanticMessages.length > 0) {
        const archiveChoice = await requestActionDialog({
          title: '歸檔這次協同？',
          description: `“${session.title}”歸檔後仍可在舊記錄裡找到。要不要把這次一起做的事整理進 ${character.name} 的記憶？`,
          detail: `總結會生成 1 條日期範圍記憶，寫入神經連結${character.memoryPalaceEnabled ? '，并同时存入记忆宫殿' : ''}。協同原文不會整段塞進記憶。`,
          confirmLabel: '總結並歸檔',
          secondaryLabel: '僅歸檔，不寫記憶',
          cancelLabel: '先不歸檔',
          tone: 'warning',
        });
        if (archiveChoice === 'cancel') return;
        const shouldRemember = archiveChoice === 'confirm';
        if (shouldRemember) {
          notify('正在把這次協作整理成一條記憶…', 'info');
          try {
            const rawSummary = await summarizeCollaborationForMemory({
              profile: settings[session.mode],
              characterId: character.id,
              characterName: character.name,
              userName: user.name,
              sessionTitle: session.title,
              messages: semanticMessages,
            });
            const firstAt = semanticMessages[0].createdAt;
            const lastAt = semanticMessages[semanticMessages.length - 1].createdAt;
            const memorySummary = `【${collaborationDateRange(firstAt, lastAt)}，${rawSummary}】`;
            const memoryResult = await onArchiveToMemory(memorySummary, lastAt, session.id);
            memoryArchivePatch = { memoryArchivedAt: Date.now(), memoryArchiveSummary: memorySummary };
            memoryAction = '写入';
            notify(memoryResult, 'success');
          } catch (error: any) {
            notify(`記憶總結沒有完成：${error?.message || '未知错误'}。視窗尚未歸檔，你可以重試或選擇不寫入記憶。`, 'error');
            return;
          }
        }
      }
    }
    const updated = { ...session, ...memoryArchivePatch, archivedAt: archived ? Date.now() : undefined, updatedAt: Date.now() };
    await updateSession(updated);
    trackEvent('归档协同窗口', { 动作: archived ? '归档' : '撤销', 记忆: memoryAction });
    if (archived && session.id === activeSessionId) {
      setActiveSessionId(null);
      setMessages([]);
      setShowModePicker(false);
      setShowEntryChooser(true);
    }
    notify(archived ? '視窗已歸檔' : '已撤銷歸檔', 'success');
  };

  const deleteSession = async (session: CollaborationSession) => {
    const choice = await requestActionDialog({
      title: '刪除這個協同視窗？',
      description: `“${session.title}”的視窗和訊息會被永久刪除。`,
      detail: '窗口裡的檔案會從協同檔案櫃列表移除；已經發到 ChatApp 的檔案附件仍可開啟。此操作不可撤銷。',
      confirmLabel: '永久刪除視窗',
      cancelLabel: '保留窗口',
      tone: 'danger',
    });
    if (choice !== 'confirm') return;
    await CollaborationStore.deleteSession(session.id);
    trackEvent('删除协同窗口');
    const next = sessions.filter(item => item.id !== session.id);
    setSessions(next);
    if (activeSessionId === session.id) {
      setActiveSessionId(null);
      setMessages([]);
      setShowEntryChooser(next.length > 0);
      setShowModePicker(next.length === 0);
    }
    notify('協同視窗已刪除', 'success');
  };

  const moveSession = async (session: CollaborationSession, categoryId?: string) => {
    await updateSession({ ...session, categoryId, updatedAt: Date.now() });
  };

  const createCategory = async (name: string) => {
    const category: CollaborationCategory = { id: collaborationId('category'), name: name.slice(0, 24), createdAt: Date.now() };
    await CollaborationStore.saveCategory(category);
    setCategories(previous => [...previous, category]);
  };

  const deleteCategory = async (category: CollaborationCategory) => {
    const choice = await requestActionDialog({
      title: '刪除這個分類？',
      description: `分類“${category.name}”會被刪除，但裡面的協同視窗都會保留。`,
      detail: '這些視窗會回到“未分類”，不會刪除訊息、檔案或記憶。',
      confirmLabel: '刪除分類',
      cancelLabel: '保留分類',
      tone: 'danger',
    });
    if (choice !== 'confirm') return;
    await CollaborationStore.deleteCategory(category.id);
    setCategories(previous => previous.filter(item => item.id !== category.id));
    setSessions(previous => previous.map(session => session.categoryId === category.id ? { ...session, categoryId: undefined } : session));
    if (categoryFilter === category.id) setCategoryFilter('all');
  };

  const saveSettings = async (next: CollaborationSettings, options?: { silent?: boolean }) => {
    await CollaborationStore.saveSettings(next);
    trackEvent('保存协同设置', {
      沉浸线路: analyticsEnum(next.immersive.source, ['chat', 'preset', 'custom'], 'custom'),
      中度线路: analyticsEnum(next.focused.source, ['chat', 'preset', 'custom'], 'custom'),
    });
    if (
      next.uiTheme !== settings.uiTheme
      || next.avatarMode !== settings.avatarMode
      || next.avatarStyle !== settings.avatarStyle
    ) {
      trackEvent('设置协同界面', {
        主题: analyticsEnum(next.uiTheme, ANALYTICS_UI_THEMES, 'custom'),
        头像: analyticsEnum(next.avatarMode, ANALYTICS_AVATAR_MODES, 'custom'),
        形状: analyticsEnum(next.avatarStyle, ANALYTICS_AVATAR_STYLES, 'custom'),
      });
    }
    setSettings(next);
    if (!options?.silent) {
      notify('協同設定已儲存', 'success');
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    let acceptedCount = 0;
    for (const file of Array.from(files)) {
      if (file.size > 30 * 1024 * 1024) {
        notify(`${file.name} 超過 30MB，暫時無法讀取`, 'error');
        continue;
      }
      try {
        setUploadStatus(`正在读取 ${file.name}`);
        const isImage = isCollaborationImageFile(file);
        const inferredImageType = file.type || (/\.png$/i.test(file.name)
          ? 'image/png'
          : /\.webp$/i.test(file.name)
            ? 'image/webp'
            : /\.gif$/i.test(file.name)
              ? 'image/gif'
              : 'image/jpeg');
        const readableImageFile = isImage && !file.type
          ? new File([file], file.name, { type: inferredImageType, lastModified: file.lastModified })
          : file;
        const blob = isImage
          ? await processImageToBlob(readableImageFile, { maxWidth: 2048, quality: 0.88 })
          : file;
        let extractedText: string | undefined;
        let pageCount: number | undefined;
        if (isImage) {
          if (chatApi.visionApi?.enabled) {
            try {
              setUploadStatus(`正在识别 ${file.name}`);
              const description = await describeImageWithVisionApi(
                await collaborationBlobToDataUrl(blob),
                chatApi.visionApi,
                { appId: 'collaboration', appName: '协同工作', charId: character.id, charName: character.name, purpose: '识图' },
              );
              extractedText = `[参考图片视觉描述]\n${description}`;
            } catch (error: any) {
              notify(`${file.name} 的獨立識圖暫不可用，將交給當前協同模型直接看圖：${error?.message || '识别失败'}`, 'info');
            }
          }
        } else {
          const extracted = await extractSourceFile(file, setUploadStatus);
          extractedText = extracted.text;
          pageCount = extracted.pageCount;
        }
        const attachment: CollaborationAttachment = {
          id: collaborationId('attachment'),
          assetId: collaborationId('asset'),
          kind: 'source',
          name: file.name,
          mimeType: blob.type || file.type || 'application/octet-stream',
          size: blob.size,
          createdAt: Date.now(),
          extractedText,
          pageCount,
        };
        setPendingAttachments(previous => [...previous, { attachment, blob }]);
        acceptedCount += 1;
      } catch (error: any) {
        notify(`${file.name}：${error?.message || '读取失败'}`, 'error');
      } finally {
        setUploadStatus('');
      }
    }
    if (acceptedCount > 0) trackEvent('协同上传文件', { 数量: bucketFewCount(acceptedCount) });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const openAttachment = async (attachment: CollaborationAttachment) => {
    const blob = await CollaborationStore.getAsset(attachment.assetId);
    if (!blob) {
      notify('檔案已經不存在', 'error');
      return;
    }
    if (attachment.kind === 'installable') {
      try {
        const parsed = JSON.parse(await blob.text()) as CollaborationInstallableArtifact;
        if (!COLLABORATION_MAKER_MAP[parsed.kind]) throw new Error('未知作品类型');
        setPreviewArtifact(parsed);
        trackEvent('预览协同作品', { 类型: analyticsMakerKind(parsed.kind) });
      } catch (error: any) {
        notify(`作品無法預覽：${error?.message || '数据损坏'}`, 'error');
      }
      return;
    }
    try {
      const result = await shareOrDownloadBlob({
        blob,
        fileName: attachment.name,
        shareTitle: attachment.name,
      });
      if (result === 'shared') notify('已開啟系統分享面板', 'success');
      else if (result === 'downloaded') notify('檔案已下載', 'success');
      if (result !== 'cancelled') trackEvent('打开协同文件', { 方式: result === 'shared' ? '分享' : '下载' });
    } catch (error: any) {
      notify(error?.message || '無法分享或匯出這個檔案', 'error');
    }
  };

  const deleteLibraryFile = async (file: CollaborationLibraryFile) => {
    const choice = await requestActionDialog({
      title: '永久刪除這個檔案？',
      description: `“${file.name}”的檔案本體會被刪除。`,
      detail: '協同視窗和 ChatApp 中引用它的附件都將無法再次開啟。此操作不可撤銷。',
      confirmLabel: '永久刪除檔案',
      cancelLabel: '保留文件',
      tone: 'danger',
    });
    if (choice !== 'confirm') return;
    try {
      await CollaborationStore.deleteLibraryFile(file.assetId);
      setLibraryFiles(previous => previous.filter(item => item.assetId !== file.assetId));
      setMessages(previous => previous.map(message => ({
        ...message,
        attachments: message.attachments?.filter(attachment => attachment.assetId !== file.assetId),
      })));
      trackEvent('删除协同文件');
      notify('檔案已刪除', 'success');
    } catch (error: any) {
      notify(error?.message || '檔案刪除失敗', 'error');
    }
  };

  const chooseMaker = async (kind?: CollaborationMakerKind, sourceDraft = draft) => {
    if (!activeSession || isGenerating || makerSavingRef.current) return;
    const next = changeMakerSelection(activeSession.makerKind, kind, sourceDraft);
    makerSavingRef.current = true;
    setMakerSaving(true);
    setMakerOpen(false);
    try {
      await updateSession({ ...activeSession, makerKind: next.makerKind, updatedAt: Date.now() });
      setDraft(next.draft);
      if (next.makerKind) trackEvent('选择协同制作类型', { 类型: analyticsMakerKind(next.makerKind) });
      else notify('已取消製作，後續不再附加製作要求', 'info');
    } catch {
      notify('製作類型儲存失敗，請重試', 'error');
    } finally {
      makerSavingRef.current = false;
      setMakerSaving(false);
    }
  };

  const changeComposerDraft = (value: string) => {
    setDraft(value);
    if (!value.trim() && activeSession?.makerKind && !isGenerating) void chooseMaker(undefined, value);
  };

  const toggleChatCollaboration = async (enabled: boolean) => {
    if (!enabled) {
      onToggleChatCollaboration(false);
      trackEvent('切换日常聊天协同', { 状态: '关' });
      return;
    }
    const choice = await requestActionDialog({
      title: `讓 ${character.name} 在日常聊天中知道協同功能？`,
      description: `${character.name} 會知道你們另有一個獨立工作區，也能讀取併發送檔案櫃裡已經做好的檔案。`,
      detail: '普通聊天不會因此變成工作模式：不能在那裡新建、修改、整理或重新匯出 Word、PDF、美化和可安裝作品。真正幹活仍要進入「協同工作」。',
      confirmLabel: '仍然開啟',
      cancelLabel: '暫不開啟',
      tone: 'warning',
    });
    if (choice !== 'confirm') return;
    onToggleChatCollaboration(true);
    trackEvent('切换日常聊天协同', { 状态: '开' });
  };

  const persistPendingAttachments = async () => {
    await Promise.all(pendingAttachments.map(item => CollaborationStore.saveAsset({
      id: item.attachment.assetId,
      blob: item.blob,
      createdAt: item.attachment.createdAt,
    })));
  };

  const generateCollaborationReply = async (
    sessionAtStart: CollaborationSession,
    requestMessages: CollaborationMessage[],
    latestUserMessage: CollaborationMessage,
  ) => {
    const profile = settings[sessionAtStart.mode];
    if (!isCollaborationApiConfigured(profile)) {
      setSettingsOpen(true);
      notify(`請先配置${MODE_LABELS[sessionAtStart.mode]}使用的 API`, 'info');
      return;
    }

    const abortController = new AbortController();
    abortRef.current = abortController;
    setIsGenerating(true);
    setToolStatus('');
    setStreamingText('');
    const taskText = collaborationMessageTaskText(latestUserMessage);
    let startedSession = sessionAtStart;
    try {
      let contextSnapshot = sessionAtStart.contextSnapshot || '';
      let liveChatContext: CollaborationContextMessage[] = [];
      const chatContextChoice = settings.recentChatContextCount ?? 'configured';
      const liveHistory = await loadCollaborationChatHistory(character, chatContextChoice);
      const liveRecentChatMessages = liveHistory.messages;
      const chatContextLimit = liveRecentChatMessages.length;
      setChatReadReceipt({ sessionId: sessionAtStart.id, count: chatContextLimit });
      if (sessionAtStart.mode === 'immersive') {
        const immersiveContext = await buildLiveCollaborationChatContext({
          char: liveHistory.character,
          user,
          groups,
          emojis,
          categories: emojiCategories,
          recentChatMessages: liveRecentChatMessages,
          mode: 'immersive',
          chatContextLimit,
          realtimeConfig,
        });
        contextSnapshot = immersiveContext.contextSnapshot;
        liveChatContext = immersiveContext.chatContextSnapshot;
      } else {
        if (chatContextLimit > 0) {
          const focusedChatContext = await buildLiveCollaborationChatContext({
            char: liveHistory.character,
            user,
            groups,
            emojis,
            categories: emojiCategories,
            recentChatMessages: liveRecentChatMessages,
            mode: 'focused',
            chatContextLimit,
            realtimeConfig,
          });
          liveChatContext = [
            { role: 'system', content: `### ChatApp 实时聊天衔接\n以下是每次生成前重新读取的 ${chatContextChoice === 'configured' ? `ChatApp 用户设定范围（本次 ${chatContextLimit} 条）` : `最近 ${chatContextLimit} 条私聊`}；它们只用于理解当前工作来龙去脉，不属于本协同窗口的对话。` },
            ...focusedChatContext.chatContextSnapshot,
          ];
        }
        if (!contextSnapshot || !sessionAtStart.focusedSnapshotWithoutThinking) {
          contextSnapshot = await buildCollaborationContextSnapshot({
            char: liveHistory.character,
            user,
            mode: sessionAtStart.mode,
            taskText,
            emojis,
            categories: emojiCategories,
          });
        }
      }
      const turnMemoryContext = await buildCollaborationTurnMemoryContext({
        char: character,
        user,
        mode: sessionAtStart.mode,
        messages: requestMessages,
        taskText,
      });
      const nextTitle = sessionAtStart.title === '新的协同'
        ? shortPreview(latestUserMessage.content || latestUserMessage.attachments?.[0]?.name || '新的协同', 28)
        : sessionAtStart.title;
      startedSession = {
        ...sessionAtStart,
        title: nextTitle,
        contextSnapshot,
        focusedSnapshotWithoutThinking: sessionAtStart.mode === 'focused' ? true : undefined,
        // Pre-upgrade sessions may contain a frozen transcript. Clear it once
        // touched; the current request uses liveChatContext directly instead.
        chatContextSnapshot: undefined,
        updatedAt: Date.now(),
        lastMessagePreview: collaborationMessagePreview(latestUserMessage),
      };
      await updateSession(startedSession);

      const reply = await runCollaborationTurn({
        profile,
        contextSnapshot: sessionAtStart.mode === 'focused'
          ? contextSnapshot + collaborationThinkingPrompt(liveHistory.character, user)
          : contextSnapshot,
        messages: requestMessages,
        signal: abortController.signal,
        onDelta: setStreamingText,
        characterId: character.id,
        characterName: character.name,
        userName: user.name,
        onStatus: setToolStatus,
        makerKind: startedSession.makerKind,
        chatContextSnapshot: liveChatContext,
        thinkingEnabled: !!character.showThinkingChain,
        turnContext: turnMemoryContext,
      });
      const parsedFiles = parseArtifactBlocks(reply.content);
      const parsedInstallables = parseInstallableArtifactBlocks(parsedFiles.visibleText);
      const visibleReply = sanitizeCollaborationRichOutputSource(normalizeCollaborationVisibleText(parsedInstallables.visibleText));
      const generatedAttachments: CollaborationAttachment[] = [];
      for (const artifact of parsedFiles.artifacts) {
        const materialized = await materializeArtifact(artifact);
        await CollaborationStore.saveAsset({ id: materialized.attachment.assetId, blob: materialized.blob, createdAt: Date.now() });
        generatedAttachments.push(materialized.attachment);
      }
      for (const artifact of parsedInstallables.artifacts) {
        const materialized = materializeInstallableArtifact(artifact);
        await CollaborationStore.saveAsset({ id: materialized.attachment.assetId, blob: materialized.blob, createdAt: Date.now() });
        generatedAttachments.push(materialized.attachment);
      }
      if (generatedAttachments.length > 0) {
        const hasInstallable = generatedAttachments.some(attachment => attachment.kind === 'installable');
        const hasFile = generatedAttachments.some(attachment => attachment.kind !== 'installable');
        trackEvent('协同生成文件', {
          结果: hasInstallable && hasFile ? '文件和作品' : hasInstallable ? '可安装作品' : '文件',
          数量: bucketFewCount(generatedAttachments.length),
        });
      }
      const assistantMessage: CollaborationMessage = {
        id: collaborationId('message'),
        sessionId: sessionAtStart.id,
        role: 'assistant',
        content: visibleReply || (generatedAttachments.length ? '我做好了，作品放在这里。' : sanitizeCollaborationRichOutputSource(normalizeCollaborationVisibleText(reply.content))),
        thinkingChain: reply.thinkingChain,
        createdAt: Date.now(),
        attachments: generatedAttachments,
      };
      await CollaborationStore.saveMessage(assistantMessage);
      setMessages([...requestMessages, assistantMessage]);
      await updateSession({
        ...startedSession,
        updatedAt: assistantMessage.createdAt,
        lastMessagePreview: collaborationMessagePreview(assistantMessage),
      });
      if (libraryOpen) void refreshLibrary();
    } catch (error: any) {
      const stopped = abortController.signal.aborted || /abort/i.test(error?.message || '');
      const systemMessage: CollaborationMessage = {
        id: collaborationId('message'),
        sessionId: sessionAtStart.id,
        role: 'system',
        content: stopped ? '已停止这次生成。' : `这次没有完成：${error?.message || 'API 请求失败'}`,
        createdAt: Date.now(),
      };
      await CollaborationStore.saveMessage(systemMessage);
      setMessages([...requestMessages, systemMessage]);
      await updateSession({
        ...startedSession,
        updatedAt: systemMessage.createdAt,
        lastMessagePreview: collaborationMessagePreview(systemMessage),
      });
      if (!stopped) notify(error?.message || '協同請求失敗', 'error');
    } finally {
      if (abortRef.current === abortController) abortRef.current = null;
      setIsGenerating(false);
      setToolStatus('');
      setStreamingText('');
    }
  };

  const send = async () => {
    if (!activeSession || isGenerating || uploadStatus || makerSavingRef.current) return;
    const content = draft.trim();
    if (!content && pendingAttachments.length === 0) return;
    const profile = settings[activeSession.mode];
    if (!isCollaborationApiConfigured(profile)) {
      setSettingsOpen(true);
      notify(`請先配置${MODE_LABELS[activeSession.mode]}使用的 API`, 'info');
      return;
    }

    const now = Date.now();
    const userMessage: CollaborationMessage = {
      id: collaborationId('message'),
      sessionId: activeSession.id,
      role: 'user',
      content,
      ...(requestedOutputFormat ? { requestedFormat: requestedOutputFormat } : {}),
      createdAt: now,
      attachments: pendingAttachments.map(item => item.attachment),
    };
    await persistPendingAttachments();
    await CollaborationStore.saveMessage(userMessage);
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setDraft('');
    setPendingAttachments([]);
    setRequestedOutputFormat(null);

    await generateCollaborationReply(activeSession, nextMessages, userMessage);
  };

  const rerollLatestReply = async () => {
    if (!activeSession || isGenerating || uploadStatus || makerSavingRef.current) return;
    let lastUserIndex = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === 'user') {
        lastUserIndex = index;
        break;
      }
    }
    if (lastUserIndex < 0) {
      notify('還沒有可以重新生成的使用者訊息', 'info');
      return;
    }
    const profile = settings[activeSession.mode];
    if (!isCollaborationApiConfigured(profile)) {
      setSettingsOpen(true);
      notify(`請先配置${MODE_LABELS[activeSession.mode]}使用的 API`, 'info');
      return;
    }
    const requestMessages = messages.slice(0, lastUserIndex + 1);
    const latestUserMessage = requestMessages[lastUserIndex];
    const replacedMessages = messages.slice(lastUserIndex + 1);
    const hasReplyAttachments = replacedMessages.some(m => (m.attachments?.length ?? 0) > 0);
    const choice = await requestActionDialog({
      title: '重新生成上一輪迴復？',
      description: hasReplyAttachments
        ? `上一輪的 ${replacedMessages.length} 條回覆及其中生成的檔案與作品將從「協同檔案與作品」移除，並重新生成。`
        : replacedMessages.length > 0
          ? `將刪除上一輪的 ${replacedMessages.length} 條回覆並重新生成。`
          : '將基於最後一條使用者訊息重新發起一次回覆生成。',
      detail: hasReplyAttachments
        ? '已發到 ChatApp 的附件仍可開啟；此操作不可撤銷。'
        : undefined,
      confirmLabel: '重新生成',
      cancelLabel: '取消',
      tone: hasReplyAttachments ? 'danger' : 'warning',
    });
    if (choice !== 'confirm') return;
    await CollaborationStore.deleteMessages(replacedMessages.map(message => message.id));
    setMessages(requestMessages);
    if (libraryOpen && hasReplyAttachments) void refreshLibrary();
    trackEvent('重新生成协同回复', {
      上次结果: replacedMessages.some(message => message.role === 'assistant') ? '已完成' : replacedMessages.length > 0 ? '失败或停止' : '无回复',
    });
    await generateCollaborationReply(activeSession, requestMessages, latestUserMessage);
  };

  const copyMessage = async (message: CollaborationMessage) => {
    const copied = await copyCollaborationText(message.content);
    trackEvent('复制协同消息', { 结果: copied ? '成功' : '失败', 角色: message.role });
    notify(copied ? '內容已複製' : '複製失敗，請稍後重試', copied ? 'success' : 'error');
  };

  const beginMessageEdit = (message: CollaborationMessage) => {
    if (message.role === 'system' || !message.content.trim()) {
      notify('這條內容不支援編輯', 'info');
      return;
    }
    setEditingMessage(message);
    setEditDraft(message.content);
  };

  const saveMessageEdit = async () => {
    if (!activeSession || !editingMessage || editSaving || isGenerating) return;
    const content = editDraft.trim();
    if (!content) return;
    const messageIndex = messages.findIndex(message => message.id === editingMessage.id);
    if (messageIndex < 0) {
      setEditingMessage(null);
      setEditDraft('');
      notify('這條訊息已經不存在了', 'error');
      return;
    }
    const droppedMessages = editingMessage.role === 'user' ? messages.slice(messageIndex + 1) : [];
    if (droppedMessages.length > 0) {
      const choice = await requestActionDialog({
        title: '儲存修改並重新生成？',
        description: `此條之後的 ${droppedMessages.length} 條對話及相關生成檔案將被永久移除。`,
        detail: droppedMessages.some(m => (m.attachments?.length ?? 0) > 0)
          ? '其中生成的檔案與作品會從「協同檔案與作品」移除；已發到 ChatApp 的附件仍可開啟。此操作不可撤銷。'
          : '此操作不可撤銷。',
        confirmLabel: '確認重新生成',
        cancelLabel: '繼續編輯',
        tone: 'danger',
      });
      if (choice !== 'confirm') return;
    }
    setEditSaving(true);
    try {
      const updatedMessage: CollaborationMessage = { ...editingMessage, content };
      await CollaborationStore.saveMessage(updatedMessage);
      if (updatedMessage.role === 'user') {
        await CollaborationStore.deleteMessages(droppedMessages.map(message => message.id));
        const requestMessages = [...messages.slice(0, messageIndex), updatedMessage];
        setMessages(requestMessages);
        const updatedSession = {
          ...activeSession,
          updatedAt: Date.now(),
          lastMessagePreview: collaborationMessagePreview(updatedMessage),
        };
        await updateSession(updatedSession);
        setEditingMessage(null);
        setEditDraft('');
        if (libraryOpen) void refreshLibrary();
        trackEvent('编辑协同消息', { 角色: 'user', 后续移除: bucketFewCount(droppedMessages.length) });
        notify('消息已修改，正在重新生成', 'success');
        await generateCollaborationReply(updatedSession, requestMessages, updatedMessage);
        return;
      }

      const nextMessages = messages.map(message => message.id === updatedMessage.id ? updatedMessage : message);
      setMessages(nextMessages);
      const latestMessage = nextMessages[nextMessages.length - 1];
      await updateSession({
        ...activeSession,
        updatedAt: Date.now(),
        lastMessagePreview: collaborationMessagePreview(latestMessage),
      });
      setEditingMessage(null);
      setEditDraft('');
      trackEvent('编辑协同消息', { 角色: updatedMessage.role });
      notify('內容已修改', 'success');
    } catch (error: any) {
      notify(error?.message || '訊息修改失敗', 'error');
    } finally {
      setEditSaving(false);
    }
  };

  const deleteMessage = async (message: CollaborationMessage) => {
    if (!activeSession || isGenerating) {
      if (isGenerating) notify('請先停止這次生成，再刪除訊息', 'info');
      return;
    }
    const messageIndex = messages.findIndex(item => item.id === message.id);
    if (messageIndex < 0) return;
    let deleteEnd = messageIndex + 1;
    if (message.role === 'user') {
      while (deleteEnd < messages.length && messages[deleteEnd].role !== 'user') deleteEnd += 1;
    }
    const rowsToDelete = messages.slice(messageIndex, deleteEnd);
    const choice = await requestActionDialog({
      title: message.role === 'user' ? '刪除這一輪協同？' : message.role === 'assistant' ? '刪除這條回覆？' : '刪除這條提示？',
      description: message.role === 'user'
        ? `這條使用者訊息和 ${character.name} 緊隨其後的回覆會一起刪除。`
        : '只會刪除你剛剛長按的這一條內容。',
      detail: rowsToDelete.some(row => (row.attachments || []).length > 0)
        ? '訊息中的檔案會從協同檔案櫃列表移除；已經發到 ChatApp 的附件仍可開啟。此操作不可撤銷。'
        : '刪除後不會影響其它協同視窗，也不會改動普通聊天與角色記憶。此操作不可撤銷。',
      confirmLabel: message.role === 'user' ? '永久刪除這一輪' : '永久刪除這條內容',
      cancelLabel: '保留內容',
      tone: 'danger',
    });
    if (choice !== 'confirm') return;
    await CollaborationStore.deleteMessages(rowsToDelete.map(row => row.id));
    const deletedIds = new Set(rowsToDelete.map(row => row.id));
    const remainingMessages = messages.filter(row => !deletedIds.has(row.id));
    setMessages(remainingMessages);
    const lastMessage = remainingMessages[remainingMessages.length - 1];
    await updateSession({
      ...activeSession,
      updatedAt: Date.now(),
      lastMessagePreview: collaborationMessagePreview(lastMessage),
    });
    if (libraryOpen) void refreshLibrary();
    trackEvent('删除协同消息', { 范围: message.role === 'user' ? '整轮' : '单条' });
    notify(message.role === 'user' ? '這一輪協同已刪除' : '這條內容已刪除', 'success');
  };

  const openMessageActions = async (message: CollaborationMessage) => {
    if (isGenerating) {
      notify('請先停止這次生成，再處理訊息', 'info');
      return;
    }
    const canEdit = message.role !== 'system' && !!message.content.trim();
    const canCopy = !!message.content.trim();
    const choice = await requestActionDialog({
      title: message.role === 'user' ? '處理自己的訊息' : message.role === 'assistant' ? `處理 ${character.name} 的回覆` : '處理這條提示',
      description: canEdit && message.role === 'user'
        ? '可以修改後從這一條重新生成，也可以複製或刪除。'
        : '選擇要對剛剛長按的這條內容執行的操作。',
      detail: (message.attachments || []).length > 0 ? '編輯正文不會移除這條訊息裡已有的附件。' : undefined,
      confirmLabel: canEdit ? (message.role === 'user' ? '編輯並重新生成' : '編輯內容') : canCopy ? '複製內容' : undefined,
      secondaryLabel: canEdit && canCopy ? '複製內容' : undefined,
      destructiveLabel: message.role === 'user' ? '刪除這一輪' : '刪除這條內容',
      cancelLabel: '取消',
    });
    if (choice === 'confirm') {
      if (canEdit) beginMessageEdit(message);
      else if (canCopy) await copyMessage(message);
      return;
    }
    if (choice === 'secondary') {
      await copyMessage(message);
      return;
    }
    if (choice === 'destructive') await deleteMessage(message);
  };

  const transferToChat = async () => {
    if (!activeSession) return;
    if (transferring) return;
    const transferable = selectCollaborationTransfer(messages, activeSession.id, transferIds);
    if (transferable.length === 0) {
      notify('這個視窗還沒有可以傳送的上下文', 'info');
      return;
    }
    setTransferring(true);
    try {
      await onSendToChat(activeSession.title, transferable);
      setTransferOpen(false);
      setTransferIds(new Set());
    } catch (error: any) {
      notify(error?.message || '傳送失敗，請重試', 'error');
      return;
    } finally { setTransferring(false); }
    trackEvent('发送协同上下文到聊天', {
      模式: analyticsEnum(activeSession.mode, ['immersive', 'focused'], 'custom'),
    });
    notify('已將選中的 ' + transferable.length + ' 條訊息發給 ChatApp', 'success');
  };

  const backgroundStyle: React.CSSProperties = backgroundUrl
    ? { backgroundImage: `linear-gradient(rgba(248,250,252,.78), rgba(248,250,252,.78)), url("${backgroundUrl}")`, backgroundSize: 'cover', backgroundPosition: 'center' }
    : { backgroundColor: '#f4f6fa', backgroundImage: 'radial-gradient(circle at 20% 0%, rgba(99,102,241,.09), transparent 28%), radial-gradient(circle at 90% 80%, rgba(148,163,184,.12), transparent 30%)' };
  const appearance = useMemo(() => resolveCollaborationAppearance(settings), [settings.uiTheme, settings.customCss]);
  const uiTheme = settingsOpen && previewTheme ? previewTheme : appearance.uiTheme;
  const dark = !!COLLABORATION_UI_THEMES.find(item => item.id === uiTheme)?.dark;
  const uiThemeSpec = COLLABORATION_UI_THEMES.find(item => item.id === uiTheme) || COLLABORATION_UI_THEMES[0];
  const requestedAvatarMode = settings.avatarMode || 'theme';
  const avatarMode = requestedAvatarMode === 'theme' ? THEME_AVATAR_MODE[uiTheme] : requestedAvatarMode;
  const avatarStyle = settings.avatarStyle || 'circle';
  const chatContextChoice = settings.recentChatContextCount ?? 'configured';
  const chatContextLabel = chatContextChoice === 'configured'
    ? 'Chat 实时 · 用户设定范围'
    : chatContextChoice > 0
      ? `Chat 实时 ${chatContextChoice} 条`
      : '不读取 Chat';
  const streamingArtifactText = streamingText
    ? parseInstallableArtifactBlocks(parseArtifactBlocks(streamingText).visibleText).visibleText
    : '';
  const streamingRichOutput = parseCollaborationRichOutput(streamingArtifactText);
  const streamingRichLabel = streamingRichOutput.voice
    ? '正在準備語音…'
    : streamingRichOutput.emojiNames.length > 0
      ? '正在傳送表情包…'
      : '正在製作作品…';

  if (!open) return null;

  if (!loaded) {
    return <div className="absolute inset-0 z-[120] grid place-items-center bg-[#f7f8fb]"><SpinnerGap size={28} className="animate-spin text-slate-400" /></div>;
  }

  return (
    <div className={`collab-ui-root collab-ui-${uiTheme} ${dark ? 'collab-ui-dark' : ''} collab-avatar-${avatarMode} collab-avatar-style-${avatarStyle} absolute inset-0 z-[120] flex flex-col overflow-hidden bg-[#f4f6fa] font-sans animate-[collabEnter_.28s_cubic-bezier(.2,.8,.2,1)]`} style={uiTheme === 'sully' ? backgroundStyle : undefined}>
      <style>{`
        @keyframes collabEnter { from { opacity: 0; transform: translateY(14px) scale(.992); } to { opacity: 1; transform: none; } }
        @keyframes collabFade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes collabRise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
        @keyframes collabSheetIn { from { opacity: 0; transform: translateY(22px) scale(.985); } to { opacity: 1; transform: none; } }
        ${COLLABORATION_UI_THEME_CSS}
        ${collaborationAppearanceCss}
      `}</style>

      {!settingsOpen && appearance.customCss && <BlobRefStyle css={appearance.customCss} />}

      <header className="collab-safe-header collab-ui-header relative z-20 flex h-16 shrink-0 items-center border-b border-white/60 bg-white/78 px-2 shadow-[0_1px_0_rgba(15,23,42,.04)] backdrop-blur-xl">
        <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 active:bg-slate-100/80" aria-label="返回 ChatApp"><ArrowLeft size={22} /></button>
        <button type="button" onClick={() => setDrawerOpen(true)} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 active:bg-slate-100/80" aria-label="協同視窗列表"><List size={21} /></button>
        <div className="collab-header-identity flex min-w-0 flex-1 items-center justify-center gap-2 px-2">
          <TokenImg value={character.avatar} alt={character.name} className="collab-header-avatar h-9 w-9 rounded-full object-cover shadow-sm ring-1 ring-black/5" />
          <div className="collab-header-copy min-w-0 text-left">
            <div className="flex items-center gap-1.5">
              <span className="collab-session-title truncate text-[13px] font-semibold text-slate-800">{activeSession?.title ? displaySessionTitle(activeSession.title) : (showEntryChooser ? '協同工作' : '新的協同')}</span>
              {activeSession && <span className={`collab-session-dot h-1.5 w-1.5 shrink-0 rounded-full ${activeSession.mode === 'immersive' ? 'bg-indigo-500' : 'bg-slate-400'}`} />}
            </div>
            <p className="collab-header-meta truncate text-[9px] text-slate-500">{activeSession ? `${character.name} · ${MODE_LABELS[activeSession.mode]} · ${chatContextLabel}${chatReadReceipt?.sessionId === activeSession.id ? ` · 本次读取 ${chatReadReceipt.count} 条` : ''}${activeSession.makerKind ? ` · ${COLLABORATION_MAKER_MAP[activeSession.makerKind].shortLabel}` : ''}` : showEntryChooser ? '新建或繼續一項協同' : '選擇協同模式'}</p>
          </div>
        </div>
        <button type="button" onClick={() => void rerollLatestReply()} disabled={!activeSession || isGenerating || !messages.some(message => message.role === 'user')} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 disabled:opacity-25 active:bg-slate-100/80" aria-label="重新生成上一條回覆" title="重新生成上一條回覆"><ArrowCounterClockwise size={20} /></button>
        <button type="button" onClick={() => { setTransferIds(new Set()); setTransferOpen(true); }} disabled={!activeSession || messages.length === 0} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 disabled:opacity-25 active:bg-slate-100/80" aria-label="選擇訊息傳送到 ChatApp" title="選擇訊息傳送到 ChatApp"><PaperPlaneRight size={20} /></button>
        <button type="button" onClick={() => { setLibraryOpen(true); trackEvent('打开协同文件库'); }} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 active:bg-slate-100/80" aria-label="協同檔案庫"><Folder size={20} /></button>
        <button type="button" onClick={() => setSettingsOpen(true)} className="grid h-10 w-10 place-items-center rounded-full text-slate-600 active:bg-slate-100/80" aria-label="協同設定"><GearSix size={20} /></button>
      </header>

      {showEntryChooser ? (
        <CollaborationEntryChooser
          character={character}
          sessions={sessions}
          onNew={() => { setShowEntryChooser(false); setShowModePicker(true); setActiveSessionId(null); }}
          onHistory={() => {
            setSessionFilter(sessions.some(session => !session.archivedAt) ? 'active' : 'archived');
            setCategoryFilter('all');
            setDrawerOpen(true);
          }}
        />
      ) : showModePicker || !activeSession ? (
        <ModePicker character={character} onChoose={createSession} onBack={sessions.length > 0 ? () => { setShowModePicker(false); setShowEntryChooser(true); } : undefined} />
      ) : (
        <>
          <div ref={scrollRef} className="collab-ui-thread flex-1 overflow-y-auto overflow-x-hidden pb-5 pt-4 no-scrollbar">
            {messages.length === 0 && !isGenerating && (
              <div className="collab-empty-state mx-auto flex min-h-full max-w-md flex-col items-center justify-center px-8 pb-20 text-center">
                <div className="collab-empty-brand-wrap relative">
                  <TokenImg value={character.avatar} alt={character.name} className="collab-empty-avatar h-20 w-20 rounded-[26px] object-cover shadow-lg ring-4 ring-white/70" />
                </div>
                <h2 className="mt-5 text-xl font-semibold tracking-tight text-slate-800">{uiThemeSpec.emptyTitle}</h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-500">{uiThemeSpec.emptyDescription.replace('角色', character.name)}</p>
                <div className="collab-empty-starters mt-8 flex flex-wrap justify-center gap-2">
                  {['帮我整理这份文件', '制作一份 PDF'].map(starter => (
                    <button key={starter} type="button" onClick={() => setDraft(starter)} className="collab-empty-starter rounded-full border border-white/80 bg-white/70 px-3.5 py-2 text-[11px] text-slate-600 shadow-sm backdrop-blur-sm active:scale-95">{starter}</button>
                  ))}
                  <button type="button" onClick={() => setMakerOpen(true)} className="collab-empty-starter collab-accent-chip rounded-full border border-indigo-200 bg-indigo-50/90 px-3.5 py-2 text-[11px] font-semibold text-indigo-600 shadow-sm active:scale-95">製作可安裝作品</button>
                </div>
              </div>
            )}
            {messages.map(message => (
              <MessageBubble
                key={message.id}
                message={message}
                character={character}
                user={user}
                theme={theme}
                uiTheme={uiTheme}
                emojis={visibleEmojiLibrary.emojis}
                emojiCategories={visibleEmojiLibrary.categories}
                voiceState={{
                  loading: voiceLoadingIds.has(message.id),
                  playing: playingVoiceId === message.id,
                  url: voiceAudioUrls[message.id],
                }}
                onPlayVoice={playCollaborationVoice}
                onOpenAttachment={openAttachment}
                onLongPress={openMessageActions}
              />
            ))}
            {isGenerating && (
              <div className="collab-message-row collab-message-row-assistant flex items-end gap-2.5 px-4 py-2">
                <TokenImg value={character.avatar} alt={character.name} className="collab-message-avatar collab-message-avatar-assistant h-8 w-8 rounded-full object-cover shadow-sm ring-1 ring-black/5" />
                <div className="collab-message-stack collab-message-bubble collab-message-bubble-assistant min-w-0 max-w-[78%] rounded-[20px] bg-white px-4 py-3 text-[15px] leading-7 text-slate-700 shadow-sm">
                  {streamingText
                    ? streamingRichOutput.text
                      ? <CollaborationMarkdownView content={streamingRichOutput.text} />
                      : <span className="flex items-center gap-2 text-sm text-slate-400"><SpinnerGap size={16} className="animate-spin" />{streamingRichLabel}</span>
                    : <span className="flex items-center gap-2 text-sm text-slate-400"><SpinnerGap size={16} className="animate-spin" />{toolStatus || `${character.name} 正在處理`}</span>}
                </div>
              </div>
            )}
          </div>

          <div className="collab-ui-composer relative z-20 shrink-0 border-t border-white/70 bg-white/82 px-3 pb-[max(.75rem,env(safe-area-inset-bottom))] pt-2 backdrop-blur-xl">
            {/* collab-composer-tools 放在外壳上：主题 CSS 给它限宽居中，箭头要贴着限宽后的边 */}
            <OverflowRow wrapperClassName="collab-composer-tools mb-2" className="flex items-center gap-2 overflow-x-auto no-scrollbar">
              <button type="button" onClick={() => setMakerOpen(true)} disabled={isGenerating} className="collab-primary-action flex shrink-0 items-center gap-1.5 rounded-full bg-slate-900 px-3 py-1.5 text-[10px] font-semibold text-white disabled:opacity-40"><Plus size={12} weight="bold" />製作</button>
              <select
                value={requestedOutputFormat || ''}
                onChange={event => setRequestedOutputFormat((event.target.value || null) as CollaborationArtifactFormat | null)}
                disabled={isGenerating}
                aria-label="選擇檔案交付格式"
                title="支援 Word、PDF、Markdown、純文本、HTML 和 JSON"
                className="h-7 shrink-0 rounded-full border-0 bg-slate-100 px-3 text-[10px] font-medium text-slate-600 outline-none disabled:opacity-40"
              >
                {OUTPUT_FORMAT_OPTIONS.map(option => <option key={option.value || 'auto'} value={option.value}>{option.label}</option>)}
              </select>
              {COLLABORATION_MAKERS.slice(0, 5).map(maker => (
                <button key={maker.kind} type="button" aria-pressed={activeSession.makerKind === maker.kind} title={activeSession.makerKind === maker.kind ? '再次點選取消製作' : maker.label} onClick={() => void chooseMaker(maker.kind)} disabled={isGenerating || makerSaving} className={`flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[10px] font-medium transition-colors disabled:opacity-40 ${activeSession.makerKind === maker.kind ? 'collab-accent-chip bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-500'}`}>{maker.shortLabel}{activeSession.makerKind === maker.kind && <X size={12} />}</button>
              ))}
            </OverflowRow>
            {activeSession.makerKind && <div className="mb-2 flex items-center justify-between gap-2 px-1 text-[11px] text-slate-500"><span>正在製作：{COLLABORATION_MAKER_MAP[activeSession.makerKind].shortLabel}</span><button type="button" disabled={isGenerating || makerSaving} onClick={() => void chooseMaker()} className="flex min-h-8 items-center gap-1 rounded-full px-3 text-slate-600 disabled:opacity-40"><X size={13} />取消製作</button></div>}
            {(pendingAttachments.length > 0 || uploadStatus) && (
              <div className="mb-2 flex gap-2 overflow-x-auto no-scrollbar">
                {pendingAttachments.map(item => (
                  <div key={item.attachment.id} className="flex max-w-[220px] shrink-0 items-center gap-2 rounded-xl bg-slate-100 px-3 py-2">
                    {/^image\//i.test(item.attachment.mimeType) ? <ImageSquare size={16} className="shrink-0 text-sky-500" /> : <FileText size={16} className="shrink-0 text-indigo-500" />}
                    <span className="truncate text-[10px] text-slate-600">{item.attachment.name}</span>
                    <button type="button" onClick={() => setPendingAttachments(previous => previous.filter(pending => pending.attachment.id !== item.attachment.id))} className="text-slate-400"><X size={13} /></button>
                  </div>
                ))}
                {uploadStatus && <div className="flex shrink-0 items-center gap-2 rounded-xl bg-slate-100 px-3 py-2 text-[10px] text-slate-500"><SpinnerGap size={14} className="animate-spin" />{uploadStatus}</div>}
              </div>
            )}
            <div className="collab-composer-field flex items-end gap-2 rounded-[24px] border border-slate-200/90 bg-white px-2 py-2 shadow-[0_8px_30px_rgba(15,23,42,.08)]">
              <button type="button" onClick={() => fileInputRef.current?.click()} disabled={isGenerating || !!uploadStatus} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-slate-500 active:bg-slate-100 disabled:opacity-40" aria-label="上傳檔案或參考圖片" title="支援圖片、PDF、Word 與文本資料"><FileArrowUp size={21} /></button>
              <input ref={fileInputRef} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.docx,.doc,.txt,.md,.markdown,.json,.csv,.tsv,.html,.htm,.xml,.yaml,.yml" className="hidden" onChange={event => void handleFiles(event.target.files)} />
              <textarea
                value={draft}
                disabled={makerSaving}
                onChange={event => changeComposerDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
                placeholder={`告訴 ${character.name} 要完成什麼…`}
                rows={1}
                className="max-h-32 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-[15px] leading-5 text-slate-800 outline-none placeholder:text-slate-400"
              />
              {isGenerating ? (
                <button type="button" onClick={() => abortCollaborationRequest(abortRef.current, '用户已停止生成')} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-900 text-white active:scale-95" aria-label="停止生成"><Stop size={15} weight="fill" /></button>
              ) : (
                <button type="button" onClick={() => void send()} disabled={makerSaving || (!draft.trim() && pendingAttachments.length === 0) || !!uploadStatus} className="collab-primary-action grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-900 text-white disabled:bg-slate-200 disabled:text-slate-400 active:scale-95" aria-label="傳送"><PaperPlaneRight size={18} weight="fill" /></button>
              )}
            </div>
          </div>
        </>
      )}

      {transferOpen && activeSession && <div className="absolute inset-0 z-[180] flex flex-col bg-slate-50 text-slate-800" role="dialog" aria-modal="true" aria-label="選擇傳送到 ChatApp 的訊息" style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)' }}>
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 p-4">
          <button disabled={transferring} onClick={() => setTransferOpen(false)} className="text-sm text-slate-500">取消</button>
          <h2 className="text-sm font-semibold">選擇訊息</h2>
          <button onClick={() => setTransferIds(new Set(messages.filter(message => message.sessionId === activeSession.id && (message.role === 'user' || message.role === 'assistant')).map(message => message.id)))} className="text-sm text-indigo-500">全選</button>
        </header>
        <p className="px-4 py-3 text-xs text-slate-500">只傳送勾選的正文和附件文字，不包含思考過程。</p>
        <div className="min-h-0 flex-1 overflow-y-auto px-4">
          {messages.filter(message => message.sessionId === activeSession.id && (message.role === 'user' || message.role === 'assistant')).map(message => <label key={message.id} className="mb-3 flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3">
            <input type="checkbox" className="mt-1" checked={transferIds.has(message.id)} onChange={() => setTransferIds(prev => { const next = new Set(prev); if (next.has(message.id)) next.delete(message.id); else next.add(message.id); return next; })}/>
            <span className="min-w-0 flex-1"><span className="block text-[10px] font-semibold text-slate-400">{message.role === 'user' ? user.name : character.name}</span><span className="mt-1 block whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700">{message.content || '附件訊息'}</span>{message.attachments?.map(attachment => <span key={attachment.id} className="mt-2 block break-all text-[10px] text-indigo-500">檔案：{attachment.name}</span>)}</span>
          </label>)}
        </div>
        <footer className="flex items-center gap-3 border-t border-slate-200 p-4"><button onClick={() => setTransferIds(new Set())} className="text-xs text-slate-400">清空選擇</button><button onClick={() => void transferToChat()} disabled={!transferIds.size || transferring} className="flex-1 rounded-xl bg-slate-900 py-3 text-sm text-white disabled:opacity-40">{transferring ? '傳送中…' : '傳送 ' + transferIds.size + ' 條到 ChatApp'}</button></footer>
      </div>}

      <SessionDrawer
        open={drawerOpen}
        sessions={sessions}
        categories={categories}
        activeSessionId={activeSessionId}
        filter={sessionFilter}
        categoryFilter={categoryFilter}
        onFilter={setSessionFilter}
        onCategoryFilter={setCategoryFilter}
        onChoose={id => { setActiveSessionId(id); setShowModePicker(false); setShowEntryChooser(false); setDrawerOpen(false); }}
        onNew={() => { setShowEntryChooser(false); setShowModePicker(true); setActiveSessionId(null); setDrawerOpen(false); }}
        onClose={() => setDrawerOpen(false)}
        onArchive={(session, archived) => void archiveSession(session, archived)}
        onDelete={session => void deleteSession(session)}
        onMove={(session, categoryId) => void moveSession(session, categoryId)}
        onCreateCategory={name => void createCategory(name)}
        onDeleteCategory={category => void deleteCategory(category)}
      />

      <CollaborationFileLibrary
        open={libraryOpen}
        files={libraryFiles}
        loading={libraryLoading}
        onClose={() => setLibraryOpen(false)}
        onOpen={file => void openAttachment(file)}
        onDelete={file => void deleteLibraryFile(file)}
      />

      {settingsOpen && (
        <ApiSettingsPanel
          settings={settings}
          initialMode={activeSession?.mode || 'immersive'}
          character={character}
          characters={characters}
          user={user}
          chatCollaborationEnabled={chatCollaborationEnabled}
          chatApi={chatApi}
          apiPresets={apiPresets}
          availableModels={availableModels}
          notify={notify}
          onToggleChatCollaboration={enabled => void toggleChatCollaboration(enabled)}
          onPreviewTheme={setPreviewTheme}
          onAppearanceApplied={appearance => setSettings(previous => ({ ...previous, ...appearance }))}
          onSave={saveSettings}
          onClose={() => { setSettingsOpen(false); setPreviewTheme(null); }}
        />
      )}

      {makerOpen && activeSession && (
        <MakerStudio activeKind={activeSession.makerKind} onChoose={kind => void chooseMaker(kind)} onClose={() => setMakerOpen(false)} />
      )}

      {previewArtifact && (
        <InstallablePreview
          artifact={previewArtifact}
          characters={characters}
          currentCharacterId={character.id}
          onClose={() => setPreviewArtifact(null)}
          onInstall={async targetCharacterId => {
            const message = await onInstallArtifact(previewArtifact, targetCharacterId);
            trackEvent('使用协同作品', {
              类型: analyticsMakerKind(previewArtifact.kind),
              目标: targetCharacterId ? '角色' : '全局',
            });
            // 空消息：作品只是交给了别处（App 转到应用管理的安装页），还没装上，不报「已完成」
            if (message) notify(message, 'success');
            setPreviewArtifact(null);
          }}
        />
      )}

      <CollaborationMessageEditor
        message={editingMessage}
        value={editDraft}
        saving={editSaving}
        onChange={setEditDraft}
        onCancel={() => {
          if (editSaving) return;
          setEditingMessage(null);
          setEditDraft('');
        }}
        onSave={() => void saveMessageEdit()}
      />

      <CollaborationActionDialog dialog={actionDialog} onResolve={resolveActionDialog} />
    </div>
  );
};

export default CollaborationWindow;
