import { isAppPrivateContextMessage } from '../../utils/chatMessageVisibility';

import React, { useRef, useState } from 'react';
import Modal from '../os/Modal';
import TokenImg from '../os/TokenImg';
import EmojiImage from './EmojiImage';
import { CharacterProfile, Message, EmojiCategory, DailySchedule, ScheduleSlot, ApiPreset, APIConfig } from '../../types';
import ScheduleCard from '../schedule/ScheduleCard';
import EmotionSettingsPanel from './EmotionSettingsPanel';
import ChatInputSettings from './ChatInputSettings';
import ChatSettingsSection from './ChatSettingsSection';
import TranslationStylePicker from './TranslationStylePicker';
import TransferAmountInput from './TransferAmountInput';
import { DEFAULT_SUBTITLE_SETTINGS, type ChatTranslationStyle, type ChatTranslationMode, type ChatSubtitleSettings } from '../../utils/chatTranslationStyle';
import SubtitleSettingsDialog from './SubtitleSettingsDialog';
import SecretNote from './SecretNote';
import WaterlineCalibrationModal from './WaterlineCalibrationModal';
import type { ChatInputPreferences } from '../../utils/chatInputPreferences';
import { isTranslationLangPreset, normalizeTranslationLangLabel, resolveTranslationLangLabel, TRANSLATION_LANG_MAX_LENGTH, TRANSLATION_LANG_PRESETS } from '../../utils/translationLang';
import type { ContextRangeMode, ContextRangeSnapshot } from '../../utils/chatContextRange';
import { trackEvent } from '../../utils/analytics';
import { CANTONESE_VOICE_SUPPORT_NOTE, VOICE_LANGUAGE_OPTIONS } from '../../utils/voiceLanguage';
import { chatMessageFuzzyMatchesKeyword } from '../../utils/chatMessageSearch';
import { packageHas } from '../../utils/iosPackage';
import Switch from '../os/Switch';

interface ChatModalsProps {
    compactHome?: boolean;
    modalType: string;
    setModalType: (v: any) => void;
    // Data Props
    transferAmt: string;
    setTransferAmt: (v: string) => void;
    transferNote: string;
    setTransferNote: (v: string) => void;
    settingsContextLimit: number;
    setSettingsContextLimit: (v: number) => void;
    settingsContextRangeMode: ContextRangeMode;
    setSettingsContextRangeMode: (v: ContextRangeMode) => void;
    settingsHideSysLogs: boolean;
    setSettingsHideSysLogs: (v: boolean) => void;
    settingsInputPreferences: ChatInputPreferences;
    setSettingsInputPreferences: (value: ChatInputPreferences) => void;
    contextSuiteAnyEnabled: boolean;
    contextSuiteAllEnabled: boolean;
    onToggleContextSuite: () => void;
    editContent: string;
    setEditContent: (v: string) => void;
    
    // New Category Props
    newCategoryName: string;
    setNewCategoryName: (v: string) => void;
    onAddCategory: () => void;

    // Emoji rename Props
    newEmojiName: string;
    setNewEmojiName: (v: string) => void;
    onRenameEmoji: () => void;

    // Archive Props
    archivePrompts: {id: string, name: string, content: string}[];
    selectedPromptId: string;
    setSelectedPromptId: (id: string) => void;
    editingPrompt: {id: string, name: string, content: string} | null;
    setEditingPrompt: (p: any) => void;
    isSummarizing: boolean;
    archiveProgress?: string;

    // Selection Props
    selectedMessage: Message | null;
    selectedEmoji: {name: string, url: string} | null;
    selectedCategory: EmojiCategory | null;
    activeCharacter: CharacterProfile;
    messages: Message[];
    allHistoryMessages?: Message[];
    historyLoaded?: boolean;
    onWaterlineSaved?: () => void;
    contextRangeSnapshot?: ContextRangeSnapshot;

    // Handlers
    onTransfer: () => void;
    onSaveSettings: () => void;
    onOpenHistoryCleanup?: () => void;
    onArchive: () => void;
    onCreatePrompt: () => void;
    onEditPrompt: () => void;
    onSavePrompt: () => void;
    onDeletePrompt: (id: string) => void;
    onSetHistoryStart: (id: number | undefined) => void;
    onRestoreAdaptiveContext?: () => void;
    onJumpToMessageInChat?: (id: number) => void;
    onEnterSelectionMode: () => void;
    onReplyMessage: () => void;
    onEditMessageStart: () => void;
    onConfirmEditMessage: () => void;
    onDeleteMessage: () => void;
    onCopyMessage: () => void;
    onCalibrateTurn?: () => void;
    onToggleMessageFavorite?: () => void;
    messageFavorited?: boolean;
    onDeleteEmoji: () => void;
    onDeleteCategory: () => void;
    onRenameCategory: () => void;
    onDownloadCategory: () => void;
    // Category Visibility
    allCharacters?: CharacterProfile[];
    onSaveCategoryVisibility?: (categoryId: string, allowedCharacterIds: string[] | undefined) => void;
    // Translation
    translationEnabled?: boolean;
    onToggleTranslation?: () => void;
    translationExpanded?: boolean;
    onSetTranslationMode?: (mode: ChatTranslationMode) => void;
    translationStyle?: ChatTranslationStyle;
    subtitleSettings?: ChatSubtitleSettings;
    appearanceFonts?: Array<{ name: string; source: string }>;
    /** 外观里正在用的字体在字体库里的编号；外观没用本地字体时为空。 */
    appearanceFontId?: string;
    onSetSubtitleSettings?: (settings: ChatSubtitleSettings) => void;
    translateSourceLang?: string;
    translateTargetLang?: string;
    onSetTranslateSourceLang?: (lang: string) => void;
    onSetTranslateLang?: (lang: string) => void;
    // XHS toggle
    xhsEnabled?: boolean;
    onToggleXhs?: () => void;
    // HTML mode
    htmlModeEnabled?: boolean;
    onToggleHtmlMode?: () => void;
    htmlModeCustomPrompt?: string;
    setHtmlModeCustomPrompt?: (v: string) => void;
    // Voice TTS
    chatVoiceEnabled?: boolean;
    chatVoiceAutoPlay?: boolean;
    onToggleChatVoiceAutoPlay?: () => void;
    chatVoiceLang?: string;
    onSetChatVoiceLang?: (lang: string) => void;
    // Voice generation from long-press
    onGenerateVoice?: () => void;
    voiceAvailable?: boolean; // true if char has voiceProfile configured
    onDownloadVoice?: () => void;
    voiceDownloadable?: boolean; // true if the selected message already has generated voice
    voiceCollectable?: boolean; // true for a generated voice or an unsynthesized <语音> message
    onToggleVoiceFavorite?: () => void;
    voiceFavorited?: boolean;
    // Schedule
    scheduleData?: DailySchedule | null;
    isScheduleGenerating?: boolean;
    onScheduleEdit?: (index: number, slot: ScheduleSlot) => void;
    onScheduleDelete?: (index: number) => void;
    onScheduleReroll?: () => void;
    onScheduleCoverChange?: (dataUrl: string) => void;
    onScheduleStyleChange?: (style: 'lifestyle' | 'mindful') => void;
    onPlayTheater?: (index: number) => void;
    // Schedule master toggle
    isScheduleFeatureEnabled?: boolean;
    onToggleScheduleFeature?: () => void;
    // Memory Palace force vectorize
    isMemoryPalaceEnabled?: boolean;
    isVectorizing?: boolean;
    /** 待处理条数（排除热区的真实缓冲区口径）：null=未算出/未开弹窗，0=已全同步 */
    vectorizePendingCount?: number | null;
    /** 处理中的逐轮进度文案，如「第 2 轮 · 剩余 340 条」 */
    vectorizeProgress?: string;
    retainRecentForVectorize?: boolean;
    setRetainRecentForVectorize?: (value: boolean) => void;
    vectorizeResult?: {
        processedMessages: number;
        storedMemories: number;
        retainedMessages: number;
        waterlineAlreadyAhead: boolean;
    } | null;
    onForceVectorize?: () => void;
    // Emotion (embedded under schedule modal, synced on/off with scheduleStyle)
    apiPresets?: ApiPreset[];
    onAddApiPreset?: (name: string, config: APIConfig) => void;
    onSaveEmotion?: (config: { enabled: boolean }) => void;
    onClearBuffs?: () => void;
}

interface TranslationLanguagePickerProps {
    label: string;
    value?: string;
    tone: 'source' | 'target';
    inputPlaceholder: string;
    onSelect?: (lang: string) => void;
}

/** 聊天设置里的开关行：同一个弹窗里开关统一用全站滑动开关，不和勾选框、胶囊按钮混用。 */
const SettingSwitchRow: React.FC<{ label: string; checked?: boolean; onToggle?: () => void; small?: boolean }> = ({ label, checked, onToggle, small }) => (
    <div className="flex items-center justify-between gap-3">
        <span className={`${small ? 'text-[11px]' : 'text-xs'} font-bold text-slate-600`}>{label}</span>
        <Switch size="sm" checked={!!checked} onChange={() => onToggle?.()} aria-label={label} />
    </div>
);

const TranslationLanguagePicker: React.FC<TranslationLanguagePickerProps> = ({
    label,
    value,
    tone,
    inputPlaceholder,
    onSelect,
}) => {
    const [customLang, setCustomLang] = useState('');
    const selectedClass = tone === 'source' ? 'bg-slate-700 text-white' : 'bg-primary text-white';
    const customSelected = !!value && !isTranslationLangPreset(value);
    const normalizedCustomLang = normalizeTranslationLangLabel(customLang);

    const applyCustomLang = () => {
        if (!normalizedCustomLang) return;
        onSelect?.(normalizedCustomLang);
        setCustomLang('');
    };

    return (
        <div>
            <label className="text-[10px] font-bold text-slate-400 mb-1.5 block">{label}</label>
            <div className="flex flex-wrap gap-1.5">
                {TRANSLATION_LANG_PRESETS.map(lang => (
                    <button
                        type="button"
                        key={`${tone}-${lang}`}
                        onClick={() => onSelect?.(lang)}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-all ${value === lang ? selectedClass : 'bg-slate-100 text-slate-500'}`}
                    >
                        {resolveTranslationLangLabel(lang)}
                    </button>
                ))}
                {customSelected && (
                    <button
                        type="button"
                        onClick={() => value && onSelect?.(value)}
                        className={`max-w-full px-2.5 py-1 rounded-full text-[11px] font-bold transition-all truncate ${selectedClass}`}
                        title={value}
                    >
                        {value}
                    </button>
                )}
            </div>
            <div className="mt-2 flex gap-1.5">
                <input
                    value={customLang}
                    onChange={e => setCustomLang(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            applyCustomLang();
                        }
                    }}
                    maxLength={TRANSLATION_LANG_MAX_LENGTH}
                    placeholder={inputPlaceholder}
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] text-slate-700 outline-none focus:border-primary"
                />
                <button
                    type="button"
                    onClick={applyCustomLang}
                    disabled={!normalizedCustomLang}
                    className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all ${normalizedCustomLang ? selectedClass : 'bg-slate-100 text-slate-300'}`}
                >
                    套用
                </button>
            </div>
        </div>
    );
};

const ChatModals: React.FC<ChatModalsProps> = ({
    modalType, setModalType, compactHome=false,
    transferAmt, setTransferAmt,
    transferNote, setTransferNote,
    settingsContextLimit, setSettingsContextLimit,
    settingsContextRangeMode, setSettingsContextRangeMode,
    settingsHideSysLogs, setSettingsHideSysLogs,
    settingsInputPreferences, setSettingsInputPreferences,
    contextSuiteAnyEnabled, contextSuiteAllEnabled, onToggleContextSuite,
    editContent, setEditContent,
    newCategoryName, setNewCategoryName, onAddCategory,
    newEmojiName, setNewEmojiName, onRenameEmoji,
    archivePrompts, selectedPromptId, setSelectedPromptId,
    editingPrompt, setEditingPrompt, isSummarizing, archiveProgress,
    selectedMessage, selectedEmoji, selectedCategory, activeCharacter, messages,
    allHistoryMessages = [], historyLoaded, onWaterlineSaved,
    contextRangeSnapshot,
    onTransfer, onSaveSettings,
    onOpenHistoryCleanup,
    onArchive, onCreatePrompt, onEditPrompt, onSavePrompt, onDeletePrompt,
    onSetHistoryStart, onRestoreAdaptiveContext, onJumpToMessageInChat, onEnterSelectionMode, onReplyMessage, onEditMessageStart, onConfirmEditMessage, onDeleteMessage, onCopyMessage, onCalibrateTurn, onToggleMessageFavorite, messageFavorited, onDeleteEmoji, onDeleteCategory, onRenameCategory, onDownloadCategory,
    allCharacters = [], onSaveCategoryVisibility,
    translationEnabled, onToggleTranslation, translationExpanded, onSetTranslationMode, translationStyle = 'bubble', subtitleSettings = DEFAULT_SUBTITLE_SETTINGS, onSetSubtitleSettings, translateSourceLang, translateTargetLang, onSetTranslateSourceLang, onSetTranslateLang,
    appearanceFonts, appearanceFontId, xhsEnabled, onToggleXhs,
    htmlModeEnabled, onToggleHtmlMode, htmlModeCustomPrompt, setHtmlModeCustomPrompt,
    chatVoiceEnabled, chatVoiceAutoPlay, onToggleChatVoiceAutoPlay, chatVoiceLang, onSetChatVoiceLang,
    onGenerateVoice, voiceAvailable, onDownloadVoice, voiceDownloadable, voiceCollectable, onToggleVoiceFavorite, voiceFavorited,
    scheduleData, isScheduleGenerating, onScheduleEdit, onScheduleDelete, onScheduleReroll, onScheduleCoverChange,
    onScheduleStyleChange, onPlayTheater,
    isScheduleFeatureEnabled, onToggleScheduleFeature,
    isMemoryPalaceEnabled, isVectorizing, vectorizePendingCount, vectorizeProgress,
    retainRecentForVectorize, setRetainRecentForVectorize, vectorizeResult, onForceVectorize,
    apiPresets, onAddApiPreset, onSaveEmotion, onClearBuffs,
}) => {
    const [visibilitySelection, setVisibilitySelection] = useState<Set<string>>(new Set());
    const [subtitleSettingsOpen, setSubtitleSettingsOpen] = useState(false);
    const [historyPage, setHistoryPage] = useState(0);
    const [historySearch, setHistorySearch] = useState('');
    const longPressTimerRef = useRef<number | null>(null);
    const longPressTriggeredRef = useRef(false);
    const HISTORY_PAGE_SIZE = 50;
    const HISTORY_SEARCH_MAX = 200;
    const LONG_PRESS_MS = 450;

    const startHistoryLongPress = (msgId: number) => {
        longPressTriggeredRef.current = false;
        if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = window.setTimeout(() => {
            longPressTriggeredRef.current = true;
            // Paper notes already show their original text here; never expose them in normal chat.
            if (allHistoryMessages.some(m => m.id === msgId && m.type === 'secret_note')) return;
            if (onJumpToMessageInChat) {
                setModalType('none');
                setHistoryPage(0);
                setHistorySearch('');
                onJumpToMessageInChat(msgId);
            }
        }, LONG_PRESS_MS);
    };
    const cancelHistoryLongPress = () => {
        if (longPressTimerRef.current) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    };
    const handleHistoryItemClick = (msgId: number) => {
        if (longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            return;
        }
        // 范围内直接设置；范围外由上层直接提示先调整拉杆。
        onSetHistoryStart(msgId);
    };

    // 高亮命中的连续子串（优先），否则不高亮（subsequence 命中时高亮意义不大）。
    const renderHighlighted = (text: string, query: string, baseClass: string) => {
        if (!query) return <span className={baseClass}>{text}</span>;
        const lower = text.toLowerCase();
        const q = query.toLowerCase();
        const idx = lower.indexOf(q);
        if (idx < 0) return <span className={baseClass}>{text}</span>;
        return (
            <span className={baseClass}>
                {text.slice(0, idx)}
                <mark className="bg-yellow-200 text-slate-800 rounded px-0.5">{text.slice(idx, idx + q.length)}</mark>
                {text.slice(idx + q.length)}
            </span>
        );
    };

    const openVisibilityModal = () => {
        if (selectedCategory) {
            setVisibilitySelection(new Set(selectedCategory.allowedCharacterIds || []));
            setModalType('category-visibility');
        }
    };

    const toggleVisibilityChar = (charId: string) => {
        setVisibilitySelection(prev => {
            const next = new Set(prev);
            if (next.has(charId)) next.delete(charId);
            else next.add(charId);
            return next;
        });
    };

    const handleSaveVisibility = () => {
        if (selectedCategory && onSaveCategoryVisibility) {
            const ids = Array.from(visibilitySelection);
            onSaveCategoryVisibility(selectedCategory.id, ids.length > 0 ? ids : undefined);
        }
        setModalType('none');
    };

    return (
        <>
            <Modal 
                isOpen={modalType === 'transfer'} className="sully-chat-transfer-compose" title="轉帳" onClose={() => setModalType('none')}
                footer={<><button onClick={() => setModalType('none')} className="flex-1 py-3 bg-slate-100 text-slate-700 rounded-2xl">取消</button><button onClick={onTransfer} className="flex-1 py-3 bg-primary text-white font-bold rounded-2xl">轉帳</button></>}
            >
                <TransferAmountInput value={transferAmt} onChange={setTransferAmt} autoFocus />
                <input type="text" value={transferNote} onChange={e => setTransferNote(e.target.value)} maxLength={30} placeholder="轉帳留言（選填）" className="w-full bg-slate-100 text-slate-800 placeholder:text-slate-400 rounded-2xl px-5 py-3 text-sm mt-3" />
            </Modal>

            {/* New Category Modal */}
            <Modal 
                isOpen={modalType === 'add-category'} title="新增貼圖分類" onClose={() => setModalType('none')}
                footer={<button onClick={onAddCategory} className="w-full py-3 bg-primary text-white font-bold rounded-2xl">新增</button>}
            >
                <input 
                    value={newCategoryName} 
                    onChange={e => setNewCategoryName(e.target.value)} 
                    placeholder="輸入分類名稱…"
                    className="w-full bg-slate-100 rounded-2xl px-5 py-4 text-base font-bold focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all text-slate-700" 
                    autoFocus 
                />
            </Modal>

            <Modal 
                isOpen={modalType === 'chat-settings'} title="聊天設定" onClose={() => setModalType('none')}
                footer={<button onClick={onSaveSettings} className="w-full py-3 bg-primary text-white font-bold rounded-2xl">儲存設定</button>}
            >
                {subtitleSettingsOpen && <SubtitleSettingsDialog key={activeCharacter.id} value={subtitleSettings} appearanceFonts={appearanceFonts} appearanceFontId={appearanceFontId} onChange={settings => onSetSubtitleSettings?.(settings)} onClose={() => setSubtitleSettingsOpen(false)} />}
                <div className="space-y-3">
                    <ChatSettingsSection sectionKey="input" legacyTitle="输入与发送" title="輸入與傳送" summary="貼圖建議、Enter 與自動回覆">
                        <ChatInputSettings value={settingsInputPreferences} onChange={setSettingsInputPreferences} />
                    </ChatSettingsSection>
                    <ChatSettingsSection sectionKey="display" legacyTitle="消息显示" title="訊息顯示" summary="系統提示的顯示方式">
                        <div className="pt-2 border-t border-slate-100">
                            <SettingSwitchRow label="隱藏系統提示" checked={settingsHideSysLogs} onToggle={() => setSettingsHideSysLogs(!settingsHideSysLogs)} />
                            <p className="text-[10px] text-slate-400 mt-2 leading-relaxed">
                                隱藏見面或小程式自動產生的灰色提示。轉帳、戳一戳及傳圖片的提示仍會顯示。
                            </p>
                        </div>
                    </ChatSettingsSection>
                    <ChatSettingsSection sectionKey="memory" legacyTitle="上下文与记忆" title="上下文與記憶" summary="智慧語境、原文範圍與記憶整理">
                        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
                            <div className="flex items-center gap-3">
                                <div className="min-w-0 flex-1">
                                    <div className="text-xs font-bold text-slate-700">智慧語境</div>
                                    <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
                                        讓角色接續話題，留意還在進行的事。適用所有私聊。若已設定決策模型，它會協助判斷；可在決策模型設定關閉。
                                    </p>
                                    <p className={`mt-1.5 text-[10px] font-bold ${contextSuiteAllEnabled ? 'text-primary' : 'text-slate-500'}`}>
                                        {contextSuiteAllEnabled
                                            ? '已開啟'
                                            : contextSuiteAnyEnabled
                                                ? '舊版部分功能仍在使用；可關閉後重新開啟'
                                                : '已關閉，維持原本的回覆方式'}
                                    </p>
                                </div>
                                <Switch
                                    size="sm"
                                    checked={contextSuiteAnyEnabled}
                                    onChange={() => onToggleContextSuite()}
                                    aria-label="智慧語境"
                                />
                            </div>
                        </div>

                        <div>
                            {(activeCharacter.autoArchiveEnabled || activeCharacter.contextFollowsMemoryPalaceHwm) && settingsContextRangeMode === 'adaptive' ? (
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
                                    <div className="flex items-start justify-between gap-3">
                                        <div>
                                            <div className="text-xs font-bold text-slate-700">
                                                {activeCharacter.autoArchiveEnabled ? '全自動記憶正在調整範圍' : '原文範圍跟隨記憶水位線'}
                                            </div>
                                            <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                                                模型不會重讀已整理的原文，較早的內容仍可透過記憶宮殿找回。
                                            </p>
                                            {activeCharacter.contextUserStartMessageId && (
                                                <p className="text-[10px] text-sky-700 mt-1.5 leading-relaxed">
                                                    你設了閱讀起點，模型能直接讀到的原文會更少。
                                                </p>
                                            )}
                                        </div>
                                        <div className="shrink-0 flex flex-col gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => setSettingsContextRangeMode('manual')}
                                                className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-[11px] font-bold text-slate-600"
                                            >
                                                自訂範圍
                                            </button>
                                            {activeCharacter.contextUserStartMessageId && (
                                                <button
                                                    type="button"
                                                    onClick={onRestoreAdaptiveContext}
                                                    className="px-3 py-1.5 rounded-xl bg-primary text-[11px] font-bold text-white"
                                                >
                                                    還原
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    <div className="flex items-center justify-between gap-2 mb-2">
                                        <label className="text-xs font-bold text-slate-400 uppercase">上下文最多讀取幾則 ({settingsContextLimit})</label>
                                        {(activeCharacter.autoArchiveEnabled || activeCharacter.contextFollowsMemoryPalaceHwm) && (
                                            <button
                                                type="button"
                                                onClick={onRestoreAdaptiveContext}
                                                className="text-[10px] font-bold text-primary bg-primary/10 rounded-full px-2.5 py-1"
                                            >
                                                {activeCharacter.autoArchiveEnabled ? '恢復自動調整' : '恢復跟隨水位線'}
                                            </button>
                                        )}
                                    </div>
                                    <input
                                        type="range"
                                        min="10"
                                        max="5000"
                                        step="10"
                                        value={settingsContextLimit}
                                        onChange={e => {
                                            setSettingsContextRangeMode('manual');
                                            setSettingsContextLimit(parseInt(e.target.value));
                                        }}
                                        className="w-full h-2 bg-slate-200 rounded-full appearance-none accent-primary"
                                    />
                                    <div className="flex justify-between text-[10px] text-slate-400 mt-1"><span>10（省用量）</span><span>5000（最多）</span></div>
                                    {(activeCharacter.autoArchiveEnabled || activeCharacter.contextFollowsMemoryPalaceHwm) && (
                                        <p className="text-[10px] text-amber-600 mt-2 leading-relaxed">
                                            自訂範圍只影響 AI 直接讀取哪些原文。不會移動記憶水位線，也不會重新整理舊訊息。
                                        </p>
                                    )}
                                </>
                            )}
                        </div>

                        {/* 时间感知 / 自定义时区 / 线下时间感知 已统一迁移至「神经链接」角色设定页 */}

                        <div className="pt-2 border-t border-slate-100">
                            <button onClick={() => setModalType('history-manager')} className="w-full py-2.5 bg-slate-50 text-xs text-slate-600 font-bold rounded-xl border border-slate-200 active:scale-95 transition-transform flex items-center justify-center gap-2">
                                檢視原文範圍／設定閱讀起點
                            </button>
                            <p className="text-[10px] text-slate-400 mt-2 text-center">檢視上限與記憶水位線，也能縮小 AI 讀取的原文範圍。</p>
                        </div>

                        {/* 记忆宫殿：一键向量化所有聊天记录 */}
                        {isMemoryPalaceEnabled && <p className="mt-3 rounded-xl bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
                            開啟全自動記憶後，聊天符合條件時會自動整理，平常不必手動操作。要檢視或修改記憶，請到「神經連結」的角色記憶頁。
                        </p>}
                        {isMemoryPalaceEnabled && onForceVectorize && (
                            <div className="pt-2 border-t border-slate-100">
                                <div className="mb-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-3">
                                    <SettingSwitchRow label="保留最近 10 則原文給模型" checked={retainRecentForVectorize} onToggle={() => setRetainRecentForVectorize?.(!retainRecentForVectorize)} />
                                    <p className="mt-1 text-[10px] leading-relaxed text-slate-400">關閉後會整理到最新一則。已整理的原文不再直接送給模型。</p>
                                </div>
                                <button
                                    onClick={() => { setModalType('memory-vectorize-confirm'); trackEvent('一键把聊天存进记忆宫殿'); }}
                                    disabled={isVectorizing}
                                    className="w-full py-2.5 bg-slate-50 text-xs text-slate-600 font-bold rounded-xl border border-slate-200 active:scale-95 transition-transform flex items-center justify-center gap-2 disabled:opacity-70"
                                >
                                    {(vectorizePendingCount != null && vectorizePendingCount > 0)
                                        ? `🏰 存入記憶宮殿 · 待處理 ${vectorizePendingCount} 則`
                                        : (vectorizePendingCount === 0)
                                            ? '🏰 同步原文範圍 · 目前沒有待處理訊息'
                                            : '🏰 把聊天存入記憶宮殿'}
                                </button>
                                <p className="text-[10px] text-slate-400 mt-2 text-center leading-relaxed">
                                    使用副 API 分批整理。確認前不會執行。
                                </p>
                            </div>
                        )}
                    </ChatSettingsSection>
                    <ChatSettingsSection sectionKey="voice" legacyTitle="翻译与语音" title="翻譯與語音" summary="訊息語言、語音與自動播放">
                        {/* Translation Settings */}
                        <div className="pt-2 border-t border-slate-100">
                            <SettingSwitchRow label="訊息翻譯" checked={translationEnabled} onToggle={onToggleTranslation} />
                            <p className="text-[10px] text-slate-400 mt-1 leading-relaxed">
                                開啟後，訊息會以「選」的語言顯示。點「譯」可切換成翻譯語言。
                            </p>
                            {translationEnabled && (
                                <div className="mt-3 space-y-3">
                                    <TranslationLanguagePicker
                                        label="選（泡泡顯示語言）"
                                        value={translateSourceLang}
                                        tone="source"
                                        inputPlaceholder="自行輸入，例如粵語"
                                        onSelect={onSetTranslateSourceLang}
                                    />
                                    <TranslationLanguagePicker
                                        label="譯（翻譯語言）"
                                        value={translateTargetLang}
                                        tone="target"
                                        inputPlaceholder="自行輸入，例如繁體中文"
                                        onSelect={onSetTranslateLang}
                                    />
                                    <TranslationStylePicker value={translationExpanded ? translationStyle : 'collapsed'} onChange={onSetTranslationMode} />
                                    {translationExpanded && translationStyle === 'subtitle' && <button type="button" onClick={() => setSubtitleSettingsOpen(true)}
                                        className="flex min-h-11 w-full items-center justify-between border-t border-slate-100 py-2 text-left text-[11px] text-primary">
                                        <span>字幕設定與預覽<span className="mt-0.5 block text-[10px] text-slate-400">字型、大小與顏色</span></span><span aria-hidden="true">›</span>
                                    </button>}
                                    {/* Preview */}
                                    <div className="text-[11px] text-center text-slate-500 bg-slate-50 rounded-lg py-2">
                                        選<span className="font-bold text-slate-700">{resolveTranslationLangLabel(translateSourceLang) || '?'}</span> 譯<span className="font-bold text-primary">{resolveTranslationLangLabel(translateTargetLang) || '?'}</span>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Voice TTS */}
                        <div className="pt-2 border-t border-slate-100">
                            <p className="text-[10px] text-slate-400">要讓角色主動傳語音，請到「神經連結 → 角色語音音色」設定。</p>
                            {chatVoiceEnabled && (
                                <div className="mt-3 pt-3 border-t border-slate-100">
                                    <SettingSwitchRow label="收到後自動播放" checked={chatVoiceAutoPlay} onToggle={onToggleChatVoiceAutoPlay} small />
                                    <p className="text-[10px] text-slate-400 mt-1 leading-relaxed">
                                        開啟後，收到語音訊息就會合成並播放。關閉時，點一下才會合成並播放。也可以點「轉成文字」，不會使用語音額度。
                                    </p>
                                </div>
                            )}
                            {chatVoiceEnabled && (
                                <div className="mt-3">
                                    <label className="text-[10px] font-bold text-slate-400 mb-1.5 block">語音語言</label>
                                    <div className="flex flex-wrap gap-1.5">
                                        {VOICE_LANGUAGE_OPTIONS.map(opt => (
                                            <button key={opt.value} onClick={() => onSetChatVoiceLang?.(opt.value)}
                                                className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-all ${chatVoiceLang === opt.value ? 'bg-primary text-white' : 'bg-slate-100 text-slate-500'}`}>
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                    {chatVoiceLang === 'yue' && <p className="text-[10px] text-amber-600/80 mt-1.5">{CANTONESE_VOICE_SUPPORT_NOTE}</p>}
                                    {chatVoiceLang && <p className="text-[10px] text-slate-400 mt-1.5">選用非預設語言時，會先翻譯，再生成語音。</p>}
                                </div>
                            )}
                        </div>
                    </ChatSettingsSection>
                    <ChatSettingsSection sectionKey="extensions" legacyTitle="扩展功能" title="擴充功能" summary={packageHas('xiaohongshu') ? '小紅書與 HTML 卡片' : 'HTML 卡片'}>
                        {/* XHS Toggle；iOS 包不带小红书（docs/ios-package.md） */}
                        {packageHas('xiaohongshu') && <div className="pt-2 border-t border-slate-100">
                            <SettingSwitchRow label="小紅書" checked={xhsEnabled} onToggle={onToggleXhs} />
                            <p className="text-[10px] text-slate-400 mt-2 leading-relaxed">
                                開啟後，角色能搜尋、瀏覽、發文或留言。請先在全域設定中設定小紅書的 MCP 或 Cookie。
                            </p>
                        </div>}

                        {/* HTML 卡片模式 */}
                        <div className="pt-2 border-t border-slate-100">
                            <SettingSwitchRow label="HTML 卡片模式" checked={htmlModeEnabled} onToggle={onToggleHtmlMode} />
                            <p className="text-[10px] text-slate-400 mt-2 leading-relaxed">
                                開啟後，AI 可用 [html]…[/html] 生成邀請函、票券或通知等卡片。
                            </p>
                            {htmlModeEnabled && (
                                <div className="mt-3">
                                    <label className="text-[10px] font-bold text-slate-400 mb-1.5 block">補充提示詞（不取代內建提示詞）</label>
                                    <textarea
                                        value={htmlModeCustomPrompt || ''}
                                        onChange={e => setHtmlModeCustomPrompt?.(e.target.value)}
                                        placeholder="例如：用暖色調、簡約版面，或在票券留 QR Code 位置…"
                                        className="w-full h-28 bg-slate-50 text-slate-800 placeholder:text-slate-400 rounded-2xl p-3 text-[12px] resize-none border border-slate-200 focus:outline-none focus:border-primary/40"
                                    />
                                    <p className="text-[10px] text-slate-400 mt-1">留白時只使用內建提示詞。</p>
                                </div>
                            )}
                        </div>
                    </ChatSettingsSection>
                    <ChatSettingsSection sectionKey="history" legacyTitle="聊天记录" title="聊天記錄" summary="依範圍清理或保留近期訊息">
                        {onOpenHistoryCleanup && <div>
                            <button type="button" onClick={onOpenHistoryCleanup} className="w-full rounded-2xl border border-red-100 bg-red-50 py-3 text-sm font-bold text-red-600">清理指定範圍／保留最近幾則</button>
                            <p className="mt-2 text-center text-[10px] text-slate-400">按頁選取訊息，永久刪除前要確認兩次。</p>
                        </div>}
                    </ChatSettingsSection>
                </div>
            </Modal>

            <Modal
                isOpen={modalType === 'memory-vectorize-confirm'}
                title="確認存入記憶宮殿"
                onClose={() => { if (!isVectorizing) setModalType('chat-settings'); }}
                footer={isVectorizing ? (
                    <div className="w-full py-3 rounded-2xl bg-slate-100 text-primary text-center text-sm font-bold flex items-center justify-center gap-2">
                        <span className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                        {vectorizeProgress || '處理中…'}
                    </div>
                ) : (
                    <div className="w-full flex gap-2">
                        <button type="button" onClick={() => setModalType('chat-settings')} className="flex-1 py-3 rounded-2xl bg-slate-100 text-slate-600 font-bold">取消</button>
                        <button type="button" onClick={onForceVectorize} className="flex-1 py-3 rounded-2xl bg-primary text-white font-bold">確認開始</button>
                    </div>
                )}
            >
                <div className="space-y-3 text-sm text-slate-600 leading-relaxed">
                    <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-4">
                        <p className="font-bold text-emerald-800 mb-2">確認後：</p>
                        <ul className="space-y-1.5 text-xs text-emerald-900/80 list-disc pl-4">
                            <li>會整理目前可處理的聊天訊息。</li>
                            <li>{retainRecentForVectorize ? '最近 10 則原文仍會送給模型。' : '已整理的原文不再直接送給模型。'}</li>
                            <li>紫色記憶水位線和橘色原文範圍會同步。待處理筆數從新的水位線開始計算。</li>
                            <li className="font-bold text-red-600">全自動記憶會自己整理，不必手動執行。</li>
                        </ul>
                    </div>
                    <p className="text-[11px] text-slate-400">整理期間請保持 App 開啟，不要清空聊天。任一批失敗都不會移動水位線，可以重試。</p>
                </div>
            </Modal>

            <Modal
                isOpen={modalType === 'memory-vectorize-result'}
                title="記憶整理完成"
                onClose={() => { setModalType('none'); }}
                footer={<button type="button" onClick={() => setModalType('none')} className="w-full py-3 rounded-2xl bg-primary text-white font-bold">知道了</button>}
            >
                <div className="space-y-3">
                    <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-4 text-center">
                        <div className="text-2xl mb-1">✓</div>
                        <p className="text-sm font-bold text-emerald-800">已同步這個聊天室的記憶水位線</p>
                        <p className="text-[11px] text-emerald-700/70 mt-1">
                            已整理 {vectorizeResult?.processedMessages || 0} 則訊息 · 新增 {vectorizeResult?.storedMemories || 0} 則長期記憶
                        </p>
                    </div>
                    <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-xs text-slate-600 leading-relaxed">
                        {(vectorizeResult?.retainedMessages || 0) > 0
                            ? <>最近 <b>{vectorizeResult?.retainedMessages}</b> 則原文仍會送給模型。較早的原文若已整理，就不會重複送出。</>
                            : <>已整理的原文不再直接送給模型。較早的內容可由記憶宮殿找回。</>}
                    </div>
                    <p className="text-[11px] text-slate-400 text-center">待處理筆數已從新的水位線開始計算。</p>
                    {vectorizeResult?.waterlineAlreadyAhead && (
                        <p className="text-[10px] text-amber-700 bg-amber-50 border border-amber-100 rounded-xl p-2.5 leading-relaxed">
                            最近 10 則之前已整理過。水位線沒有往回移，但仍會依照設定讓模型直接讀到這 10 則原文。
                        </p>
                    )}
                </div>
            </Modal>

            {/* Archive Settings Modal */}
            <Modal isOpen={modalType === 'archive-legacy-warning'} title="舊版記憶歸檔" onClose={() => setModalType('none')} footer={
                <div className="flex w-full flex-col gap-2">
                    <button type="button" onClick={() => setModalType('none')} className="w-full py-3 bg-primary text-white font-bold rounded-2xl">確定</button>
                    <button type="button" onClick={() => setModalType('archive-settings')} className="w-full px-3 py-3 bg-slate-100 text-slate-600 font-bold rounded-2xl">我有必須使用的原因</button>
                </div>
            }>
                <p className="text-sm leading-relaxed text-slate-600">您已啟用記憶宮殿，該功能為舊版記憶系統，無需使用。</p>
            </Modal>

            <Modal isOpen={modalType === 'archive-settings'} title="記憶歸檔設定" onClose={() => { if (!isSummarizing) setModalType('none'); }} footer={
                isSummarizing ?
                <div className="w-full py-3 bg-slate-100 text-primary font-bold rounded-2xl text-center flex items-center justify-center gap-2"><div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin"></div>{archiveProgress || '歸檔中…'}</div> :
                <button onClick={onArchive} disabled={isSummarizing} className="w-full py-3 bg-primary text-white font-bold rounded-2xl">開始歸檔</button>
            }>
                <div className="space-y-4">
                    {(() => {
                        const palaceOn = !!(activeCharacter as any).memoryPalaceEnabled;
                        const autoOn = !!(activeCharacter as any).autoArchiveEnabled;
                        const activePrompt = archivePrompts.find(p => p.id === selectedPromptId);
                        const activeName = activePrompt?.name || '理性精煉 (Rational)';
                        if (palaceOn && autoOn) {
                            return (
                                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-[11px] text-emerald-800 leading-relaxed">
                                    ✅ <b>自動歸檔已開啟</b>。記憶宮殿整理後，系統會按日期自動把聊天歸檔到"本月日度總結"。<br/>
                                    自動歸檔走的是 <b>記憶宮殿內建風格</b>（保證向量搜尋品質穩定），
                                    下方模板<b>只對這裡的"開始歸檔"按鈕生效</b>——你在這換風格不會影響自動歸檔。
                                </div>
                            );
                        }
                        if (palaceOn && !autoOn) {
                            return (
                                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-[11px] text-amber-900 leading-relaxed">
                                    ⚠️ 記憶宮殿已開，但<b>自動歸檔沒開</b>——記憶宮殿只在背景整理記憶，不會寫進月度總結。<br/>
                                    想讓它自動寫 → 神經連結 → 角色 → 記憶宮殿開關下面的 <b>"📚 自動歸檔"</b>；
                                    或者繼續用下方按鈕手動使用已選取的 <b>「{activeName}」</b> 風格跑。
                                </div>
                            );
                        }
                        return (
                            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-[11px] text-slate-700 leading-relaxed">
                                📋 <b>純手動模式</b>（沒開記憶宮殿）。下方按鈕會用選中的
                                <b className="text-slate-900"> 「{activeName}」</b> 風格把聊天按天總結到"本月日度總結"。
                                歸檔完會自動隱藏已總結的舊訊息（保留最近一部分可見）。
                            </div>
                        );
                    })()}
                    <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                        <label className="text-[10px] font-bold text-slate-500 mb-2 block">選擇提示詞模板</label>
                        <div className="flex flex-col gap-2">
                            {archivePrompts.map(p => {
                                const isSelected = selectedPromptId === p.id;
                                return (
                                <div key={p.id} onClick={() => setSelectedPromptId(p.id)} className={`p-3 rounded-lg border cursor-pointer flex items-center justify-between ${isSelected ? 'bg-white border-primary shadow-sm ring-1 ring-primary' : 'bg-white/50 border-slate-200 hover:bg-white'}`}>
                                    <div className="flex items-center gap-2 min-w-0">
                                        <span className={`text-xs font-bold ${isSelected ? 'text-primary' : 'text-slate-600'}`}>{p.name}</span>
                                    </div>
                                    <div className="flex gap-2">
                                        <button onClick={(e) => { e.stopPropagation(); setSelectedPromptId(p.id); onEditPrompt(); }} className="text-[10px] text-slate-500 px-2 py-1 rounded bg-slate-100 hover:bg-slate-200">編輯/檢視</button>
                                        {!p.id.startsWith('preset_') && (
                                            <button onClick={(e) => { e.stopPropagation(); onDeletePrompt(p.id); }} className="text-[10px] text-red-300 hover:text-red-500 px-2 py-1 rounded hover:bg-red-50">×</button>
                                        )}
                                    </div>
                                </div>
                                );
                            })}
                        </div>
                        <button onClick={onCreatePrompt} className="mt-3 w-full py-2 text-xs font-bold text-primary border border-dashed border-primary/40 rounded-lg hover:bg-primary/5">+ 新建自訂提示詞</button>
                    </div>
                    <div className="text-[10px] text-slate-400 bg-slate-50 p-3 rounded-xl leading-relaxed">
                        • <b>理性精煉</b>: 適合生成條理清晰的事件日誌，便於 AI 長期記憶檢索。<br/>
                        • <b>日記風格</b>: 適合生成第一人稱的角色日記，更有代入感和情感色彩。<br/>
                        • 支援變數: <code>{'${dateStr}'}</code>, <code>{'${char.name}'}</code>, <code>{'${userProfile.name}'}</code>, <code>{'${rawLog}'}</code>
                    </div>
                </div>
            </Modal>

            {/* Prompt Editor Modal */}
            <Modal isOpen={modalType === 'prompt-editor'} title="編輯提示詞" onClose={() => setModalType('archive-settings')} footer={<button onClick={onSavePrompt} className="w-full py-3 bg-primary text-white font-bold rounded-2xl">儲存預設</button>}>
                <div className="space-y-3">
                    <input 
                        value={editingPrompt?.name || ''} 
                        onChange={e => setEditingPrompt((prev: any) => prev ? {...prev, name: e.target.value} : null)}
                        placeholder="預設名稱"
                        className="w-full px-4 py-2 bg-slate-100 rounded-xl text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-primary/20"
                    />
                    <textarea 
                        value={editingPrompt?.content || ''} 
                        onChange={e => setEditingPrompt((prev: any) => prev ? {...prev, content: e.target.value} : null)}
                        className="w-full h-64 bg-slate-100 text-slate-800 placeholder:text-slate-400 rounded-xl p-3 text-xs font-mono resize-none focus:outline-none focus:ring-2 focus:ring-primary/20 leading-relaxed"
                        placeholder="輸入提示詞內容…"
                    />
                </div>
            </Modal>

            {modalType === 'memory-line-calibration' && isMemoryPalaceEnabled && onWaterlineSaved && (
                <WaterlineCalibrationModal key={activeCharacter.id} charId={activeCharacter.id} name={activeCharacter.name}
                    messages={allHistoryMessages} onClose={() => setModalType('history-manager')} onSaved={onWaterlineSaved} />
            )}

            {/* History Manager Modal */}
            <Modal
                isOpen={modalType === 'history-manager'} title="AI 原文讀取範圍" onClose={() => { setModalType('none'); setHistoryPage(0); setHistorySearch(''); }}
                footer={<><button onClick={() => onSetHistoryStart(undefined)} className="flex-1 py-3 bg-slate-100 text-slate-600 font-bold rounded-2xl">清除閱讀起點</button><button onClick={() => { setModalType('none'); setHistoryPage(0); setHistorySearch(''); }} className="flex-1 py-3 bg-primary text-white font-bold rounded-2xl">完成</button></>}
            >
                <div className="space-y-2 max-h-[50vh] overflow-y-auto no-scrollbar p-1">
                    <p className="text-xs text-slate-400 text-center mb-2"><b>短按</b>設定閱讀起點，只能縮小範圍。<b>長按</b>訊息可回原處檢視。秘密小紙條也在這裡，每張算一則。LINE 私訊不列在這裡，仍可由記憶宮殿整理。</p>
                    <div className="grid gap-2 mb-2">
                        <div className="bg-violet-50 border border-violet-200 rounded-xl p-2.5 text-[11px] text-violet-800 leading-relaxed">
                            <b>紫色 · 記憶宮殿水位線</b>：這之前的訊息已整理過，調整範圍不會讓它們重新整理。
                            {isMemoryPalaceEnabled && onWaterlineSaved && <details className="mt-1">
                                <summary className="cursor-pointer">進階工具</summary>
                                <button type="button" disabled={!historyLoaded} className="mt-1 py-1 font-bold underline disabled:opacity-40" onClick={() => {
                                    trackEvent('手动线校准', { 结果: '打开' });
                                    setModalType('memory-line-calibration');
                                }}>手動校準水位線</button>
                            </details>}
                        </div>
                        <div className="bg-orange-50 border border-orange-200 rounded-xl p-2.5 text-[11px] text-orange-800 leading-relaxed">
                            <b>橘色 · 最大範圍起點</b>：由{contextRangeSnapshot?.mode === 'adaptive' ? (activeCharacter.contextFollowsMemoryPalaceHwm ? '記憶水位線' : '全自動記憶') : `上限 ${settingsContextLimit} 則`}決定。閱讀起點不能往前超出這個範圍。
                            {contextRangeSnapshot?.mode === 'adaptive' && !contextRangeSnapshot.maxRangeStartMessageId && ' 水位線之後沒有訊息，因此不另標橘色起點。'}
                        </div>
                        {contextRangeSnapshot?.userStartMessageId && (
                            <div className="bg-sky-50 border border-sky-200 rounded-xl p-2.5 text-[11px] text-sky-800 leading-relaxed">
                                <b>藍色 · 閱讀起點</b>：可縮小模型讀取的範圍。若超出最大範圍，就會自動失效。
                            </div>
                        )}
                    </div>
                    <div className="sticky top-0 bg-white/95 backdrop-blur-sm z-10 pb-1.5 -mx-1 px-1">
                        <div className="relative">
                            <input
                                type="text"
                                value={historySearch}
                                onChange={(e) => { setHistorySearch(e.target.value); setHistoryPage(0); }}
                                placeholder="搜尋歷史訊息（關鍵字或依字元順序）"
                                className="w-full pl-8 pr-8 py-2 text-xs text-slate-800 placeholder:text-slate-400 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-primary focus:bg-white transition-colors"
                            />
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
                                <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
                            </svg>
                            {historySearch && (
                                <button onClick={() => { setHistorySearch(''); setHistoryPage(0); }} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-base leading-none">×</button>
                            )}
                        </div>
                    </div>
                    {(() => {
                        const reversed = allHistoryMessages.filter(isAppPrivateContextMessage).reverse();
                        const query = historySearch.trim();
                        const filtered = query ? reversed.filter(message => chatMessageFuzzyMatchesKeyword(message, query)) : reversed;
                        const limited = query ? filtered.slice(0, HISTORY_SEARCH_MAX) : filtered;
                        const totalPages = Math.max(1, Math.ceil(limited.length / HISTORY_PAGE_SIZE));
                        const pageMessages = limited.slice(historyPage * HISTORY_PAGE_SIZE, (historyPage + 1) * HISTORY_PAGE_SIZE);
                        const hwm = contextRangeSnapshot?.hwm || 0;
                        const maxCut = contextRangeSnapshot?.maxRangeStartMessageId;
                        const userCut = contextRangeSnapshot?.userStartMessageId;
                        const effectiveCut = contextRangeSnapshot?.effectiveStartMessageId;
                        return (<>
                            {query && (
                                <div className="text-xs text-slate-500 px-1 py-1">
                                    找到 <b className="text-primary">{filtered.length}</b> 則
                                    {filtered.length > HISTORY_SEARCH_MAX && <span className="text-slate-400">（只顯示前 {HISTORY_SEARCH_MAX} 則）</span>}
                                </div>
                            )}
                            {!query && filtered.length === 0 && (
                                <div className="text-xs text-slate-400 text-center py-4">目前沒有歷史訊息</div>
                            )}
                            {query && filtered.length === 0 && (
                                <div className="text-xs text-slate-400 text-center py-4">找不到符合的訊息</div>
                            )}
                            {limited.length > HISTORY_PAGE_SIZE && (
                                <div className="flex items-center justify-between px-1 py-1">
                                    <button onClick={() => setHistoryPage(p => Math.max(0, p - 1))} disabled={historyPage === 0} className={`px-3 py-1 text-xs rounded-lg ${historyPage === 0 ? 'text-slate-300' : 'text-primary hover:bg-primary/10'}`}>上一頁</button>
                                    <span className="text-xs text-slate-400">{historyPage + 1} / {totalPages}（共 {limited.length} 則）</span>
                                    <button onClick={() => setHistoryPage(p => Math.min(totalPages - 1, p + 1))} disabled={historyPage >= totalPages - 1} className={`px-3 py-1 text-xs rounded-lg ${historyPage >= totalPages - 1 ? 'text-slate-300' : 'text-primary hover:bg-primary/10'}`}>下一頁</button>
                                </div>
                            )}
                            {pageMessages.map(m => {
                                const isWatermark = hwm === m.id;
                                const isMaxStart = maxCut === m.id;
                                const isUserStart = userCut === m.id;
                                const isHidden = !!(effectiveCut && m.id < effectiveCut);
                                const isVectorized = hwm > 0 && m.id <= hwm;
                                const cls = isUserStart
                                    ? 'bg-sky-50 border-sky-300 ring-1 ring-sky-300'
                                    : isMaxStart
                                        ? 'bg-orange-50 border-orange-300 ring-1 ring-orange-300'
                                        : isWatermark
                                            ? 'bg-violet-50 border-violet-300 ring-1 ring-violet-300'
                                            : isHidden
                                                ? 'bg-slate-50 border-slate-100 opacity-55'
                                                : 'bg-white border-slate-100 hover:bg-slate-50';
                                const contentClass = isHidden ? 'text-slate-400 line-through decoration-slate-300/70' : 'text-slate-500';
                                return (
                                    <div
                                        key={m.id}
                                        id={`history-msg-${m.id}`}
                                        onClick={() => handleHistoryItemClick(m.id)}
                                        onPointerDown={() => startHistoryLongPress(m.id)}
                                        onPointerUp={cancelHistoryLongPress}
                                        onPointerLeave={cancelHistoryLongPress}
                                        onPointerCancel={cancelHistoryLongPress}
                                        onContextMenu={(e) => e.preventDefault()}
                                        className={`p-3 rounded-xl border cursor-pointer text-xs flex gap-2 items-start transition-colors select-none ${cls}`}
                                    >
                                        <span className="text-slate-400 font-mono whitespace-nowrap pt-0.5">[{new Date(m.timestamp).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}]</span>
                                        <div className="flex-1 min-w-0">
                                            <div className="font-bold text-slate-600 mb-0.5">{m.type === 'secret_note' ? `${activeCharacter.name} · ${m.metadata?.source === 'home' ? '3D 小屋' : '聊天'}` : m.role === 'user' ? '我' : activeCharacter.name}</div>
                                            {m.type === 'secret_note' ? <SecretNote text={m.content}/> : <div className="truncate">{renderHighlighted(m.content || '', query, contentClass)}</div>}
                                        </div>
                                        <div className="flex flex-wrap justify-end gap-1 max-w-[42%]">
                                            {isWatermark && <span className="text-violet-600 font-bold text-[9px] bg-white px-1.5 rounded-full border border-violet-200">水位線</span>}
                                            {isMaxStart && <span className="text-orange-600 font-bold text-[9px] bg-white px-1.5 rounded-full border border-orange-200">最大範圍</span>}
                                            {isUserStart && <span className="text-sky-600 font-bold text-[9px] bg-white px-1.5 rounded-full border border-sky-200">閱讀起點</span>}
                                            {!isWatermark && !isMaxStart && !isUserStart && isHidden && <span className="text-slate-400 font-bold text-[9px] bg-white px-1.5 rounded-full border border-slate-200">AI 不讀原文</span>}
                                            {!isWatermark && !isMaxStart && !isUserStart && isVectorized && !isHidden && <span className="text-violet-400 font-bold text-[9px] bg-white px-1.5 rounded-full border border-violet-100">已向量化</span>}
                                        </div>
                                    </div>
                                );
                            })}
                            {limited.length > HISTORY_PAGE_SIZE && (
                                <div className="flex items-center justify-center px-1 pt-2">
                                    <span className="text-xs text-slate-400">{historyPage + 1} / {totalPages}</span>
                                </div>
                            )}
                        </>);
                    })()}
                </div>
            </Modal>

            <Modal isOpen={modalType === 'message-options'} title="訊息操作" onClose={() => setModalType('none')}>
                <div className="space-y-3">
                    {onCalibrateTurn && <button onClick={onCalibrateTurn} className="w-full py-3 bg-primary/10 text-primary font-medium rounded-2xl">對話校準</button>}
                    {compactHome?<button className="w-full py-3 rounded-2xl bg-amber-50 text-amber-800" onClick={()=>{onToggleMessageFavorite?.();setModalType('none');}}>{messageFavorited?'取消收藏':'收藏這則訊息'}</button>:<>
                    <button onClick={onEnterSelectionMode} className="w-full py-3 bg-slate-50 text-slate-700 font-medium rounded-2xl active:bg-slate-100 transition-colors flex items-center justify-center gap-2">
                        多選／批次刪除
                    </button>
                    <button onClick={onReplyMessage} className="w-full py-3 bg-slate-50 text-slate-700 font-medium rounded-2xl active:bg-slate-100 transition-colors flex items-center justify-center gap-2">
                        引用回覆
                    </button>
                    {selectedMessage?.type === 'text' && (
                        <button onClick={onEditMessageStart} className="w-full py-3 bg-slate-50 text-slate-700 font-medium rounded-2xl active:bg-slate-100 transition-colors flex items-center justify-center gap-2">
                            編輯內容
                        </button>
                    )}
                    {selectedMessage?.type === 'text' && (
                        <button onClick={onCopyMessage} className="w-full py-3 bg-slate-50 text-slate-700 font-medium rounded-2xl active:bg-slate-100 transition-colors flex items-center justify-center gap-2">
                            複製文字
                        </button>
                    )}
                    {selectedMessage && onToggleMessageFavorite && (
                        <button onClick={() => { onToggleMessageFavorite(); setModalType('none'); }} className={`w-full py-3 font-medium rounded-2xl transition-colors flex items-center justify-center gap-2 ${messageFavorited ? 'bg-slate-50 text-primary active:bg-slate-100' : 'bg-slate-50 text-slate-700 active:bg-slate-100'}`}>
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill={messageFavorited ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.5} className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="m11.48 3.499-2.13 4.316-4.763.692c-.963.14-1.348 1.323-.651 2.002l3.447 3.36-.814 4.744c-.165.96.842 1.691 1.703 1.238L12.532 17.6l4.26 2.24c.862.453 1.869-.278 1.704-1.238l-.814-4.744 3.447-3.36c.697-.679.312-1.862-.651-2.002l-4.763-.692-2.13-4.316c-.43-.873-1.675-.873-2.105.011Z" /></svg>
                            {messageFavorited
                                ? (selectedMessage.type === 'image' ? '取消收藏圖片' : '取消收藏訊息')
                                : (selectedMessage.type === 'image' ? '收藏圖片' : '收藏訊息')}
                        </button>
                    )}
                    {voiceAvailable && selectedMessage?.role === 'assistant' && selectedMessage?.type === 'text' && onGenerateVoice && (
                        <button onClick={() => { onGenerateVoice(); setModalType('none'); }} className="w-full py-3 bg-slate-50 text-slate-700 font-medium rounded-2xl active:bg-slate-100 transition-colors flex items-center justify-center gap-2">
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M19.114 5.636a9 9 0 0 1 0 12.728M16.463 8.288a5.25 5.25 0 0 1 0 7.424M6.75 8.25l4.72-4.72a.75.75 0 0 1 1.28.53v15.88a.75.75 0 0 1-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.009 9.009 0 0 1 2.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75Z" /></svg>
                            轉成語音
                        </button>
                    )}
                    {voiceDownloadable && onDownloadVoice && (
                        <button onClick={() => { onDownloadVoice(); setModalType('none'); }} className="w-full py-3 bg-slate-50 text-slate-700 font-medium rounded-2xl active:bg-slate-100 transition-colors flex items-center justify-center gap-2">
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" /></svg>
                            下載語音
                        </button>
                    )}
                    {voiceCollectable && (selectedMessage?.role === 'assistant' || selectedMessage?.metadata?.userVoice === 'recorded') && onToggleVoiceFavorite && (
                        <button onClick={() => { onToggleVoiceFavorite(); setModalType('none'); }} className={`w-full py-3 font-medium rounded-2xl transition-colors flex items-center justify-center gap-2 ${voiceFavorited ? 'bg-slate-50 text-primary active:bg-slate-100' : 'bg-slate-50 text-slate-700 active:bg-slate-100'}`}>
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill={voiceFavorited ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.5} className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="m11.48 3.499-2.13 4.316-4.763.692c-.963.14-1.348 1.323-.651 2.002l3.447 3.36-.814 4.744c-.165.96.842 1.691 1.703 1.238L12.532 17.6l4.26 2.24c.862.453 1.869-.278 1.704-1.238l-.814-4.744 3.447-3.36c.697-.679.312-1.862-.651-2.002l-4.763-.692-2.13-4.316c-.43-.873-1.675-.873-2.105.011Z" /></svg>
                            {voiceFavorited ? '取消收藏語音' : '收藏語音'}
                        </button>
                    )}
                    <button onClick={onDeleteMessage} className="w-full py-3 bg-red-50 text-red-500 font-medium rounded-2xl active:bg-red-100 transition-colors flex items-center justify-center gap-2">
                        刪除訊息
                    </button>
                </>}</div>
            </Modal>
            
             <Modal
                isOpen={modalType === 'delete-emoji'} title="刪除貼圖" onClose={() => setModalType('none')}
                footer={<><button onClick={() => setModalType('none')} className="flex-1 py-3 bg-slate-100 text-slate-700 rounded-2xl">取消</button><button onClick={onDeleteEmoji} className="flex-1 py-3 bg-red-500 text-white font-bold rounded-2xl">刪除</button></>}
            >
                <div className="flex flex-col items-center gap-4 py-2">
                    {Array.isArray(selectedEmoji) ? (
                        <div className="flex flex-wrap justify-center gap-2 max-h-48 overflow-y-auto no-scrollbar w-full px-2">
                            {selectedEmoji.map((e: any, idx: number) => (
                                <EmojiImage key={idx} value={e.url} className="w-16 h-16 object-contain rounded-xl border border-slate-200" />
                            ))}
                        </div>
                    ) : (
                        selectedEmoji && <EmojiImage value={selectedEmoji.url} className="w-24 h-24 object-contain rounded-xl border" />
                    )}
                    <p className="text-center text-sm text-slate-500">
                        {Array.isArray(selectedEmoji) ? `確定要刪除這 ${selectedEmoji.length} 張貼圖嗎？` : "確定要刪除這張貼圖嗎？"}
                    </p>
                </div>
            </Modal>

            {/* Emoji Options Modal (shown on long-press) */}
            <Modal isOpen={modalType === 'emoji-options'} title="貼圖操作" onClose={() => setModalType('none')}>
                <div className="flex flex-col items-center gap-4 py-1">
                    {selectedEmoji && !Array.isArray(selectedEmoji) && (
                        <div className="flex flex-col items-center gap-2">
                            <EmojiImage value={selectedEmoji.url} className="w-20 h-20 object-contain rounded-xl border border-slate-200" />
                            <span className="text-sm font-medium text-slate-600 max-w-[12rem] truncate">{selectedEmoji.name}</span>
                        </div>
                    )}
                    <div className="w-full space-y-3">
                        <button
                            onClick={() => { if (selectedEmoji && !Array.isArray(selectedEmoji)) setNewEmojiName(selectedEmoji.name); setModalType('rename-emoji'); }}
                            className="w-full py-3 bg-slate-50 text-slate-700 font-medium rounded-2xl active:bg-slate-100 transition-colors flex items-center justify-center gap-2"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                                <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125" />
                            </svg>
                            修改名稱
                        </button>
                        <button
                            onClick={() => setModalType('delete-emoji')}
                            className="w-full py-3 bg-red-50 text-red-500 font-medium rounded-2xl active:bg-red-100 transition-colors flex items-center justify-center gap-2"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                                <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                            </svg>
                            刪除
                        </button>
                    </div>
                </div>
            </Modal>

            {/* Rename Emoji Modal */}
            <Modal
                isOpen={modalType === 'rename-emoji'} title="修改貼圖名稱" onClose={() => setModalType('none')}
                footer={<><button onClick={() => setModalType('none')} className="flex-1 py-3 bg-slate-100 text-slate-700 rounded-2xl">取消</button><button onClick={onRenameEmoji} className="flex-1 py-3 bg-primary text-white font-bold rounded-2xl">儲存</button></>}
            >
                <input
                    value={newEmojiName}
                    onChange={e => setNewEmojiName(e.target.value)}
                    placeholder="輸入貼圖名稱…"
                    className="w-full bg-slate-100 rounded-2xl px-5 py-4 text-base font-bold focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all text-slate-700"
                    autoFocus
                />
            </Modal>

            {/* Delete Category Modal */}
            <Modal
                isOpen={modalType === 'delete-category'} title="刪除分類" onClose={() => setModalType('none')}
                footer={<><button onClick={() => setModalType('none')} className="flex-1 py-3 bg-slate-100 text-slate-700 rounded-2xl">取消</button><button onClick={onDeleteCategory} className="flex-1 py-3 bg-red-500 text-white font-bold rounded-2xl">刪除</button></>}
            >
                <div className="py-4 text-center">
                    <p className="text-sm text-slate-600">確定要刪除分類 <br/><span className="font-bold">"{selectedCategory?.name}"</span> 嗎？</p>
                    <p className="text-[10px] text-red-400 mt-2">注意：這個分類內的所有貼圖也會刪除！</p>
                </div>
            </Modal>

            <Modal isOpen={modalType === 'rename-category'} title="重新命名分類" onClose={() => setModalType('none')}
                footer={<button onClick={onRenameCategory} className="w-full py-3 bg-primary text-white rounded-2xl">儲存</button>}>
                <input value={newCategoryName} onChange={e => setNewCategoryName(e.target.value)} placeholder="輸入分類名稱" autoFocus className="w-full p-3 bg-slate-50 text-slate-800 placeholder:text-slate-400 rounded-xl" />
            </Modal>
            {/* Category Options Modal (shown on long-press) */}
            <Modal isOpen={modalType === 'category-options'} title="分類操作" onClose={() => setModalType('none')}>
                <div className="space-y-3">
                    <button onClick={onDownloadCategory} className="w-full py-3 bg-slate-50 text-slate-700 rounded-2xl">匯出整個分類</button>
                    {selectedCategory && !selectedCategory.isSystem && selectedCategory.id !== 'default' && <button onClick={() => { setNewCategoryName(selectedCategory.name); setModalType('rename-category'); }} className="w-full py-3 bg-slate-50 text-slate-700 rounded-2xl">重新命名分類</button>}
                    <button onClick={openVisibilityModal} className="w-full py-3 bg-slate-50 text-slate-700 font-medium rounded-2xl active:bg-slate-100 transition-colors flex items-center justify-center gap-2">
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z" />
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
                        </svg>
                        設定可見角色
                    </button>
                    {selectedCategory && !selectedCategory.isSystem && selectedCategory.id !== 'default' && (
                        <button onClick={() => setModalType('delete-category')} className="w-full py-3 bg-red-50 text-red-500 font-medium rounded-2xl active:bg-red-100 transition-colors flex items-center justify-center gap-2">
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                                <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                            </svg>
                            刪除分類
                        </button>
                    )}
                </div>
            </Modal>

            {/* Category Visibility Modal */}
            <Modal
                isOpen={modalType === 'category-visibility'} title={`"${selectedCategory?.name}" 可使用的角色`} onClose={() => setModalType('none')}
                footer={<button onClick={handleSaveVisibility} className="w-full py-3 bg-primary text-white font-bold rounded-2xl">儲存設定</button>}
            >
                <div className="space-y-3">
                    <p className="text-xs text-slate-400 leading-relaxed">
                        選擇可以使用這個貼圖分類的角色。沒有勾選時，所有角色都能使用。
                    </p>
                    <div className="space-y-2 max-h-[40vh] overflow-y-auto no-scrollbar">
                        {allCharacters.map(c => (
                            <div
                                key={c.id}
                                onClick={() => toggleVisibilityChar(c.id)}
                                className={`flex items-center gap-3 p-3 rounded-2xl border cursor-pointer transition-all ${visibilitySelection.has(c.id) ? 'bg-primary/5 border-primary/30' : 'bg-white border-slate-100 hover:bg-slate-50'}`}
                            >
                                <div className={`w-5 h-5 rounded-full border flex items-center justify-center transition-colors shrink-0 ${visibilitySelection.has(c.id) ? 'bg-primary border-primary' : 'bg-slate-100 border-slate-300'}`}>
                                    {visibilitySelection.has(c.id) && <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>}
                                </div>
                                <TokenImg value={c.avatar} className="w-9 h-9 rounded-xl object-cover" />
                                <div className="flex-1 min-w-0">
                                    <div className="font-bold text-sm text-slate-700">{c.name}</div>
                                    <div className="text-[10px] text-slate-400 truncate">{c.description}</div>
                                </div>
                            </div>
                        ))}
                    </div>
                    {visibilitySelection.size > 0 && (
                        <div className="text-[11px] text-center text-slate-500 bg-slate-50 rounded-lg py-2">
                            已選 <span className="font-bold text-primary">{visibilitySelection.size}</span> 位角色可使用這個分類
                        </div>
                    )}
                </div>
            </Modal>

            <Modal
                isOpen={modalType === 'edit-message'} title="編輯內容" onClose={() => setModalType('none')}
                footer={<><button onClick={() => setModalType('none')} className="flex-1 py-3 bg-slate-100 text-slate-700 rounded-2xl">取消</button><button onClick={onConfirmEditMessage} className="flex-1 py-3 bg-primary text-white font-bold rounded-2xl">儲存</button></>}
            >
                <textarea
                    value={editContent}
                    onChange={e => setEditContent(e.target.value)}
                    className="w-full h-32 bg-slate-100 text-slate-800 rounded-2xl p-4 resize-none focus:ring-1 focus:ring-primary/20 transition-all text-sm leading-relaxed"
                />
            </Modal>

            {/* Schedule Modal */}
            <Modal
                isOpen={modalType === 'schedule'} title={`${activeCharacter?.name || '角色'}的行程與情緒`} onClose={() => setModalType('none')}
            >
                <div className="max-h-[70vh] overflow-y-auto -mx-2 px-2">
                    {/* 总开关：关闭时不调副 API、不生成日程、不注入情绪 buff */}
                    {onToggleScheduleFeature && (
                        <div className="mb-4 bg-slate-50 border border-slate-200 rounded-2xl p-3">
                            <div className="flex items-center justify-between">
                                <div className="flex-1 min-w-0 pr-3">
                                    <p className="text-xs font-bold text-slate-700">行程與情緒</p>
                                    <p className="text-[10px] text-slate-500 leading-relaxed mt-0.5">
                                        {isScheduleFeatureEnabled
                                            ? '已開啟：角色會有今日行程，聊天時也會參考當下的情緒。'
                                            : '已關閉：不會呼叫副 API，也不會生成行程或在聊天中加入情緒。'}
                                    </p>
                                </div>
                                <button
                                    onClick={onToggleScheduleFeature}
                                    aria-label="切換行程與情緒"
                                    className={`w-10 h-6 rounded-full p-1 transition-colors flex items-center flex-shrink-0 ${isScheduleFeatureEnabled ? 'bg-primary' : 'bg-slate-300'}`}
                                >
                                    <div className={`w-4 h-4 bg-white rounded-full shadow-sm transition-transform ${isScheduleFeatureEnabled ? 'translate-x-4' : ''}`}></div>
                                </button>
                            </div>
                        </div>
                    )}

                    {isScheduleFeatureEnabled && (
                        <>
                            {/* Schedule Style Selector */}
                            {onScheduleStyleChange && (
                                <div className="mb-4">
                                    {!activeCharacter?.scheduleStyle && (
                                        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 mb-3">
                                            <p className="text-xs text-amber-700 font-bold mb-1">請選擇行程風格</p>
                                            <p className="text-[11px] text-amber-600 leading-relaxed">
                                                這會影響角色的內心獨白。選好後會重新生成今天的行程。
                                            </p>
                                        </div>
                                    )}
                                    <div className="flex gap-2">
                                        <button
                                            onClick={() => onScheduleStyleChange('lifestyle')}
                                            disabled={isScheduleGenerating}
                                            className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all border ${
                                                (activeCharacter?.scheduleStyle || 'lifestyle') === 'lifestyle'
                                                    ? 'bg-primary/10 border-primary/40 text-primary'
                                                    : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
                                            }`}
                                        >
                                            <span className="block text-sm mb-0.5">生活系</span>
                                            <span className="block text-[10px] opacity-70 font-normal">虛構日常 · 跑步做飯逛街</span>
                                        </button>
                                        <button
                                            onClick={() => onScheduleStyleChange('mindful')}
                                            disabled={isScheduleGenerating}
                                            className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all border ${
                                                activeCharacter?.scheduleStyle === 'mindful'
                                                    ? 'bg-primary/10 border-primary/40 text-primary'
                                                    : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
                                            }`}
                                        >
                                            <span className="block text-sm mb-0.5">意識系</span>
                                            <span className="block text-[10px] opacity-70 font-normal">真實內心 · 不虛構不說謊</span>
                                        </button>
                                    </div>
                                </div>
                            )}

                            <ScheduleCard
                                schedule={scheduleData || null}
                                character={activeCharacter}
                                compact={false}
                                onEdit={onScheduleEdit}
                                onDelete={onScheduleDelete}
                                onReroll={onScheduleReroll}
                                onCoverImageChange={onScheduleCoverChange}
                                onPlayTheater={onPlayTheater}
                                isGenerating={isScheduleGenerating}
                            />
                            <p className="text-[10px] text-slate-400 text-center mt-3 leading-relaxed">
                                點一下行程可編輯，長按可刪除
                            </p>

                            {/* 情绪 / 意识流 API — 与日程强制同步 */}
                            {activeCharacter && apiPresets && onAddApiPreset && onSaveEmotion && onClearBuffs && (
                                <EmotionSettingsPanel
                                    char={activeCharacter}
                                    apiPresets={apiPresets}
                                    addApiPreset={onAddApiPreset}
                                    onSave={onSaveEmotion}
                                    onClearBuffs={onClearBuffs}
                                />
                            )}
                        </>
                    )}
                </div>
            </Modal>
        </>
    );
};

export default ChatModals;
