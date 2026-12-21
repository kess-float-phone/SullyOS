import BackupProgressDialog from '../components/settings/BackupProgressDialog';
import { chatHubEntry } from '../utils/chatHub';
import AutoBackupSettings from '../components/settings/AutoBackupSettings';
import { isAutoBackupSupported } from '../utils/autoBackup';
import { ApiInput, ApiTextarea, ApiSecretInput } from '../components/settings/ApiInput';
import AwarenessSwitch from '../components/settings/AwarenessSwitch';
import { listUserSpaces } from '../utils/userSpaces';
import { errorDetails } from '../utils/errorSelfCheck';
import { BackupMissingAssetsNotice } from '../components/BackupMissingAssetsNotice';
import type { BackupMissingAsset } from '../utils/backupMissingAssets';
import { isBackupImportCancelled } from '../utils/backupImportPolicy';
import { readBackupPreferences, updateBackupPreferences } from '../utils/backupPreferences';
import {CharacterWeatherPlaces} from '../components/settings/CharacterAwarenessSettings';
import {cleanCharacterWeatherCities, cleanOwnWeather, cleanWeatherPlaceName, cleanWeatherPlaceNames, type OwnWeather} from '../utils/characterWeather';
import NavigationBallSettings from '../components/settings/NavigationBallSettings';
import AmsgTabBar from '../components/settings/AmsgTabBar';
import '../components/settings/amsgSettings.css';
import { settingsShortcutSection } from '../utils/floatingSettings';
import { FloatingSettingsContext, requestSettingsFocus, useSettingsFocus } from '../utils/settingsNavigation';
import ApiPresetGroups from '../components/settings/ApiPresetGroups';
import ApiSlotEditor from '../components/settings/ApiSlotEditor';
import VoiceProviderCards from '../components/settings/VoiceProviderCards';
import VoicePromptEditor from '../components/settings/VoicePromptEditor';
import DialogueApiFields from '../components/settings/DialogueApiFields';
import DemoModelRow from '../components/settings/DemoModelRow';
import { pickDialogueApi } from '../utils/characterApi';
import { isVisionApiReady } from '../utils/visionApi';
import { llmApiType, normalizeLlmBaseUrl, type LlmApiType } from '../utils/llmEndpoint';
import { fetchLlm } from '../utils/anthropicApi';
import ModelPicker from '../components/settings/ModelPicker';
import { buildModelPickerView } from '../utils/modelPickerView';

import { useFirstUseGuideStep } from '../utils/firstUseGuide';
import React, { useState, useRef, useEffect, useMemo, useCallback, useSyncExternalStore } from 'react';
import { useOS } from '../context/OSContext';
import { Capacitor } from '@capacitor/core';
import { extractContent, safeResponseJson } from '../utils/safeApi';
import { extractModelIds, normalizeModelIds } from '../utils/modelList';
import { shareOrDownloadBlob } from '../utils/shareExport';
import { releaseBackupBlob, retainBrowserBackupDownload } from '../utils/backupArchive';
import { isAnalyticsConfigured, isAnalyticsEnabled, setAnalyticsEnabled, trackEvent } from '../utils/analytics';
import { isUsageReminderEnabled, setUsageReminderEnabled } from '../utils/usageReminder';
import '../components/settings/realtimeSettings.css';
import SettingsDetailPage from '../components/settings/SettingsDetailPage';
import Modal from '../components/os/Modal';
import BackButton from '../components/os/BackButton';
import Switch from '../components/os/Switch';
import Checkbox from '../components/os/Checkbox';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import UserHolidaySettings from '../components/settings/UserHolidaySettings';
import UserLocationSettings, { awarenessSections, USER_LOCATION_PAGE_TITLES, getUserLocationParentPage, type UserLocationSettingsPage } from '../components/settings/UserLocationSettings';
import { useLocalBackHandler } from '../hooks/useLocalBackHandler';
import { ActiveMsgSettingsEntry, ActiveMsgSettingsPages, type AmsgSettingsPage } from '../components/settings/ActiveMsgSettings';
import { LineSettingsEntry, LineSettingsPages } from '../components/settings/LineSettings';
import { loadLineChannel } from '../utils/lineChannel';
import { loadUserLocationConfig, type UserLocationConfig } from '../utils/userLocationPrivacy';
import { refreshUserLocation, saveUserLocationConfig } from '../utils/userLocation';
import { consumeHolidaySettings, hasHolidaySettingsRequest, type UserHolidayConfig } from '../utils/userHolidays';
import { NotionManager, FeishuManager, RealtimeContextManager } from '../utils/realtimeContext';
import { HOTNEWS_PLATFORM_LABELS, normalizeFreeWeatherSource, resolveHotNewsPlatforms, sameHotNewsPlatforms } from '../utils/realtimeWorldCore';
import WeatherSourceSettings from '../components/settings/WeatherSourceSettings';
import { XhsMcpClient } from '../utils/xhsMcpClient';
import { resolveXhsDeploymentMode } from '../utils/xhsMcpConfig';
import { IS_IOS_PACKAGE, packageHas } from '../utils/iosPackage';
import { getMcdToken, setMcdToken as saveMcdToken, isMcdEnabled, setMcdEnabled as saveMcdEnabled, testMcdConnection, resetMcdSession } from '../utils/mcdMcpClient';
import { getLuckinToken, setLuckinToken as saveLuckinToken, isLuckinEnabled, setLuckinEnabled as saveLuckinEnabled, testLuckinConnection, resetLuckinSession } from '../utils/luckinMcpClient';
import { consumeProxyWorkerSettingsFocus, getProxyWorkerUrl, setProxyWorkerUrl, DEFAULT_PROXY_WORKER } from '../utils/proxyWorker';
import { VOICE_ACTING_GUIDE } from '../utils/minimaxTts';
import { DEFAULT_FISH_MODEL, FISH_S3_VOICE_ACTING_GUIDE, FISH_VOICE_ACTING_GUIDE, fishS3DirectionsActive, isFishS3Model } from '../utils/fishAudioTts';
import { DoubaoSpeechSettings, useDoubaoSpeechDraft } from '../components/settings/DoubaoSpeechSettings';
import { COMPANION_VIDEO_PROVIDERS, videoProfilePatch, type CompanionVideoProvider } from '../utils/companion/videoProviders';
import { CompanionVideoSettings } from '../components/companion/CompanionVideoSettings';
import DecisionModelSettings from '../components/settings/DecisionModelSettings';
import { FishVoiceTest } from '../components/companion/FishVoiceTest';
import {
    DEFAULT_ELEVENLABS_MODEL,
    ELEVENLABS_MODEL_OPTIONS,
    getElevenLabsVoiceActingGuide,
    isElevenLabsV4Model,
} from '../utils/elevenLabsTts';
import { getDateVoiceGuide } from '../utils/datePrompts';
import { Sun, Newspaper, NotePencil, Notebook, Book, ForkKnife, Coffee, PlugsConnected } from '@phosphor-icons/react';
import { loadMcpServers, saveMcpServers, createMcpServer, testMcpConnection, resetMcpSession, getMcpUseNativeTools, setMcpUseNativeTools, type McpServerConfig } from '../utils/mcpClient';
import { syncAmsgToolConfig, syncAmsgToolConfigAndPrompts } from '../utils/amsgStateSync';
import { useCommitApiConfig } from '../hooks/useCommitApiConfig';
import { ActiveMsgClient } from '../utils/activeMsgClient';
import { ActiveMsgStore } from '../utils/activeMsgStore';
import {
    AMSG_CRON_TRIGGER_EVENT,
    AMSG_GLOBAL_CONFIG_EVENT,
    isAmsg2GloballyEnabled,
    isAmsg2WorkerActive,
    isCloudCronPaused,
} from '../utils/amsgGlobalGate';
import { flushAmsg2AfterReenable, setAmsg2GlobalEnabled } from '../utils/amsgGlobalSwitch';
import VersionInfo from '../components/settings/VersionInfo';
import LegalAboutLinks from '../components/legal/LegalAboutLinks';
import DevDebugAboutRow from '../components/settings/DevDebugAboutRow';
import SullySupportEntry, { SupportIcon } from '../components/settings/SullySupportEntry';
import ApiCallLogModal from '../components/settings/ApiCallLogModal';
import AppLockSettingsSection from '../components/settings/AppLockSettingsSection';
import WebCacheControl from '../components/settings/WebCacheControl';
import McpConnectionConsole from '../components/settings/McpConnectionConsole';
import { DB } from '../utils/db';
import { getBackupReminderState, markBackupDone, setBackupReminderIntervalDays, subscribeToBackupDone, daysSinceLastBackup, BACKUP_REMINDER_MIN_DAYS, BACKUP_REMINDER_MAX_DAYS } from '../utils/backupReminder';
import {
    createAvatarModelBackup,
    getAvatarModelBackupInventory,
    restoreAvatarModelBackup,
    type AvatarModelBackupInventory,
    type AvatarModelBackupProgress,
} from '../utils/avatarModelBackup';
import { normalizeApiBaseUrl, normalizeApiCredential, normalizeApiModel } from '../utils/apiConfigNormalize';
import { configFromPreset, findActivePresetId, presetDiffersFromConfig, type PresetSwitchPatch } from '../utils/apiPresetSwitch';
import type { APIConfig, CharacterProfile, TtsProvider, SttProvider } from '../types';
import { AppID } from '../types';
import { appShortcutLaunch } from '../utils/appShortcutLaunch';
import {
    STT_PROVIDER_OPTIONS,
      isSttProviderConfigured,
    resolveSttProvider,
} from '../utils/speechToText';
import { describeImageWithVisionApi, VISION_API_TEST_IMAGE_DATA_URL, visionApiConfigFromPreset } from '../utils/visionApi';
import {
    FIRECRAWL_API_KEYS_URL,
    getFirecrawlApiKey,
    getFirecrawlCreditUsage,
    setFirecrawlApiKey,
    type FirecrawlCreditUsage,
} from '../utils/firecrawl';

const SullySupportPage = React.lazy(() => import('../components/settings/SullySupportPage'));
const UsageStatsPage = React.lazy(() => import('../components/settings/UsageStatsPage'));
import UsageLoading from '../components/settings/UsageLoading';

// hot_news（news.orz.ai）可选热榜平台。key 必须与 API 的 ?platform= 完全一致。
const HOTNEWS_PLATFORM_OPTIONS: { key: string; label: string; group?: '台灣' | '國際' }[] = [
    ...['yahoo_tw', 'yahoo_tw_life', 'yahoo_tw_ent', 'yahoo_tw_tech', 'yahoo_tw_finance', 'twreporter'].map(key => ({ key, label: HOTNEWS_PLATFORM_LABELS[key], group: '台灣' as const })),
    ...['dw_zh', 'nyt_world'].map(key => ({ key, label: HOTNEWS_PLATFORM_LABELS[key], group: '國際' as const })),
    { key: 'hackernews', label: 'Hacker News', group: '國際' },
    { key: 'github', label: 'GitHub', group: '國際' },
    { key: 'weibo', label: '微博' },
    { key: 'zhihu', label: '知乎' },
    { key: 'baidu', label: '百度' },
    { key: 'bilibili', label: 'B站' },
    { key: 'douyin', label: '抖音' },
    { key: 'jinritoutiao', label: '今日頭條' },
    { key: 'tieba', label: '貼吧' },
    { key: 'hupu', label: '虎撲' },
    { key: 'douban', label: '豆瓣' },
    { key: 'tskr', label: '36氪' },
    { key: 'juejin', label: '掘金' },
    { key: 'sspai', label: '少數派' },
    { key: 'vtex', label: 'V2EX' },
    { key: 'sina_finance', label: '新浪財經' },
    { key: 'eastmoney', label: '東方財富' },
    { key: 'xueqiu', label: '雪球' },
    { key: 'cls', label: '財聯社' },
    { key: 'tenxunwang', label: '騰訊網' },
];

// Firecrawl「方舟计划」：实现、额度检测和抓取降级链全部保留，默认不向用户展示配置入口。
// 需要重新启用时只改为 true。
const SHOW_FIRECRAWL_ARK_UI = false;
const VISION_MODEL_LIST_STORAGE_KEY = 'os_vision_available_models';

const readStoredVisionModels = (): string[] => {
    try {
        return normalizeModelIds(JSON.parse(localStorage.getItem(VISION_MODEL_LIST_STORAGE_KEY) || '[]'));
    } catch {
        return [];
    }
};

// 用户版 MCP 教程（自包含，写给用户和他们的 AI 助手看的）。静态部署的站点
// 看不到仓库内文档，所以帮助弹窗只能跳 GitHub 的 blob 页。
const MCP_USER_GUIDE_URL = 'https://github.com/qegj567-cloud/SullyOS/blob/master/docs/mcp-user-guide.md';
const PROXY_WORKER_SOURCE_URL = 'https://github.com/qegj567-cloud/SullyOS/blob/master/worker/index.js';

const formatBackupBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / 1024 / 1024).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
};

/**
 * 设置大板块的折叠外壳：默认收起，标题行常显、点击开合；
 * actions 放右侧动作（配置按钮 / 状态 chip / 问号），点击不触发开合。
 */
const SettingsSection: React.FC<{
    icon: React.ReactNode;
    title: string;
    focusSection?: 'api' | 'backup' | 'audio';
    badge?: React.ReactNode;
    actions?: React.ReactNode;
    sectionProps?: Record<string, any>;
    /** 被外部定位时先调用，用来切到目标所在的页签；detail 是定位请求带的子目标（比如 API 配置的 'logs'） */
    onFocusRequest?: (detail?: string) => void;
    onServiceFocus?: (target: string, provider?: string) => void;
    children: React.ReactNode;
}> = ({ icon, title, focusSection, badge, actions, sectionProps, onFocusRequest, onServiceFocus, children }) => {
    const floating = React.useContext(FloatingSettingsContext);
    const guideStep = useFirstUseGuideStep();
    const [open, setOpen] = useState(() => focusSection === 'api' && guideStep === 0);
    const sectionRef = useRef<HTMLElement>(null);
    const [focusRequest, setFocusRequest] = useState(0);
    useSettingsFocus(focusSection === 'api' ? 'api' : focusSection === 'backup' ? 'backup' : undefined, detail => {
        onFocusRequest?.(detail); setOpen(true); setFocusRequest(value => value + 1);
    });
    const detailSelector = useRef('');
    const focusDetail = (selector: string) => {
        detailSelector.current = selector;
        setOpen(true); setFocusRequest(value => value + 1);
    };
    useSettingsFocus(focusSection === 'api' ? 'video' : undefined, provider => { onServiceFocus?.('video', provider); focusDetail('[data-companion-video]'); });
    useSettingsFocus(focusSection === 'api' ? 'vision' : undefined, () => { onServiceFocus?.('vision'); focusDetail('[data-vision-settings]'); });
    const focusVoice = (target: 'stt' | 'voice', provider?: string) => {
        onServiceFocus?.(target, provider);
        const platform = provider === 'minimax' || provider === 'fishaudio' || provider === 'elevenlabs';
        focusDetail(platform ? `[data-voice-provider="${provider}"]` : target === 'voice' ? '[data-role-voice]' : provider === 'doubao' ? '[data-doubao-stt]' : '[data-stt-settings]');
    };
    useSettingsFocus(focusSection === 'audio' ? 'voice' : undefined, provider => focusVoice('voice', provider));
    useSettingsFocus(focusSection === 'audio' ? 'stt' : undefined, provider => focusVoice('stt', provider));
    useEffect(() => {
        if (!focusRequest) return;
        if (detailSelector.current) {
            const detail = sectionRef.current?.querySelector<HTMLElement>(detailSelector.current);
            detailSelector.current = '';
            if (detail instanceof HTMLDetailsElement) detail.open = true;
            detail?.scrollIntoView({ block: 'start' });
            return;
        }
        const restore = sectionRef.current?.querySelector<HTMLButtonElement>('[data-amsg-backup-restore]');
        if (restore) { restore.scrollIntoView({ block: 'center' }); restore.focus({ preventScroll: true }); }
        else sectionRef.current?.scrollIntoView({ block: 'start' });
    }, [focusRequest]);
    useEffect(() => {
        const reveal = () => { if (focusSection === 'api' && guideStep === 0) setOpen(true); };
        reveal();
        window.addEventListener('sully:guide-navigate', reveal);
        return () => window.removeEventListener('sully:guide-navigate', reveal);
    }, [guideStep, focusSection]);
    useEffect(() => {
        if (floating?.entry === 'stt') sectionRef.current?.querySelector('[data-stt-settings]')?.scrollIntoView({ block: 'start' });
    }, [floating?.entry]);
    if (floating) return <section ref={sectionRef} className="rounded-2xl bg-white p-4" {...sectionProps}>
        {(badge || actions) && <div className="mb-3 flex items-center justify-end gap-2">{badge}{actions}</div>}
        {children}
    </section>;
    return (
        <section {...sectionProps} ref={sectionRef} className="bg-[#fffefe] rounded-3xl p-5 shadow-[0_8px_24px_rgba(15,23,42,0.05)] border border-slate-200/80">
            <div className={`flex items-center justify-between gap-2 ${open ? 'mb-4' : ''}`}>
                <button type="button" onClick={() => setOpen(v => !v)} className="flex items-center gap-2 flex-1 min-w-0 text-left">
                    {icon}
                    <h2 className="text-sm font-semibold text-slate-600 tracking-wider">{title}</h2>
                    {badge}
                    {/* 展开箭头和「主动消息 2.0」的跳转箭头都靠行尾，位置一致，形状区分原地展开和进入新页 */}
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className={`ml-auto w-3 h-3 text-slate-300 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                    </svg>
                </button>
                {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
            </div>
            {open && children}
        </section>
    );
};

/** 卡片内的页签：同类设置合进一张卡片，用页签切换，避免设置页平铺过长 */
function SettingsTabs<T extends string>({ prefix, label, tabs, selected, onSelect, children }: {
    prefix: string; label: string; tabs: { id: T; label: string }[]; selected: T; onSelect: (id: T) => void; children: React.ReactNode;
}) {
    const floating = React.useContext(FloatingSettingsContext);
    if (floating) prefix = `floating-${prefix}`;
    return <>
        <div className="mb-4"><AmsgTabBar tabs={tabs} selected={selected} onSelect={id => onSelect(id as T)} label={label} prefix={prefix} /></div>
        <div role="tabpanel" id={`${prefix}-panel-${selected}`} aria-labelledby={`${prefix}-tab-${selected}`}>{children}</div>
    </>;
}

let mcpToolConfigSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingMcpToolConfigSync: (() => void) | null = null;

const runMcpToolConfigSync = () => {
    const sync = pendingMcpToolConfigSync;
    mcpToolConfigSyncTimer = null;
    pendingMcpToolConfigSync = null;
    // 上传本身的失败重试与底账在 syncAmsgToolConfig 里（见 amsgStateSync），这儿只管节流。
    sync?.();
};

/**
 * MCP 卡片没有「保存」按钮，改一个字就落盘一次；直接每次都上云就变成一次按键一个请求。
 * 攒到停手 800ms 再传一次，中途继续改就顺延。
 */
const scheduleMcpToolConfigSync = (sync: () => void) => {
    pendingMcpToolConfigSync = sync;
    if (mcpToolConfigSyncTimer) clearTimeout(mcpToolConfigSyncTimer);
    mcpToolConfigSyncTimer = setTimeout(runMcpToolConfigSync, 800);
};

/** 关掉 MCP 设置就别让那 800ms 继续吊着了，攒着的改动当场传上去。 */
const flushMcpToolConfigSync = () => {
    if (!mcpToolConfigSyncTimer) return;
    clearTimeout(mcpToolConfigSyncTimer);
    runMcpToolConfigSync();
};

const cancelMcpToolConfigSync = () => {
    if (mcpToolConfigSyncTimer) {
        clearTimeout(mcpToolConfigSyncTimer);
        mcpToolConfigSyncTimer = null;
    }
    pendingMcpToolConfigSync = null;
};

/**
 * 旧版通用 MCP 管理卡片。保留一小段迁移期，实际入口已切到新版 MCP 管理面板。
 * 配置存 localStorage（utils/mcpClient），启用且发现过工具的服务器会在聊天里
 * 以 function-calling 注入，详见 docs/mcp-client.md。
 */
const McpServersCard: React.FC<{
    addToast: (msg: string, type?: any) => void;
    /** 服务器清单或「原生 tools」开关变了 → 让主动消息那边把新配置重传上云 */
    onMcpConfigChanged?: () => void;
}> = ({ addToast, onMcpConfigChanged }) => {
    const { characters, groups } = useOS();
    const [servers, setServers] = useState<McpServerConfig[]>(() => loadMcpServers());
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [testingId, setTestingId] = useState<string | null>(null);
    const [testStatus, setTestStatus] = useState<Record<string, string>>({});
    const [useNativeTools, setUseNativeToolsState] = useState<boolean>(() => getMcpUseNativeTools());

    const persist = (next: McpServerConfig[]) => {
        setServers(next);
        saveMcpServers(next);
        onMcpConfigChanged?.();
    };

    const update = (id: string, patch: Partial<McpServerConfig>) => {
        persist(servers.map(s => s.id === id ? { ...s, ...patch, updatedAt: Date.now() } : s));
        // URL / 鉴权头 / 代理变了，旧 session 不能再用
        if (patch.url !== undefined || patch.token !== undefined || patch.customHeaders !== undefined || patch.proxyUrl !== undefined || patch.proxyKey !== undefined) {
            resetMcpSession(id);
        }
    };

    const addServer = () => {
        const s = createMcpServer(`MCP 服务器 ${servers.length + 1}`, '');
        persist([...servers, s]);
        setExpandedId(s.id);
    };

    const removeServer = (id: string) => {
        resetMcpSession(id);
        persist(servers.filter(s => s.id !== id));
    };

    const discover = async (server: McpServerConfig) => {
        if (!server.url.trim()) { addToast('請先填寫伺服器 URL', 'error'); return; }
        setTestingId(server.id);
        setTestStatus(prev => ({ ...prev, [server.id]: '' }));
        try {
            const r = await testMcpConnection(server);
            setTestStatus(prev => ({ ...prev, [server.id]: r.ok ? `✅ ${r.message}` : `❌ ${r.message}` }));
            // 失败原因只上报归类后的固定枚举：原始报错里可能带服务器地址和返回内容，不能外发
            if (r.ok) {
                trackEvent('测试 MCP 服务器连接', { result: r.tools?.length ? 'connected' : 'connected-no-tools' });
            } else {
                const msg = r.message || '';
                const failureKind =
                    /超时/.test(msg) ? 'timeout'
                    : /鉴权失败/.test(msg) ? 'auth-failed'
                    : /请求失败/.test(msg) ? 'fetch-failed'
                    : /MCP HTTP/.test(msg) ? 'http-error'
                    : 'other';
                trackEvent('测试 MCP 服务器连接', { result: 'failed', failureKind });
            }
            if (r.ok && r.tools) {
                update(server.id, { tools: r.tools });
            }
        } finally {
            setTestingId(null);
        }
    };

    return (
        <div className="bg-violet-50/60 p-4 rounded-2xl space-y-3">
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <PlugsConnected size={20} weight="fill" className="text-violet-600" />
                    <span className="text-sm font-bold text-violet-700">MCP 工具伺服器</span>
                    <span className="text-[9px] bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded-full">通用</span>
                </div>
                <button onClick={addServer} className="text-[11px] font-bold text-violet-600 bg-violet-100 px-2.5 py-1 rounded-lg active:scale-95 transition-transform">+ 新增</button>
            </div>
            <p className="text-[10px] text-violet-700/70 leading-relaxed">
                接入任意標準 MCP 伺服器（Streamable HTTP）：填 URL → 測試連線 → 開啟開關，角色就能在聊天裡呼叫這些工具。
                被瀏覽器 CORS 攔住時配「代理 URL」：本地跑 <code className="bg-violet-100/80 px-1 rounded">node scripts/mcp-proxy.mjs</code>，或把 <code className="bg-violet-100/80 px-1 rounded">worker/mcp-proxy</code> 部署到你自己的 Cloudflare 帳號。設定只存本機，詳見 docs/mcp-client.md。
            </p>
            <div className="flex items-center justify-between gap-3 bg-white/70 border border-violet-100 rounded-xl px-3 py-2.5">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <div className="text-xs font-bold text-slate-700">原生 tools 工具呼叫</div>
                        <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[8px] font-bold text-emerald-700">推薦</span>
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5 leading-relaxed">
                        開啟後傳送標準 tools，呼叫更穩定、參數更可靠。只有模型或中轉明確不支援 function calling 時才關閉，退回文字相容模式。
                    </p>
                </div>
                <Switch aria-label="原生 tools 工具呼叫" checked={useNativeTools} onChange={next => {
                        setUseNativeToolsState(next);
                        setMcpUseNativeTools(next);
                        onMcpConfigChanged?.();
                        trackEvent('切换原生工具调用', { state: next ? 'on' : 'off' });
                    }} />
            </div>
            <div className="border-l-2 border-violet-300 pl-3 text-[10px] leading-relaxed text-violet-700/80">
                <p>
                    <b>簡單說：</b>tools / function calling 是聊天模型的一項能力，讓角色用標準格式告訴 API“要呼叫哪個工具、傳什麼參數”，系統才能真正執行；不支援時，模型可能只會把工具呼叫寫成普通聊天文字。
                </p>
                <p className="mt-1.5 text-violet-600/75">
                    不知道自己的模型或中轉是否支援？請詢問你所使用的 API 負責人或售賣方，確認是否支援 <b>tools / function calling（函式呼叫）</b>。拿不準時保持開啟；只有對方明確說不支援，或請求出現 tools / function calling 報錯時再關閉。
                </p>
            </div>
            {servers.map(server => (
                <div key={server.id} className="bg-white/70 border border-violet-100 rounded-xl p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                        <button className="flex-1 text-left min-w-0" onClick={() => setExpandedId(expandedId === server.id ? null : server.id)}>
                            <div className="text-xs font-bold text-slate-700 truncate">{server.name || '(未命名)'}</div>
                            <div className="text-[10px] text-slate-400 truncate">
                                {server.url || '未填 URL'}{server.tools?.length ? ` · ${server.tools.length} 個工具` : ' · 未獲取工具'}{server.charIds?.length ? (server.charIds.filter(id => id !== '__space_unselected__').length ? ` · 綁定 ${server.charIds.filter(id => id !== '__space_unselected__').length} 個聊天` : ' · 未選擇聊天') : ''}
                            </div>
                        </button>
                        <Switch aria-label={`啟用 ${server.name || 'MCP 伺服器'}`} checked={server.enabled} onChange={next => {
                                if (next && !(server.tools?.length)) {
                                    addToast('先點「測試連線」拿到工具清單再啟用', 'error');
                                    trackEvent('启用未测通的 MCP 服务器被拦下');
                                    return;
                                }
                                update(server.id, { enabled: next });
                            }} />
                    </div>
                    {expandedId === server.id && (
                        <div className="space-y-2 pt-1">
                            <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">名稱</label>
                                <ApiInput type="text" value={server.name} onChange={e => update(server.id, { name: e.target.value })} className="w-full bg-white/80 border border-violet-200 rounded-xl px-3 py-2 text-sm" placeholder="例如：Notion" />
                            </div>
                            <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">伺服器 URL</label>
                                <ApiInput type="text" value={server.url} onChange={e => update(server.id, { url: e.target.value.trim() })} className="w-full bg-white/80 border border-violet-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="https://mcp.example.com/mcp" />
                            </div>
                            <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Bearer Token（可選）</label>
                                <ApiSecretInput value={server.token || ''} onApply={next => update(server.id, { token: next.trim() })} className="w-full bg-white/80 border border-violet-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="伺服器要求鑑權時填" />
                            </div>
                            <div>
                                <div className="flex items-center justify-between gap-2 mb-1">
                                    <label className="text-[10px] font-bold text-slate-400 uppercase">自訂請求頭（可選）</label>
                                    <button
                                        type="button"
                                        onClick={() => update(server.id, { customHeaders: [...(server.customHeaders || []), { name: '', value: '' }] })}
                                        className="text-[10px] font-bold text-violet-600"
                                    >+ 新增請求頭</button>
                                </div>
                                {(server.customHeaders || []).map((header, index) => (
                                    <div key={index} className="flex gap-1.5 mb-1.5">
                                        <ApiInput
                                            type="text"
                                            value={header.name}
                                            onChange={e => update(server.id, { customHeaders: (server.customHeaders || []).map((item, i) => i === index ? { ...item, name: e.target.value } : item) })}
                                            className="min-w-0 flex-[0.9] bg-white/80 border border-violet-200 rounded-xl px-2.5 py-2 text-xs font-mono"
                                            placeholder="XBY-APIKEY"
                                            aria-label={`自訂請求標頭 ${index + 1} 名稱`}
                                        />
                                        <ApiSecretInput
                                            value={header.value}
                                            onApply={next => update(server.id, { customHeaders: (server.customHeaders || []).map((item, i) => i === index ? { ...item, value: next } : item) })}
                                            className="min-w-0 flex-1 bg-white/80 border border-violet-200 rounded-xl px-2.5 py-2 text-xs font-mono"
                                            placeholder="請求頭的值"
                                            aria-label={`自訂請求標頭 ${index + 1} 值`}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => update(server.id, { customHeaders: (server.customHeaders || []).filter((_, i) => i !== index) })}
                                            className="w-9 shrink-0 rounded-xl bg-red-50 text-red-500 text-base"
                                            aria-label={`刪除自訂請求頭 ${index + 1}`}
                                        >×</button>
                                    </div>
                                ))}
                                <p className="text-[10px] text-slate-400 leading-relaxed">
                                    用於 X-API-Key、XBY-APIKEY 等非 Bearer 鑑權；名稱或值留空的行不會傳送。
                                </p>
                            </div>
                            <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">代理 URL（可選，留空 = 直連）</label>
                                <ApiInput type="text" value={server.proxyUrl || ''} onChange={e => update(server.id, { proxyUrl: e.target.value.trim() })} className="w-full bg-white/80 border border-violet-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="http://localhost:18061 或你的 Worker 地址" />
                            </div>
                            {(server.proxyUrl || '').trim() && (
                                <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">代理金鑰（可選，自部署 Worker 的 PROXY_KEY）</label>
                                    <ApiSecretInput value={server.proxyKey || ''} onApply={next => update(server.id, { proxyKey: next.trim() })} className="w-full bg-white/80 border border-violet-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="沒設就留空" />
                                </div>
                            )}
                            <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">可用聊天</label>
                                <div className="flex flex-wrap gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => update(server.id, { charIds: [] })}
                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${!server.charIds?.length ? 'bg-primary text-white' : 'bg-white/80 border border-violet-200 text-slate-500'}`}
                                    >通用（目前使用者的所有聊天）</button>
                                    <button type="button" onClick={() => update(server.id, { charIds: ['__space_unselected__'] })} className="px-2.5 py-1 rounded-lg text-[11px] border border-violet-200">暫不分配</button>
                                </div>
                                {characters.length > 0 && <div className="text-[10px] text-slate-400 mt-2 mb-1">角色</div>}
                                <div className="flex flex-wrap gap-1.5">
                                    {characters.map(c => {
                                        const bound = !!server.charIds?.includes(c.id);
                                        return (
                                            <button
                                                key={c.id}
                                                type="button"
                                                onClick={() => {
                                                    const cur = (server.charIds || []).filter(id => id !== '__space_unselected__');
                                                    const next = bound ? cur.filter(id => id !== c.id) : [...cur, c.id];
                                                    update(server.id, { charIds: next.length ? next : ['__space_unselected__'] });
                                                }}
                                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${bound ? 'bg-primary text-white' : 'bg-white/80 border border-violet-200 text-slate-500'}`}
                                            >{c.name}</button>
                                        );
                                    })}
                                </div>
                                {groups.length > 0 && <div className="text-[10px] text-slate-400 mt-2 mb-1">群聊</div>}
                                <div className="flex flex-wrap gap-1.5">
                                    {groups.map(group => {
                                        const bound = !!server.charIds?.includes(group.id);
                                        return (
                                            <button
                                                key={group.id}
                                                type="button"
                                                onClick={() => {
                                                    const cur = (server.charIds || []).filter(id => id !== '__space_unselected__');
                                                    const next = bound ? cur.filter(id => id !== group.id) : [...cur, group.id];
                                                    update(server.id, { charIds: next.length ? next : ['__space_unselected__'] });
                                                }}
                                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${bound ? 'bg-primary text-white' : 'bg-white/80 border border-violet-200 text-slate-500'}`}
                                            >{group.name}</button>
                                        );
                                    })}
                                </div>
                                <p className="text-[10px] text-slate-400 mt-1 leading-relaxed">
                                    通用 = 所有私聊和群聊都能用；綁定後只有選中的角色或群聊能看到這批工具。
                                </p>
                                {!!server.charIds?.length && server.charIds.some(id => id !== '__space_unselected__' && !characters.some(c => c.id === id) && !groups.some(g => g.id === id)) && (
                                    <p className="text-[10px] text-amber-600 mt-1">
                                        ⚠️ 綁定裡有已刪除的角色或群聊，對應綁定不再生效，可重新點選清理。
                                    </p>
                                )}
                            </div>
                            <div className="flex gap-2">
                                <button onClick={() => discover(server)} disabled={testingId === server.id} className="flex-1 py-2 bg-violet-100 text-violet-700 text-xs font-bold rounded-xl active:scale-95 transition-transform disabled:opacity-60">
                                    {testingId === server.id ? '測試中…' : '測試連線'}
                                </button>
                                <button onClick={() => removeServer(server.id)} className="px-4 py-2 bg-red-50 text-red-500 text-xs font-bold rounded-xl active:scale-95 transition-transform">刪除</button>
                            </div>
                            {testStatus[server.id] && (
                                <div className={`p-2 rounded-lg text-[11px] whitespace-pre-line leading-relaxed ${testStatus[server.id].startsWith('✅') ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'}`}>
                                    {testStatus[server.id]}
                                </div>
                            )}
                            {!!server.tools?.length && (
                                <p className="text-[10px] text-slate-400 leading-relaxed">
                                    工具：{server.tools.map(t => t.name).join('、')}
                                </p>
                            )}
                        </div>
                    )}
                </div>
            ))}
            <p className="text-[10px] text-violet-700/60 leading-relaxed bg-violet-100/40 rounded-lg px-2 py-1.5">
                開啟 MCP 工具後，聊天會改用本地工具請求，本輪思考鏈會讓位給工具呼叫；釋出、下單、刪除等操作仍會先徵得你的確認。Token、自訂請求頭與設定儲存在本機；若設定了代理，請求會按你的設定經該代理轉貼。
            </p>
        </div>
    );
};

// Display labels for Settings only. The provider list and keys still come from the speech runtime.
const STT_SETTINGS_COPY = {
    doubao: { label: '豆包串流語音辨識 2.0', shortLabel: '豆包', desc: '邊說邊轉成文字', keyHint: '請先填寫豆包語音 Key' },
    minimax: { label: 'MiniMax ASR', shortLabel: 'MiniMax', desc: '海螺官方 asr-1.0，支援中文、廣東話、英文、日文等語言，也支援中英混用', keyHint: '請先填寫 MiniMax API Key' },
    fishaudio: { label: '魚聲 Fish ASR', shortLabel: '魚聲 Fish', desc: '官方 transcribe-1-pro，支援口語和多種語言', keyHint: '請先填寫魚聲 Fish Audio Key' },
    elevenlabs: { label: 'ElevenLabs Scribe', shortLabel: 'ElevenLabs', desc: '官方 Scribe v2，支援 90 多種語言', keyHint: '請先填寫 ElevenLabs API Key' },
} satisfies Record<SttProvider, {label: string; shortLabel: string; desc: string; keyHint: string}>;

const awarenessGroups = [
  { label: '環境感知', pages: ['location', 'weather', 'holidays'] },
  // iOS 包不带小红书（docs/ios-package.md）
  { label: '資訊動態', pages: packageHas('xiaohongshu') ? ['news', 'xhs'] as const : ['news'] as const },
  { label: '外部服務', pages: ['notion', 'feishu', 'orders'] },
] as const;

function PresetNameButton({ onHold, onClick, ...props }: React.ComponentProps<'button'> & { onHold: () => void }) {
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const held = useRef(false);
    const start = useRef({ x: 0, y: 0 });
    const cancel = () => clearTimeout(timer.current);
    useEffect(() => cancel, []);
    return <button {...props} type="button"
        onPointerDown={event => {
            if (event.button !== 0) return;
            cancel();
            held.current = false;
            start.current = { x: event.clientX, y: event.clientY };
            timer.current = setTimeout(() => { held.current = true; onHold(); }, 550);
        }}
        onPointerMove={event => {
            if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) cancel();
        }}
        onPointerUp={cancel} onPointerCancel={cancel} onPointerLeave={cancel}
        onContextMenu={event => event.preventDefault()}
        onClick={event => {
            if (!held.current || event.detail === 0) onClick?.(event);
            held.current = false;
        }} />;
}


const Settings: React.FC = () => {
  const backupClockStart = useRef(0);
  const floating = React.useContext(FloatingSettingsContext);
  const entry = floating?.entry;
  const section = entry && settingsShortcutSection(entry);
  const {
      apiConfig, updateApiConfig, closeApp, availableModels, setAvailableModels,
      theme, updateTheme, resetAppearance,
      exportSystem, importSystem, addToast, showError, resetSystem, updateCharacter,
      apiPresets, addApiPreset, updateApiPreset, removeApiPreset,
      sysOperation, // Get progress state
      realtimeConfig, updateRealtimeConfig, // 实时感知配置
      // 改工具凭据时要连云端提示词一起刷（见 syncAmsgToolConfigAndPrompts）
      characters, characterGroups, groups, userProfile,
      cloudBackupConfig, updateCloudBackupConfig,
      cloudBackupToWebDAV, cloudRestoreFromWebDAV, listCloudBackups,
      openApp,
  } = useOS();
  const { requestConfirm, confirmDialog } = useConfirmDialog();
  
  const [localKey, setLocalKey] = useState(apiConfig.apiKey);
  const [localUrl, setLocalUrl] = useState(apiConfig.baseUrl);
  const [localApiType, setLocalApiType] = useState<LlmApiType>(llmApiType(apiConfig));
  const [localModel, setLocalModel] = useState(String(apiConfig.model || ''));
  const [localStream, setLocalStream] = useState<boolean>(apiConfig.stream === true);
  const [localMaxTokens, setLocalMaxTokens] = useState(apiConfig.maxTokens ?? 8000);
  const [localTemperature, setLocalTemperature] = useState<number>(
    typeof apiConfig.temperature === 'number' ? apiConfig.temperature : 0.85
  );
  const [localVisionEnabled, setLocalVisionEnabled] = useState(apiConfig.visionApi?.enabled === true);
  const [localVisionUrl, setLocalVisionUrl] = useState(apiConfig.visionApi?.baseUrl || '');
  const [localVisionKey, setLocalVisionKey] = useState(apiConfig.visionApi?.apiKey || '');
  const [localVisionModel, setLocalVisionModel] = useState(apiConfig.visionApi?.model || '');
  const [availableVisionModels, setAvailableVisionModels] = useState<string[]>(readStoredVisionModels);
  const [selectedVisionPresetId, setSelectedVisionPresetId] = useState<string | null>(null);
  const [visionStatusMsg, setVisionStatusMsg] = useState('');
  const [testingVisionApi, setTestingVisionApi] = useState(false);
  const [visionTestResult, setVisionTestResult] = useState<string | null>(null);
  const [localMiniMaxKey, setLocalMiniMaxKey] = useState(apiConfig.minimaxApiKey || '');
  const [localMiniMaxGroupId, setLocalMiniMaxGroupId] = useState(apiConfig.minimaxGroupId || '');
  const [localMiniMaxRegion, setLocalMiniMaxRegion] = useState<'domestic' | 'overseas'>(
    apiConfig.minimaxRegion === 'overseas' ? 'overseas' : 'domestic'
  );
  const [localAceStepKey, setLocalAceStepKey] = useState(apiConfig.aceStepApiKey || '');
  const [localTtsProvider, setLocalTtsProvider] = useState<TtsProvider>(
    apiConfig.ttsProvider === 'fishaudio' || apiConfig.ttsProvider === 'elevenlabs'
      ? apiConfig.ttsProvider
      : 'minimax'
  );
  const doubaoSpeech = useDoubaoSpeechDraft(apiConfig.companionStt);
  const [localSttProvider, setLocalSttProvider] = useState<APIConfig['sttProvider']>(apiConfig.sttProvider);
  const [localFishKey, setLocalFishKey] = useState(apiConfig.fishAudioApiKey || '');
  const [localFishModel, setLocalFishModel] = useState(apiConfig.fishAudioModel || DEFAULT_FISH_MODEL);
  const [localElevenLabsKey, setLocalElevenLabsKey] = useState(apiConfig.elevenLabsApiKey || '');
  const [localElevenLabsModel, setLocalElevenLabsModel] = useState(apiConfig.elevenLabsModel || DEFAULT_ELEVENLABS_MODEL);
  const [localElevenLabsStability, setLocalElevenLabsStability] = useState(apiConfig.elevenLabsStability ?? 0.5);
  const [localElevenLabsSimilarityBoost, setLocalElevenLabsSimilarityBoost] = useState(apiConfig.elevenLabsSimilarityBoost ?? 0.8);
  const [localElevenLabsStyle, setLocalElevenLabsStyle] = useState(apiConfig.elevenLabsStyle ?? 0);
  const [localElevenLabsUseSpeakerBoost, setLocalElevenLabsUseSpeakerBoost] = useState(apiConfig.elevenLabsUseSpeakerBoost === true);
  // 自定义语音表演指南（留空 → 用内置默认）。按服务商分别保存。
  const [localVoicePromptMinimax, setLocalVoicePromptMinimax] = useState(apiConfig.voicePrompts?.minimax || '');
  const [localVoicePromptFish, setLocalVoicePromptFish] = useState(apiConfig.voicePrompts?.fishaudio || '');
  const [localVoicePromptElevenLabs, setLocalVoicePromptElevenLabs] = useState(apiConfig.voicePrompts?.elevenlabs || '');
  const [localVoicePromptDate, setLocalVoicePromptDate] = useState(apiConfig.voicePrompts?.dateVoice || '');
  const [showAceStepGuide, setShowAceStepGuide] = useState(false);
  const [otherStatusMsg, setOtherStatusMsg] = useState('');
  // 高级设置（流式/温度）默认折叠 — 大多数用户不需要碰
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [isLoadingVisionModels, setIsLoadingVisionModels] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetGroup, setNewPresetGroup] = useState('');
  const [editPresetGroup, setEditPresetGroup] = useState('');
  // 就地编辑某条预设：只改预设本身；改的正好是当前生效那条时，生效配置一并跟着走
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  // 保存前在用某条预设、保存后跟它对不上了：记下是哪条和刚存的配置，弹窗问要不要存回去
  const [presetWriteback, setPresetWriteback] = useState<{ presetId: string; config: PresetSwitchPatch } | null>(null);
  const [editPresetName, setEditPresetName] = useState('');
  const [editPresetUrl, setEditPresetUrl] = useState('');
  const [editPresetApiType, setEditPresetApiType] = useState<LlmApiType>('openai');
  const [editPresetKey, setEditPresetKey] = useState('');
  const [editPresetModel, setEditPresetModel] = useState('');
  const [editPresetStream, setEditPresetStream] = useState(false);
  const [editPresetTemperature, setEditPresetTemperature] = useState(0.85);
  const [editPresetMaxTokens, setEditPresetMaxTokens] = useState(8000);
  const [copyingPreset, setCopyingPreset] = useState(false);
  
  // UI States
  const [showSupport, setShowSupport] = useState(false);
  const [supportLanding, setSupportLanding] = useState<'report' | 'payment' | undefined>();
  const supportEntryRef = useRef<HTMLButtonElement>(null);
  const supportWasOpen = useRef(false);
  useSettingsFocus('support', detail => {
      // iOS 包不带打赏入口：打赏须走应用内购买（docs/ios-package.md）。
      if (!packageHas('tipping')) return;
      supportEntryRef.current?.scrollIntoView({ block: 'center' });
      trackEvent('打开打赏 Sully', { 入口: '更新提醒' });
      setSupportLanding(detail === 'report' || detail === 'payment' ? detail : undefined);
      setShowSupport(true);
  });
  useLocalBackHandler(() => { setShowSupport(false); return true; }, 30, showSupport);
  useEffect(() => {
      if (!showSupport && supportWasOpen.current) supportEntryRef.current?.focus({ preventScroll: true });
      supportWasOpen.current = showSupport;
  }, [showSupport]);
  const [showUsage, setShowUsage] = useState(false);
  // 从找存储的两个入口进来，直接落在「存储用量」页签
  const [usageTab, setUsageTab] = useState<'stats' | 'storage'>('stats');
  const openUsage = (entrance: '设置' | '备份与恢复' | '存储空间组件') => {
      trackEvent('打开使用情况', { 入口: entrance });
      setUsageTab(entrance === '设置' ? 'stats' : 'storage');
      setShowUsage(true);
  };
  useSettingsFocus('usage', () => openUsage('存储空间组件'));
  // 存储用量面板「导入的字体」一行的「管理」：打开外观并滚到全局字体
  const manageFonts = () => {
      appShortcutLaunch.request({ appId: AppID.Appearance, entryId: 'fonts' });
      openApp(AppID.Appearance);
  };
  const [showModelModal, setShowModelModal] = useState(false);
  // 打开模型弹窗那一刻的模型名：点 × 关掉时退回它，只有「确定」/点选列表才算数。
  const modelBeforePickerRef = useRef('');
  const [showVisionModelModal, setShowVisionModelModal] = useState(false);
  const [visionModelFilter, setVisionModelFilter] = useState('');
  const [showExportModal, setShowExportModal] = useState(false); // Used for completion now
  const [exportController, setExportController] = useState<AbortController | null>(null);
  const [exportMissingAssets, setExportMissingAssets] = useState<BackupMissingAsset[]>([]);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetting, setResetting] = useState(false);
  /** 云端没清干净时停在这里：本地还一个字节都没动，等用户决定重试还是照样重置。 */
  const [resetCloudFailure, setResetCloudFailure] = useState<{ workerUrl: string; detail: string } | null>(null);
  const [showPresetModal, setShowPresetModal] = useState(false);
  const [holidaySettingsFocus] = useState(() => !floating && hasHolidaySettingsRequest());
  useEffect(() => { if (holidaySettingsFocus) consumeHolidaySettings(); }, [holidaySettingsFocus]);
  const [showRealtimeModal, setShowRealtimeModal] = useState(holidaySettingsFocus || entry === 'location');
  const [showMcpModal, setShowMcpModal] = useState(false);
  const [showMcpHelp, setShowMcpHelp] = useState(false);
  const [showCloudModal, setShowCloudModal] = useState(false);
  const [showGithubModal, setShowGithubModal] = useState(false);
  const [showCloudRestoreModal, setShowCloudRestoreModal] = useState(false);
  const [cloudBackupFiles, setCloudBackupFiles] = useState<import('../types').CloudBackupFile[]>([]);
  const [cloudBackupListState, setCloudBackupListState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [cloudBackupListError, setCloudBackupListError] = useState('');
  const [cloudTestResult, setCloudTestResult] = useState<string>('');
  const [cloudTesting, setCloudTesting] = useState(false);
  const [avatarModelInventory, setAvatarModelInventory] = useState<AvatarModelBackupInventory | null>(null);
  const [avatarModelBackupBusy, setAvatarModelBackupBusy] = useState(false);
  const [avatarModelBackupProgress, setAvatarModelBackupProgress] = useState<AvatarModelBackupProgress | null>(null);

  // 「该备份啦」提醒频率（1~30 天）。改动即落 localStorage（backupReminder 模块自管持久化）。
  const [backupReminderDays, setBackupReminderDays] = useState<number>(() => getBackupReminderState().intervalDays);
  const backupDaysAgo = useSyncExternalStore(subscribeToBackupDone, daysSinceLastBackup, daysSinceLastBackup);
  const hasJournalAppearanceOverride = Boolean(
    theme.journalAppearance
    && ((theme.journalAppearance.preset || 'original') !== 'original'
      || theme.journalAppearance.customCss?.trim())
  );

  const [resettingAppearance, setResettingAppearance] = useState(false);
  // 还原初始外观会清掉主题、壁纸、图标等整套外观，不属于「界面被挡住时脱困」的急救按钮，
  // 和同卡片另外两项一样先弹确认框（docs/destructive-confirmations.md 第三节）。
  const handleAppearanceEmergencyReset = async () => {
    const ok = await requestConfirm({
      title: '還原為初始外觀？',
      message: '主題色、桌布、字型、應用程式圖示、桌面小工具和裝飾貼紙會全部還原成最初狀態。已儲存的外觀預設不會被刪除，隨時都能切回去。',
      confirmText: '還原',
    });
    if (!ok) return;
    setResettingAppearance(true);
    trackEvent('使用外观急救', { 操作: '还原初始外观' });
    try { await resetAppearance(); }
    finally { setResettingAppearance(false); }
  };
  // 一键还原全部「聊天白框自定义 CSS」：清掉全局 + 每个角色自带的。
  // 兼作救援：单角色的坏 CSS 把聊天界面整崩、进不去该角色设置时，从这里一键全清即可恢复。
  const resetAllChromeCss = async () => {
    const ok = await requestConfirm({
      title: '還原全部聊天白框美化？',
      message: '將清除全域與所有角色的聊天白框 CSS，聊天紀錄、角色設定與預設收藏都會保留。',
      confirmText: '還原',
    });
    if (!ok) return;
    trackEvent('使用外观急救', { 操作: '还原全部聊天白框' });
    let n = 0;
    if (theme.chatChromeCustomCss) { updateTheme({ chatChromeCustomCss: '' }); n++; }
    (characters || []).forEach((c: any) => {
      if (c?.chromeCustomCss) { updateCharacter(c.id, { chromeCustomCss: '' } as any); n++; }
    });
    addToast(n ? `已還原 ${n} 處聊天白框美化` : '沒有需要還原的白框美化', n ? 'success' : 'info');
  };

  const handleJournalAppearanceEmergencyReset = async () => {
    const ok = await requestConfirm({
      title: '重設交換日記美化？',
      message: '將清除交換日記的自訂樣式與 CSS，還原原版樣式。',
      confirmText: '重設',
    });
    if (!ok) return;
    trackEvent('使用外观急救', { 操作: '重置交换日记美化' });
    await updateTheme({ journalAppearance: undefined });
    addToast('已從系統設定還原交換日記原版樣式', 'success');
  };

  // Cloud backup local config state (WebDAV)
  const [cbUrl, setCbUrl] = useState(cloudBackupConfig.webdavUrl);
  const [cbUsername, setCbUsername] = useState(cloudBackupConfig.username);
  const [cbPassword, setCbPassword] = useState(cloudBackupConfig.password);
  const [cbPath, setCbPath] = useState(cloudBackupConfig.remotePath || '/SullyBackup/');

  useEffect(() => {
      if (!showCloudModal) return;
      setCbUrl(cloudBackupConfig.webdavUrl);
      setCbUsername(cloudBackupConfig.username);
      setCbPassword(cloudBackupConfig.password);
      setCbPath(cloudBackupConfig.remotePath || '/SullyBackup/');
  }, [showCloudModal, cloudBackupConfig.webdavUrl, cloudBackupConfig.username, cloudBackupConfig.password, cloudBackupConfig.remotePath]);

  // GitHub local state
  const [ghToken, setGhToken] = useState(cloudBackupConfig.githubToken || '');
  const [ghRepo, setGhRepo] = useState(cloudBackupConfig.githubRepo || 'sully-backup');
  // 安全默认：旧版曾把代理默认打开。现在旧配置一律视为未重新确认，只有在
  // 新版说明下手动开启过（consentVersion=1）才保持勾选。
  const [ghUseProxy, setGhUseProxy] = useState(
      cloudBackupConfig.githubUseProxy === true && cloudBackupConfig.githubProxyConsentVersion === 1
  );
  const [ghShowAdvanced, setGhShowAdvanced] = useState(false);
  const [ghTesting, setGhTesting] = useState(false);
  const [ghRelayAsk, setGhRelayAsk] = useState(false);
  const [ghTestResult, setGhTestResult] = useState<string>('');

  // 主代理 Worker 地址（联网搜索 / 备份代理 / Notion / 飞书 / MCD·瑞幸 MCP / 网页抓取 / 小红书 Lite / 音乐都走它）。
  // 入口刻意低调：默认折叠，普通用户不需要碰，开箱即用。
  const [focusProxyConfigOnMount] = useState(() => !floating && consumeProxyWorkerSettingsFocus());
  const [proxyWorkerInput, setProxyWorkerInput] = useState(getProxyWorkerUrl());
  const [showProxyConfig, setShowProxyConfig] = useState(focusProxyConfigOnMount);
  const proxyConfigSectionRef = useRef<HTMLElement | null>(null);
  const [analyticsEnabled, setAnalyticsEnabledState] = useState(() => isAnalyticsEnabled());
  const [usageReminderOn, setUsageReminderOn] = useState(isUsageReminderEnabled);
  const [firecrawlKeyInput, setFirecrawlKeyInput] = useState(getFirecrawlApiKey);
  const [firecrawlUsage, setFirecrawlUsage] = useState<FirecrawlCreditUsage | null>(null);
  const [firecrawlChecking, setFirecrawlChecking] = useState(false);
  const [firecrawlCheckResult, setFirecrawlCheckResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
      if (!focusProxyConfigOnMount || !showProxyConfig) return;
      const frame = window.requestAnimationFrame(() => {
          proxyConfigSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      return () => window.cancelAnimationFrame(frame);
  }, [focusProxyConfigOnMount, showProxyConfig]);

  // 每次打开实时感知面板时查余额，不消耗抓取 credit。失败不影响其他配置。
  useEffect(() => {
      if (!showRealtimeModal) return;
      const key = getFirecrawlApiKey();
      if (!key) return;
      let active = true;
      setFirecrawlChecking(true);
      getFirecrawlCreditUsage(key)
          .then(usage => {
              if (!active) return;
              setFirecrawlUsage(usage);
              setFirecrawlCheckResult({ ok: true, text: 'Firecrawl 已連線' });
          })
          .catch((error: any) => {
              if (!active) return;
              setFirecrawlUsage(null);
              setFirecrawlCheckResult({ ok: false, text: error?.message || 'Firecrawl 連線失敗' });
          })
          .finally(() => { if (active) setFirecrawlChecking(false); });
      return () => { active = false; };
  }, [showRealtimeModal]);

  // 实时感知配置的本地状态
  const [rtWeatherEnabled, setRtWeatherEnabled] = useState(realtimeConfig.weatherEnabled);
  const [rtUserLocation, setRtUserLocation] = useState<UserLocationConfig>(() => { try { return loadUserLocationConfig(); } catch { return { enabled: false, regions: [] }; } });
  const [rtUserLocationPage, setRtUserLocationPage] = useState<UserLocationSettingsPage>(holidaySettingsFocus ? 'holidays' : 'location');
  const [rtUserLocationBusy, setRtUserLocationBusy] = useState(false);
  useSettingsFocus('location', () => {
      setRtUserLocationPage('location');
      setShowRealtimeModal(true);
  });
  const primaryAwarenessPage = rtUserLocationPage === 'location' || rtUserLocationPage in awarenessSections;
  const awarenessGroup = awarenessGroups.find(group => group.pages.some(id => id === rtUserLocationPage)) ?? awarenessGroups[0];
  const resetRealtimeDraftFromSaved = () => {
      setRtWeatherEnabled(realtimeConfig.weatherEnabled);
      setRtUserLocation(() => { try { return loadUserLocationConfig(); } catch { return { enabled: false, regions: [] }; } });
      setRtUserHolidays({ ...(realtimeConfig.userHolidays || { enabled: false, countryCode: '' }) });
      setRtWeatherKey(realtimeConfig.weatherApiKey);
      setRtWeatherFreeSource(normalizeFreeWeatherSource(realtimeConfig.weatherFreeSource));
      setRtWeatherCities(cleanCharacterWeatherCities(realtimeConfig.weatherCities));
      setRtWeatherCity(realtimeConfig.weatherCity);
      setRtWeatherPlaceName(realtimeConfig.weatherPlaceName || '');
      setRtWeatherPlaceNames(cleanWeatherPlaceNames(realtimeConfig.weatherPlaceNames));
      setRtWeatherFollow(realtimeConfig.weatherFollowLocation === true);
      setRtWeatherAlerts(realtimeConfig.weatherAlerts === true);
      setRtOwnWeather({});
      setRtNewsEnabled(realtimeConfig.newsEnabled);
      setRtNewsApiKey(realtimeConfig.newsApiKey || '');
      setRtNewsPlatforms(resolveHotNewsPlatforms(realtimeConfig.newsPlatforms, realtimeConfig.newsPlatformsExplicit));
      setRtNotionEnabled(realtimeConfig.notionEnabled);
      setRtNotionKey(realtimeConfig.notionApiKey);
      setRtNotionDbId(realtimeConfig.notionDatabaseId);
      setRtNotionNotesDbId(realtimeConfig.notionNotesDatabaseId || '');
      setRtFeishuEnabled(realtimeConfig.feishuEnabled);
      setRtFeishuAppId(realtimeConfig.feishuAppId);
      setRtFeishuAppSecret(realtimeConfig.feishuAppSecret);
      setRtFeishuBaseId(realtimeConfig.feishuBaseId);
      setRtFeishuTableId(realtimeConfig.feishuTableId);
      setRtXhsEnabled(realtimeConfig.xhsEnabled);
      const storedUrl = realtimeConfig.xhsMcpConfig?.serverUrl || '';
      const storedMode = resolveXhsDeploymentMode(realtimeConfig.xhsMcpConfig, `${getProxyWorkerUrl()}/api`);
      const isLoc = storedMode === 'local';
      setRtXhsMcpEnabled(realtimeConfig.xhsMcpConfig?.enabled || false);
      setRtXhsMode(isLoc ? 'local' : 'lite');
      setRtXhsLocalUrl(isLoc ? storedUrl : 'http://localhost:18060/mcp');
      setRtXhsNickname(realtimeConfig.xhsMcpConfig?.loggedInNickname || '');
      setRtXhsUserId(realtimeConfig.xhsMcpConfig?.loggedInUserId || '');
      setRtXhsCookie(realtimeConfig.xhsMcpConfig?.cookie || '');
      setRtXhsPlatform(realtimeConfig.xhsMcpConfig?.platform);
  };
  const closeRealtimePage = () => {
      if (rtUserLocationBusy) return;
      if (!primaryAwarenessPage) setRtUserLocationPage(getUserLocationParentPage(rtUserLocationPage));
      else {
          resetRealtimeDraftFromSaved();
          setShowRealtimeModal(false);
          if (entry === 'location') floating?.close();
      }
  };
  const [rtUserHolidays, setRtUserHolidays] = useState<UserHolidayConfig>(() => ({ ...(realtimeConfig.userHolidays || { enabled: false, countryCode: '' }), ...(holidaySettingsFocus ? { enabled: true } : {}) }));
  const [rtWeatherKey, setRtWeatherKey] = useState(realtimeConfig.weatherApiKey);
  const [rtWeatherFreeSource, setRtWeatherFreeSource] = useState(() => normalizeFreeWeatherSource(realtimeConfig.weatherFreeSource));
  const [rtWeatherCities, setRtWeatherCities] = useState(()=>cleanCharacterWeatherCities(realtimeConfig.weatherCities));
  const [rtWeatherCity, setRtWeatherCity] = useState(realtimeConfig.weatherCity);
  const [rtWeatherPlaceName, setRtWeatherPlaceName] = useState(realtimeConfig.weatherPlaceName || '');
  const [rtWeatherPlaceNames, setRtWeatherPlaceNames] = useState(() => cleanWeatherPlaceNames(realtimeConfig.weatherPlaceNames));
  const [rtWeatherAlerts, setRtWeatherAlerts] = useState(realtimeConfig.weatherAlerts === true);
  const [rtWeatherFollow, setRtWeatherFollow] = useState(realtimeConfig.weatherFollowLocation === true);
  // 定位在設定頁開著時更新了城市：草稿跟著換，免得按儲存又寫回舊的。
  useEffect(() => {
      if (realtimeConfig.weatherFollowLocation && realtimeConfig.weatherCity) setRtWeatherCity(realtimeConfig.weatherCity);
  }, [realtimeConfig.weatherCity, realtimeConfig.weatherFollowLocation]);
  // 城市還是空的：現在就查一次，查不到把原因寫出來。
  const [rtWeatherFollowHint, setRtWeatherFollowHint] = useState('');
  const needsLocatedCity = showRealtimeModal && rtUserLocationPage === 'weather' && realtimeConfig.weatherEnabled
      && realtimeConfig.weatherFollowLocation === true && !realtimeConfig.weatherCity?.trim() && rtUserLocation.enabled;
  useEffect(() => {
      setRtWeatherFollowHint('');
      if (!needsLocatedCity) return;
      let live = true;
      void refreshUserLocation('manual').then(found => {
          if (!live || !found || found.kind === 'place') return;
          setRtWeatherFollowHint(found.kind === 'private' ? `你現在在隱藏地點「${found.location}」，為了隱私不會查城市。先在上面填一次，離開後會自動更新。`
              : `${(found as { failureHint?: string }).failureHint || found.description}先在上面填一次城市，定位成功後會自動更新。`);
      }).catch(() => {});
      return () => { live = false; };
  }, [needsLocatedCity]);
  /** 這次有改過的角色天氣；沒動過的直接讀角色資料。 */
  const [rtOwnWeather, setRtOwnWeather] = useState<Record<string, OwnWeather>>({});
  const [rtNewsEnabled, setRtNewsEnabled] = useState(realtimeConfig.newsEnabled);
  const [rtNewsApiKey, setRtNewsApiKey] = useState(realtimeConfig.newsApiKey || '');
  const [rtBraveOpen, setRtBraveOpen] = useState(false);
  const [elevenAdvancedOpen, setElevenAdvancedOpen] = useState(false);
  const [rtNewsPlatforms, setRtNewsPlatforms] = useState<string[]>(resolveHotNewsPlatforms(realtimeConfig.newsPlatforms, realtimeConfig.newsPlatformsExplicit));
  const [rtNotionEnabled, setRtNotionEnabled] = useState(realtimeConfig.notionEnabled);
  const [rtNotionKey, setRtNotionKey] = useState(realtimeConfig.notionApiKey);
  const [rtNotionDbId, setRtNotionDbId] = useState(realtimeConfig.notionDatabaseId);
  const [rtNotionNotesDbId, setRtNotionNotesDbId] = useState(realtimeConfig.notionNotesDatabaseId || '');
  const [rtFeishuEnabled, setRtFeishuEnabled] = useState(realtimeConfig.feishuEnabled);
  const [rtFeishuAppId, setRtFeishuAppId] = useState(realtimeConfig.feishuAppId);
  const [rtFeishuAppSecret, setRtFeishuAppSecret] = useState(realtimeConfig.feishuAppSecret);
  const [rtFeishuBaseId, setRtFeishuBaseId] = useState(realtimeConfig.feishuBaseId);
  const [rtFeishuTableId, setRtFeishuTableId] = useState(realtimeConfig.feishuTableId);
  const [rtXhsEnabled, setRtXhsEnabled] = useState(realtimeConfig.xhsEnabled);
  // lite 模式走中心配置的主代理 worker（/api 是 worker/index.js 里的 XHSLite 桥）。
  // 用户改了「自定义网络代理」，lite 模式自动跟着切到新 worker。
  const XHS_LITE_URL = `${getProxyWorkerUrl()}/api`;
  const XHS_RISK_TEXT = '使用提示：Lite 通過網頁接口連線小紅書，平台規則變化時可能出現登入失效或功能暫時不可用。建議先用小號體驗，並在發佈或互動前確認內容。';
  const XHS_COOKIE_GUIDE = [
    '【获取小红书 cookie 教程】',
    '1. 用电脑浏览器(Chrome/Edge)登录实际分配给你的站点：www.xiaohongshu.com 或 www.rednote.com',
    '2. 按 F12 打开开发者工具，切到「Network/网络」标签',
    '3. 刷新页面，点列表最上面那条「explore」(document 类型，发给当前网站的主请求)',
    '4. 右侧切到「Headers/标头」，往下滚到「Request Headers/请求标头」',
    '5. 找到 cookie: 开头那一行(很长一串)',
    '6. 复制它后面整段的值：可把 Request Headers 右边的「Raw」开关打开看纯文本更好选，或在值上右键 Copy value，或选中后 Ctrl+C',
    '7. 确认这串里有 a1= 和 web_session= 两个字段(最关键)，粘到「小红书 Lite」的 cookie 框',
    'Lite 会自动判断这串 Cookie 属于国内小红书还是全球 RedNote；不用自己补 gid、bRequestId 等会随站点变化的字段。',
    '注意：别用 Console 的 document.cookie，拿不到 web_session(httpOnly)。cookie 数天~数周会过期，失效重复制即可。',
  ].join('\n');
  const _xhsCfgUrl = realtimeConfig.xhsMcpConfig?.serverUrl || '';
  // 部署模式与协议分开保存：本地 Skills 和云端 Lite 都是 /api，不能再凭路径判断。
  const _xhsStoredMode = resolveXhsDeploymentMode(realtimeConfig.xhsMcpConfig, XHS_LITE_URL);
  const _xhsIsLocal = _xhsStoredMode === 'local';
  const [rtXhsMcpEnabled, setRtXhsMcpEnabled] = useState(realtimeConfig.xhsMcpConfig?.enabled || false);
  const [rtXhsMode, setRtXhsMode] = useState<'lite' | 'local'>(_xhsIsLocal ? 'local' : 'lite');
  const [rtXhsLocalUrl, setRtXhsLocalUrl] = useState(_xhsIsLocal ? _xhsCfgUrl : 'http://localhost:18060/mcp');
  const [rtXhsNickname, setRtXhsNickname] = useState(realtimeConfig.xhsMcpConfig?.loggedInNickname || '');
  const [rtXhsUserId, setRtXhsUserId] = useState(realtimeConfig.xhsMcpConfig?.loggedInUserId || '');
  const [rtXhsCookie, setRtXhsCookie] = useState(realtimeConfig.xhsMcpConfig?.cookie || '');
  const [showRtXhsCookie, setShowRtXhsCookie] = useState(false);
  const [rtXhsPlatform, setRtXhsPlatform] = useState<'xhs' | 'rednote' | undefined>(realtimeConfig.xhsMcpConfig?.platform);
  const [rtXhsGuideOpen, setRtXhsGuideOpen] = useState(false);
  const [rtTestStatuses, setRtTestStatuses] = useState<Record<string, string>>({});
  const renderRtTestStatus = (key: string) => {
      const status = rtTestStatuses[key];
      return status ? <div role="status" aria-live="polite" className={`p-3 rounded-xl text-xs font-medium whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${status.includes('成功') ? 'bg-emerald-100 text-emerald-700' : status.includes('失败') || status.includes('失敗') || status.includes('错误') || status.includes('錯誤') ? 'bg-red-100 text-red-600' : 'bg-slate-100 text-slate-600'}`}>{status}</div> : null;
  };

  // 麦当劳 MCP (token / 启用态都直接存 localStorage, 不进 realtimeConfig)
  const [mcdToken, setMcdTokenState] = useState(() => getMcdToken());
  const [mcdEnabled, setMcdEnabledState] = useState(() => isMcdEnabled());
  const [mcdTestStatus, setMcdTestStatus] = useState('');
  const [mcdTesting, setMcdTesting] = useState(false);

  // 瑞幸 MCP (与麦当劳同构)
  const [luckinToken, setLuckinTokenState] = useState(() => getLuckinToken());
  const [luckinEnabled, setLuckinEnabledState] = useState(() => isLuckinEnabled());
  const [luckinTestStatus, setLuckinTestStatus] = useState('');
  const [luckinTesting, setLuckinTesting] = useState(false);

  const [amsgPage, setAmsgPage] = useState<AmsgSettingsPage | null>(entry === 'amsg2' ? 'config' : null);
  const [linePage, setLinePage] = useState(false);
  const [lineChannelSummary, setLineChannelSummary] = useState(() => loadLineChannel());
  const amsgEntryFocus = useRef<HTMLElement | null>(null);
  const amsgWasOpen = useRef(false);
  useEffect(() => {
      if (!amsgPage && amsgWasOpen.current) amsgEntryFocus.current?.focus({ preventScroll: true });
      amsgWasOpen.current = Boolean(amsgPage);
  }, [amsgPage]);
  const openAmsgPage = (page: AmsgSettingsPage) => {
      amsgEntryFocus.current = document.activeElement as HTMLElement | null;
      if (page === 'config' || page === 'overview') trackEvent('打开主动消息2.0配置');
      setAmsgPage(page);
  };
  useSettingsFocus('amsg2', () => openAmsgPage('config'));
  const [amsgGlobalConfig, setAmsgGlobalConfig] = useState<{ workerUrl: string; enabled?: boolean; initializedAt?: number } | null>(null);
  const [amsgGlobalToggling, setAmsgGlobalToggling] = useState(false);
  const [amsgCloudCronPaused, setAmsgCloudCronPaused] = useState(false);

  useEffect(() => {
      if (entry && entry !== 'amsg2') return;
      let alive = true;
      void ActiveMsgStore.getGlobalConfig()
          .then((cfg) => { if (alive) setAmsgGlobalConfig(cfg); })
          .catch(() => {});
      const onGlobalCfg = (ev: Event) => {
          const detail = (ev as CustomEvent).detail;
          if (detail) {
              setAmsgGlobalConfig(detail);
              // 总开关已落盘为暂停时，立即冲刷 800ms 防抖内的 MCP 改动——syncAmsgToolConfig 在暂停态下
              // 仅写 localStorage 底账、零网络请求，这样重新开启后不会漏同步。
              if (!isAmsg2GloballyEnabled(detail)) flushMcpToolConfigSync();
          }
      };
      const onCronChanged = (ev: Event) => {
          const detail = (ev as CustomEvent<{ enabled?: boolean }>).detail;
          if (detail && typeof detail.enabled === 'boolean') {
              setAmsgCloudCronPaused(!detail.enabled);
          }
      };
      window.addEventListener(AMSG_GLOBAL_CONFIG_EVENT, onGlobalCfg);
      window.addEventListener(AMSG_CRON_TRIGGER_EVENT, onCronChanged);
      return () => {
          alive = false;
          window.removeEventListener(AMSG_GLOBAL_CONFIG_EVENT, onGlobalCfg);
          window.removeEventListener(AMSG_CRON_TRIGGER_EVENT, onCronChanged);
      };
  }, [entry]);

  useEffect(() => {
      if (!amsgGlobalConfig?.initializedAt || !isAmsg2WorkerActive(amsgGlobalConfig)) {
          setAmsgCloudCronPaused(false);
          return;
      }
      let alive = true;
      void ActiveMsgClient.getCronTriggerState().then((state) => {
          if (alive) setAmsgCloudCronPaused(isCloudCronPaused(state));
      });
      return () => { alive = false; };
  }, [amsgGlobalConfig?.workerUrl, amsgGlobalConfig?.initializedAt, amsgGlobalConfig?.enabled, amsgPage]);

  const handleToggleAmsg2Global = async (next: boolean) => {
      if (amsgGlobalToggling) return;
      setAmsgGlobalToggling(true);
      try {
          const result = await setAmsg2GlobalEnabled(next, {
              characters,
              userProfile,
              groups,
              realtimeConfig,
              apiConfig,
          });
          if (!result.ok) {
              addToast(
                  result.errorMessage || '網路波動，未成功開啟主動訊息 2.0，請稍後重試。',
                  'error',
              );
              return;
          }
          if (!next) {
              addToast(
                  result.cronNotice || '已暫停主動訊息 2.0，雲端連線與角色配置均已保留。',
                  result.cronNotice ? 'info' : 'success',
              );
          } else {
              addToast(
                  result.cronNotice || '已恢復主動訊息 2.0。',
                  result.cronNotice ? 'info' : 'success',
              );
          }
      } finally {
          setAmsgGlobalToggling(false);
      }
  };
  const [exportUserScope, setExportUserScope] = useState<'current' | 'all'>('current');
  // 卡片内页签：备份默认打开已在用的那一侧
  const [backupTab, setBackupTab] = useState<'local' | 'cloud'>(() => cloudBackupConfig.enabled ? 'cloud' : 'local');
  const [apiTab, setApiTab] = useState<'chat' | 'vision' | 'video' | 'decision' | 'logs'>(entry === 'vision' || entry === 'video' ? entry : 'chat');
  const [videoFocus, setVideoFocus] = useState<CompanionVideoProvider>();
  const [voiceFocus, setVoiceFocus] = useState<{ provider?: TtsProvider }>();
  const [voiceTab, setVoiceTab] = useState<'voice' | 'song'>('voice');
  const [extensionTab, setExtensionTab] = useState<'realtime' | 'mcp'>('realtime');
  /**
   * 文件导出带不带主动消息 2.0 的后端连接；个人云备份始终携带完整连接。
   *
   * 默认不带。备份是会被分享出去的，带上就等于把自己那台 Worker 的钥匙一起发了：
   * 对方的 App 会静默连上来，把 ta 的 API 凭据和聊天上下文写进你的 D1，而 ta 手里的
   * 主密钥能解开你那台机器上所有的密文。换设备恢复自己的备份才需要它。
   */
  const [exportBackendConnection, setExportBackendConnection] = useState(() => readBackupPreferences().includeBackendConnection);
  /** 文件导出带不带 API 密钥；默认带，个人云备份始终带。登记的字段见 utils/backupSecrets.ts。 */
  const [exportApiKeys, setExportApiKeys] = useState(() => readBackupPreferences().includeApiKeys);

  // 模型选择 Modal 的过滤 + 公共前缀（memo 掉，避免每次 Settings 重渲染都重算）
  const visionModelPickerView = useMemo(
      () => buildModelPickerView(availableVisionModels, visionModelFilter),
      [visionModelFilter, availableVisionModels],
  );

  // For web download link
  const [downloadUrl, setDownloadUrl] = useState<string>('');
  const [downloadFileName, setDownloadFileName] = useState('Sully_Backup.zip');
  // 用 ref 跟住当前的 object URL，关弹窗 / 重新导出 / 卸载时都能 revoke 到最新那个，
  // 不受 state 闭包过期影响。
  const downloadUrlRef = useRef<string>('');
  const recordManualBackupRef = useRef<(() => void) | null>(null);
  const revokeDownloadUrl = useCallback(() => {
      if (downloadUrlRef.current) {
          URL.revokeObjectURL(downloadUrlRef.current);
          downloadUrlRef.current = '';
      }
      setDownloadUrl('');
  }, []);
  useEffect(() => () => {
      if (downloadUrlRef.current) URL.revokeObjectURL(downloadUrlRef.current);
  }, []);

  const [statusMsg, setStatusMsg] = useState('');
  const [testingApi, setTestingApi] = useState(false);
  const [testApiResult, setTestApiResult] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const independentImportInputRef = useRef<HTMLInputElement>(null);
  const avatarModelBackupInputRef = useRef<HTMLInputElement>(null);
  const refreshAvatarModelInventory = useCallback(async () => {
      try {
          setAvatarModelInventory(await getAvatarModelBackupInventory());
      } catch (error) {
          console.warn('[Settings] 读取模型备份清单失败', error);
      }
  }, []);
  useEffect(() => { if (!entry || entry === 'backup') void refreshAvatarModelInventory(); }, [entry, refreshAvatarModelInventory]);

  // 把已保存的配置同步进上面这些输入框。
  //
  // 三个区块（主 API / 识图 / 其他）各同步各的，依赖写到具体字段值上——**不能**整个
  // apiConfig 当依赖：updateApiConfig 每次都返回新对象，那样在识图区点一下保存，
  // 主 API 这边还没保存的输入就被悄悄冲回旧值了，而且界面上完全看不出来。
  useEffect(() => {
      setLocalUrl(apiConfig.baseUrl);
      setLocalApiType(llmApiType(apiConfig));
      setLocalKey(apiConfig.apiKey);
      setLocalModel(String(apiConfig.model || ''));
      setLocalStream(apiConfig.stream === true);
      setLocalMaxTokens(apiConfig.maxTokens ?? 8000);
      setLocalTemperature(typeof apiConfig.temperature === 'number' ? apiConfig.temperature : 0.85);
  }, [apiConfig.baseUrl, apiConfig.apiKey, apiConfig.model, apiConfig.stream, apiConfig.temperature, apiConfig.maxTokens, apiConfig.apiType]);

  useEffect(() => {
      setLocalVisionEnabled(apiConfig.visionApi?.enabled === true);
  }, [apiConfig.visionApi?.enabled]);
  useEffect(() => {
      setLocalVisionUrl(apiConfig.visionApi?.baseUrl || '');
      setLocalVisionKey(apiConfig.visionApi?.apiKey || '');
      setLocalVisionModel(apiConfig.visionApi?.model || '');
  }, [apiConfig.visionApi?.baseUrl || '', apiConfig.visionApi?.apiKey || '', apiConfig.visionApi?.model || '']);

  useEffect(() => {
      setLocalMiniMaxKey(apiConfig.minimaxApiKey || '');
      setLocalMiniMaxGroupId(apiConfig.minimaxGroupId || '');
      setLocalMiniMaxRegion(apiConfig.minimaxRegion === 'overseas' ? 'overseas' : 'domestic');
      setLocalAceStepKey(apiConfig.aceStepApiKey || '');
      setLocalTtsProvider(
          apiConfig.ttsProvider === 'fishaudio' || apiConfig.ttsProvider === 'elevenlabs'
              ? apiConfig.ttsProvider
              : 'minimax'
      );
      setLocalSttProvider(apiConfig.sttProvider);
      setLocalFishKey(apiConfig.fishAudioApiKey || '');
      setLocalFishModel(apiConfig.fishAudioModel || DEFAULT_FISH_MODEL);
      setLocalElevenLabsKey(apiConfig.elevenLabsApiKey || '');
      setLocalElevenLabsModel(apiConfig.elevenLabsModel || DEFAULT_ELEVENLABS_MODEL);
      setLocalElevenLabsStability(apiConfig.elevenLabsStability ?? 0.5);
      setLocalElevenLabsSimilarityBoost(apiConfig.elevenLabsSimilarityBoost ?? 0.8);
      setLocalElevenLabsStyle(apiConfig.elevenLabsStyle ?? 0);
      setLocalElevenLabsUseSpeakerBoost(apiConfig.elevenLabsUseSpeakerBoost === true);
      setLocalVoicePromptMinimax(apiConfig.voicePrompts?.minimax || '');
      setLocalVoicePromptFish(apiConfig.voicePrompts?.fishaudio || '');
      setLocalVoicePromptElevenLabs(apiConfig.voicePrompts?.elevenlabs || '');
      setLocalVoicePromptDate(apiConfig.voicePrompts?.dateVoice || '');
  }, [
      apiConfig.minimaxApiKey, apiConfig.minimaxGroupId, apiConfig.minimaxRegion, apiConfig.aceStepApiKey,
      apiConfig.ttsProvider, apiConfig.sttProvider, apiConfig.fishAudioApiKey, apiConfig.fishAudioModel,
      apiConfig.elevenLabsApiKey, apiConfig.elevenLabsModel, apiConfig.elevenLabsStability,
      apiConfig.elevenLabsSimilarityBoost, apiConfig.elevenLabsStyle, apiConfig.elevenLabsUseSpeakerBoost,
      apiConfig.voicePrompts?.minimax, apiConfig.voicePrompts?.fishaudio,
      apiConfig.voicePrompts?.elevenlabs, apiConfig.voicePrompts?.dateVoice,
  ]);

  // 当前生效的是哪条预设 —— 按已保存的配置反查，不额外记状态。
  // 这样刷新、手改 URL、导入备份之后，界面上的「使用中」永远等于请求真的会发去哪。
  const activePresetId = useMemo(
      () => findActivePresetId(apiPresets, apiConfig),
      [apiPresets, apiConfig.baseUrl, apiConfig.apiKey, apiConfig.model],
  );

  /**
   * 把一份配置真正切过去。保存按钮和点预设走的是同一条路——除了写进全局配置，
   * 还要把已排程的主动消息凭据一起换掉，否则聊天换了、后台任务还拿旧 Key 打请求。
   */
  const commitApiConfig = useCommitApiConfig();

  /**
   * 点预设 = 直接切过去并生效，没有「载入了但还没保存」的中间状态。
   * 上面的输入框由 apiConfig 同步 effect 自己跟上，不在这里手动塞。
   * MiniMax / AceStep 那些不归预设管：一个人通常只有一个语音账号，换 LLM 不该动它。
   */
  const applyPreset = (preset: typeof apiPresets[0]) => {
      // 已经在用这条也照切：「使用中」只看 URL/Key/Model 三件套，温度、流式可能被手调过，
      // 再点一下的语义就是「整套回到这条预设存的样子」。
      commitApiConfig(configFromPreset(preset));
      addToast(`已切換到「${preset.name}」，立即生效`, 'success');
  };

  const openEditPreset = (preset: typeof apiPresets[0]) => {
      setCopyingPreset(false);
      const isActive = activePresetId === preset.id;
      setEditingPresetId(preset.id);
      setEditPresetName(preset.name);
      setEditPresetGroup(preset.group || '');
      setEditPresetUrl(preset.config.baseUrl || '');
      setEditPresetApiType(llmApiType(preset.config));
      setEditPresetKey(preset.config.apiKey || '');
      setEditPresetModel(preset.config.model || '');
      setEditPresetMaxTokens(isActive ? localMaxTokens : (preset.config.maxTokens ?? localMaxTokens));
      // 当前正在使用的预设要接住主表单里刚改的高级设置：用户点铅笔再点保存即可写回，
      // 不必猜还要额外按一次「用当前配置填入」。非当前/老预设则读取自身，缺字段才回退。
      setEditPresetStream(
          isActive ? localStream : (typeof preset.config.stream === 'boolean' ? preset.config.stream : localStream),
      );
      setEditPresetTemperature(
          isActive
              ? localTemperature
              : (typeof preset.config.temperature === 'number' ? preset.config.temperature : localTemperature),
      );
  };

  const handleUpdatePreset = () => {
      const preset = apiPresets.find(item => item.id === editingPresetId);
      if (!preset) return;
      const name = editPresetName.trim();
      if (!name) {
          addToast('預設名稱不能為空', 'error');
          return;
      }
      const nextConfig = {
          ...preset.config,
          baseUrl: normalizeLlmBaseUrl(normalizeApiBaseUrl(editPresetUrl), editPresetApiType),
          apiType: editPresetApiType,
          apiKey: normalizeApiCredential(editPresetKey),
          model: normalizeApiModel(editPresetModel),
          stream: editPresetStream,
          temperature: editPresetTemperature,
          maxTokens: editPresetMaxTokens,
      };
      if (copyingPreset) {
          addApiPreset(name, nextConfig, editPresetGroup);
          trackEvent('保存 API 预设副本');
          setEditingPresetId(null);
          addToast(`已儲存副本「${name}」`, 'success');
          return;
      }
      // 「正在用的就是这条」要在改之前问，改完值就对不上了
      const wasActive = activePresetId === preset.id;
      updateApiPreset(preset.id, name, nextConfig, editPresetGroup);
      // 改的正好是当前生效那条 → 生效配置跟着走，否则界面写着新 Key、请求还在用旧的
      if (wasActive) commitApiConfig(configFromPreset({ ...preset, name, config: nextConfig }));
      setEditingPresetId(null);
      addToast(wasActive ? `「${name}」已更新，新設定已生效` : `「${name}」已更新`, 'success');
  };

  const copyEditedPreset = () => {
      const base = (editPresetName.trim() || 'API 预设') + ' 副本';
      const names = new Set(apiPresets.map(preset => preset.name));
      let name = base;
      for (let n = 2; names.has(name); n++) name = `${base} ${n}`;
      setEditPresetName(name);
      setCopyingPreset(true);
  };

  const deleteEditedPreset = async () => {
      const preset = apiPresets.find(item => item.id === editingPresetId);
      if (!preset) return;
      const ok = await requestConfirm({
          title: `確定刪除預設「${preset.name}」？`,
          message: '刪除後需要重新填寫配置才能加回。',
          confirmText: '確認刪除',
      });
      if (!ok) return;
      removeApiPreset(preset.id);
      trackEvent('删除 API 预设');
      setEditingPresetId(null);
      addToast(`已刪除預設「${preset.name}」`, 'success');
  };

  const handleSavePreset = () => {
      if (!newPresetName.trim()) {
          addToast('請輸入預設名稱', 'error');
          return;
      }
      addApiPreset(newPresetName, {
        baseUrl: normalizeLlmBaseUrl(normalizeApiBaseUrl(localUrl), localApiType),
        apiType: localApiType,
        apiKey: normalizeApiCredential(localKey),
        model: normalizeApiModel(localModel),
        stream: localStream,
        temperature: localTemperature,
        maxTokens: localMaxTokens,
      }, newPresetGroup);
      setNewPresetName('');
      setNewPresetGroup('');
      setShowPresetModal(false);
      addToast('預設已儲存', 'success');
  };

  /**
   * 保存下面这份表单 = 改「当前生效的配置」，**不会**顺手覆盖任何一条预设。
   * 想把改动存回预设，走预设那排的铅笔（弹窗里可一键填入当前配置）。
   *
   * modelOverride：模型弹窗里刚选定的模型。setLocalModel 要到下一次渲染才生效，
   * 选完立刻保存时得把它直接递进来，不然存进去的还是选之前那个。
   */
  const handleSaveApi = (modelOverride?: string) => {
    const nextConfig = {
      apiKey: normalizeApiCredential(localKey),
      baseUrl: normalizeLlmBaseUrl(normalizeApiBaseUrl(localUrl), localApiType),
      apiType: localApiType,
      model: normalizeApiModel(modelOverride ?? localModel),
      stream: localStream,
      temperature: localTemperature,
      maxTokens: localMaxTokens,
    };
    // 「是不是来自某条预设」要在保存之前问，存完值就对不上了
    const sourcePreset = apiPresets.find(preset => preset.id === activePresetId);
    setLocalKey(nextConfig.apiKey);
    setLocalUrl(nextConfig.baseUrl);
    setLocalModel(nextConfig.model);
    commitApiConfig(nextConfig);
    setStatusMsg('配置已儲存');
    setTimeout(() => setStatusMsg(''), 2000);
    if (sourcePreset && presetDiffersFromConfig(sourcePreset, nextConfig)) {
      setPresetWriteback({ presetId: sourcePreset.id, config: nextConfig });
    }
  };

  // 把刚保存的当前配置写回它原来那条预设。当前配置已经生效了，这里只动预设。
  const confirmPresetWriteback = () => {
    setPresetWriteback(null);
    if (!presetWriteback) return;
    const preset = apiPresets.find(item => item.id === presetWriteback.presetId);
    if (!preset) return;  // 弹窗开着的时候这条被删了
    updateApiPreset(preset.id, preset.name, { ...preset.config, ...presetWriteback.config });
    addToast(`已存回預設「${preset.name}」`, 'success');
  };

  // 模型弹窗：选定即保存生效（连同表单里的 URL / Key 一起，跟「保存配置」同一条路），
  // 不留「弹窗里点了确定、其实还没保存」的中间状态。× 关掉 = 放弃这次挑选。
  const openModelPicker = () => {
    modelBeforePickerRef.current = localModel;
    setShowModelModal(true);
  };

  const cancelModelPicker = () => {
    setLocalModel(modelBeforePickerRef.current);
    setShowModelModal(false);
  };

  const confirmModelPicker = (model: string) => {
    setLocalModel(model);
    setShowModelModal(false);
    handleSaveApi(model);
  };

  const handleSaveVisionApi = (enabled = localVisionEnabled) => {
    const nextVisionApi = {
      enabled,
      baseUrl: normalizeApiBaseUrl(localVisionUrl),
      apiKey: normalizeApiCredential(localVisionKey),
      model: normalizeApiModel(localVisionModel),
    };
    if (nextVisionApi.enabled && (!nextVisionApi.baseUrl || !nextVisionApi.apiKey || !nextVisionApi.model)) {
      addToast('請先填好圖片辨識 API 的網址、金鑰和模型。', 'error');
      return;
    }
    setLocalVisionUrl(nextVisionApi.baseUrl);
    setLocalVisionKey(nextVisionApi.apiKey);
    setLocalVisionModel(nextVisionApi.model);
    updateApiConfig({ visionApi: nextVisionApi });
    setVisionStatusMsg(nextVisionApi.enabled ? '已啟用圖片辨識 API' : '已關閉，沿用原本的圖片處理方式');
    setTimeout(() => setVisionStatusMsg(''), 2200);
  };

  const handleToggleVisionApi = () => {
    const enabled = !localVisionEnabled;
    setLocalVisionEnabled(enabled);
    if (!enabled) {
      updateApiConfig({ visionApi: {
        baseUrl: '', apiKey: '', model: '', ...apiConfig.visionApi, enabled: false,
      } });
      setVisionStatusMsg('已關閉，沿用原本的圖片處理方式');
      setTimeout(() => setVisionStatusMsg(''), 2200);
    } else if (apiConfig.visionApi?.baseUrl && apiConfig.visionApi?.model) {
      updateApiConfig({ visionApi: { ...apiConfig.visionApi, enabled: true } });
      setVisionStatusMsg('已啟用圖片辨識 API');
      setTimeout(() => setVisionStatusMsg(''), 2200);
    } else {
      setVisionStatusMsg('請選擇預設，或填好圖片辨識 API。儲存後會自動啟用。');
      setTimeout(() => setVisionStatusMsg(''), 2600);
    }
  };

  const loadVisionApiPreset = (preset: typeof apiPresets[0]) => {
    const next = visionApiConfigFromPreset(preset);
    setSelectedVisionPresetId(preset.id);
    setLocalVisionEnabled(true);
    setLocalVisionUrl(next.baseUrl);
    setLocalVisionKey(next.apiKey);
    setLocalVisionModel(next.model);
    setVisionTestResult(null);
    setVisionStatusMsg(`已載入預設：${preset.name}`);
    setTimeout(() => setVisionStatusMsg(''), 2200);
    addToast(`已將「${preset.name}」填入圖片辨識 API。儲存後生效。`, 'info');
  };

  const fetchVisionModels = async () => {
    const baseUrl = normalizeApiBaseUrl(localVisionUrl);
    const apiKey = normalizeApiCredential(localVisionKey);
    if (!baseUrl) { setVisionStatusMsg('請先填寫圖片辨識 API 網址'); return; }
    setIsLoadingVisionModels(true);
    setVisionStatusMsg('正在讀取圖片辨識模型…');
    setVisionTestResult(null);
    try {
      const response = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const models = extractModelIds(await safeResponseJson(response));
      if (models.length === 0) {
        setVisionStatusMsg('模型列表為空或格式不兼容');
        return;
      }
      setAvailableVisionModels(models);
      try { localStorage.setItem(VISION_MODEL_LIST_STORAGE_KEY, JSON.stringify(models)); } catch { /* ignore */ }
      if (!models.includes(normalizeApiModel(localVisionModel))) {
        setLocalVisionModel(models[0]);
        setSelectedVisionPresetId(null);
      }
      setVisionStatusMsg(`找到 ${models.length} 個圖片辨識模型`);
      setVisionModelFilter('');
      setShowVisionModelModal(true);
    } catch (error: any) {
      console.error('Fetch Vision Models Error', error);
      setVisionStatusMsg(`拉取失敗${error?.message ? `：${error.message}` : ''}`);
    } finally {
      setIsLoadingVisionModels(false);
    }
  };

  const handleTestVisionApi = async () => {
    const config = {
      enabled: true,
      baseUrl: normalizeApiBaseUrl(localVisionUrl),
      apiKey: normalizeApiCredential(localVisionKey),
      model: normalizeApiModel(localVisionModel),
    };
    if (!config.baseUrl || !config.apiKey || !config.model) {
      setVisionTestResult('❌ 請先填寫完整的 URL、Key 和 Model');
      return;
    }
    setTestingVisionApi(true);
    setVisionTestResult(null);
    try {
      const description = await describeImageWithVisionApi(VISION_API_TEST_IMAGE_DATA_URL, config, {
        appId: 'settings',
        appName: '设置',
        purpose: '测试连接',
      });
      setVisionTestResult(`✅ 圖片辨識成功：${description.slice(0, 80)}`);
      trackEvent('测试识图 API', { result: '成功' });
    } catch (error: any) {
      console.error('Test Vision API Error', error);
      setVisionTestResult(`❌ 圖片辨識失敗：${error?.message || '未知錯誤'}`);
      trackEvent('测试识图 API', { result: '失败' });
    } finally {
      setTestingVisionApi(false);
    }
  };

  const buildOtherApiConfig = (overrides: Partial<APIConfig> = {}): Partial<APIConfig> => ({
      minimaxApiKey: localMiniMaxKey,
      minimaxGroupId: localMiniMaxGroupId,
      minimaxRegion: localMiniMaxRegion,
      aceStepApiKey: localAceStepKey,
      ttsProvider: localTtsProvider,
      sttProvider: localSttProvider,
      fishAudioApiKey: localFishKey,
      fishAudioModel: localFishModel,
      elevenLabsApiKey: localElevenLabsKey,
      elevenLabsModel: localElevenLabsModel,
      elevenLabsStability: localElevenLabsStability,
      elevenLabsSimilarityBoost: localElevenLabsSimilarityBoost,
      elevenLabsStyle: localElevenLabsStyle,
      elevenLabsUseSpeakerBoost: localElevenLabsUseSpeakerBoost,
      voicePrompts: {
        minimax: localVoicePromptMinimax.trim() ? localVoicePromptMinimax : undefined,
        fishaudio: localVoicePromptFish.trim() ? localVoicePromptFish : undefined,
        elevenlabs: localVoicePromptElevenLabs.trim() ? localVoicePromptElevenLabs : undefined,
        dateVoice: localVoicePromptDate.trim() ? localVoicePromptDate : undefined,
      },
      ...overrides,
  });

  const draftSttLookupConfig: Partial<APIConfig> = {
      ...apiConfig,
      minimaxApiKey: localMiniMaxKey,
      fishAudioApiKey: localFishKey,
      elevenLabsApiKey: localElevenLabsKey,
      ttsProvider: localTtsProvider,
      sttProvider: localSttProvider,
  };

  const voiceAutoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceDirtyRef = useRef(false);
  const latestOtherBuilderRef = useRef(buildOtherApiConfig);
  latestOtherBuilderRef.current = buildOtherApiConfig;

  const commitOtherApisNow = (overrides: Partial<APIConfig> = {}) => {
    if (voiceAutoSaveTimerRef.current) {
      clearTimeout(voiceAutoSaveTimerRef.current);
      voiceAutoSaveTimerRef.current = null;
    }
    voiceDirtyRef.current = false;
    updateApiConfig(buildOtherApiConfig(overrides));
    setOtherStatusMsg('已自動儲存');
    setTimeout(() => setOtherStatusMsg(''), 1800);
  };

  const scheduleOtherApisAutoSave = (overrides: Partial<APIConfig> = {}) => {
    voiceDirtyRef.current = true;
    if (voiceAutoSaveTimerRef.current) clearTimeout(voiceAutoSaveTimerRef.current);
    voiceAutoSaveTimerRef.current = setTimeout(() => {
      voiceAutoSaveTimerRef.current = null;
      voiceDirtyRef.current = false;
      updateApiConfig(latestOtherBuilderRef.current(overrides));
      setOtherStatusMsg('已自動儲存');
      setTimeout(() => setOtherStatusMsg(''), 1800);
    }, 600);
  };

  useEffect(() => {
    return () => {
      if (voiceAutoSaveTimerRef.current) {
        clearTimeout(voiceAutoSaveTimerRef.current);
        voiceAutoSaveTimerRef.current = null;
      }
      if (voiceDirtyRef.current) {
        voiceDirtyRef.current = false;
        updateApiConfig(latestOtherBuilderRef.current());
      }
    };
  }, []);

  const renderVoicePrompt = (
    key: keyof NonNullable<APIConfig['voicePrompts']>, title: string, hint: string,
    value: string, setValue: (text: string) => void, template: string,
  ) => (
    <VoicePromptEditor title={title} hint={hint} value={value} template={template}
      onChange={text => { setValue(text); scheduleOtherApisAutoSave(); }}
      onBlur={() => commitOtherApisNow()}
      onApply={text => {
        setValue(text);
        commitOtherApisNow({ voicePrompts: { ...buildOtherApiConfig().voicePrompts, [key]: text || undefined } });
      }} />
  );

  const handleSaveOtherApis = () => commitOtherApisNow();

  // 选「谁来做语音生成」立即落库——不需要再点下面的保存。
  // 连同当前「语音与写歌」草稿一起提交（与保存按钮同一份 payload）：一是即时生效，
  // 二是避免 [apiConfig] 同步 effect 把刚填、还没保存的 Key 草稿冲掉。
  const selectTtsProvider = (provider: TtsProvider) => {
    setLocalTtsProvider(provider);
    updateApiConfig(buildOtherApiConfig({ ttsProvider: provider }));
    const providerLabel = provider === 'fishaudio' ? '魚聲 Fish' : provider === 'elevenlabs' ? 'ElevenLabs' : 'MiniMax';
    addToast(`角色語音已切換至 ${providerLabel}`, 'success');
  };

  const selectSttProvider = (provider: SttProvider) => {
    if (!isSttProviderConfigured(provider, draftSttLookupConfig)) {
      addToast(STT_SETTINGS_COPY[provider].keyHint || '請先在上方填寫該平台的 API Key', 'error');
      return;
    }
    setLocalSttProvider(provider);
    updateApiConfig(buildOtherApiConfig({ sttProvider: provider }));
    addToast(`語音轉文字已切換至 ${STT_SETTINGS_COPY[provider].shortLabel}`, 'success');
  };

  // 选鱼声模型：立即落库（同上，连带草稿一起提交，避免被同步 effect 冲掉）。
  const selectFishModel = (model: string) => {
    setLocalFishModel(model);
    updateApiConfig(buildOtherApiConfig({ fishAudioModel: model }));
  };

  // ElevenLabs 模型会改变可用的语音标签，因此和鱼声模型一样立即落库。
  const selectElevenLabsModel = (model: string) => {
    setLocalElevenLabsModel(model);
    updateApiConfig(buildOtherApiConfig({ elevenLabsModel: model }));
  };

  const fetchModels = async () => {
    const baseUrl = normalizeLlmBaseUrl(normalizeApiBaseUrl(localUrl), localApiType);
    const apiKey = normalizeApiCredential(localKey);
    if (!baseUrl) { setStatusMsg('請先填寫 URL'); return; }
    setIsLoadingModels(true);
    setStatusMsg('正在連線...');
    try {
        const response = await fetchLlm(`${baseUrl}/models`, {
            __sullySettingsModelBase: baseUrl,
            method: 'GET',
            headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await safeResponseJson(response);
        // Support common OpenAI-compatible and nested gateway response formats.
        const models = extractModelIds(data);
        if (models.length > 0) {
            setAvailableModels(models);
            openModelPicker();
            // 还没填过模型才顺手预选第一个；手填的名字不在列表里也照样保留
            //（不少中转的 /models 列不全），换不换由用户在弹窗里定。
            if (!localModel.trim()) setLocalModel(models[0]);
            setStatusMsg(`獲取到 ${models.length} 個模型`);
        } else { setStatusMsg('模型列表為空或格式不兼容'); }
    } catch (error: any) {
        console.error(error);
        setStatusMsg(`連線失敗${error?.message ? `：${error.message}` : ''}`);
    } finally {
        setIsLoadingModels(false);
    }
  };

  // 一键清理「幽灵表情包」残留：先 dryRun 扫描，弹确认后才真正删。
  // 残留的来历：旧版本删角色不会级联清理表情分类，只对已删角色可见的专属分类
  // 会卡在数据库里——单聊面板看不到（也删不掉），群聊面板却能看到。
  const [isCleaningResidue, setIsCleaningResidue] = useState(false);
  const handleCleanupResidue = async () => {
      if (isCleaningResidue) return;
      trackEvent('一键清理表情包残留');
      setIsCleaningResidue(true);
      try {
          const validIds = (await DB.getAllCharacters()).map(c => c.id);
          const scan = await DB.cleanupEmojiResidue(validIds, { dryRun: true });
          if (scan.removedCategories.length === 0 && scan.fixedCategories.length === 0 && scan.removedEmojiCount === 0) {
              addToast('很乾淨，沒有發現表情包殘留 ✨', 'success');
              return;
          }
          const lines = [
              scan.removedCategories.length > 0 ? `• 删除 ${scan.removedCategories.length} 个失效专属分类：${scan.removedCategories.map(c => `「${c.name}」`).join('、')}` : '',
              scan.removedEmojiCount > 0 ? `• 删除 ${scan.removedEmojiCount} 个随分类失效/无主的表情` : '',
              scan.fixedCategories.length > 0 ? `• 修复 ${scan.fixedCategories.length} 個分類里指向已删角色的绑定：${scan.fixedCategories.map(c => `「${c.name}」`).join('、')}` : '',
          ].filter(Boolean).join('\n');
          const ok = await requestConfirm({
              title: '清理無主表情分類？',
              message: (
                  <div className="space-y-2">
                      <p>掃描到以下殘留（角色已刪除但表情包還在）：</p>
                      <div className="whitespace-pre-line text-xs text-slate-600 bg-slate-50 rounded-xl p-2.5">{lines}</div>
                      <p className="text-xs text-rose-500">此操作不可撤銷。</p>
                  </div>
              ),
              confirmText: '確認清理',
          });
          if (!ok) return;
          const report = await DB.cleanupEmojiResidue(validIds);
          addToast(`清理完成：刪除 ${report.removedCategories.length} 個分類、${report.removedEmojiCount} 個表情${report.fixedCategories.length > 0 ? `，修復 ${report.fixedCategories.length} 處綁定` : ''}`, 'success');
      } catch (err) {
          console.error('[Settings] 表情包残留清理失败', err);
          addToast('清理失敗，請再試一次', 'error');
      } finally {
          setIsCleaningResidue(false);
      }
  };

  const handleExport = async (mode: 'text_only' | 'media_only' | 'full') => {
      const includesSettings = mode !== 'media_only';
      // 媒体包不含设置，带不带密钥无从谈起，不报这一项。
      trackEvent('导出本地备份', { scope: mode, ...(includesSettings ? { API密钥: exportApiKeys ? '带' : '不带' } : {}) });
      try {
          // 二次确认：整包备份（full / text_only）默认包含 API 密钥等设置——这是预期行为，
          // 但绝不能发给别人。media_only 只有媒体、不含密钥，视为可分享。
          const includesKeys = includesSettings && exportApiKeys;
          const includesBackend = includesSettings && exportBackendConnection;
          const msg = includesKeys && includesBackend
              ? '這份備份含未加密的金鑰，以及主動訊息 2.0 的後端連線（Worker 網址和主金鑰）。取得檔案的人可以連上你的 Worker。請勿分享。'
              : includesKeys
              ? '這份備份含未加密的金鑰，請勿分享。'
              : includesBackend
              ? '這份備份含主動訊息 2.0 的後端連線（Worker 網址和主金鑰）。取得檔案的人可以連上你的 Worker。請勿分享。'
              : includesSettings
              ? '這份備份不含 API 金鑰，但包含聊天記錄等個人資料。'
              : '這份媒體備份不含設定。分享前仍請確認圖片、語音等素材是否適合給別人。';
          const warn = includesKeys || includesBackend;
          const ok = await requestConfirm({
              title: warn ? '匯出前的安全提醒' : includesSettings ? '確認匯出' : '確認匯出媒體備份',
              message: msg,
              confirmText: '繼續匯出',
              cancelText: '取消',
              variant: warn ? 'warning' : 'info',
          });
          if (!ok) {
              trackEvent('取消导出前的密钥确认', { mode });
              return;
          }

          // Trigger export (Context handles loading state UI)
          setExportMissingAssets([]);
          const controller = new AbortController();
          backupClockStart.current = performance.now();
          setExportController(controller);
          let blob: Blob;
          try {
              blob = await exportSystem(mode, { userScope: exportUserScope, onMissingAssets: setExportMissingAssets, signal: controller.signal });
          } finally {
              backupClockStart.current = 0;
              setExportController(null);
          }
          // Bind completion to this particular ZIP, including its manual download link.
          let recorded = false;
          const recordBackupOnce = () => {
              if (recorded) return;
              recorded = true;
              markBackupDone();
          };
          
          const fileName = `Sully_Backup_${mode}_${new Date().toISOString().slice(0, 10)}.zip`;
          if (!Capacitor.isNativePlatform()) {
              // 网页额外保留一条手动下载链接，作为浏览器禁用文件分享/自动下载时的最终救援。
              if (downloadUrlRef.current) URL.revokeObjectURL(downloadUrlRef.current);
              const url = URL.createObjectURL(blob);
              retainBrowserBackupDownload(blob);
              downloadUrlRef.current = url;
              recordManualBackupRef.current = recordBackupOnce;
              setDownloadUrl(url);
              setDownloadFileName(fileName);
              setShowExportModal(true);
          }
          try {
              const result = await shareOrDownloadBlob({
                  blob, fileName, shareTitle: 'Sully Backup', nativeChunked: true, systemBackup: true,
              });
              if (result !== 'cancelled') recordBackupOnce();
          } finally {
              if (Capacitor.isNativePlatform()) await releaseBackupBlob(blob).catch(error => console.warn('[backup] 临时文件清理失败', error));
          }
      } catch (e: any) {
          if (e?.name === 'AbortError') { addToast('已取消匯出', 'info'); return; }
          // 只报导出档位，错误文案是动态串不能进属性
          trackEvent('导出备份失败', { mode });
          addToast(e.message, 'error');
      }
  };

  // 本地导入和云端恢复共用。备份里带着 Worker 后端连接时问一句：程序分不清这份文件是自己的
  // 还是别人的（换新设备时用户 id 本来就对不上），只有拿着文件的人知道，所以把话问出去。
  const confirmBackendRestore = (workerUrl: string) => requestConfirm({
      title: '連上備份裡的主動訊息後端？',
      message: (
          <div className="space-y-2">
              <p>這份備份裡帶著一個主動訊息 2.0 的後端連線：</p>
              <p className="font-mono text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 break-all text-slate-700">{workerUrl}</p>
              <p>如果這是你自己匯出的備份，點「連上後端」。</p>
              <p>如果是別人給你的，點「不連，僅導資料」——連上去的話，你的 API 金鑰和聊天記錄會被寫進對方那台伺服器。</p>
              <p className="text-xs text-slate-400">（不連也不影響其它資料匯入，之後可以在設定裡手動填。）</p>
          </div>
      ),
      confirmText: '連上後端',
      cancelText: '不連，僅導資料',
      variant: 'warning',
  });

  const confirmCanaryRestore = () => requestConfirm({
      title: '恢復來自 canary 的備份？',
      message: (
          <div className="space-y-2">
              <p>這份備份匯出自 <b>canary 測試通道</b>，而目前正在執行正式版。</p>
              <p>如果備份裡包含尚未合併進正式版的新功能欄位，恢復後這些新欄位可能暫時不顯示或被忽略；確認不相容的實驗改動會在寫入前自動攔截。</p>
              <p className="text-xs text-slate-400">確定繼續在正式版恢復這份備份嗎？</p>
          </div>
      ),
      confirmText: '繼續恢復',
      cancelText: '取消',
      variant: 'warning',
  });

  const confirmLegacyEmotionApi = () => requestConfirm({
      title: '情緒 API 需要重新配置',
      message: (
          <div className="space-y-2">
              <p>這份備份匯出自舊版本，角色各自的情緒 API 恢復後不再生效。</p>
              <p>情緒 API 現為全域設定，恢復後可在聊天的日程面板裡重新設定「情緒 / 意識流 API」；未設定時使用主對話 API。</p>
          </div>
      ),
      confirmText: '繼續恢復',
      cancelText: '取消',
      variant: 'warning',
  });

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>, asNewUsers = false) => {
      const file = e.target.files?.[0];
      if (importInputRef.current) importInputRef.current.value = '';
      if (independentImportInputRef.current) independentImportInputRef.current.value = '';
      if (!file) return;

      if (!asNewUsers) {
          const ok = await requestConfirm({
              title: '用備份覆蓋目前資料？',
              message: `將匯入「${file.name}」，並覆蓋目前的使用者資料。主動訊息 2.0 的救援檔案會自動匯入為獨立使用者。要保留現有資料，請取消並改用「從其他網址或 App 匯入為獨立使用者」。`,
              confirmText: '確認覆蓋',
              variant: 'danger',
          });
          if (!ok) return;
      }

      // Pass the File object directly to importSystem
      try {
          backupClockStart.current = performance.now();
          try { await importSystem(file, { asNewUsers, confirmBackendRestore, confirmCanaryRestore, confirmLegacyEmotionApi }); }
          finally { backupClockStart.current = 0; }
      } catch (err: any) {
          if (isBackupImportCancelled(err)) return;
          console.error(err);
          // 只上报归类后的固定枚举：报错原文（可能含文件路径/内容片段）只留在 console
          const rawMessage = String(err?.message || '');
          trackEvent('导入备份失败', {
              source: file.name.toLowerCase().endsWith('.zip') ? 'zip' : 'json',
              reason:
                  /无效的文件格式/.test(rawMessage) ? 'invalid_file_format'
                  : /缺少 data\.json/.test(rawMessage) ? 'missing_data_json'
                  : /manifest\.json 解析失败/.test(rawMessage) ? 'bad_manifest'
                  : /JSON 格式错误/.test(rawMessage) ? 'json_syntax'
                  : 'other',
          });
          const details = errorDetails(err);
          showError('匯入失敗', details);
          addToast('匯入失敗，錯誤資訊已展開', 'error');
      }
  };

  const deliverStandaloneBackup = async (blob: Blob, fileName: string, shareTitle: string) => {
      setExportMissingAssets([]);
      recordManualBackupRef.current = null; // 模型备份不算系统备份
      if (!Capacitor.isNativePlatform()) {
          if (downloadUrlRef.current) URL.revokeObjectURL(downloadUrlRef.current);
          const url = URL.createObjectURL(blob);
          downloadUrlRef.current = url;
          setDownloadUrl(url);
          setDownloadFileName(fileName);
          setShowExportModal(true);
      }
      await shareOrDownloadBlob({ blob, fileName, shareTitle, nativeChunked: true });
  };

  const handleAvatarModelExport = async () => {
      if (avatarModelBackupBusy) return;
      setAvatarModelBackupBusy(true);
      setAvatarModelBackupProgress({ phase: 'scan', done: 0, total: 1, label: '正在讀取本地模型…' });
      try {
          const blob = await createAvatarModelBackup(setAvatarModelBackupProgress);
          const fileName = `Sully_Models_${new Date().toISOString().slice(0, 10)}_${Date.now()}.zip`;
          await deliverStandaloneBackup(blob, fileName, 'Sully 模型备份');
          addToast(`模型備份已生成（${formatBackupBytes(blob.size)}）`, 'success');
      } catch (error: any) {
          const details = errorDetails(error);
          showError('模型備份匯出失敗', details);
          addToast(error?.message || '模型備份匯出失敗', 'error');
      } finally {
          setAvatarModelBackupBusy(false);
          setAvatarModelBackupProgress(null);
          void refreshAvatarModelInventory();
      }
  };

  const handleAvatarModelImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files || []);
      if (!files.length || avatarModelBackupBusy) return;
      setAvatarModelBackupBusy(true);
      let restored = 0;
      let skipped = 0;
      let restoredBytes = 0;
      const restoredModels = new Map<string, Pick<CharacterProfile, 'videoAvatar' | 'videoAvatarWardrobe'>>();
      try {
          for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
              const file = files[fileIndex];
              const result = await restoreAvatarModelBackup(file, progress => {
                  setAvatarModelBackupProgress({
                      ...progress,
                      label: files.length > 1 ? `[${fileIndex + 1}/${files.length}] ${progress.label}` : progress.label,
                  });
              }, (character, model) => {
                  restored++;
                  restoredBytes += model.byteLength;
                  restoredModels.set(character.id, { videoAvatar: character.videoAvatar, videoAvatarWardrobe: character.videoAvatarWardrobe });
              });
              skipped += result.skipped;
          }
          await refreshAvatarModelInventory();
          addToast(
              skipped > 0
                  ? `已恢復 ${restored} 個模型，跳過 ${skipped} 個未找到的角色`
                  : `已順序恢復 ${restored} 個模型（${formatBackupBytes(restoredBytes)}）`,
              skipped > 0 ? 'info' : 'success',
          );
      } catch (error: any) {
          const details = errorDetails(error);
          showError('模型備份匯入失敗', details);
          addToast(restored > 0 ? `已恢復 ${restored} 個模型後中斷` : '模型備份匯入失敗', 'error');
      } finally {
          for (const [id, models] of restoredModels) updateCharacter(id, models);
          setAvatarModelBackupBusy(false);
          setAvatarModelBackupProgress(null);
          if (avatarModelBackupInputRef.current) avatarModelBackupInputRef.current.value = '';
      }
  };
  // Cloud Backup Handlers
  const handleTestCloudConnection = async () => {
      setCloudTesting(true);
      setCloudTestResult('');
      try {
          const { testConnection } = await import('../utils/webdavClient');
          const tempConfig = { ...cloudBackupConfig, webdavUrl: cbUrl, username: cbUsername, password: cbPassword, remotePath: cbPath };
          const result = await testConnection(tempConfig);
          setCloudTestResult(result.ok ? `✓ ${result.message}` : `✗ ${result.message}`);
          // 失败原因收敛成固定几类，地址/账号/密码与原始报错都不上报
          if (result.ok) {
              trackEvent('测试 WebDAV 连接', { result: '成功' });
          } else {
              const m = result.message || '';
              trackEvent('测试 WebDAV 连接', {
                  result: '失败',
                  failure_kind:
                      /认证失败|权限不足/.test(m) ? 'auth_401'
                      : /无法(?:自动)?创建/.test(m) ? 'dir_missing_uncreatable'
                      : /服务器返回|网关异常|HTTP \d{3}/.test(m) ? 'http_status'
                      : 'network_error',
              });
          }
      } catch (e: any) {
          trackEvent('测试 WebDAV 连接', { result: '失败', failure_kind: 'network_error' });
          setCloudTestResult(`✗ ${e.message}`);
      }
      setCloudTesting(false);
  };

  const handleSaveCloudConfig = () => {
      updateCloudBackupConfig({
          enabled: true,
          provider: 'webdav',
          webdavUrl: cbUrl, username: cbUsername, password: cbPassword,
          remotePath: cbPath,
      });
      addToast('雲端備份設定已儲存', 'success');
      setShowCloudModal(false);
  };

  // 保存 / 恢复主代理 Worker 地址
  // 主动消息那边的搜索、Notion、飞书全经这个地址转发（tool_config.proxyWorkerUrl），
  // 所以改完必须把 tool_config 重传一次——不然云端还指着旧地址，角色到点的工具全静默失灵。
  const handleSaveProxyWorker = () => {
      const raw = proxyWorkerInput.trim();
      if (raw && !/^https?:\/\//i.test(raw)) {
          addToast('地址必須以 http:// 或 https:// 開頭', 'error');
          trackEvent('代理地址格式被拒');
          return;
      }
      setProxyWorkerUrl(raw);                 // 传空 / 默认地址 → 自动回落默认
      const applied = getProxyWorkerUrl();
      setProxyWorkerInput(applied);
      // 上云那份的 proxyWorkerUrl 是现算的（读 getProxyWorkerUrl），所以要在生效之后再传。
      syncAmsgToolConfig(realtimeConfig);
      if (applied === DEFAULT_PROXY_WORKER) trackEvent('恢复默认代理 Worker', { via: 'save-empty' });
      addToast(applied === DEFAULT_PROXY_WORKER ? '已恢復為預設 Worker' : 'Worker 地址已儲存', 'success');
  };

  const handleResetProxyWorker = () => {
      setProxyWorkerUrl('');
      setProxyWorkerInput(getProxyWorkerUrl());
      syncAmsgToolConfig(realtimeConfig);
      trackEvent('恢复默认代理 Worker', { via: 'reset-button' });
      addToast('已恢復為預設 Worker', 'info');
  };

  const handleCheckFirecrawl = async () => {
      const key = firecrawlKeyInput.trim();
      if (!key) {
          setFirecrawlApiKey('');
          setFirecrawlUsage(null);
          setFirecrawlCheckResult({ ok: false, text: '請先填寫 Firecrawl API Key' });
          return;
      }
      setFirecrawlChecking(true);
      setFirecrawlCheckResult(null);
      try {
          const usage = await getFirecrawlCreditUsage(key);
          setFirecrawlApiKey(key);
          setFirecrawlKeyInput(key);
          setFirecrawlUsage(usage);
          setFirecrawlCheckResult({ ok: true, text: 'Key 有效，網頁讀取已啟用' });
          addToast('Firecrawl 已連線', 'success');
      } catch (error: any) {
          setFirecrawlUsage(null);
          setFirecrawlCheckResult({ ok: false, text: error?.message || 'Firecrawl 連線失敗' });
      } finally {
          setFirecrawlChecking(false);
      }
  };

  const handleClearFirecrawl = () => {
      setFirecrawlApiKey('');
      setFirecrawlKeyInput('');
      setFirecrawlUsage(null);
      setFirecrawlCheckResult(null);
      addToast('已停用 Firecrawl，網頁讀取將繼續使用原有兜底', 'info');
  };

  const handleCloudBackup = async (mode: 'text_only' | 'full') => {
      try { await cloudBackupToWebDAV(mode); } catch { /* toast handled in context */ }
  };

  const handleOpenCloudRestore = async () => {
      setShowCloudRestoreModal(true);
      setCloudBackupFiles([]);
      setCloudBackupListState('loading');
      setCloudBackupListError('');
      try {
          const files = await listCloudBackups();
          setCloudBackupFiles(files);
          setCloudBackupListState('ready');
          trackEvent('加载云端备份列表', { provider: cloudBackupConfig.provider === 'github' ? 'github' : 'webdav', result: '成功' });
      } catch (error: any) {
          const message = error?.message || '獲取雲端備份列表失敗';
          setCloudBackupListError(message);
          setCloudBackupListState('error');
          trackEvent('加载云端备份列表', { provider: cloudBackupConfig.provider === 'github' ? 'github' : 'webdav', result: '失败' });
          addToast(message, 'error');
      }
  };

  const handleCloudRestore = async (file: import('../types').CloudBackupFile) => {
      if (file.status === 'incomplete') {
          addToast(file.statusMessage || '這份備份尚未上傳完成，無法還原。', 'error');
          return;
      }
      const ok = await requestConfirm({
          title: '用雲端備份覆蓋目前資料？',
          message: `將下載並匯入「${file.name}」，覆蓋目前使用者的聊天、角色和設定資料。完成後會重新整理頁面。`,
          confirmText: '確認還原',
          variant: 'danger',
      });
      if (!ok) return;
      setShowCloudRestoreModal(false);
      try {
          await cloudRestoreFromWebDAV(file, { confirmBackendRestore, confirmCanaryRestore, confirmLegacyEmotionApi });
      } catch (err: any) {
          if (isBackupImportCancelled(err)) return;
          // 只区分「下载阶段」还是「导入阶段」，报错原文只进 showError / console
          trackEvent('从云端恢复失败', {
              provider: cloudBackupConfig.provider === 'github' ? 'github' : 'webdav',
              stage: /^恢复失败/.test(String(err?.message || '')) ? 'import' : 'download',
          });
          const details = errorDetails(err);
          showError('無法從雲端還原', details);
      }
  };

  // GitHub backup handlers — single "测试并连接" button does verify-token +
  // ensure-repo, persists owner/login on success so users never type 'owner'.
  const handleTestGithub = async () => {
      if (!ghToken.trim()) {
          trackEvent('测试并连接 GitHub', { result: '失败', failure_stage: 'no_token' });
          setGhTestResult('✗ 請先貼上 Token');
          return;
      }
      // 网页里直连 GitHub 传不了附件（GitHub 的附件服务器不回应网页的跨域请求，见 docs/backup-pipeline.md
      // 「平台事实」），令牌测试却能通过。所以连接前先把中转问清楚：中转要用户点头才开，不点头就不连，连上也用不了。
      if (!ghUseProxy && !Capacitor.isNativePlatform()) {
          setGhRelayAsk(true);
          return;
      }
      await connectGithub(ghUseProxy);
  };

  const acceptGithubRelay = () => {
      setGhRelayAsk(false);
      handleGithubProxyToggle(true);
      void connectGithub(true);
  };

  const declineGithubRelay = () => {
      setGhRelayAsk(false);
      trackEvent('测试并连接 GitHub', { result: '失败', failure_stage: 'relay_declined' });
      setGhTestResult('✗ 沒有開啟中轉，網頁裡的 GitHub 備份無法運行，保持關閉');
  };

  const connectGithub = async (useProxy: boolean) => {
      setGhTesting(true);
      setGhTestResult('');
      try {
          const { testConnection } = await import('../utils/githubClient');
          const result = await testConnection({
              ...cloudBackupConfig,
              githubToken: ghToken.trim(),
              githubRepo: ghRepo.trim() || 'sully-backup',
              githubUseProxy: useProxy,
              githubProxyConsentVersion: useProxy ? 1 : undefined,
          });
          setGhTestResult(result.ok ? `✓ ${result.message}` : `✗ ${result.message}`);
          // 失败时只报卡在哪一步：token 校验没过 → 没有 login，仓库准备没过 → 有 login
          trackEvent('测试并连接 GitHub', result.ok
              ? { result: '成功' }
              : { result: '失败', failure_stage: result.login ? 'ensure_repo' : 'verify_token' });
          if (result.ok && result.login) {
              updateCloudBackupConfig({
                  enabled: true,
                  provider: 'github',
                  githubToken: ghToken.trim(),
                  githubOwner: result.login,
                  githubRepo: ghRepo.trim() || 'sully-backup',
                  githubUseProxy: useProxy,
                  githubProxyConsentVersion: useProxy ? 1 : undefined,
              });
          }
      } catch (e: any) {
          trackEvent('测试并连接 GitHub', { result: '失败', failure_stage: 'exception' });
          setGhTestResult(`✗ ${e?.message || '連線失敗'}`);
      }
      setGhTesting(false);
  };

  const handleGithubProxyToggle = (enabled: boolean) => {
      setGhUseProxy(enabled);
      // 勾选本身就是用户对中转的明确同意，立即持久化。旧行为只有再次完成
      // “测试并连接”才保存，用户可能勾完直接关闭，实际上传仍在走直连。
      updateCloudBackupConfig({
          githubUseProxy: enabled,
          githubProxyConsentVersion: enabled ? 1 : undefined,
      });
      trackEvent('切换 GitHub 备份线路', { route: enabled ? 'cloudflare_worker' : 'direct' });
      addToast(
          enabled ? '已改用應用內 Cloudflare 中轉，下次備份立即生效'
              : Capacitor.isNativePlatform() ? '已改為直連 GitHub 附件域名'
              : '已關閉中轉。網頁裡 GitHub 備份將無法執行，重新勾選即可恢復',
          'info',
      );
  };

  const handleDisableCloud = () => {
      trackEvent('关闭云端备份', { provider: cloudBackupConfig.provider === 'github' ? 'github' : 'webdav' });
      updateCloudBackupConfig({ enabled: false });
      setShowCloudModal(false);
      setShowGithubModal(false);
      addToast('雲端備份已關閉', 'info');
  };

  // One-click provider switch — if the target provider was already configured
  // before, just flip the 'provider' field and show a toast. Otherwise open
  // the setup modal. Critically: switching does NOT touch the other side's
  // saved credentials, so old WebDAV users keep their old backups visible
  // when they switch back.
  const switchToGithub = () => {
      trackEvent('切换云端备份服务商', { to: 'github' });
      if (cloudBackupConfig.githubToken && cloudBackupConfig.githubOwner) {
          updateCloudBackupConfig({ provider: 'github' });
          addToast(`已切換到 GitHub @${cloudBackupConfig.githubOwner}`, 'success');
      } else {
          setShowGithubModal(true);
      }
  };
  const switchToWebDAV = () => {
      trackEvent('切换云端备份服务商', { to: 'webdav' });
      if (cloudBackupConfig.webdavUrl && cloudBackupConfig.username) {
          updateCloudBackupConfig({ provider: 'webdav' });
          addToast('已切換回 WebDAV，舊備份依舊在', 'success');
      } else {
          setShowCloudModal(true);
      }
  };

  // 重置会先清云端再删本地，清云端要发几个请求，所以按钮得自己顶着「进行中」。
  // 顺利的话页面直接刷新，下面这些 setState 都执行不到。
  const confirmReset = async () => {
      setResetting(true);
      try {
          const result = await resetSystem();
          if (result.status === 'cloud-cleanup-failed') {
              setShowResetConfirm(false);
              setResetCloudFailure({ workerUrl: result.workerUrl, detail: result.detail });
          } else if (result.status === 'failed') {
              setShowResetConfirm(false);
          }
      } finally {
          setResetting(false);
      }
  };

  /** 云端没清干净，用户仍然要重置：这一次不再拦，能清多少算多少。 */
  const confirmResetAnyway = async () => {
      setResetting(true);
      try {
          setResetCloudFailure(null);
          await resetSystem({ force: true });
      } finally {
          setResetting(false);
      }
  };

  // 保存实时感知配置
  const handleSaveUserLocation = () => {
      try { saveUserLocationConfig(rtUserLocation); return true; }
      catch (error: any) { addToast(error?.message || '定位設定未儲存', 'error'); return false; }
  };
  const handleSaveRealtimeConfig = () => {
      if (rtUserHolidays.enabled && !rtUserHolidays.countryCode) { addToast('請選擇生活所在的國家／地區，或關閉節假日感知', 'error'); return; }
      if (!handleSaveUserLocation()) return;
      const updates = {
          weatherEnabled: rtWeatherEnabled,
          userHolidays: { ...rtUserHolidays, introChoice: rtUserHolidays.enabled ? 'configured' as const : 'declined' as const },
          weatherApiKey: rtWeatherKey,
          weatherFreeSource: rtWeatherFreeSource,
          // 跟隨定位時欄位空著不代表要清掉：沿用上次的城市，等定位更新。
          weatherCity: rtWeatherCity.trim() || (rtWeatherFollow ? realtimeConfig.weatherCity?.trim() || '' : ''),
          weatherCities: cleanCharacterWeatherCities(rtWeatherCities),
          weatherPlaceName: cleanWeatherPlaceName(rtWeatherPlaceName),
          weatherPlaceNames: cleanWeatherPlaceNames(rtWeatherPlaceNames),
          weatherFollowLocation: rtWeatherFollow,
          weatherAlerts: rtWeatherAlerts,
          newsEnabled: rtNewsEnabled,
          newsApiKey: rtNewsApiKey,
          ...(!sameHotNewsPlatforms(rtNewsPlatforms, resolveHotNewsPlatforms(realtimeConfig.newsPlatforms, realtimeConfig.newsPlatformsExplicit))
              ? { newsPlatforms: rtNewsPlatforms, newsPlatformsExplicit: true } : {}),
          notionEnabled: rtNotionEnabled,
          notionApiKey: rtNotionKey,
          notionDatabaseId: rtNotionDbId,
          notionNotesDatabaseId: rtNotionNotesDbId || undefined,
          feishuEnabled: rtFeishuEnabled,
          feishuAppId: rtFeishuAppId,
          feishuAppSecret: rtFeishuAppSecret,
          feishuBaseId: rtFeishuBaseId,
          feishuTableId: rtFeishuTableId,
          // iOS 包不带小红书：不写这两项，导入的小红书配置原样留在存储里（docs/ios-package.md）。
          ...(packageHas('xiaohongshu') ? {
          xhsEnabled: rtXhsEnabled,
          xhsMcpConfig: {
              enabled: rtXhsMcpEnabled,
              mode: rtXhsMode,
              serverUrl: rtXhsMode === 'lite' ? XHS_LITE_URL : rtXhsLocalUrl,
              cookie: rtXhsMode === 'lite' ? (rtXhsCookie.trim() || undefined) : undefined,
              platform: rtXhsMode === 'lite' ? rtXhsPlatform : undefined,
              loggedInNickname: rtXhsNickname || undefined,
              loggedInUserId: rtXhsUserId || undefined,
              userXsecToken: realtimeConfig.xhsMcpConfig?.userXsecToken,
          }
          } : {}),
      };
      updateRealtimeConfig(updates);
      for (const [id, own] of Object.entries(rtOwnWeather)) {
          const next = cleanOwnWeather(own);
          if (JSON.stringify(next) !== JSON.stringify(cleanOwnWeather(characters.find(c => c.id === id)?.ownWeather))) updateCharacter(id, { ownWeather: next });
      }
      setRtOwnWeather({});
      RealtimeContextManager.clearCache();
      const nextRealtimeConfig = { ...realtimeConfig, ...updates };
      // 云端凭据 + 按配置裁剪过的提示词一起刷，否则角色到点会照着旧提示词调已关掉的工具。
      syncAmsgToolConfigAndPrompts(nextRealtimeConfig, { characters, userProfile, groups });
      addToast('即時感知設定已儲存', 'success');
      setShowRealtimeModal(false);
      if (entry === 'location') floating?.close();
  };

  // 测试Notion连接
  const testNotionApi = async () => {
      const setRtTestStatus = (value: string) => setRtTestStatuses(previous => ({ ...previous, notion: value }));
      if (!rtNotionKey || !rtNotionDbId) {
          setRtTestStatus('請填寫 Notion API Key 和 Database ID');
          return;
      }
      setRtTestStatus('正在測試 Notion 連線...');
      try {
          const result = await NotionManager.testConnection(rtNotionKey, rtNotionDbId);
          trackEvent('测试 Notion 连接', { result: result.success ? 'ok' : 'failed' });
          setRtTestStatus(result.message);
      } catch (e: any) {
          trackEvent('测试 Notion 连接', { result: 'network-error' });
          setRtTestStatus(`網路錯誤：${e.message}`);
      }
  };

  // 测试飞书连接
  const testFeishuApi = async () => {
      const setRtTestStatus = (value: string) => setRtTestStatuses(previous => ({ ...previous, feishu: value }));
      if (!rtFeishuAppId || !rtFeishuAppSecret || !rtFeishuBaseId || !rtFeishuTableId) {
          setRtTestStatus('請填寫飛書 App ID、App Secret、多維表格 ID 和資料表 ID');
          return;
      }
      setRtTestStatus('正在測試飛書連線...');
      try {
          const result = await FeishuManager.testConnection(rtFeishuAppId, rtFeishuAppSecret, rtFeishuBaseId, rtFeishuTableId);
          trackEvent('测试飞书连接', { result: result.success ? 'ok' : 'failed' });
          setRtTestStatus(result.message);
      } catch (e: any) {
          trackEvent('测试飞书连接', { result: 'network-error' });
          setRtTestStatus(`網路錯誤：${e.message}`);
      }
  };

  // 测试小红书 Bridge 连接
  const testXhsMcp = async () => {
      const statusKey = rtXhsMode === 'lite' ? 'xhs-lite' : 'xhs-local';
      const setRtTestStatus = (value: string) => setRtTestStatuses(previous => ({ ...previous, [statusKey]: value }));
      const urlToUse = rtXhsMode === 'lite' ? XHS_LITE_URL : rtXhsLocalUrl;
      const cookieToUse = rtXhsMode === 'lite' ? (rtXhsCookie.trim() || undefined) : undefined;
      if (!urlToUse) {
          setRtTestStatus('請填寫伺服器 URL');
          return;
      }
      if (rtXhsMode === 'lite' && !cookieToUse) {
          setRtTestStatus('請先貼上小紅書 cookie');
          return;
      }
      setRtTestStatus('正在連線...');
      try {
          const result = await XhsMcpClient.testConnection(
              urlToUse,
              cookieToUse,
          );
          if (result.connected) {
              // 昵称 / 用户 ID / xsecToken 一律不带
              trackEvent('测试小红书桥接连接', { mode: rtXhsMode === 'lite' ? 'lite' : 'local', result: 'connected' });
              const toolCount = result.tools?.length || 0;
              const tokenInfo = result.xsecToken ? ' | xsecToken 已获取' : '';
              const platformInfo = result.platform ? ` | 平台: ${result.platform === 'rednote' ? 'RedNote' : '小红书'}` : '';
              const loginInfo = result.loggedIn
                  ? `${platformInfo} | ${result.nickname ? `账号: ${result.nickname}` : '已登录'}${result.userId ? ` (ID: ${result.userId})` : ''}${tokenInfo}`
                  : ' | 未登录，请检查 cookie 或登录小红书';
              setRtTestStatus(`連線成功! ${toolCount} 個功能可用${loginInfo}`);
              // 自动填充：只在用户未手动填写时覆盖
              if (result.nickname && !rtXhsNickname) setRtXhsNickname(result.nickname);
              if (result.userId && !rtXhsUserId) setRtXhsUserId(result.userId);
              setRtXhsPlatform(result.platform);
              const xhsUpdates = {
                  xhsMcpConfig: {
                      enabled: rtXhsMcpEnabled,
                      mode: rtXhsMode,
                      serverUrl: urlToUse,
                      cookie: cookieToUse,
                      platform: result.platform,
                      loggedInNickname: rtXhsNickname || result.nickname,
                      loggedInUserId: rtXhsUserId || result.userId,
                      userXsecToken: result.xsecToken,
                  }
              };
              updateRealtimeConfig(xhsUpdates);
              const nextConfig = { ...realtimeConfig, ...xhsUpdates };
              syncAmsgToolConfigAndPrompts(nextConfig, { characters, userProfile, groups });
          } else {
              trackEvent('测试小红书桥接连接', { mode: rtXhsMode === 'lite' ? 'lite' : 'local', result: 'failed' });
              setRtTestStatus(`連線失敗: ${result.error}`);
          }
      } catch (e: any) {
          trackEvent('测试小红书桥接连接', { mode: rtXhsMode === 'lite' ? 'lite' : 'local', result: 'network-error' });
          setRtTestStatus(`網路錯誤：${e.message}`);
      }
  };

  // 麦当劳 MCP: 改 token / 启用态即时落 localStorage 并同步主动消息 2.0 云端工具配置
  const handleMcdTokenChange = (v: string) => {
      setMcdTokenState(v);
      saveMcdToken(v);
      resetMcdSession();
      setMcdTestStatus('');
      scheduleMcpToolConfigSync(() => syncAmsgToolConfig(realtimeConfig));
  };
  const handleMcdEnabledChange = (v: boolean) => {
      setMcdEnabledState(v);
      saveMcdEnabled(v);
      if (!v) resetMcdSession();
      syncAmsgToolConfig(realtimeConfig);
  };
  const testMcdApi = async () => {
      if (!mcdToken.trim()) { setMcdTestStatus('請先填寫 MCP Token'); return; }
      setMcdTesting(true);
      setMcdTestStatus('正在連線麥當勞 MCP...');
      try {
          const r = await testMcdConnection();
          if (r.ok) {
              trackEvent('测试点单 MCP 连接', { provider: 'mcdonalds', result: 'ok' });
              const names = (r.tools || []).map(t => t.name).slice(0, 6).join(', ');
              setMcdTestStatus(`✅ ${r.message}${names ? `\n工具: ${names}${(r.tools || []).length > 6 ? ' ...' : ''}` : ''}`);
          } else {
              trackEvent('测试点单 MCP 连接', { provider: 'mcdonalds', result: 'failed' });
              setMcdTestStatus(`❌ ${r.message}`);
          }
      } catch (e: any) {
          trackEvent('测试点单 MCP 连接', { provider: 'mcdonalds', result: 'exception' });
          setMcdTestStatus(`❌ ${e?.message || String(e)}`);
      } finally {
          setMcdTesting(false);
      }
  };

  // 瑞幸 MCP (与麦当劳同构)
  const handleLuckinTokenChange = (v: string) => {
      setLuckinTokenState(v);
      saveLuckinToken(v);
      resetLuckinSession();
      setLuckinTestStatus('');
      scheduleMcpToolConfigSync(() => syncAmsgToolConfig(realtimeConfig));
  };
  const handleLuckinEnabledChange = (v: boolean) => {
      setLuckinEnabledState(v);
      saveLuckinEnabled(v);
      if (!v) resetLuckinSession();
      syncAmsgToolConfig(realtimeConfig);
  };
  const testLuckinApi = async () => {
      if (!luckinToken.trim()) { setLuckinTestStatus('請先填寫 MCP Token'); return; }
      setLuckinTesting(true);
      setLuckinTestStatus('正在連線瑞幸 MCP...');
      try {
          const r = await testLuckinConnection();
          if (r.ok) {
              trackEvent('测试点单 MCP 连接', { provider: 'luckin', result: 'ok' });
              const names = (r.tools || []).map(t => t.name).slice(0, 6).join(', ');
              setLuckinTestStatus(`✅ ${r.message}${names ? `\n工具: ${names}${(r.tools || []).length > 6 ? ' ...' : ''}` : ''}`);
          } else {
              trackEvent('测试点单 MCP 连接', { provider: 'luckin', result: 'failed' });
              setLuckinTestStatus(`❌ ${r.message}`);
          }
      } catch (e: any) {
          trackEvent('测试点单 MCP 连接', { provider: 'luckin', result: 'exception' });
          setLuckinTestStatus(`❌ ${e?.message || String(e)}`);
      } finally {
          setLuckinTesting(false);
      }
  };

  return (
    <div className="sully-system-ui h-full w-full bg-[#f3f4f8] flex flex-col font-light relative isolate">

      {/* GLOBAL PROGRESS OVERLAY */}
      {sysOperation.status === 'processing' && (
          <div className="absolute inset-0 z-50 bg-black/60 flex items-center justify-center animate-fade-in" data-statusbar-tone="light">
              {backupClockStart.current > 0 ? <BackupProgressDialog
                  startedAt={backupClockStart.current} message={sysOperation.message} progress={sysOperation.progress}
                  onCancel={exportController ? () => {
                      trackEvent('取消正在打包的本地备份');
                      exportController.abort();
                      setExportController(null);
                      addToast('正在停止匯出…', 'info');
                  } : undefined}
              /> : <div className="relative bg-white px-6 pt-10 pb-6 rounded-3xl shadow-2xl flex flex-col items-center gap-4 w-64">
                  <div className="w-12 h-12 border-4 border-slate-200 border-t-primary rounded-full animate-spin"></div>
                  <div className="text-sm font-bold text-slate-700 text-center leading-relaxed whitespace-pre-wrap break-words max-w-full">{sysOperation.message}</div>
                  {sysOperation.progress > 0 && (
                      <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div className="h-full bg-primary transition-all duration-300" style={{ width: `${sysOperation.progress}%` }}></div>
                      </div>
                  )}
                  {/* 手机系统会挂起离开太久的页面并中止写库，恢复和导出都会因此失败 */}
                  <div className="text-[10px] text-slate-400 text-center leading-relaxed">請停在這個頁面，離開太久會被系統中斷</div>
              </div>}
          </div>
      )}

      {/* Header */}
      {!floating && <div className="bg-[#fffefe] border-b border-slate-200 shrink-0 z-10 sticky top-0" style={{ paddingTop: 'var(--chrome-top)' }} {...(showSupport || amsgPage || showRealtimeModal || showUsage ? { inert: '' } : {})} aria-hidden={Boolean(showSupport || amsgPage || showRealtimeModal || showUsage) || undefined}>
        <div className="flex items-center px-4 py-3">
        <div className="flex items-center gap-2 w-full">
            <BackButton onClick={closeApp} className="text-slate-600" />
            <h1 className="text-xl font-medium text-slate-700 tracking-wide">系統設定</h1>
        </div>
        </div>
      </div>}

      <div className={floating ? 'flex-1 overflow-y-auto overscroll-contain p-2' : 'flex-1 overflow-y-auto p-5 space-y-6 no-scrollbar pb-20'} {...(showSupport || amsgPage || showRealtimeModal || showUsage ? { inert: '' } : {})} aria-hidden={Boolean(showSupport || amsgPage || showRealtimeModal || showUsage) || undefined}>

        {!floating && <NavigationBallSettings characters={characters} loadWorlds={() => DB.getWorlds()} />}
        {/* 外观救急入口统一放在设置顶部，无需进入已被错误 CSS 遮住的聊天或日记。 */}
        {(!entry || section === 'appearance') && <SettingsSection
            title="外觀急救"
            badge={hasJournalAppearanceOverride
                ? <span className="text-[9px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full font-bold shrink-0">日記美化已啟用</span>
                : undefined}
            icon={
                <div className="p-2 bg-amber-100/70 rounded-xl text-amber-700">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.7} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M11.42 15.17 17.25 21a2.12 2.12 0 0 0 3-3l-5.84-5.84M11.42 15.17l2.83-2.83M11.42 15.17l-4.68 4.68a2.121 2.121 0 0 1-3-3l6.59-6.59m4.08 1.9 2.83-2.83m0 0 1.5-1.5a2.121 2.121 0 0 0-3-3l-1.5 1.5m3 3-3-3m-3.91 3.91-4.95-4.95a2.121 2.121 0 0 0-3 3l4.95 4.95" /></svg>
                </div>
            }
        >
            <p className="text-xs text-slate-500 leading-relaxed">
                如果交換日記的自訂 CSS 把返回鍵、設定鍵遮住或變得無法點選，可以從這裡直接清除日記主題與 CSS，不影響日記內容。
            </p>
            <button
                type="button"
                disabled={!hasJournalAppearanceOverride}
                onClick={handleJournalAppearanceEmergencyReset}
                className="mt-3 w-full rounded-xl bg-amber-600 px-4 py-3 text-xs font-bold text-white shadow-sm transition active:scale-[.98] disabled:bg-slate-100 disabled:text-slate-400 disabled:shadow-none"
            >
                {hasJournalAppearanceOverride ? '重置交換日記美化' : '交換日記目前為原版'}
            </button>
            <div className="mt-4 border-t border-slate-100 pt-4">
                <p className="text-xs text-slate-500 leading-relaxed">聊天白框 CSS 導致介面異常、無法進入角色設定時，還原全域及全部角色的白框美化，其他聊天外觀設定不受影響。</p>
                <button type="button"
                    onClick={() => void resetAllChromeCss()}
                    className="mt-3 w-full rounded-xl bg-amber-600 px-4 py-3 text-xs font-bold text-white shadow-sm transition active:scale-[.98]">
                    一鍵還原全部聊天白框美化（救援）
                </button>
            </div>
            <div className="mt-4 border-t border-slate-100 pt-4">
                <p className="text-xs text-slate-500 leading-relaxed">在不同版本之間反覆匯入預設導致圖示錯亂時，把主題色、桌布、字型、應用圖示、桌面小元件、裝飾貼紙全部還原成最初始狀態。已儲存的外觀預設不會被刪除。</p>
                <button type="button" onClick={() => void handleAppearanceEmergencyReset()} disabled={resettingAppearance}
                    className="mt-3 w-full rounded-xl bg-amber-600 px-4 py-3 text-xs font-bold text-white shadow-sm transition active:scale-[.98] disabled:opacity-50">
                    {resettingAppearance ? '正在還原…' : '還原為初始外觀'}
                </button>
            </div>

        </SettingsSection>}
        
        {/* 数据备份区域 */}
        {(!entry || section === 'backup') && <SettingsSection
            // The localized heading must not control routing from reminders or rescue.
            title="備份與還原" focusSection="backup"
            onFocusRequest={() => setBackupTab('local')}
            icon={
                <div className="p-2 bg-blue-100 rounded-xl text-blue-600">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M20.25 6.375c0 2.278-3.694 4.125-8.25 4.125S3.75 8.653 3.75 6.375m16.5 0c0-2.278-3.694-4.125-8.25-4.125S3.75 4.097 3.75 6.375m16.5 0v11.25c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125V6.375m16.5 0v3.75m-16.5-3.75v3.75m16.5 0v3.75C20.25 16.153 16.556 18 12 18s-8.25-1.847-8.25-4.125v-3.75m16.5 0c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125" /></svg>
                </div>
            }
        >
            <SettingsTabs prefix="settings-backup" label="備份方式" selected={backupTab} onSelect={setBackupTab}
                tabs={[{ id: 'local', label: '本機檔案' }, { id: 'cloud', label: '雲端' }]}>
            {backupTab === 'local' ? <>
            {/* 自动备份目前只有 iOS 安装包有，见 docs/auto-backup.md */}
            {isAutoBackupSupported() && <AutoBackupSettings />}
            {listUserSpaces().length > 1 && <fieldset className="mb-4 p-3 bg-white border border-slate-200 rounded-xl"><legend className="text-xs font-bold">先選擇匯出範圍</legend><div role="radiogroup" aria-label="匯出範圍" className="mt-2 flex bg-slate-50 border border-slate-200 rounded-xl p-1 gap-1">{(['current', 'all'] as const).map(scope => <button key={scope} type="button" role="radio" aria-checked={exportUserScope === scope} onClick={() => setExportUserScope(scope)} className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all ${exportUserScope === scope ? 'bg-primary text-white shadow-sm' : 'text-slate-600 active:bg-white/60'}`}>{scope === 'current' ? '目前使用者' : '所有使用者'}</button>)}</div><p className="text-xs text-slate-400 mt-2">再選下方的匯出方式。共用素材只打包一次。</p></fieldset>}
            <BackupMissingAssetsNotice items={exportMissingAssets} />

            <div className="mb-3 flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3">
                <span className="min-w-0 flex-1 text-[11px] font-bold leading-relaxed text-slate-600">匯出檔案包含 API 金鑰</span>
                <Switch size="sm" aria-label="匯出檔案包含 API 金鑰" checked={exportApiKeys}
                    onChange={next => setExportApiKeys(updateBackupPreferences({ includeApiKeys: next }).includeApiKeys)} />
            </div>
            <div className="mb-3 flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3">
                <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-slate-600">
                    <span className="font-bold">匯出檔案包含主動訊息 2.0 的後端連線</span>
                    <span className="block text-slate-400">
                        換機時可用這份備份恢復後端網址、金鑰和原使用者身分。雲端備份會自動包含這些資料。
                        <span className="font-bold text-rose-500">請勿分享含後端連線的備份</span>
                        別人拿到檔案就能連上你的 Worker，也能解開裡面的聊天記錄。
                    </span>
                </span>
                <Switch size="sm" className="mt-0.5" aria-label="匯出檔案包含主動訊息 2.0 的後端連線" checked={exportBackendConnection}
                    onChange={next => setExportBackendConnection(updateBackupPreferences({ includeBackendConnection: next }).includeBackendConnection)} />
            </div>

            <p className="mb-3 text-[11px] leading-relaxed text-slate-400">文字與完整備份也包含定位設定（地圖金鑰、隱藏地點、可檢視的角色）、字幕設定和已匯入字型。請自行保管備份。裝置的即時位置不會匯出。</p>
            <div className="mb-3">
                <button onClick={() => handleExport('full')} className="w-full py-4 bg-primary rounded-xl text-xs font-bold text-white shadow-sm active:scale-95 transition-all flex flex-col items-center gap-2 relative overflow-hidden mb-3">
                    <div className="absolute top-0 right-0 px-1.5 py-0.5 bg-white/20 text-[9px] text-white rounded-bl-lg font-bold">完整</div>
                    <div className="p-2 bg-white/20 rounded-full"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5m8.25 3v6.75m0 0-3-3m3 3 3-3M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z" /></svg></div>
                    <span>整合匯出（文字＋媒體）</span>
                </button>
            </div>

            <p className="text-[10px] text-slate-400 px-1 mb-3 text-center">如果裝置空間或效能有限，可以分開匯出。</p>

            <div className="grid grid-cols-2 gap-3 mb-3">
                <button onClick={() => handleExport('text_only')} className="py-4 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-600 shadow-sm active:scale-95 transition-all flex flex-col items-center gap-2 relative overflow-hidden">
                    <div className="p-2 bg-slate-100 rounded-full text-slate-500"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" /></svg></div>
                    <span>純文字備份</span>
                </button>
                 <button onClick={() => handleExport('media_only')} className="py-4 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-600 shadow-sm active:scale-95 transition-all flex flex-col items-center gap-2">
                    <div className="p-2 bg-slate-100 rounded-full text-slate-500"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="m2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H3.75A1.5 1.5 0 0 0 2.25 6v12a1.5 1.5 0 0 0 1.5 1.5Zm10.5-11.25h.008v.008h-.008V8.25Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z" /></svg></div>
                    <span>媒體與美化素材</span>
                </button>
            </div>

            <div className="grid grid-cols-1 gap-3 mb-4">
                 <button type="button" data-amsg-backup-restore onClick={() => importInputRef.current?.click()} className="py-4 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-600 shadow-sm active:scale-95 transition-all flex flex-col items-center gap-2 cursor-pointer">
                    <div className="p-2 bg-slate-100 rounded-full text-slate-500"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" /></svg></div>
                    <span>匯入備份（.zip／.json）</span>
                </button>
                <input type="file" ref={importInputRef} className="hidden" accept=".json,.zip" onChange={handleImport} />
                <button onClick={() => independentImportInputRef.current?.click()} className="py-4 px-3 bg-slate-100 rounded-xl text-xs font-bold text-slate-600 active:scale-95 transition-all">
                    從其他網址或 App 匯入為獨立使用者
                    <span className="block mt-2 text-[11px] font-normal leading-relaxed">建議使用整合備份。會新增使用者，並保留聊天、記憶和素材。共用目前的系統設定，但主動訊息和離開後訊息要重新開啟。</span>
                </button>
                <input type="file" ref={independentImportInputRef} aria-label="匯入獨立使用者備份" className="hidden" accept=".json,.zip" onChange={event => handleImport(event, true)} />
            </div>

            <p className="text-[10px] text-slate-400 px-1 mb-4 leading-relaxed">
                • <b>整合匯出</b>: {listUserSpaces().length > 1 ? '匯出所選使用者的文字、圖片與使用中的模型。共用檔案只保留一份。' : '一次匯出文字與圖片。VRM 或 Live2D 模型請用下方的獨立備份。'}<br/>
                • <b>純文字備份</b>: 包含聊天記錄、角色設定和劇情資料，不含圖片。<br/>
                • <b>媒體與美化素材</b>: 匯出相簿、表情包、聊天圖片、頭像、主題泡泡、桌布、圖示及外觀設定。<br/>
                • <b>活動與嗶嗶</b>: 純文字或整合備份含萬聖節收集、裝扮、恐龍箱庭、嗶嗶文字與設定、串門子和秘密記錄。圖片在媒體或整合備份裡；補匯入媒體不會覆蓋文字或活動進度。<br/>
                • <b>裝扮與搭配</b>: 整合或媒體備份含桌面主題、聊天裝扮、收藏的搭配、舊泡泡和素材，並保留來源權限{IS_IOS_PACKAGE ? '和角色搭配' : '、角色搭配與投稿更新連結'}。純文字備份無法完整還原美化。<br/>
                {!IS_IOS_PACKAGE && <>• <b>作者換機</b>: 整合備份也含 Repo 狀態、美化偏好與引導記錄。若開啟「記住作者身分」，也會帶上作者程式碼和密碼。匯入不會自動登入或投稿。<br/></>}
                • <b>語音範圍</b>: 整合或媒體備份只含已收藏的語音，以及 Live2D 開機或觸碰時使用的語音。未收藏的聊天或通話錄音不會匯出。<br/>
                • 也可匯入舊版 JSON 備份。
            </p>

            <div data-testid="avatar-model-backup-section" className="mb-5 border-y border-slate-100 py-4">
                <div className="mb-2 flex items-center justify-between gap-3">
                    <div>
                        <h3 className="text-xs font-bold text-slate-700">視訊模型 · 獨立備份</h3>
                        <p className="mt-0.5 text-[10px] text-slate-400">{listUserSpaces().length > 1 ? '也能獨立備份目前使用者的 VRM 或 Live2D' : '一般備份不會包含 VRM 或 Live2D 模型'}</p>
                    </div>
                    <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-500">
                        {avatarModelInventory
                            ? `${avatarModelInventory.availableCount} 個 · ${formatBackupBytes(avatarModelInventory.totalBytes)}`
                            : '正在掃描…'}
                    </span>
                </div>

                {avatarModelInventory && avatarModelInventory.models.length > 0 && (
                    <div className="mb-3 divide-y divide-slate-100 border-y border-slate-100">
                        {avatarModelInventory.models.map(model => (
                            <div key={model.characterId} className="flex items-center justify-between gap-3 py-2">
                                <div className="min-w-0">
                                    <p className="truncate text-[11px] font-semibold text-slate-600">{model.characterName}</p>
                                    <p className="truncate text-[9px] uppercase tracking-wide text-slate-400">{model.format} · {model.fileName}</p>
                                </div>
                                <span className={`shrink-0 text-[10px] font-medium ${model.available ? 'text-emerald-500' : 'text-rose-500'}`}>
                                    {model.available ? formatBackupBytes(model.byteLength) : '找不到檔案'}
                                </span>
                            </div>
                        ))}
                    </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                    <button
                        type="button"
                        onClick={handleAvatarModelExport}
                        disabled={avatarModelBackupBusy || !avatarModelInventory?.availableCount}
                        className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-3 text-xs font-bold text-white transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="h-4 w-4"><path strokeLinecap="round" strokeLinejoin="round" d="M12 16.5V3.75m0 0 4.5 4.5M12 3.75l-4.5 4.5M3.75 15v4.125c0 .621.504 1.125 1.125 1.125h14.25c.621 0 1.125-.504 1.125-1.125V15" /></svg>
                        匯出模型備份
                    </button>
                    <button
                        type="button"
                        onClick={() => avatarModelBackupInputRef.current?.click()}
                        disabled={avatarModelBackupBusy}
                        className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-slate-100 px-3 text-xs font-bold text-slate-600 transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="h-4 w-4"><path strokeLinecap="round" strokeLinejoin="round" d="M12 7.5v12m0 0 4.5-4.5M12 19.5 7.5 15M3.75 9V4.875c0-.621.504-1.125 1.125-1.125h14.25c.621 0 1.125.504 1.125 1.125V9" /></svg>
                        依順序匯入
                    </button>
                    <input
                        ref={avatarModelBackupInputRef}
                        type="file"
                        accept=".zip,application/zip"
                        multiple
                        className="hidden"
                        onChange={handleAvatarModelImport}
                    />
                </div>

                {avatarModelBackupProgress && (
                    <div className="mt-3" aria-live="polite">
                        <div className="mb-1.5 flex items-center justify-between gap-3 text-[10px] text-primary">
                            <span className="truncate">{avatarModelBackupProgress.label}</span>
                            <span className="shrink-0 font-bold">
                                {Math.min(100, Math.round((avatarModelBackupProgress.done / Math.max(1, avatarModelBackupProgress.total)) * 100))}%
                            </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                            <div
                                className="h-full rounded-full bg-primary transition-[width] duration-200"
                                style={{ width: `${Math.min(100, Math.round((avatarModelBackupProgress.done / Math.max(1, avatarModelBackupProgress.total)) * 100))}%` }}
                            />
                        </div>
                    </div>
                )}

                <p className="mt-3 text-[10px] leading-relaxed text-slate-400">
                    一個 ZIP 可以包含多個角色模型。先匯入上方的一般備份，再匯入模型備份。一次選多個會依選擇順序處理。
                </p>
                {avatarModelInventory && avatarModelInventory.missingCount > 0 && (
                    <p className="mt-2 text-[10px] leading-relaxed text-rose-500">
                        有 {avatarModelInventory.missingCount} 個角色的模型檔案遺失。要匯出，請先重新匯入模型。
                    </p>
                )}
            </div>
            </> : <>
            {!cloudBackupConfig.enabled ? (
                <div className="space-y-3 py-2">
                    <p className="text-[11px] text-slate-400 leading-relaxed text-center">
                        備份到自己的雲端，換裝置時可以還原。<br/>
                        大檔案建議用 <b>GitHub</b>（會分段上傳）。
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                        <button
                            onClick={() => { trackEvent('连接云端备份服务商', { provider: 'github' }); setShowGithubModal(true); }}
                            className="py-3 px-2 bg-primary text-white rounded-xl text-xs font-bold shadow-sm active:scale-95 transition-all flex flex-col items-center gap-1.5 relative"
                        >
                            <span className="absolute top-1 right-1.5 text-[8px] bg-white/25 text-white px-1.5 py-0.5 rounded-full font-bold">建議</span>
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5"><path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.203 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0022 12.017C22 6.484 17.522 2 12 2z" /></svg>
                            <span>GitHub</span>
                            <span className="text-[9px] text-white/75 font-normal">大檔案會分段上傳</span>
                        </button>
                        <button
                            onClick={() => { trackEvent('连接云端备份服务商', { provider: 'webdav' }); setShowCloudModal(true); }}
                            className="py-3 px-2 bg-slate-100 text-slate-600 rounded-xl text-xs font-bold active:scale-95 transition-all flex flex-col items-center gap-1.5"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15a4.5 4.5 0 004.5 4.5H18a3.75 3.75 0 001.332-7.257 3 3 0 00-3.758-3.848 5.25 5.25 0 00-10.233 2.33A4.502 4.502 0 002.25 15z" /></svg>
                            <span>WebDAV</span>
                            <span className="text-[9px] text-slate-400 font-normal">WebDAV 伺服器或 NAS</span>
                        </button>
                    </div>
                </div>
            ) : (
                <div className="space-y-3">
                    <div className={`flex items-center justify-between rounded-xl px-3 py-2 bg-slate-100`}>
                        <div className="flex items-center gap-2">
                            <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
                            <span className="text-[11px] text-slate-600 font-medium">
                                已連線 · {cloudBackupConfig.provider === 'github'
                                    ? `GitHub${cloudBackupConfig.githubOwner ? ` (@${cloudBackupConfig.githubOwner})` : ''}`
                                    : 'WebDAV'}
                            </span>
                        </div>
                        <button
                            onClick={() => cloudBackupConfig.provider === 'github' ? setShowGithubModal(true) : setShowCloudModal(true)}
                            className="text-[10px] font-medium text-primary"
                        >
                            修改設定
                        </button>
                    </div>

                    {/* Quick link to the GitHub releases page so the user knows
                        where their backups physically live and can browse /
                        delete them on github.com directly if they want. */}
                    {cloudBackupConfig.provider === 'github' && cloudBackupConfig.githubOwner && (
                        <a
                            href={`https://github.com/${cloudBackupConfig.githubOwner}/${cloudBackupConfig.githubRepo || 'sully-backup'}/releases`}
                            target="_blank" rel="noopener noreferrer"
                            className="block text-center text-[10px] text-slate-500 hover:text-slate-800 underline-offset-2 hover:underline transition-colors"
                        >
                            🔗 在 GitHub 檢視備份 (github.com/{cloudBackupConfig.githubOwner}/{cloudBackupConfig.githubRepo || 'sully-backup'}/releases) ↗
                        </a>
                    )}

                    {/* Switch-provider hint — shown to existing users so the
                        new GitHub option is discoverable from the connected
                        state, not only on the first-time setup screen. If the
                        other provider was previously configured, the click is
                        a one-shot flip; old credentials and backups stay put. */}
                    {cloudBackupConfig.provider !== 'github' ? (
                        <>
                            <button
                                onClick={switchToGithub}
                                className="w-full py-2 bg-slate-100 text-slate-600 rounded-xl text-[11px] font-bold active:scale-95 transition-all flex items-center justify-center gap-2"
                            >
                                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-3.5 h-3.5"><path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.203 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0022 12.017C22 6.484 17.522 2 12 2z" /></svg>
                                <span>{cloudBackupConfig.githubToken ? '切換到 GitHub' : '改用 GitHub 備份（大檔案會分段上傳）'}</span>
                            </button>
                            <p className="text-[10px] text-slate-400 text-center">
                                WebDAV 裡的舊備份不會變更。可以隨時切回。
                            </p>
                        </>
                    ) : (
                        <button
                            onClick={switchToWebDAV}
                            className="w-full py-1.5 text-[10px] text-slate-400 hover:text-primary transition-colors"
                        >
                            {cloudBackupConfig.webdavUrl ? '切換回 WebDAV →' : '改用 WebDAV 備份 →'}
                        </button>
                    )}
                    {cloudBackupConfig.lastBackupTime && (
                        <p className="text-[10px] text-slate-400 text-center">
                            上次備份： {new Date(cloudBackupConfig.lastBackupTime).toLocaleString('zh-TW')}
                            {cloudBackupConfig.lastBackupSize && ` (${(cloudBackupConfig.lastBackupSize / 1024 / 1024).toFixed(1)} MB)`}
                        </p>
                    )}

                    <p className="text-[11px] leading-relaxed text-slate-500" data-cloud-backup-amsg-note>
                        個人雲端備份會包含主動訊息 2.0 的後端連線、全域開關、角色設定及定位設定，不必另行勾選。換裝置後，需重新允許通知和定位。請自行保管備份。
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                        <button
                            onClick={() => handleCloudBackup('text_only')}
                            className="py-3 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-600 shadow-sm active:scale-95 transition-all flex flex-col items-center gap-1"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4 text-slate-500"><path strokeLinecap="round" strokeLinejoin="round" d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z" /></svg>
                            <span>備份到雲端</span>
                            <span className="text-[9px] text-slate-400">（純文字）</span>
                        </button>
                        <button
                            onClick={() => handleCloudBackup('full')}
                            className="py-3 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-600 shadow-sm active:scale-95 transition-all flex flex-col items-center gap-1"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4 text-slate-500"><path strokeLinecap="round" strokeLinejoin="round" d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z" /></svg>
                            <span>備份到雲端</span>
                            <span className="text-[9px] text-slate-400">（完整）</span>
                        </button>
                    </div>

                    <button
                        onClick={handleOpenCloudRestore}
                        className="w-full py-3 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-600 shadow-sm active:scale-95 transition-all flex items-center justify-center gap-2"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4 text-slate-500"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9.75v6.75m0 0l-3-3m3 3l3-3m-8.25 6a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z" /></svg>
                        從雲端還原
                    </button>
                </div>
            )}

            <p className="text-[10px] text-slate-400 px-1 mt-3 mb-4 leading-relaxed">
                備份存在你自己的 WebDAV 或 GitHub 帳號。糯米不會另存一份。
                網頁版的 WebDAV 和 GitHub 因瀏覽器的跨來源限制需要轉接。GitHub 的轉接會先取得你的同意。
            </p>
            </>}
            </SettingsTabs>
            {/* 以下本地、云端共用：存储用量入口、网页缓存、提醒与维护。存储用量面板在「使用情况」页，悬浮球浮窗里也从这一行打开 */}
            <button type="button" onClick={() => openUsage('备份与恢复')} className="mb-4 w-full p-3.5 bg-white border border-slate-200 rounded-xl flex items-center justify-between gap-2 text-left">
                <span className="text-xs font-bold text-slate-600">儲存空間用量</span>
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" /></svg>
            </button>
            <WebCacheControl />
            {/* 备份提醒频率：糯米机数据只在本机，隔 N 天没导出会弹一次提醒 */}
            <div className="mb-4 p-3.5 bg-white border border-slate-200 rounded-xl">
                <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-bold text-slate-600">備份提醒頻率</span>
                    <span className="text-xs font-bold text-primary">每 {backupReminderDays} 天</span>
                </div>
                <input
                    type="range"
                    min={BACKUP_REMINDER_MIN_DAYS}
                    max={BACKUP_REMINDER_MAX_DAYS}
                    step={1}
                    value={backupReminderDays}
                    onChange={e => {
                        const v = parseInt(e.target.value, 10);
                        setBackupReminderDays(v);
                        setBackupReminderIntervalDays(v);
                    }}
                    className="w-full accent-primary"
                />
                <div className="flex justify-between text-[9px] text-slate-400 mt-1 px-0.5">
                    <span>{BACKUP_REMINDER_MIN_DAYS} 天</span>
                    <span>{BACKUP_REMINDER_MAX_DAYS} 天</span>
                </div>
                <p className="text-[10px] text-slate-400 mt-2 leading-relaxed">
                    超過這個天數沒匯出備份，就會提醒一次。
                    {backupDaysAgo == null
                        ? ' 你還沒匯出過備份。建議先留一份。'
                        : ` 上次備份是在 ${backupDaysAgo} 天前。`}
                </p>
            </div>

            <button onClick={handleCleanupResidue} disabled={isCleaningResidue} className="w-full py-3 mb-2 bg-slate-100 text-slate-600 rounded-xl text-xs font-bold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-50">
                {isCleaningResidue ? '正在掃描…' : '清理剩餘的表情包'}
            </button>
            <p className="text-[10px] text-slate-400 px-1 mb-4 leading-relaxed">
                清理已刪除角色留下的表情包。它們不會出現在私聊的表情面板，但可能出現在群聊。先掃描列出結果，你確認後才會刪除。
            </p>

            <button onClick={() => setShowResetConfirm(true)} className="w-full py-3 bg-red-50 border border-red-100 text-red-500 rounded-xl text-xs font-bold flex items-center justify-center gap-2">
                重設系統（回到初始設定）
            </button>
        </SettingsSection>}


        {/* AI 连接设置区域 */}
        {(!entry || section === 'api') && <SettingsSection
            title="API 設定"
            focusSection="api"
            onServiceFocus={(target, provider) => {
                setApiTab(target === 'video' ? 'video' : 'vision');
                if (provider && Object.hasOwn(COMPANION_VIDEO_PROVIDERS, provider)) setVideoFocus(provider as CompanionVideoProvider);
            }}
            sectionProps={{ 'data-guide': 'api' }}
            icon={
                <div className="p-2 bg-emerald-100/50 rounded-xl text-emerald-600">
                   <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244" />
                    </svg>
                </div>
            }
            onFocusRequest={detail => setApiTab(detail === 'logs' ? 'logs' : 'chat')}
        >
            <SettingsTabs prefix="settings-api" label="API 類型" selected={apiTab} onSelect={setApiTab}
                tabs={[{ id: 'chat', label: '對話' }, { id: 'vision', label: '圖片辨識' }, { id: 'video', label: '影片理解' }, { id: 'decision', label: '決策模型' }, { id: 'logs', label: 'API 呼叫記錄' }]}>
            {apiTab === 'chat' ? (
              <div className="api-connection-compact">
                <ApiSlotEditor
                  slotName="主对话"
                  allowFollow={false}
                  showCreatePresetHeaderButton
                  source="设置页"
                  value={pickDialogueApi(apiConfig)}
                  onCommit={(next) => {
                    if (!next) return;
                    commitApiConfig({
                      ...next,
                      presetId: next.presetId,
                      presetFp: next.presetFp,
                    });
                  }}
                  helperText="選擇預設後立即生效。修改預設會一併更新所有使用該預設的地方。"
                  meta={{ appId: 'settings', appName: '設定' }}
                />
                <DemoModelRow />
                <p className="text-xs text-slate-500 leading-relaxed break-words pl-1">
                  使用獨立模型的角色：{characters.filter(c => c.dialogueApi).map(c => c.name).join('、') || '目前沒有'}
                </p>
              </div>
            ) : apiTab === 'video' ? <div data-companion-video><CompanionVideoSettings key={videoFocus} initialProvider={videoFocus} api={apiConfig}
              saveVideoApi={config => updateApiConfig(videoProfilePatch(apiConfig, config))}/></div> : apiTab === 'decision' ? <DecisionModelSettings /> : apiTab === 'logs' ? <ApiCallLogModal embedded isOpen onClose={() => setApiTab('chat')} /> : (
              <div data-vision-settings className="api-connection-compact">
                <div className="rounded-2xl border border-slate-200 bg-white p-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-slate-600">使用獨立的圖片辨識 API
                        {/* 接入状态放面板里，不进页签名：页签栏一行放不下会把右边的页签挤出屏幕 */}
                        <span className={`ml-2 text-[10px] font-normal ${isVisionApiReady(apiConfig.visionApi) ? 'text-emerald-600' : 'text-slate-400'}`}>{isVisionApiReady(apiConfig.visionApi) ? '已啟用' : '未啟用'}</span>
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1 leading-relaxed">
                        適合 DeepSeek 等無法直接讀取圖片的主模型。
                      </p>
                    </div>
                    <Switch aria-label="使用獨立的圖片辨識 API" checked={localVisionEnabled} onChange={() => handleToggleVisionApi()} />
                  </div>
                </div>

                <p className="text-[10px] text-slate-400 leading-relaxed px-1">
                  開啟後，每張聊天圖片會先由這裡的模型辨識一次，再將結果寫成
                  <span className="font-semibold text-slate-600">「圖片說明」</span>
                  交給主 API。之後聊天或重新產生會沿用辨識結果，不會再次計費。關閉時會照原本的方式傳送圖片。
                </p>

                <div className={localVisionEnabled ? 'opacity-100' : 'opacity-60'}>
                  <ApiSlotEditor
                    slotName="独立识图"
                    allowFollow={false}
                    source="设置页"
                    value={apiConfig.visionApi ? pickDialogueApi(apiConfig.visionApi) : { baseUrl: '', apiKey: '', model: '' }}
                    onCommit={(next) => {
                      if (!next) return;
                      setLocalVisionEnabled(true);
                      updateApiConfig({
                        visionApi: {
                          enabled: true,
                          apiType: next.apiType,
                          baseUrl: next.baseUrl,
                          apiKey: next.apiKey,
                          model: next.model,
                          stream: next.stream,
                          presetId: next.presetId,
                          presetFp: next.presetFp,
                        },
                      });
                      setVisionStatusMsg('圖片辨識 API 已儲存並啟用');
                      setTimeout(() => setVisionStatusMsg(''), 2200);
                    }}
                    customTestRunner={async (slot) => {
                      const description = await describeImageWithVisionApi(
                        VISION_API_TEST_IMAGE_DATA_URL,
                        {
                          enabled: true,
                          apiType: slot.apiType,
                          baseUrl: slot.baseUrl,
                          apiKey: slot.apiKey,
                          model: slot.model,
                          stream: slot.stream,
                        },
                        { appId: 'settings', appName: '设置', purpose: '测试连接' },
                      );
                      trackEvent('测试识图 API', { result: '成功' });
                      return `圖片辨識成功：${description.slice(0, 80)}`;
                    }}
                    helperText="測試連線會送出一張內建的小圖，確認模型能辨識圖片。"
                    meta={{ appId: 'settings', appName: '設定' }}
                  />
                </div>
                {visionStatusMsg && (
                  <div className="text-[11px] text-center text-primary bg-primary/10 px-3 py-2 rounded-xl">{visionStatusMsg}</div>
                )}
              </div>
            )}
            </SettingsTabs>
        </SettingsSection>}

        {/* 语音与写歌 — 非 LLM 类 API，不会跟随预设切换 */}
        {(!entry || section === 'audio') && <SettingsSection
            title="語音與寫歌"
            focusSection="audio"
            onServiceFocus={(_, provider) => {
                setVoiceTab('voice');
                setVoiceFocus({ provider: provider === 'minimax' || provider === 'fishaudio' || provider === 'elevenlabs' ? provider : undefined });
            }}
            icon={
                <div className="p-2 bg-amber-100/50 rounded-xl text-amber-600">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 9V4.5M9 9H4.5M9 9 3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5 5.25 5.25" />
                    </svg>
                </div>
            }
        >
            <p className="text-[11px] text-slate-400 mb-4 leading-relaxed pl-1">
                語音 / 寫歌等非 LLM 類 API。這些設定 <span className="font-semibold text-slate-500">不會隨預設切換</span>，通常只設定一次。
            </p>

            <SettingsTabs prefix="settings-voice" label="語音與寫歌" selected={voiceTab} onSelect={setVoiceTab}
                tabs={[{ id: 'voice', label: '語音' }, { id: 'song', label: '寫歌' }]}>
            <div className="space-y-4">
                {voiceTab === 'voice' ? <>
                <div data-role-voice/><VoiceProviderCards requested={voiceFocus} selected={localTtsProvider} onSelect={selectTtsProvider} panels={{
                    fishaudio: (
                        <div className="group">
                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">魚聲 Fish Audio Key</label>
                            <ApiSecretInput name="fish-api-key" value={localFishKey} onApply={next => { setLocalFishKey(next); commitOtherApisNow({ fishAudioApiKey: next }); }} placeholder="Fish Audio API Key（在 fish.audio 控制台取得）" className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono focus:bg-white transition-all" />
                            <p className="text-[11px] text-slate-400 mt-1 pl-1">在 <a href="https://fish.audio/zh-CN/developers/" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline font-semibold">fish.audio 開發者頁</a> 取得 Key。角色音色在「角色 → 語音」裡填 reference_id。靜態網頁環境會在合成時透過網路 Worker 轉送 Key 與待合成文字，專案不主動留存。</p>

                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-3 mb-1.5 block pl-1">魚聲模型</label>
                            <select
                                value={localFishModel}
                                onChange={(e) => selectFishModel(e.target.value)}
                                className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-3 py-2.5 text-sm focus:bg-white transition-all"
                            >
                                <option value="s3-pro-free">s3-pro-free —— 免費（同款模型 $0，測試/個人首選）</option>
                                <option value="s3-pro">s3-pro —— 付費，最新一代，延遲更低</option>
                                <option value="s2.1-pro">s2.1-pro —— 上一代付費版</option>
                                <option value="s2-pro">s2-pro —— 上一代，支援多位說話者與自然語言控制</option>
                                <option value="s1">s1 —— 舊版，(圓括號) 情緒標籤</option>
                            </select>
                            <p className="text-[11px] text-slate-400 mt-1 pl-1">
                                {localFishModel.endsWith('-free')
                                    ? '免費版：和付費版同一個模型、$0，但首次出聲速度及同時處理多個請求的穩定性不保證，適合自用測試。選了立即生效。'
                                    : '切換立即生效。角色也可在「角色 → 語音」另外指定模型（留空則用這裡的全域預設）。'}
                            </p>
                            {isFishS3Model(localFishModel) && (
                                <div className="mt-3 flex items-center justify-between gap-3 pl-1">
                                    <div>
                                        <div className="text-sm font-medium text-slate-700">S3 表演指引</div>
                                        <p className="text-[11px] text-slate-400 mt-0.5">角色改用自由描述的語氣指示和區域語氣標籤，合成時原樣保留</p>
                                    </div>
                                    <Switch aria-label="S3 表演指引" checked={apiConfig.fishS3Directions !== false} onChange={next => {
                                        updateApiConfig(buildOtherApiConfig({ fishS3Directions: next }));
                                        trackEvent('切换鱼声S3表演指引', { 状态: next ? '开' : '关' });
                                    }} />
                                </div>
                            )}
                            <div className="mt-3">{renderVoicePrompt('fishaudio', '魚聲語音提示詞', '調整聊天和電話使用魚聲時的說話方式。',
                                localVoicePromptFish, setLocalVoicePromptFish,
                                fishS3DirectionsActive({ ...apiConfig, fishAudioModel: localFishModel }) ? FISH_S3_VOICE_ACTING_GUIDE : FISH_VOICE_ACTING_GUIDE)}</div>
                        </div>
                    ),
                    minimax: (
                        <>
                            <div className="group">
                                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">MiniMax 伺服器</label>
                                <div className="flex bg-white/50 border border-slate-200/60 rounded-xl p-1 gap-1">
                                    <button
                                        type="button"
                                        onClick={() => { setLocalMiniMaxRegion('domestic'); commitOtherApisNow({ minimaxRegion: 'domestic' }); }}
                                        className={`flex-1 py-2 rounded-lg text-sm font-semibold transition-all ${localMiniMaxRegion === 'domestic' ? 'bg-primary text-white shadow-sm' : 'text-slate-600 active:bg-white/60'}`}
                                    >
                                        中國站
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => { setLocalMiniMaxRegion('overseas'); commitOtherApisNow({ minimaxRegion: 'overseas' }); }}
                                        className={`flex-1 py-2 rounded-lg text-sm font-semibold transition-all ${localMiniMaxRegion === 'overseas' ? 'bg-primary text-white shadow-sm' : 'text-slate-600 active:bg-white/60'}`}
                                    >
                                        海外
                                    </button>
                                </div>
                                <p className="text-[11px] text-slate-400 mt-1 pl-1">
                                    {localMiniMaxRegion === 'overseas'
                                        ? '海外站（api.minimax.io）— 請使用海外帳號簽發的 Key。'
                                        : '國服（api.minimaxi.com）— 預設，適配國內帳號。'}
                                </p>
                            </div>

                            <div className="group">
                                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">MiniMax Key (可選)</label>
                                <ApiSecretInput name="minimax-api-secret" value={localMiniMaxKey} onApply={next => { setLocalMiniMaxKey(next); commitOtherApisNow({ minimaxApiKey: next }); }} placeholder="MiniMax API Secret（可留空）" className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono font-normal focus:bg-white transition-all" />
                                <p className="text-[11px] text-slate-400 mt-1 pl-1">填一次，MiniMax 聽寫、角色語音和同地區的同行官方影片介面都可使用。影片填了專用 Key 時優先用專用 Key。</p>
                            </div>

                            <div className="group">
                                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">MiniMax Group ID (可選)</label>
                                <ApiInput type="text" value={localMiniMaxGroupId} onChange={(e) => { setLocalMiniMaxGroupId(e.target.value); scheduleOtherApisAutoSave({ minimaxGroupId: e.target.value }); }} onBlur={() => commitOtherApisNow()} placeholder="group_id（部分帳號/模型需要）" className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono font-normal focus:bg-white transition-all" />
                                <p className="text-[11px] text-slate-400 mt-1 pl-1">如控制檯給了 group_id，請填這裡；會透傳到 TTS 請求體和代理日誌。</p>
                            </div>
                            {renderVoicePrompt('minimax', 'MiniMax 語音提示詞', '調整聊天和電話使用 MiniMax 時的說話方式。',
                                localVoicePromptMinimax, setLocalVoicePromptMinimax, VOICE_ACTING_GUIDE)}
                        </>
                    ),
                    elevenlabs: (
                        <div className="group">
                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">ElevenLabs API Key</label>
                            <ApiSecretInput
                                name="elevenlabs-api-key"
                                value={localElevenLabsKey}
                                onApply={next => { setLocalElevenLabsKey(next); commitOtherApisNow({ elevenLabsApiKey: next }); }}
                                placeholder="ElevenLabs API Key"
                                className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono focus:bg-white transition-all"
                            />
                            <p className="text-[11px] text-slate-400 mt-1 pl-1">
                                在 <a href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline font-semibold">ElevenLabs API Keys</a> 建立。聽寫和角色語音共用此 Key，同時使用時請授權語音轉文字和文字轉語音。角色音色在「角色 → 語音」填寫 Voice ID。網頁端合成經專案代理轉貼，不寫入服務端儲存。
                            </p>

                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-3 mb-1.5 block pl-1">ElevenLabs 模型</label>
                            <select
                                value={localElevenLabsModel}
                                onChange={(e) => selectElevenLabsModel(e.target.value)}
                                className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-3 py-2.5 text-sm focus:bg-white transition-all"
                            >
                                {ELEVENLABS_MODEL_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                            </select>
                            <p className="text-[11px] text-slate-400 mt-1 pl-1">
                                預設推薦 v4，音質與表現力優先；v4 Turbo 生成更快。兩者都支援情緒、音效、節奏等 Audio Tags，內建語音指南隨模型切換；已有自訂指南會保留。
                            </p>
                            {isElevenLabsV4Model(localElevenLabsModel) && (
                                <p className="text-[11px] text-slate-500 mt-2 pl-1">
                                    v4 只支援穩定度與相似度；角色語速、風格強度、Speaker Boost 和 SSML 不生效，請用 Audio Tags 控制節奏與表演。目前播放需等待整段音訊生成完成；跨語言時會採用目標語言的自然發音。
                                </p>
                            )}

                            <div className="mt-3 rounded-xl border border-slate-200/60 bg-white/35 px-3 py-2">
                                <button type="button" aria-expanded={elevenAdvancedOpen} onClick={() => setElevenAdvancedOpen(open => !open)} className="w-full flex items-center gap-1.5 text-left text-[11px] font-semibold text-slate-500 select-none">
                                    聲音參數（高階）
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" aria-hidden="true" className={`w-3 h-3 text-slate-300 shrink-0 transition-transform ${elevenAdvancedOpen ? 'rotate-180' : ''}`}><path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>
                                </button>
                                {elevenAdvancedOpen && <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {([
                                        ['稳定度', localElevenLabsStability, setLocalElevenLabsStability],
                                        ['相似度', localElevenLabsSimilarityBoost, setLocalElevenLabsSimilarityBoost],
                                        ['风格强度', localElevenLabsStyle, setLocalElevenLabsStyle],
                                    ] as const).filter(([label]) => !isElevenLabsV4Model(localElevenLabsModel) || label !== '风格强度').map(([label, value, setter]) => (
                                        <label key={label} className="text-[11px] text-slate-500">
                                            <span className="flex justify-between mb-1"><span>{label}</span><span className="font-mono">{value.toFixed(2)}</span></span>
                                            <input
                                                type="range"
                                                min="0"
                                                max="1"
                                                step="0.05"
                                                value={value}
                                                onChange={(e) => { setter(Number(e.target.value)); scheduleOtherApisAutoSave(); }}
                                                onMouseUp={() => commitOtherApisNow()}
                                                onTouchEnd={() => commitOtherApisNow()}
                                                className="w-full accent-primary"
                                            />
                                        </label>
                                    ))}
                                    {!isElevenLabsV4Model(localElevenLabsModel) && <div className="flex items-center justify-between gap-3 text-[11px] text-slate-500 sm:col-span-2">
                                        <span>Speaker Boost（更貼近原音色，可能增加少量延遲）</span>
                                        <Switch size="sm" aria-label="Speaker Boost" checked={localElevenLabsUseSpeakerBoost}
                                            onChange={next => { setLocalElevenLabsUseSpeakerBoost(next); commitOtherApisNow({ elevenLabsUseSpeakerBoost: next }); }} />
                                    </div>}
                                </div>}
                            </div>
                            <div className="mt-3">{renderVoicePrompt('elevenlabs', 'ElevenLabs 語音提示詞', '調整聊天和電話使用 ElevenLabs 時的說話方式。內建提示詞會隨模型切換。',
                                localVoicePromptElevenLabs, setLocalVoicePromptElevenLabs, getElevenLabsVoiceActingGuide(localElevenLabsModel))}</div>
                        </div>
                    ),
                }} />

                {/* 通话语音转文字（你开口说话 → 转文字）三选一 —— 可与角色发声平台自由搭配，填了 Key 才能选对应平台 */}
                <div className="group rounded-2xl border border-slate-200/70 bg-slate-50/60 p-3">
                    <label className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-0.5 block">語音轉文字 · 通話麥克風</label>
                    <p className="text-[11px] text-slate-400 mb-2.5">
                        先到上方的「設定」填好 Key，再選語音辨識服務。你的麥克風和角色語音可以使用不同服務。
                    </p>
                    <div data-stt-settings/><div data-doubao-stt className="mb-3">
                        <DoubaoSpeechSettings form={doubaoSpeech} save={config => {
                            const provider = config.apiKey ? 'doubao' : localSttProvider === 'doubao' ? 'browser' : localSttProvider;
                            setLocalSttProvider(provider);
                            commitOtherApisNow({ companionStt: config, sttProvider: provider });
                            doubaoSpeech.reset();
                            addToast(config.apiKey ? '已儲存，電話和同行都會使用豆包語音辨識' : '已移除豆包語音 Key', 'success');
                        }}/>
                    </div>
                    <div className="space-y-2">
                        {STT_PROVIDER_OPTIONS.map((opt) => {
                            const { label, desc, keyHint } = STT_SETTINGS_COPY[opt.id];
                            const configured = isSttProviderConfigured(opt.id, draftSttLookupConfig);
                            const resolvedCurrent = resolveSttProvider(draftSttLookupConfig);
                            const active = resolvedCurrent === opt.id;
                            return (
                                <button
                                    key={opt.id}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => selectSttProvider(opt.id)}
                                    className={`w-full flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-all ${
                                        active
                                            ? 'border-primary bg-primary/5 shadow-sm'
                                            : configured
                                                ? 'border-slate-200 bg-white/70 active:bg-white'
                                                : 'border-slate-200/60 bg-slate-100/60 opacity-65'
                                    }`}
                                >
                                    <span className={`shrink-0 w-4 h-4 rounded-full border-2 flex items-center justify-center ${active ? 'border-primary' : 'border-slate-300'}`}>
                                        {active && <span className="w-2 h-2 rounded-full bg-primary" />}
                                    </span>
                                    <span className="flex-1 min-w-0">
                                        <span className={`text-sm font-semibold ${active ? 'text-primary' : configured ? 'text-slate-700' : 'text-slate-500'}`}>
                                            {label}
                                        </span>
                                        <span className="block text-[11px] text-slate-400 mt-0.5">
                                            {configured ? desc : `${desc}（${keyHint}）`}
                                        </span>
                                    </span>
                                    {active ? (
                                        <span className="text-[10px] font-bold text-primary shrink-0">使用中</span>
                                    ) : !configured ? (
                                        <span className="text-[10px] font-medium text-slate-400 shrink-0">未填 Key</span>
                                    ) : null}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {renderVoicePrompt('dateVoice', '見面（約會）語音提示詞', '所有引擎共用這份見面指南。留空時按當前引擎和模型使用內建模板。',
                    localVoicePromptDate, setLocalVoicePromptDate, getDateVoiceGuide(localTtsProvider, localElevenLabsModel))}

                </> : <>
                <div className="group">
                    <div className="flex items-center justify-between mb-1.5 pl-1">
                        <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">寫歌 · Replicate Token (可選)</label>
                        <button
                            type="button"
                            onClick={() => setShowAceStepGuide(v => !v)}
                            className="text-[10px] font-semibold text-rose-500 hover:text-rose-600 active:scale-95 transition-all flex items-center gap-1"
                        >
                            {showAceStepGuide ? '收起' : '怎麼拿？'}
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className={`w-3 h-3 transition-transform ${showAceStepGuide ? 'rotate-180' : ''}`}>
                                <path fillRule="evenodd" d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
                            </svg>
                        </button>
                    </div>
                    <ApiSecretInput name="ace-step-api-token" value={localAceStepKey} onApply={next => { setLocalAceStepKey(next); commitOtherApisNow({ aceStepApiKey: next }); }} placeholder="r8_xxx（寫歌 App 調 ACE-Step 出整首歌用）" className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono focus:bg-white transition-all" />
                    <p className="text-[11px] text-slate-400 mt-1 pl-1">填寫後，寫歌 App 的歌詞頁就能一鍵呼叫 ACE-Step，生成含真人歌聲的完整歌曲（約 ¥0.1/首）。生成時，Token、歌詞與風格參數會透過網路 Worker 轉送給 Replicate，專案不會主動留存。</p>

                    {showAceStepGuide && (
                        <div className="mt-3 rounded-2xl overflow-hidden border border-rose-200/60 bg-gradient-to-br from-rose-50 via-orange-50 to-amber-50 shadow-sm animate-slide-down">
                            <div className="px-4 pt-3.5 pb-2 flex items-center gap-2 border-b border-rose-200/40">
                                <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-rose-500 to-orange-500 text-white flex items-center justify-center text-base shadow-sm shadow-rose-500/30">🎤</div>
                                <div className="flex-1">
                                    <div className="text-[12px] font-bold text-stone-700">2 步搞定 Replicate Token</div>
                                    <div className="text-[10px] text-stone-500">讓 ACE-Step 幫你把歌唱出來</div>
                                </div>
                            </div>
                            <div className="px-4 py-3 space-y-2.5">
                                <div className="flex gap-2.5">
                                    <span className="shrink-0 w-5 h-5 rounded-full bg-rose-500 text-white text-[11px] font-bold flex items-center justify-center mt-0.5">1</span>
                                    <div className="flex-1 min-w-0">
                                        <div className="text-[12px] text-stone-700 font-medium">註冊 Replicate 帳號</div>
                                        <p className="text-[11px] text-stone-500 leading-relaxed mt-0.5">用 GitHub 一鍵登入最快。不用驗證電子郵件。</p>
                                        <a
                                            href="https://replicate.com/signin"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 mt-1.5 text-[11px] font-semibold text-rose-600 hover:text-rose-700 active:scale-95 transition-all px-2 py-1 rounded-lg bg-white/70 border border-rose-200/50"
                                        >
                                            開啟註冊頁
                                        </a>
                                    </div>
                                </div>
                                <div className="flex gap-2.5">
                                    <span className="shrink-0 w-5 h-5 rounded-full bg-orange-500 text-white text-[11px] font-bold flex items-center justify-center mt-0.5">2</span>
                                    <div className="flex-1 min-w-0">
                                        <div className="text-[12px] text-stone-700 font-medium">複製 API Token</div>
                                        <p className="text-[11px] text-stone-500 leading-relaxed mt-0.5">登入後開啟 Account → API Tokens，複製以 <span className="font-mono text-rose-600">r8_</span> 開頭的那一串。</p>
                                        <a
                                            href="https://replicate.com/account/api-tokens"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 mt-1.5 text-[11px] font-semibold text-orange-600 hover:text-orange-700 active:scale-95 transition-all px-2 py-1 rounded-lg bg-white/70 border border-orange-200/50"
                                        >
                                            開啟 Token 頁
                                        </a>
                                    </div>
                                </div>
                                <div className="mt-2 pt-2.5 border-t border-rose-200/40 flex gap-2 items-start">
                                    <span className="text-rose-500 text-sm leading-none mt-0.5">💡</span>
                                    <p className="text-[11px] text-stone-500 leading-relaxed">
                                        貼到上方欄位就會自動儲存。到寫歌 App 開啟一首歌的預覽頁，再點底部的「AI 出歌」。
                                    </p>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
                </>}
            </div>
            </SettingsTabs>

            <div className="mt-4 text-[11px] text-slate-400 pl-1 flex items-center justify-between">
                <span>語音與寫歌各項修改自動儲存生效</span>
                {otherStatusMsg && <span className="text-emerald-600 font-semibold">{otherStatusMsg}</span>}
            </div>
        </SettingsSection>}

        {/* 扩展连接：实时感知（天气、热点等真实世界信息）和 MCP（外部工具服务器）都是把外部信息接进对话，合在一张卡片里用页签切换 */}
        {(!entry || section === 'extensions') && <SettingsSection
            title="擴充套件連線"
            icon={
                <div className="p-2 bg-violet-100/50 rounded-xl text-violet-600">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0 1 12 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 0 1 3 12c0-1.605.42-3.113 1.157-4.418" />
                    </svg>
                </div>
            }
        >
            <SettingsTabs prefix="settings-extension" label="擴充套件連線" selected={extensionTab} onSelect={setExtensionTab}
                tabs={[{ id: 'realtime', label: '即時感知' }, { id: 'mcp', label: 'MCP' }]}>
            {extensionTab === 'realtime' ? <>
            <p className="text-xs text-slate-500 mb-3 leading-relaxed">
                讓角色知道天氣、新聞、時間和你同意分享的位置。
            </p>

            {/* 图标和实时感知页里各项的线性图标保持一致；开启态统一用主题色 */}
            <div className={`grid ${packageHas('xiaohongshu') ? 'grid-cols-5' : 'grid-cols-4'} gap-2 text-center`}>
                {([
                    { label: '天氣', on: realtimeConfig.weatherEnabled, Icon: Sun },
                    { label: '新聞', on: realtimeConfig.newsEnabled, Icon: Newspaper },
                    { label: 'Notion', on: realtimeConfig.notionEnabled, Icon: NotePencil },
                    { label: '飛書', on: realtimeConfig.feishuEnabled, Icon: Notebook },
                    ...(packageHas('xiaohongshu') ? [{ label: '小紅書', on: realtimeConfig.xhsEnabled, Icon: Book }] : []),
                ]).map(({ label, on, Icon }) => (
                    <div key={label} className={`py-3 rounded-xl text-xs font-bold ${on ? 'bg-primary/10 text-primary' : 'bg-slate-50 text-slate-400'}`}>
                        <Icon size={20} weight={on ? 'fill' : 'regular'} className="mx-auto mb-1" />
                        {label}
                    </div>
                ))}
            </div>
            <button onClick={() => { trackEvent('打开实时感知配置'); setRtUserLocationPage('location'); setShowRealtimeModal(true); }} className="mt-4 w-full py-3 bg-primary text-white rounded-xl text-xs font-bold active:scale-95 transition-transform">
                設定即時感知
            </button>
            </> : <>
            <p className="text-xs text-slate-500 leading-relaxed">
                連線標準 MCP 伺服器，讓聊天可以呼叫資料庫、搜尋、筆記或智慧家居等工具。
            </p>
            <p className="text-[10px] text-slate-400 mt-2 leading-relaxed border-l-2 border-slate-200 pl-2">
                需要自行準備 Streamable HTTP 服務；不設定不會影響內建 Sully、記憶或普通聊天。
            </p>
            {(() => {
                const list = loadMcpServers();
                if (!list.length) return null;
                const on = list.filter(s => s.enabled && s.tools?.length);
                const toolCount = on.reduce((n, s) => n + (s.tools?.length || 0), 0);
                return (
                    <p className="text-[10px] text-slate-400 mt-2">
                        已設定 {list.length} 個伺服器 · {on.length} 個啟用中{toolCount ? ` · 共 ${toolCount} 個工具` : ''}
                    </p>
                );
            })()}
            <div className="mt-4 flex gap-2">
                <button
                    onClick={() => { trackEvent('打开「MCP 是什么」说明弹窗'); setShowMcpHelp(true); }}
                    className="flex-1 py-3 rounded-xl bg-slate-100 text-xs font-bold text-slate-600 active:scale-95 transition-transform"
                >MCP 是什麼？</button>
                <button onClick={() => { trackEvent('打开MCP工具服务器配置'); setShowMcpModal(true); }} className="flex-1 py-3 bg-primary text-white rounded-xl text-xs font-bold active:scale-95 transition-transform">
                    管理伺服器
                </button>
            </div>
            </>}
            </SettingsTabs>
        </SettingsSection>}

        {!floating && <>
        <button type="button" className="amsg-settings-entry" onClick={() => openUsage('设置')}>
            <span className="amsg-entry-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M10.5 6a7.5 7.5 0 1 0 7.5 7.5h-7.5V6Z" /><path strokeLinecap="round" strokeLinejoin="round" d="M13.5 10.5H21A7.5 7.5 0 0 0 13.5 3v7.5Z" /></svg></span>
            <span className="min-w-0 flex-1 text-left text-sm font-semibold text-slate-600 tracking-wider">使用狀況</span>
            <svg className="amsg-entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" /></svg>
        </button>

        <ActiveMsgSettingsEntry onOpen={openAmsgPage} connected={Boolean(amsgGlobalConfig?.initializedAt && amsgGlobalConfig.workerUrl?.trim())} enabled={amsgGlobalConfig?.workerUrl?.trim() ? isAmsg2GloballyEnabled(amsgGlobalConfig) : undefined} cronPaused={amsgCloudCronPaused} toggling={amsgGlobalToggling} onToggle={next => void handleToggleAmsg2Global(next)} />

        <LineSettingsEntry onOpen={() => { setLineChannelSummary(loadLineChannel()); setLinePage(true); }} configured={Boolean(lineChannelSummary.workerUrl.trim() && lineChannelSummary.token.trim() && lineChannelSummary.characterId)} enabled={lineChannelSummary.enabled} />


        {/* 自定义网络代理 — 刻意低调的高级入口。默认折叠，不主动指引基本发现不了。
            普通用户无需配置：默认走作者部署的公共 Worker，所有功能开箱即用。 */}
        {!showProxyConfig ? (
            <button
                onClick={() => setShowProxyConfig(true)}
                className="w-full text-center text-[10px] text-slate-300 hover:text-slate-400 py-1 transition-colors"
            >
                · 自訂網路代理 ·
            </button>
        ) : (
            <section ref={proxyConfigSectionRef} className="scroll-mt-4 bg-white/60 rounded-2xl p-4 border border-slate-100">
                <div className="flex items-center justify-between mb-2">
                    <h2 className="text-xs font-semibold text-slate-500">自訂網路代理 (Worker)</h2>
                    <button onClick={() => { setShowProxyConfig(false); setProxyWorkerInput(getProxyWorkerUrl()); }} className="text-[10px] text-slate-400">收起</button>
                </div>

                <div className="text-[10px] text-slate-500 bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-2 mb-3 leading-relaxed">
                    <b>一般無需修改這裡。</b>預設地址負責靜態網頁環境中需要跨域轉貼的連線功能；
                    GitHub 備份仍預設直連，只有你在備份設定中主動開啟中轉後才會使用 Worker。
                    如果你部署了自己的 <b>worker/index.js</b>，可以在這裡換成自己的例項。
                </div>

                <div className="mb-3 rounded-xl border border-sky-100 bg-sky-50/80 px-3 py-2.5 text-[10px] leading-relaxed text-sky-900">
                    <p className="mb-1.5 font-bold">部署自己的 Worker</p>
                    <ol className="space-y-1">
                        <li><b>1.</b> 在 Cloudflare 控制檯進入 Workers &amp; Pages，新增一個 Worker。</li>
                        <li><b>2.</b> 開啟並複製完整的 <a href={PROXY_WORKER_SOURCE_URL} target="_blank" rel="noreferrer" className="font-bold underline underline-offset-2">worker/index.js 原始碼</a>，替換編輯器裡的預設程式碼，然後部署。</li>
                        <li><b>3.</b> 複製部署得到的 <b>https://xxx.workers.dev</b> 地址，貼上到下方並儲存。</li>
                    </ol>
                </div>

                <ApiInput
                    type="text"
                    value={proxyWorkerInput}
                    onChange={(e) => setProxyWorkerInput(e.target.value)}
                    placeholder={DEFAULT_PROXY_WORKER}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-200 mb-2"
                />

                <div className="grid grid-cols-2 gap-2">
                    <button onClick={handleResetProxyWorker} className="py-2 bg-slate-100 rounded-xl text-[11px] font-bold text-slate-500 active:scale-95 transition-transform">
                        恢復預設
                    </button>
                    <button onClick={handleSaveProxyWorker} className="py-2 bg-primary rounded-xl text-[11px] font-bold text-white active:scale-95 transition-transform">
                        儲存
                    </button>
                </div>

                <p className="text-[10px] text-slate-400 px-1 mt-2 leading-relaxed">
                    只填到域名（如 <b>{DEFAULT_PROXY_WORKER}</b>），不要帶 /search、/webdav、/api 等路徑。
                    連線搜尋 / 備份代理 / Notion / 飛書 / 點單 / 網頁抓取{packageHas('xiaohongshu') ? ' / 小紅書 Lite' : ''} / 音樂 都會切到這裡填的 Worker。
                    （音樂播放器裡還留了一個獨立地址框，單獨填了就以那個為準。）
                </p>
            </section>
        )}

        <SettingsSection
            title="應用鎖"
            icon={
                <div className="p-2 bg-slate-100/60 rounded-xl text-slate-500">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z" /></svg>
                </div>
            }
        >
            <AppLockSettingsSection />
        </SettingsSection>

        {/* 连续使用提醒只在 iOS 安装包里有，见 docs/in-use-notices.md */}
        {IS_IOS_PACKAGE && <SettingsSection
            title="使用提醒"
            icon={
                <div className="p-2 bg-slate-100/60 rounded-xl text-slate-500">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
                </div>
            }
        >
            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <span className="text-sm font-bold text-slate-600">連續使用提醒</span>
                    <p className="text-xs text-slate-500 leading-relaxed mt-1">連續使用每滿 2 小時提醒一次</p>
                </div>
                <Switch aria-label="連續使用提醒" checked={usageReminderOn} onChange={next => {
                    setUsageReminderOn(next);
                    setUsageReminderEnabled(next);
                }} />
            </div>
        </SettingsSection>}

        {/* ───────── 使用统计 ─────────
            只在配了统计环境变量的构建里显示。自部署实例本来就一个统计请求都不发，
            给个关不掉也没东西可关的开关只会更让人犯嘀咕。 */}
        {isAnalyticsConfigured() && (
        <SettingsSection
            title="使用統計"
            icon={
                <div className="p-2 bg-slate-100/60 rounded-xl text-slate-500">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z" />
                    </svg>
                </div>
            }
        >
            <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-bold text-slate-600">參與使用統計</span>
                    <Switch aria-label="參與使用統計" checked={analyticsEnabled} onChange={next => {
                        setAnalyticsEnabledState(next);
                        setAnalyticsEnabled(next);
                    }} />
                </div>
                <p className="text-xs text-slate-500 leading-relaxed">
                    只數「哪個頁面被開啟了、哪個功能被用了一次」，以及記憶條數 / 角色數落在哪個區間。
                    網頁版另外會記你這台裝置開啟頁面花了多久（瀏覽器自己測的毫秒數），安裝包不記這一項。
                    不碰你和角色的任何對話、記憶、設定，不碰你輸入的任何文字，不碰 API 和 MCP 設定。
                </p>
                <p className="text-xs text-slate-500 leading-relaxed">
                    SullyOS·糯米機 的功能已經多到我們自己也掃不完，但「哪些真的有人用、大家設定時卡在哪一步」
                    基本靠猜。留著這個開關開著能幫我們看清這些，好把精力放在有人用的地方。
                    不想參與就關掉，功能一點不受影響。
                </p>
                <p className="text-[10px] text-slate-400 leading-relaxed">
                    開了 Do Not Track 的話，不用動這個開關也會自動跳過。
                    關掉之後當場就不再發，下次啟動起也不會再連統計伺服器。想自己核實的話，用網頁版按 F12 開啟 Network 面板，
                    每一個請求裝了什麼都在{IS_IOS_PACKAGE ? '這台裝置上' : '你自己的瀏覽器裡'}；安裝包發的是同一套事件。
                </p>
            </div>
        </SettingsSection>
        )}

        <SettingsSection
            title="關於"
            icon={
                <div className="p-2 bg-slate-100/60 rounded-xl text-slate-500">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z" /></svg>
                </div>
            }
        >
            <LegalAboutLinks />
            {IS_IOS_PACKAGE && <DevDebugAboutRow />}
        </SettingsSection>

        {/* 打赏入口放在设置卡片之后，免得把应用锁、关于这些设置项隔开 */}
        {packageHas('tipping') && <SullySupportEntry ref={supportEntryRef} onOpen={() => { trackEvent('打开打赏 Sully', { 入口: '设置' }); setSupportLanding(undefined); setShowSupport(true); }} />}

        <VersionInfo />
        </>}

      </div>

      {showSupport && packageHas('tipping') && <React.Suspense fallback={
          <section className="sully-support support-page" aria-label="打賞 Sully" onKeyDown={event => {
              if (event.key === 'Escape') { event.stopPropagation(); setShowSupport(false); }
          }}><div className="support-loading"><header className="support-header"><button autoFocus className="header-back" type="button" onClick={() => setShowSupport(false)} aria-label="返回設定"><SupportIcon name="back" /></button><h1>打賞 Sully</h1><span /></header><p role="status">貓貓正在準備小票…</p></div></section>
      }><SullySupportPage key={supportLanding} initialReport={supportLanding === 'report'} initialPayment={supportLanding === 'payment'} characterGroups={characterGroups} characters={characters} userProfile={userProfile} onClose={() => setShowSupport(false)} /></React.Suspense>}

      {/* Cloud Config Modal */}
      {/* 取消和保存放进弹窗底栏，替掉通用弹窗自带的「关闭」，避免两个退出入口叠在一起 */}
      <Modal isOpen={showCloudModal} title="雲端備份設定" onClose={() => setShowCloudModal(false)} footer={<>
          <button onClick={() => setShowCloudModal(false)} className="flex-1 py-3 bg-slate-100 rounded-2xl text-xs font-bold text-slate-600 active:scale-95 transition-transform">取消</button>
          <button onClick={handleSaveCloudConfig} disabled={!cbUrl || !cbUsername || !cbPassword} className="flex-1 py-3 bg-primary rounded-2xl text-xs font-bold text-white disabled:opacity-40 active:scale-95 transition-transform">儲存設定</button>
      </>}>
          <div className="space-y-4 p-1">
              <div className="bg-rose-50 border border-rose-200 rounded-xl p-3">
                  <p className="text-[10px] text-rose-700 leading-relaxed">
                      <b>連線提醒</b><br/>
                      若所在地的網路無法直接連上 InfiniCloud，註冊和同步備份都可能失敗。請先確認網路能連到該服務。
                  </p>
              </div>
              <div className="bg-sky-50 rounded-xl p-3">
                  <p className="text-[10px] text-sky-700 leading-relaxed">
                      <b>InfiniCloud 設定步驟：</b><br/>
                      1. 註冊 <a href="https://infini-cloud.net/" target="_blank" rel="noopener noreferrer" className="text-primary underline font-bold">infini-cloud.net ↗</a>（須驗證電子郵件）<br/>
                      2. 登入後 <b>My Page</b> 最底 → 勾選 <b>Turn on Apps Connection</b><br/>
                      3. 頂端 <b>Apps</b> → 複製 <b>WebDAV URL</b> / <b>Connection ID</b> / <b>Apps Password</b><br/>
                      4. 使用者名稱填 <b>Connection ID</b>（不是電子郵件），密碼填 <b>Apps Password</b>
                  </p>
              </div>
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <p className="text-[10px] text-amber-800 leading-relaxed">
                      <b>⚠️ Apps Password 不是登入密碼</b><br/>
                      <b>Apps Password</b> 是 <b>Apps</b> 頁面上，位於 <b>WebDAV URL</b>、<b>Connection ID</b> <b>下方</b>的應用程式專用密碼。請貼到下方的「密碼」欄；使用帳號登入密碼會出現 401。
                  </p>
              </div>
              <div>
                  <label className="text-[11px] text-slate-500 font-medium mb-1 block">WebDAV 網址</label>
                  <ApiInput type="url" value={cbUrl} onChange={(e) => setCbUrl(e.target.value)} placeholder="https://xxx.infini-cloud.net/dav/" className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 focus:border-primary focus:ring-1 focus:ring-primary/30 outline-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                  <div>
                      <label className="text-[11px] text-slate-500 font-medium mb-1 block">使用者名稱</label>
                      <ApiInput type="text" value={cbUsername} onChange={(e) => setCbUsername(e.target.value)} placeholder="電子郵件或使用者名稱" className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 focus:border-primary focus:ring-1 focus:ring-primary/30 outline-none" />
                  </div>
                  <div>
                      <label className="text-[11px] text-slate-500 font-medium mb-1 block">密碼</label>
                      <ApiSecretInput value={cbPassword} onApply={next => setCbPassword(next)} placeholder="應用程式專用密碼" className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 focus:border-primary focus:ring-1 focus:ring-primary/30 outline-none" />
                  </div>
              </div>
              <div>
                  <label className="text-[11px] text-slate-500 font-medium mb-1 block">備份資料夾</label>
                  <ApiInput type="text" value={cbPath} onChange={(e) => setCbPath(e.target.value)} placeholder="/SullyBackup/" className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 focus:border-primary focus:ring-1 focus:ring-primary/30 outline-none" />
              </div>
              <button onClick={handleTestCloudConnection} disabled={cloudTesting || !cbUrl || !cbUsername || !cbPassword} className="w-full py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-slate-600 disabled:opacity-40">
                  {cloudTesting ? '測試中…' : '測試連線'}
              </button>
              {cloudTestResult && (
                  <p className={`text-[11px] text-center font-medium ${cloudTestResult.startsWith('✓') ? 'text-green-600' : 'text-red-500'}`}>{cloudTestResult}</p>
              )}
              {cloudBackupConfig.enabled && (
                  <button onClick={() => { trackEvent('关闭云端备份', { provider: cloudBackupConfig.provider === 'github' ? 'github' : 'webdav' }); updateCloudBackupConfig({ enabled: false }); setShowCloudModal(false); addToast('雲端備份已關閉', 'info'); }} className="w-full py-2 text-[11px] text-red-400 font-medium">關閉雲端備份</button>
              )}
          </div>
      </Modal>

      {/* GitHub Backup Modal — minimum-input flow: paste a token, we figure
          out owner via /user and auto-create a private 'sully-backup' repo. */}
      {/* 底栏只留一个「关闭」出口；已连接时旁边放断开 */}
      <Modal isOpen={showGithubModal} title="GitHub 備份" onClose={() => setShowGithubModal(false)} footer={<>
          {cloudBackupConfig.enabled && cloudBackupConfig.provider === 'github' && (
              <button onClick={handleDisableCloud} className="flex-1 py-3 bg-red-50 text-red-500 rounded-2xl text-xs font-bold active:scale-95 transition-transform">中斷 GitHub 連線</button>
          )}
          <button onClick={() => setShowGithubModal(false)} className="flex-1 py-3 bg-slate-100 rounded-2xl text-xs font-bold text-slate-600 active:scale-95 transition-transform">關閉</button>
      </>}>
          <div className="space-y-4 p-1">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
                  <p className="text-[11px] text-slate-700 leading-relaxed">
                      <b>連線到 GitHub：</b><br/>
                      ① 點下方按鈕到 GitHub 建立 Token<br/>
                      ② 複製 Token，回來貼到下方欄位<br/>
                      ③ 點 <b>測試並連線</b>。糯米會建立私有儲存庫 <code className="bg-white px-1 rounded">{ghRepo || 'sully-backup'}</code>
                  </p>
                  <p className="text-[10px] text-slate-500 leading-relaxed border-t border-slate-200 pt-2">
                      <b>連線成功不代表一定能上傳。</b> GitHub 網頁、帳號 API 和 ZIP 附件上傳分別使用
                      <code className="mx-0.5 bg-white px-1 rounded">github.com</code>、
                      <code className="mx-0.5 bg-white px-1 rounded">api.github.com</code>、
                      <code className="mx-0.5 bg-white px-1 rounded">uploads.github.com</code>。
                      {IS_IOS_PACKAGE ? '網路或代理可能只能連到其中一個網址，因此其他功能正常時仍可能上傳失敗。' : '網路、代理或 iOS 主畫面版可能只連得到其中一個網址，因此能進入網頁仍可能上傳失敗。'}
                  </p>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <p className="text-[10px] text-amber-800 leading-relaxed">
                      <b>⚠️ GitHub 頁面上的有效期限：</b><br/>
                      把 <b>Expiration</b>（有效期限）下拉選單 <b>可選較長的有效期限</b>，到期再重新設定。
                      Token 到期後，備份會出現 401。<br/>
                      Note（備註）已填好「Sully 備份」；<b>repo</b> 權限已勾選，
                      請到頁面最下方點綠色的 <b>Generate token</b> 即可。
                  </p>
              </div>

              <a
                  href="https://github.com/settings/tokens/new?scopes=repo&description=Sully%20%E5%A4%87%E4%BB%BD"
                  target="_blank" rel="noopener noreferrer"
                  onClick={() => trackEvent('跳去 GitHub 创建 Token')}
                  className="block w-full py-3 bg-slate-100 text-slate-600 rounded-xl text-xs font-bold text-center active:scale-95 transition-all"
              >
                  ① 前往 GitHub 建立 Token ↗
              </a>

              <div>
                  <label className="text-[11px] text-slate-500 font-medium mb-1 block">② Personal Access Token</label>
                  <ApiSecretInput
                      value={ghToken}
                      onApply={next => setGhToken(next)}
                      placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                      className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-mono focus:border-slate-500 focus:ring-1 focus:ring-slate-300 outline-none"
                  />
                  <p className="text-[10px] text-slate-400 mt-1 leading-relaxed">
                      Token 存在本機設定中。GitHub 預設直接連線。網頁版的上傳和下載需要開啟下方「進階選項」的 App 內轉接，因為 GitHub 附件伺服器不允許網頁直接傳輸。若開啟後仍無法傳輸，請確認網路能連上轉接服務。
                      只有你開啟轉接後，Token 才會隨請求經過所選的 Worker。糯米不會主動留存。
                  </p>
              </div>

              <button
                  onClick={handleTestGithub}
                  disabled={ghTesting || !ghToken.trim()}
                  className="w-full py-3 bg-primary text-white rounded-xl text-xs font-bold shadow-sm active:scale-95 transition-all disabled:opacity-40"
              >
                  {ghTesting ? '連線中…' : '③ 測試並連線'}
              </button>
              {ghTestResult && (
                  <p className={`text-[11px] text-center font-medium ${ghTestResult.startsWith('✓') ? 'text-green-600' : 'text-red-500'}`}>
                      {ghTestResult}
                  </p>
              )}
              {ghTestResult.startsWith('✓') && cloudBackupConfig.githubOwner && (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 space-y-1.5">
                      <p className="text-[11px] text-emerald-800 font-medium">
                          備份會上傳到：
                      </p>
                      <a
                          href={`https://github.com/${cloudBackupConfig.githubOwner}/${cloudBackupConfig.githubRepo || 'sully-backup'}/releases`}
                          target="_blank" rel="noopener noreferrer"
                          className="block text-[10px] text-emerald-700 font-mono break-all underline hover:text-emerald-900"
                      >
                          github.com/{cloudBackupConfig.githubOwner}/{cloudBackupConfig.githubRepo || 'sully-backup'}/releases ↗
                      </a>
                      <p className="text-[10px] text-emerald-700 leading-relaxed">
                          每次備份會建立一個附時間的 Release。可到這裡檢視或刪除舊備份。
                      </p>
                  </div>
              )}

              <button
                  onClick={() => { if (!ghShowAdvanced) trackEvent('展开 GitHub 高级选项'); setGhShowAdvanced(v => !v); }}
                  className="w-full text-[10px] text-slate-400 underline-offset-2 hover:underline"
              >
                  {ghShowAdvanced ? '收合進階選項 ▲' : '進階選項 ▼'}
              </button>
              {ghShowAdvanced && (
                  <div className="space-y-3 bg-slate-50 rounded-xl p-3">
                      <div>
                          <label className="text-[11px] text-slate-500 font-medium mb-1 block">備份儲存庫名稱</label>
                          <ApiInput
                              type="text"
                              value={ghRepo}
                              onChange={(e) => setGhRepo(e.target.value)}
                              placeholder="sully-backup"
                              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-mono focus:border-slate-500 outline-none"
                          />
                          <p className="text-[10px] text-slate-400 mt-1">若不存在，會自動建立私有儲存庫。</p>
                      </div>
                      <div className="flex items-center justify-between gap-3 text-[11px] text-slate-600">
                          <span>App 內的 Cloudflare 轉接（與裝置代理設定不同）</span>
                          <Switch size="sm" aria-label="App 內的 Cloudflare 轉接" checked={ghUseProxy} onChange={next => handleGithubProxyToggle(next)} />
                      </div>
                      <p className="text-[10px] text-slate-500 leading-relaxed">
                          <b>{`目前的連線方式：${IS_IOS_PACKAGE ? 'App' : '瀏覽器'} → ${ghUseProxy ? 'Cloudflare Worker → GitHub。' : '直接連線到 GitHub。'}`}</b>
                          開關會立即儲存，不必重新連線。裝置代理不一定會轉接
                          <code className="mx-0.5 bg-white px-1 rounded">uploads.github.com</code>。App 內轉接是另一種連線方式，也可能受網路限制。
                      </p>
                      <p className="text-[10px] text-slate-400 leading-relaxed">
                          轉接只負責傳輸，備份仍放在你的 GitHub 私有儲存庫。糯米不會另存 Token 或備份檔案。
                          超過 32 MB 會分段上傳，全部上傳後才會發布。
                      </p>
                  </div>
              )}

          </div>
      </Modal>

      {/* Cloud Restore Modal */}
      <Modal
          isOpen={ghRelayAsk}
          title="需要開啟 App 內轉接"
          onClose={declineGithubRelay}
          footer={
              <div className="flex gap-2 w-full">
                  <button onClick={declineGithubRelay} className="flex-1 py-3 bg-slate-100 text-slate-600 font-bold rounded-2xl">取消</button>
                  <button onClick={acceptGithubRelay} className="flex-1 py-3 bg-primary text-white font-bold rounded-2xl">開啟轉接並連線</button>
              </div>
          }
      >
          <div className="space-y-3 text-sm text-slate-600 leading-relaxed">
              <p>網頁版的 GitHub 備份需要使用 App 內的 Cloudflare 轉接，因為 GitHub 附件伺服器不允許網頁直接上傳或下載。</p>
              <p>開啟後，Token 和備份檔案會經過所選 Worker 轉傳。糯米不會主動留存。</p>
              <p>若仍無法上傳或下載，請確認網路能連上轉接服務。</p>
              <p className="text-xs text-slate-400">不開啟轉接，網頁版的 GitHub 備份會保持關閉。</p>
          </div>
      </Modal>

      <Modal isOpen={showCloudRestoreModal} title="從雲端還原" onClose={() => setShowCloudRestoreModal(false)}>
          <div className="space-y-2 p-1">
              {cloudBackupListState === 'loading' ? (
                  <div className="text-center py-8"><p className="text-[11px] text-slate-400">正在讀取雲端備份…</p></div>
              ) : cloudBackupListState === 'error' ? (
                  <div className="text-center py-7 px-3 space-y-3">
                      <p className="text-[11px] text-red-500 leading-relaxed">{cloudBackupListError || '無法讀取雲端備份清單'}</p>
                      <button onClick={handleOpenCloudRestore} className="px-4 py-2 rounded-xl bg-slate-800 text-white text-[11px] font-bold">重新讀取</button>
                  </div>
              ) : cloudBackupListState === 'ready' && cloudBackupFiles.length === 0 ? (
                  <div className="text-center py-8"><p className="text-[11px] text-slate-400">雲端還沒有備份</p></div>
              ) : (
                  <>
                      <p className="text-[10px] text-slate-400 mb-2">選擇要還原的備份：</p>
                      <div className="max-h-[50vh] overflow-y-auto space-y-2">
                          {cloudBackupFiles.map((file, i) => file.status === 'incomplete' ? (
                              <div key={file.href || i} className="w-full p-3 bg-amber-50/70 border border-amber-200 rounded-xl text-left">
                                  <div className="flex items-start justify-between gap-2">
                                      <p className="text-[11px] text-slate-700 font-medium truncate">{file.name}</p>
                                      <span className="shrink-0 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[9px] font-bold">上傳未完成</span>
                                  </div>
                                  <p className="text-[10px] text-amber-700 mt-1 leading-relaxed">{file.statusMessage || '附件不完整，無法還原'}</p>
                                  <div className="flex items-center justify-between gap-3 mt-2">
                                      <span className="text-[10px] text-slate-400">{file.lastModified ? new Date(file.lastModified).toLocaleString('zh-TW') : '時間不明'}</span>
                                      {cloudBackupConfig.provider === 'github' && cloudBackupConfig.githubOwner && (
                                          <a
                                              href={`https://github.com/${cloudBackupConfig.githubOwner}/${cloudBackupConfig.githubRepo || 'sully-backup'}/releases`}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="text-[10px] text-amber-700 font-semibold hover:underline"
                                          >到 GitHub 檢視 ↗</a>
                                      )}
                                  </div>
                              </div>
                          ) : (
                              <button key={file.href || i} onClick={() => handleCloudRestore(file)} className="w-full p-3 bg-white border border-slate-200 rounded-xl text-left hover:bg-slate-50 transition-colors active:scale-[0.98]">
                                  <p className="text-[11px] text-slate-700 font-medium truncate">{file.name}</p>
                                  <div className="flex items-center gap-3 mt-1">
                                      <span className="text-[10px] text-slate-400">{file.lastModified ? new Date(file.lastModified).toLocaleString('zh-TW') : '時間不明'}</span>
                                      <span className="text-[10px] text-slate-400">{file.size > 0 ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : ''}</span>
                                  </div>
                              </button>
                          ))}
                      </div>
                  </>
              )}
          </div>
      </Modal>

      {/* API 调用记录页面 */}

      {/* 强制导出 Modal */}
      <Modal isOpen={showExportModal} title="下載備份" onClose={() => { revokeDownloadUrl(); setShowExportModal(false); }} footer={
          <div className="flex gap-2 w-full">
               <button onClick={() => { revokeDownloadUrl(); setShowExportModal(false); }} className="flex-1 py-3 bg-slate-100 text-slate-600 font-bold rounded-2xl">關閉</button>
          </div>
      }>
          <div className="space-y-4 text-center py-4">
              <div className="w-16 h-16 bg-green-100 text-green-500 rounded-full flex items-center justify-center mx-auto mb-2">
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-8 h-8"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
              </div>
              <p className="text-sm font-bold text-slate-700">備份檔案已完成</p>
              <div className="text-left"><BackupMissingAssetsNotice items={exportMissingAssets} /></div>
              <p className="text-xs text-slate-500">{IS_IOS_PACKAGE ? '如果沒有自動儲存，請點下方連結。' : '如果瀏覽器沒有自動下載，請點下方連結。'}</p>
              {downloadUrl && <a href={downloadUrl} download={downloadFileName} onClick={() => recordManualBackupRef.current?.()} className="text-primary text-sm underline block py-2">手動下載 .zip</a>}
          </div>
      </Modal>

      {/* 使用情况：浮窗模式下也挂在这里，从「备份与恢复」的存储用量一行打开时盖住浮窗内容 */}
      <SettingsDetailPage isOpen={showUsage} title="使用狀況" onClose={() => setShowUsage(false)}>
          <React.Suspense fallback={<UsageLoading text="正在開啟" />}>
              <UsageStatsPage initialTab={usageTab} onManageFonts={manageFonts} />
          </React.Suspense>
      </SettingsDetailPage>

      {/* 实时感知全屏设置 */}
      <SettingsDetailPage className="realtime-design" sectionLabel="實時感知"
          isOpen={showRealtimeModal}
          title={primaryAwarenessPage ? '即時感知' : USER_LOCATION_PAGE_TITLES[rtUserLocationPage]}
          navigation={primaryAwarenessPage && <nav aria-label="感知分類" className="realtime-groups">
              {awarenessGroups.map(group => <button type="button" key={group.label} disabled={rtUserLocationBusy}
                  aria-current={group === awarenessGroup ? 'page' : undefined}
                  onClick={() => { if (group !== awarenessGroup) setRtUserLocationPage(group.pages[0]); }}>
                  {group.label}
              </button>)}
          </nav>}
          onClose={closeRealtimePage}
          footer={primaryAwarenessPage
              ? <button disabled={rtUserLocationBusy} onClick={handleSaveRealtimeConfig} className="w-full py-3 bg-primary text-white font-bold rounded-2xl disabled:opacity-40">儲存設定</button>
              : <button disabled={rtUserLocationBusy} onClick={() => { if (rtUserLocationPage === 'about' || handleSaveUserLocation()) setRtUserLocationPage(getUserLocationParentPage(rtUserLocationPage)); }} className="w-full py-3 bg-primary text-white font-bold rounded-2xl disabled:opacity-40">{rtUserLocationPage === 'about' ? '返回真實定位' : '儲存並返回'}</button>}
      >
          <div key={rtUserLocationPage} className={primaryAwarenessPage ? "h-full overflow-y-auto overscroll-contain" : ""}><div className={primaryAwarenessPage ? "amsg-detail-content space-y-5" : "space-y-5"}>
              {primaryAwarenessPage && <nav aria-label={awarenessGroup.label + '功能'} className="realtime-items">
                  {awarenessGroup.pages.map(id => <button key={id} type="button" disabled={rtUserLocationBusy}
                      aria-current={id === rtUserLocationPage ? 'page' : undefined}
                      onClick={() => setRtUserLocationPage(id)}>{id === 'location' ? '定位' : awarenessSections[id]}</button>)}
              </nav>}
              <div className="realtime-card space-y-3">
              {rtUserLocationPage === 'holidays' && <UserHolidaySettings value={rtUserHolidays} onChange={setRtUserHolidays} />}
              {!(rtUserLocationPage in awarenessSections) && <UserLocationSettings hideBack characters={characters} value={rtUserLocation} onChange={setRtUserLocation} onSave={handleSaveUserLocation} page={rtUserLocationPage} onNavigate={setRtUserLocationPage} onBusyChange={setRtUserLocationBusy} userName={userProfile.name} />}
              {rtUserLocationPage === 'weather' && <>
              {/* 天气配置 */}
              <div className="space-y-3">
                  <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                          <Sun size={20} weight="fill" />
                          <span className="text-sm font-bold text-slate-700">天氣感知</span>
                      </div>
                      <AwarenessSwitch aria-label="啟用天氣感知" checked={rtWeatherEnabled} onChange={e => setRtWeatherEnabled(e.target.checked)} />
                  </div>
                  {rtWeatherEnabled && (
                      <div className="space-y-2">
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">OpenWeatherMap API Key（可選）</label>
                              <ApiSecretInput value={rtWeatherKey} onApply={next => setRtWeatherKey(next)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="不填也能用免費天氣服務" />
                          </div>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">{rtWeatherFollow ? '你的天氣城市（自動更新）' : '你的天氣城市'}</label>
                              <ApiInput type="text" value={rtWeatherCity} onChange={e => setRtWeatherCity(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm" placeholder="例如：台北、Tokyo" />
                          </div>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">虛擬地名（可選）</label>
                              <ApiInput type="text" aria-label="你所在地的虛擬地名" maxLength={40} value={rtWeatherPlaceName} onChange={e => setRtWeatherPlaceName(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm" placeholder="例如：臨空" />
                          </div>
                          <label className="flex items-center justify-between gap-3 py-1 text-xs font-bold text-slate-700"><span>跟隨真實定位</span>
                              <AwarenessSwitch aria-label="天氣城市跟隨真實定位" checked={rtWeatherFollow} onChange={e => setRtWeatherFollow(e.target.checked)} /></label>
                          {rtWeatherFollow && <p className="text-xs leading-relaxed text-slate-500">{rtUserLocation.enabled
                              ? '開啟糯米時，自動更新為你所在的城市。只儲存城市名稱，所有角色、主動訊息背景服務和 LINE 的天氣功能都會用到；位於隱藏地點或查不到城市時，沿用上次的城市。'
                              : '真實定位還沒開啟。到「定位」開啟後才會自動更新，現在先用上面填的城市。'}</p>}
                          {rtWeatherFollow && rtWeatherFollowHint && <p role="status" className="text-xs leading-relaxed text-amber-700">{rtWeatherFollowHint}</p>}
                          <label className="flex items-center justify-between gap-3 py-1 text-xs font-bold text-slate-700"><span>台灣災害警報</span>
                              <AwarenessSwitch aria-label="台灣災害警報" checked={rtWeatherAlerts} onChange={e => setRtWeatherAlerts(e.target.checked)} /></label>
                          {rtWeatherAlerts && <p className="text-xs leading-relaxed text-slate-500">你的城市在台灣時，角色會知道中央氣象署生效中的地震、颱風和豪雨警報，聊天或主動找你時會關心你。經你的主動訊息後台和 LINE 後台取得，不用金鑰。這不是即時警報，避難請以政府通知為準。</p>}
                          <WeatherSourceSettings city={rtWeatherCity} apiKey={rtWeatherKey} value={rtWeatherFreeSource} onChange={setRtWeatherFreeSource}
                              onTestResult={ok => trackEvent('测试天气数据源连接', { result: ok ? 'ok' : 'failed' })} />
                          <CharacterWeatherPlaces characters={characters} defaultCity={rtWeatherCity} defaultName={rtWeatherPlaceName}
                              own={{ ...Object.fromEntries(characters.flatMap(c => c.ownWeather ? [[c.id, c.ownWeather]] : [])), ...rtOwnWeather }} onOwn={setRtOwnWeather}
                              cities={rtWeatherCities} onCities={setRtWeatherCities} names={rtWeatherPlaceNames} onNames={setRtWeatherPlaceNames}/>
                      </div>
                  )}
              </div>

              </>}
              {rtUserLocationPage === 'news' && <>
              {/* 新闻配置 */}
              <div className="space-y-3">
                  <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                          <Newspaper size={20} weight="fill" />
                          <span className="text-sm font-bold text-slate-700">新聞熱點</span>
                      </div>
                      <AwarenessSwitch aria-label="啟用新聞感知" checked={rtNewsEnabled} onChange={e => setRtNewsEnabled(e.target.checked)} />
                  </div>
                  {rtNewsEnabled && (
                      <div className="space-y-2">
                          <p className="text-xs text-slate-400">預設使用 Yahoo 奇摩新聞。選擇你要看的來源：</p>
                          {(['台灣', '國際', undefined] as const).map(group => <React.Fragment key={group ?? 'cn'}>
                          <p className="text-[11px] font-bold text-slate-500">{group ?? '中國大陸'}</p>
                          <div className="flex flex-wrap gap-1.5">
                              {HOTNEWS_PLATFORM_OPTIONS.filter(p => p.group === group).map(p => {
                                  const active = rtNewsPlatforms.includes(p.key);
                                  return (
                                      <button
                                          key={p.key}
                                          type="button"
                                          onClick={() => setRtNewsPlatforms(prev => prev.includes(p.key) ? prev.filter(k => k !== p.key) : [...prev, p.key])}
                                          className={`text-[11px] px-2.5 py-1 rounded-full font-bold transition-colors active:scale-95 ${active ? 'bg-primary text-white shadow-sm' : 'bg-white/80 text-slate-500 border border-slate-200'}`}
                                      >
                                          {p.label}
                                      </button>
                                  );
                              })}
                          </div>
                          </React.Fragment>)}
                          {rtNewsPlatforms.length === 0 && (
                              <p className="text-[10px] text-rose-500/80">未選來源時會使用 Yahoo 奇摩新聞。</p>
                          )}
                          <div className="border-t border-slate-200/50 pt-2 mt-1">
                              <button type="button" aria-expanded={rtBraveOpen} onClick={() => setRtBraveOpen(open => !open)} className="w-full text-left text-[10px] font-bold text-slate-400 select-none flex items-center gap-1.5">
                                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" aria-hidden="true" className={`w-3 h-3 text-slate-300 shrink-0 transition-transform ${rtBraveOpen ? 'rotate-180' : ''}`}><path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>
                                  Brave Search（回落源 · <span className="text-rose-400">不建議設定</span>）
                              </button>
                              {rtBraveOpen && <div className="mt-2 space-y-1.5">
                                  <p className="text-[10px] text-slate-400/90 leading-relaxed">
                                      只有在選擇的來源都沒有結果時，角色才會用 Brave Search 查新聞。不需要就留白。
                                  </p>
                                  <ApiSecretInput value={rtNewsApiKey} onApply={next => setRtNewsApiKey(next)} className="w-full bg-white/60 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono text-slate-500" placeholder="（不建議）brave.com/search/api" />
                                  <p className="text-[10px] text-slate-400/70">僅當中文熱榜拉取失敗時才啟用；都不可用時再兜底 Hacker News（英文）。</p>
                              </div>}
                          </div>
                      </div>
                  )}
              </div>

              {/* Firecrawl 网页读取：方舟计划默认隐藏，代码与降级能力保留。 */}
              {SHOW_FIRECRAWL_ARK_UI && (
              <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                          <PlugsConnected size={20} weight="fill" className="text-amber-600 shrink-0" />
                          <div className="min-w-0">
                              <span className="text-sm font-bold text-amber-800">Firecrawl 網頁讀取</span>
                              <p className="text-[10px] text-amber-700/60">網頁分享抓取增強 · 可選</p>
                          </div>
                      </div>
                      <a
                          href={FIRECRAWL_API_KEYS_URL}
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 text-[10px] bg-white border border-amber-200 text-amber-700 px-2.5 py-1.5 rounded-full font-bold"
                      >
                          前往免費註冊 ↗
                      </a>
                  </div>

                  <p className="text-[10px] text-amber-800/70 leading-relaxed">
                      聊天裡貼上普通網頁時，原有提取失敗後會自動用 Firecrawl 讀取動態頁面；再失敗仍會回落 Jina 與 Worker，不會因額度耗盡讓分享失效。免費計劃目前每月約 1,000 頁。
                  </p>

                  {!firecrawlKeyInput.trim() && (
                      <ol className="rounded-xl border border-amber-200/80 bg-white/70 px-3 py-2 text-[10px] text-amber-900/75 leading-relaxed space-y-1">
                          <li><b>1.</b> 點選“前往免費註冊”，在 Firecrawl 註冊或登入。</li>
                          <li><b>2.</b> 進入 API Keys，建立並複製一個以 <b>fc-</b> 開頭的 Key。</li>
                          <li><b>3.</b> 回到這裡貼上，點選“儲存並檢查額度”。</li>
                      </ol>
                  )}

                  <ApiSecretInput
                      value={firecrawlKeyInput}
                      onApply={next => {
                          setFirecrawlKeyInput(next);
                          setFirecrawlCheckResult(null);
                          setFirecrawlUsage(null);
                      }}
                      className="w-full bg-white/90 border border-amber-200 rounded-xl px-3 py-2 text-sm font-mono"
                      placeholder="fc-..."
                  />

                  <div className="grid grid-cols-2 gap-2">
                      <button
                          type="button"
                          onClick={handleClearFirecrawl}
                          disabled={firecrawlChecking || !firecrawlKeyInput}
                          className="py-2 bg-white/80 border border-amber-200 text-amber-700 text-xs font-bold rounded-xl disabled:opacity-40 active:scale-95 transition-transform"
                      >
                          清除
                      </button>
                      <button
                          type="button"
                          onClick={() => void handleCheckFirecrawl()}
                          disabled={firecrawlChecking}
                          className="py-2 bg-amber-500 text-white text-xs font-bold rounded-xl disabled:opacity-50 active:scale-95 transition-transform"
                      >
                          {firecrawlChecking ? '檢查中…' : '儲存並檢查額度'}
                      </button>
                  </div>

                  {firecrawlUsage && (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[10px] text-emerald-800 leading-relaxed">
                          <b>剩餘 {firecrawlUsage.remainingCredits.toLocaleString()} / {firecrawlUsage.planCredits.toLocaleString()} credits</b>
                          {firecrawlUsage.billingPeriodEnd && (
                              <span> · {new Date(firecrawlUsage.billingPeriodEnd).toLocaleDateString('zh-CN')} 重新整理</span>
                          )}
                      </div>
                  )}
                  {firecrawlCheckResult && !firecrawlUsage && (
                      <p className={`text-[10px] leading-relaxed ${firecrawlCheckResult.ok ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {firecrawlCheckResult.ok ? '✓ ' : '✗ '}{firecrawlCheckResult.text}
                      </p>
                  )}

                  <p className="text-[9px] text-slate-400 leading-relaxed">
                      Key 僅儲存在目前裝置，並由裝置直接連線 Firecrawl，不經過專案 Worker。請求明確關閉 Firecrawl 頁面快取；請勿分享需要登入的私密連結。
                  </p>
              </div>
              )}

              </>}
              {rtUserLocationPage === 'notion' && <>
              {/* Notion 配置 */}
              <div className="space-y-3">
                  <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                          <NotePencil size={20} weight="fill" />
                          <span className="text-sm font-bold text-slate-700">Notion 日記</span>
                      </div>
                      <AwarenessSwitch aria-label="啟用Notion" checked={rtNotionEnabled} onChange={e => setRtNotionEnabled(e.target.checked)} />
                  </div>
                  {rtNotionEnabled && (
                      <div className="space-y-2">
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Notion Integration Token</label>
                              <ApiSecretInput value={rtNotionKey} onApply={next => setRtNotionKey(next)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="ntn_... 或 secret_..." />
                          </div>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Database ID</label>
                              <ApiInput type="text" value={rtNotionDbId} onChange={e => setRtNotionDbId(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="從資料庫URL複製" />
                          </div>
                          <button onClick={testNotionApi} className="w-full py-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl active:scale-95 transition-transform">測試Notion連線</button>
                          {renderRtTestStatus('notion')}
                          <div className="border-t border-slate-200/50 pt-2 mt-2">
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">筆記資料庫 ID（可選）</label>
                              <ApiInput type="text" value={rtNotionNotesDbId} onChange={e => setRtNotionNotesDbId(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="使用者日常筆記的資料庫ID" />
                              <p className="text-[10px] text-slate-400 leading-relaxed mt-1">
                                  填寫後角色可以偶爾看到你的筆記標題，溫馨地提起你寫的內容。留空則不啟用。
                              </p>
                          </div>
                          <p className="text-[10px] text-slate-400 leading-relaxed">
                               1. 在 <a href="https://www.notion.so/my-integrations" target="_blank" className="underline">Notion開發者</a> 建立Integration（新版 Token 以 ntn_ 開頭，老版以 secret_ 開頭，都能用）<br/>
                               2. 建立一個日記資料庫，新增"Name"(標題)和"Date"(日期)屬性<br/>
                               3. 在資料庫右上角選單中 Connect 你的 Integration<br/>
                               Token 儲存在本機設定中；啟用後，所選資料庫的請求會由網路 Worker 轉貼，專案不主動留存日記內容。
                          </p>
                      </div>
                  )}
              </div>

              </>}
              {rtUserLocationPage === 'feishu' && <>
              {/* 飞书配置 (中国区替代) */}
              <div className="space-y-3">
                  <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                          <Notebook size={20} weight="fill" />
                          <span className="text-sm font-bold text-slate-700">飛書日記</span>
                          <span className="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded-full">中國區</span>
                      </div>
                      <AwarenessSwitch aria-label="啟用飛書" checked={rtFeishuEnabled} onChange={e => setRtFeishuEnabled(e.target.checked)} />
                  </div>
                  {rtFeishuEnabled && (
                      <div className="space-y-2">
                          <p className="text-[10px] text-slate-400 leading-relaxed">
                              Notion 的中國區替代方案，無需翻牆。使用飛書多維表格儲存日記。
                          </p>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">飛書 App ID</label>
                              <ApiInput type="text" value={rtFeishuAppId} onChange={e => setRtFeishuAppId(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="cli_xxxxxxxx" />
                          </div>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">飛書 App Secret</label>
                              <ApiSecretInput value={rtFeishuAppSecret} onApply={next => setRtFeishuAppSecret(next)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="xxxxxxxxxxxxxxxx" />
                          </div>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">多維表格 App Token</label>
                              <ApiInput type="text" value={rtFeishuBaseId} onChange={e => setRtFeishuBaseId(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="從多維表格URL中獲取" />
                          </div>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">資料表 Table ID</label>
                              <ApiInput type="text" value={rtFeishuTableId} onChange={e => setRtFeishuTableId(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="tblxxxxxxxx" />
                          </div>
                           <button onClick={testFeishuApi} className="w-full py-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl active:scale-95 transition-transform">測試讀取連線</button>
                          {renderRtTestStatus('feishu')}
                           <p className="rounded-xl bg-amber-50 px-3 py-2 text-[10px] leading-relaxed text-amber-700">
                               測試不會新增記錄，只驗證憑據、讀取權限和 Table ID。讀取成功但寫入提示 Forbidden，說明還缺新增記錄權限。
                           </p>
                           <p className="text-[10px] text-slate-400 leading-relaxed">
                                1. 在 <a href="https://open.feishu.cn/app" target="_blank" className="underline">飛書開放平台</a> 建立企業自建應用，獲取 App ID 和 Secret<br/>
                                2. 開通「檢視、評論、編輯和管理多維表格」權限，建立併發布新版本，完成管理員審批<br/>
                                3. 在目標多維表格的「新增檔案應用」中加入該應用，並授予可編輯權限（開了高階權限時也要允許新增記錄）<br/>
                                4. 新增欄位: 標題(文字)、內容(文字)、日期(日期)、心情(文字)、角色(文字)<br/>
                                5. 從多維表格 URL 中獲取 App Token 和 Table ID<br/>
                                App Secret 儲存在本機設定中；啟用後，多維表格請求會由網路 Worker 轉貼，專案不主動留存表格內容。
                           </p>
                      </div>
                  )}
              </div>

              </>}
              {rtUserLocationPage === 'xhs' && <>
              {/* 小红书 Lite (云端) */}
              <div className="space-y-3">
                  <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                          <Book size={20} weight="fill" />
                          <span className="text-sm font-bold text-slate-700">小紅書 Lite</span>
                          <span className="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded-full">推薦</span>
                      </div>
                      <AwarenessSwitch aria-label="啟用小紅書 Lite" checked={rtXhsMcpEnabled && rtXhsMode === 'lite'} onChange={async e => {
                          if (e.target.checked) {
                              const ok = await requestConfirm({
                                  title: '啟用小紅書 Lite 風險提示',
                                  message: XHS_RISK_TEXT,
                                  confirmText: '確認開啟',
                                  variant: 'warning',
                              });
                              if (!ok) return;
                              setRtXhsMcpEnabled(true); setRtXhsEnabled(true); setRtXhsMode('lite');
                          } else {
                              setRtXhsMcpEnabled(false); setRtXhsEnabled(false);
                          }
                      }} />
                  </div>
                  {rtXhsMcpEnabled && rtXhsMode === 'lite' && (
                      <div className="space-y-2">
                          <p className="text-[10px] text-slate-400 leading-relaxed">
                              免電腦、免掃碼：貼上一次小紅書 / RedNote cookie，即可搜尋、瀏覽、看詳情及互動；國內小紅書還支援發帖(帶圖)。地址已內建，無需填寫。
                          </p>
                          <p className="text-[10px] text-amber-700 leading-relaxed bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">{XHS_RISK_TEXT}</p>
                          <div>
                              <div className="flex items-center justify-between mb-1">
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block">小紅書 Cookie</label>
                                  {rtXhsCookie.trim() && showRtXhsCookie ? (
                                      <button type="button" onClick={() => setShowRtXhsCookie(false)} className="text-[10px] font-medium text-primary">
                                          隱藏
                                      </button>
                                  ) : null}
                              </div>
                              {rtXhsCookie.trim() && !showRtXhsCookie ? (
                                  <div className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-[11px] text-slate-500 flex items-center justify-between">
                                      <span>已填寫（{rtXhsCookie.trim().length} 字元，已隱藏防截圖洩露）</span>
                                      <button type="button" onClick={() => setShowRtXhsCookie(true)} className="text-[10px] font-bold text-primary shrink-0 ml-2">顯示 / 編輯</button>
                                  </div>
                              ) : (
                                  <ApiTextarea
                                      value={rtXhsCookie}
                                      onFocus={() => setShowRtXhsCookie(true)}
                                      onChange={e => {
                                          const next = e.target.value;
                                          setRtXhsCookie(next);
                                          setRtXhsPlatform(undefined);
                                          setShowRtXhsCookie(Boolean(next.trim()));
                                      }}
                                      rows={2}
                                      className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-[10px] font-mono resize-y"
                                      placeholder="a1=...; web_session=...; （從瀏覽器登入後複製完整 cookie）"
                                  />
                              )}
                          </div>
                          <button onClick={testXhsMcp} className="w-full py-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl active:scale-95 transition-transform">測試連線</button>
                          {renderRtTestStatus('xhs-lite')}
                          <div className="grid grid-cols-2 gap-2">
                              <div>
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">小紅書暱稱</label>
                                  <ApiInput value={rtXhsNickname} onChange={e => setRtXhsNickname(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-[11px]" placeholder="測試連線後自動獲取" />
                              </div>
                              <div>
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">使用者 ID</label>
                                  <ApiInput value={rtXhsUserId} onChange={e => setRtXhsUserId(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-[11px] font-mono" placeholder="自動獲取" />
                              </div>
                          </div>
                          <div>
                              <button type="button" onClick={() => { if (!rtXhsGuideOpen) trackEvent('展开获取 cookie 教程'); setRtXhsGuideOpen(v => !v); }} className="text-[11px] font-bold text-primary underline">📖 點選獲取 cookie 教程 {rtXhsGuideOpen ? '▲' : '▼'}</button>
                              {rtXhsGuideOpen && (
                                  <div className="mt-1 bg-white/70 rounded-lg p-2 space-y-1.5">
                                      <pre className="text-[10px] text-slate-600 whitespace-pre-wrap font-sans leading-relaxed">{XHS_COOKIE_GUIDE}</pre>
                                      <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(XHS_COOKIE_GUIDE); trackEvent('复制 cookie 教程文本', { result: 'copied' }); addToast('教學已複製，可貼上去問別的 AI', 'success'); } catch { trackEvent('复制 cookie 教程文本', { result: 'clipboard-failed' }); addToast('複製失敗，請長按手動選擇', 'error'); } }} className="w-full py-1.5 bg-slate-100 text-slate-600 text-[11px] font-bold rounded-lg active:scale-95 transition-transform">複製教程</button>
                                  </div>
                              )}
                          </div>
                          <p className="text-[10px] text-slate-400 leading-relaxed bg-slate-100/60 rounded-lg px-2 py-1.5">
                              使用說明：Cookie 儲存在本機設定中；使用 Lite 時會隨請求傳送到網路 Worker，用於登入校驗和介面簽名，目前開源 Worker 不主動留存。建議使用小號，並在退出帳號或 Cookie 失效後及時更新。
                          </p>
                      </div>
                  )}
              </div>
              <div className="space-y-3 border-t border-slate-200 pt-3 text-slate-600">
                  <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                          <Book size={20} weight="fill" />
                          <span className="text-sm font-bold text-slate-700">舊版本地接入 · MCP / Skills</span>
                      </div>
                      <AwarenessSwitch aria-label="啟用舊版本地服務" checked={rtXhsMcpEnabled && rtXhsMode === 'local'} onChange={e => { if (e.target.checked) { setRtXhsMcpEnabled(true); setRtXhsEnabled(true); setRtXhsMode('local'); } else { setRtXhsMcpEnabled(false); setRtXhsEnabled(false); } }} />
                  </div>
                  {rtXhsMcpEnabled && rtXhsMode === 'local' && (
                      <div className="space-y-2">
                          <p className="text-[10px] text-slate-500 leading-relaxed">
                              供已有本地服務的使用者繼續使用。首次接入請選上方的小紅書 Lite。
                          </p>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">伺服器 URL</label>
                              <ApiInput value={rtXhsLocalUrl} onChange={e => setRtXhsLocalUrl(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-[11px] font-mono" placeholder="http://localhost:18060/mcp" />
                          </div>
                          <button onClick={testXhsMcp} className="w-full py-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl active:scale-95 transition-transform">測試連線</button>
                          {renderRtTestStatus('xhs-local')}
                          <div className="grid grid-cols-2 gap-2">
                              <div>
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">小紅書暱稱</label>
                                  <ApiInput value={rtXhsNickname} onChange={e => setRtXhsNickname(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-[11px]" placeholder="手動填寫" />
                              </div>
                              <div>
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">使用者 ID</label>
                                  <ApiInput value={rtXhsUserId} onChange={e => setRtXhsUserId(e.target.value)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-[11px] font-mono" placeholder="可選，用於檢視主頁" />
                              </div>
                          </div>
                          <p className="text-[10px] text-slate-500 leading-relaxed">
                              <b>MCP 模式:</b> 下載 xiaohongshu-mcp 並執行腳本，網址填入 http://localhost:18060/mcp（代理則填 18061/mcp）<br/>
                              <b>Skills 模式:</b> URL 填 http://localhost:18061/api（需 Python + xhs-bridge.mjs，額外支援影片/長文）<br/>
                              系統按 URL 結尾自動判斷（/mcp 或 /api）。
                          </p>
                      </div>
                  )}
              </div>
              </>}
              {rtUserLocationPage === 'orders' && <>
              {/* 麦当劳 MCP */}
              <div className="space-y-3">
                  <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                          <ForkKnife size={20} weight="fill" />
                          <span className="text-sm font-bold text-slate-700">麥當勞</span>
                          <span className="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded-full">官方 MCP</span>
                      </div>
                      <AwarenessSwitch aria-label="啟用麥當勞" checked={mcdEnabled} onChange={e => handleMcdEnabledChange(e.target.checked)} />
                  </div>
                  {mcdEnabled && (
                      <div className="space-y-2">
                          <p className="text-[10px] text-slate-400 leading-relaxed">
                              啟用後，在聊天裡點 + 號 → 第二頁 → 麥當勞，傳送"麥請求"啟用，角色就能為你查選單、查門店、點麥樂送/到店取餐/團餐、積分兌券、查活動。
                          </p>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">MCP Token (個人)</label>
                              <ApiSecretInput value={mcdToken} onApply={next => handleMcdTokenChange(next)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="去 open.mcd.cn/mcp 申請" />
                          </div>
                          <button onClick={testMcdApi} disabled={mcdTesting} className="w-full py-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl active:scale-95 transition-transform disabled:opacity-60">
                              {mcdTesting ? '測試中…' : '測試連線'}
                          </button>
                          {mcdTestStatus && (
                              <div className={`p-2 rounded-lg text-[11px] whitespace-pre-line leading-relaxed ${mcdTestStatus.startsWith('✅') ? 'bg-emerald-50 text-emerald-700' : mcdTestStatus.startsWith('❌') ? 'bg-red-50 text-red-600' : 'bg-slate-50 text-slate-600'}`}>
                                  {mcdTestStatus}
                              </div>
                          )}
                          <p className="text-[10px] text-slate-400 leading-relaxed">
                              1. 訪問 <a href="https://open.mcd.cn/mcp" target="_blank" className="underline">open.mcd.cn/mcp</a> 用麥當勞帳號登入申請 Token<br/>
                              2. Token 儲存在本機設定中；使用點單功能時會隨 MCP 請求由網路 Worker 轉貼，專案不主動留存<br/>
                              3. 下單類操作涉及真實支付，角色會先複述清單等你確認再下單<br/>
                              4. 僅中國大陸 (不含港澳臺)
                          </p>
                      </div>
                  )}
              </div>

              <hr className="border-slate-200" />
              {/* 瑞幸 MCP */}
              <div className="space-y-3">
                  <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                          <Coffee size={20} weight="fill" />
                          <span className="text-sm font-bold text-slate-700">瑞幸咖啡</span>
                          <span className="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded-full">官方 MCP</span>
                      </div>
                      <AwarenessSwitch aria-label="啟用瑞幸" checked={luckinEnabled} onChange={e => handleLuckinEnabledChange(e.target.checked)} />
                  </div>
                  {luckinEnabled && (
                      <div className="space-y-2">
                          <p className="text-[10px] text-slate-400 leading-relaxed">
                              啟用後，在聊天裡點 + 號 → 第二頁 → 瑞一杯，傳送"瑞一杯"啟用，角色就能為你查門店、搜咖啡、選規格、下單到店自提、查取餐碼。
                          </p>
                          <div>
                              <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">MCP Token (個人)</label>
                              <ApiSecretInput value={luckinToken} onApply={next => handleLuckinTokenChange(next)} className="w-full bg-white/80 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder="去 open.lkcoffee.com 登入後複製" />
                          </div>
                          <button onClick={testLuckinApi} disabled={luckinTesting} className="w-full py-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl active:scale-95 transition-transform disabled:opacity-60">
                              {luckinTesting ? '測試中…' : '測試連線'}
                          </button>
                          {luckinTestStatus && (
                              <div className={`p-2 rounded-lg text-[11px] whitespace-pre-line leading-relaxed ${luckinTestStatus.startsWith('✅') ? 'bg-emerald-50 text-emerald-700' : luckinTestStatus.startsWith('❌') ? 'bg-red-50 text-red-600' : 'bg-slate-50 text-slate-600'}`}>
                                  {luckinTestStatus}
                              </div>
                          )}
                          <p className="text-[10px] text-slate-400 leading-relaxed">
                              1. 訪問 <a href="https://open.lkcoffee.com" target="_blank" className="underline">open.lkcoffee.com</a> 用瑞幸帳號登入，複製 Token（有效期約 1 個月）<br/>
                              2. Token 儲存在本機設定中；使用點單功能時會隨 MCP 請求由網路 Worker 轉貼，專案不主動留存<br/>
                              3. 下單類操作涉及真實支付，角色會先複述清單等你確認再下單<br/>
                              4. 上游需經 Worker 代理 (/mcp/luckin)，請確保已部署最新 worker
                          </p>
                      </div>
                  )}
              </div>
              </>}
              </div>
          </div></div>
      </SettingsDetailPage>

      {/* 通用 MCP 管理（从实时感知里独立出来） */}
      <Modal isOpen={showMcpModal} title="MCP" onClose={() => { setShowMcpModal(false); flushMcpToolConfigSync(); }}>
          <div className="space-y-4">
              <McpConnectionConsole addToast={addToast} onMcpConfigChanged={() => {
                  // MCP 配置变更只需重传 tool_config：提示词块与 tools 数组由 worker 在 fire 时
                  // 从 tool_config 现场生成（见 mcpFireCore），不经过 fire_pack，没有陈旧问题，
                  // 所以不用像实时感知那样连提示词一起刷（syncAmsgToolConfigAndPrompts）。
                  // 这一份尤其不能传丢：删掉的服务器要是没同步上去，worker 半夜还会带着
                  // 旧 token 去直连它。重试和底账由 syncAmsgToolConfig 负责。
                  scheduleMcpToolConfigSync(() => syncAmsgToolConfig(realtimeConfig));
              }} />
          </div>
      </Modal>

      {/* MCP 帮助 Modal —— 面向完全不懂 MCP 的用户，讲清用途与部署方式 */}
      <Modal isOpen={showMcpHelp} title="MCP 是什麼？" onClose={() => setShowMcpHelp(false)}>
          <div className="space-y-3 text-xs text-slate-600 leading-relaxed">
              <div className="bg-violet-50/60 rounded-xl p-3 space-y-1.5">
                  <p className="font-bold text-violet-700">MCP 工具伺服器</p>
                  <p>
                      MCP（Model Context Protocol）是一套開放通訊協定。接上資料庫、連線搜尋、筆記或智慧家居後，
                      Sully 可以在聊天中呼叫它們。MCP 設定不會覆蓋角色設定、關係或記憶。
                  </p>
              </div>
              <div className="bg-sky-50/60 rounded-xl p-3 space-y-1.5">
                  <p className="font-bold text-sky-700">🏠 為什麼伺服器要自己準備？</p>
                  <p>
                      SullyOS·糯米機 的核心前端可以靜態部署，也沒有強制所有 MCP 流量經過專案方的中央代理。
                      URL 和憑據預設留在本機，工具伺服器需要你自己準備，三選一：
                  </p>
                  <p>
                      ☁️ <b>用現成的雲端 MCP 服務</b>：對方給你一個公網 https 地址（可能還有 Token），直接填進設定即可。<br/>
                      🖥️ <b>跑在自己電腦上</b>：電腦上的瀏覽器直接填 <code className="bg-white/80 px-1 rounded">http://localhost:端口</code>；
                      想在手機上也能用，再配個內網穿透（如 Cloudflare Tunnel）。<br/>
                      🚀 <b>自己部署到雲上</b>：VPS / Cloudflare / Zeabur 等，任何裝置隨時可用。
                  </p>
              </div>
              <div className="bg-amber-50/60 rounded-xl p-3 space-y-1.5">
                  <p className="font-bold text-amber-700">🚧 測試連線報「Failed to fetch」？</p>
                  <p>
                      八成是瀏覽器的 CORS 跨域攔截（靜態網頁的另一個代價）。能改伺服器就在伺服器端配好 CORS；
                      改不了就在設定裡填「代理 URL」——本地跑一個小代理，或把倉庫裡的 Worker 代理部署到你自己的
                      Cloudflare 帳號，教程裡都有現成步驟。
                  </p>
              </div>
              <div className="space-y-2">
                  <a
                      href={MCP_USER_GUIDE_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => trackEvent('跳转 MCP 完整教程')}
                      className="block w-full py-2.5 bg-primary text-white text-center text-xs font-bold rounded-xl active:scale-95 transition-transform"
                  >📖 開啟完整教程（含部署示例）</a>
                  <button
                      type="button"
                      onClick={async () => {
                          const text = `請閱讀這份教程，然後一步一步教我把 MCP 工具伺服器接入 SullyOS·糯米機。先問清楚我想接什麼工具、準備部署在哪（雲端/本地電腦/本地+內網穿透），再給對應路線的步驟：\n${MCP_USER_GUIDE_URL}`;
                          try { await navigator.clipboard.writeText(text); trackEvent('复制 MCP 部署指引给 AI', { result: 'copied' }); addToast('已複製，去貼上給你的 AI 吧', 'success'); }
                          catch { trackEvent('复制 MCP 部署指引给 AI', { result: 'clipboard-failed' }); addToast('複製失敗，請手動複製教程連結', 'error'); }
                      }}
                      className="w-full py-2.5 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl active:scale-95 transition-transform"
                  >🤖 複製連結給你的 AI，讓它帶你部署</button>
                  <p className="text-[10px] text-slate-400 text-center">教程是自包含的，任何 AI 助手讀完都能帶你走完全程。</p>
              </div>
          </div>
      </Modal>

      {/* 确认重置 Modal */}
      <Modal
          isOpen={showResetConfirm}
          title="系統警告"
          onClose={() => setShowResetConfirm(false)}
          footer={
              <div className="flex gap-2 w-full">
                  <button onClick={() => setShowResetConfirm(false)} disabled={resetting} className="flex-1 py-3 bg-slate-100 text-slate-600 font-bold rounded-2xl disabled:opacity-50">取消</button>
                  <button onClick={confirmReset} disabled={resetting} className="flex-1 py-3 bg-red-500 text-white font-bold rounded-2xl shadow-lg shadow-red-200 disabled:opacity-60">{resetting ? '清理中…' : '確認格式化'}</button>
              </div>
          }
      >
          <div className="flex flex-col items-center gap-3 py-2">
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-12 h-12 text-red-500"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" /></svg>
              <p className="text-center text-sm text-slate-600 font-medium">
                  這將<span className="text-red-500 font-bold">永久刪除所有使用者空間</span>的角色、聊天記錄、共享素材和系統設定，且無法恢復！
              </p>
              <p className="text-center text-xs text-slate-400">
                  主動訊息 2.0 在雲端存的定時任務、角色上下文和 API 憑據也會一起清掉。
              </p>
          </div>
      </Modal>

      {/* 云端没清干净：本地还一个字节都没动，让用户决定 */}
      <Modal
          isOpen={!!resetCloudFailure}
          title="雲端還沒清乾淨"
          onClose={() => setResetCloudFailure(null)}
          footer={
              <div className="flex gap-2 w-full">
                  <button onClick={() => setResetCloudFailure(null)} disabled={resetting} className="flex-1 py-3 bg-slate-100 text-slate-600 font-bold rounded-2xl disabled:opacity-50">先不重置</button>
                  <button onClick={confirmResetAnyway} disabled={resetting} className="flex-1 py-3 bg-red-500 text-white font-bold rounded-2xl shadow-lg shadow-red-200 disabled:opacity-60">{resetting ? '清理中…' : '仍然重置'}</button>
              </div>
          }
      >
          <div className="flex flex-col gap-3 py-2 text-sm text-slate-600">
              <p>{resetCloudFailure?.detail}。本地資料一個位元組都還沒動，你可以檢查一下網路和 Worker 連線再試一次。</p>
              <p className="text-xs text-slate-400 break-all">
                  Worker 地址：{resetCloudFailure?.workerUrl}
              </p>
              <p className="text-xs text-rose-500">
                  重置後本機歸零，未清的雲端定時任務仍會執行並消耗 API 額度；D1 需至 Cloudflare 後台手動刪除。
              </p>
          </div>
      </Modal>

      {amsgPage && <ActiveMsgSettingsPages
        initialPage={amsgPage}
        onClose={() => {
            setAmsgPage(null);
            if (entry === 'amsg2') floating?.close();
            else if (chatHubEntry(AppID.Settings) === 'amsg2') closeApp();
        }}
        onRestoreBackup={() => {
            // This is explicit navigation to restore, not a return to the AMSG entry.
            amsgEntryFocus.current = null;
            setAmsgPage(null);
            if (floating) floating.open('backup');
            else requestSettingsFocus('backup');
        }}
        addToast={addToast}
        realtimeConfig={realtimeConfig}
        characters={characters}
        characterGroups={characterGroups}
        characterSettings={{ apiConfig, userProfile, groups, onSave: (id, updater) => updateCharacter(id, previous => ({ activeMsg2Config: updater(previous.activeMsg2Config) })) }}
        onToggleGlobalEnabled={handleToggleAmsg2Global}
        onReenabledAfterConnect={() => void flushAmsg2AfterReenable({ characters, userProfile, groups, realtimeConfig, apiConfig })}
      />}

      {linePage && <LineSettingsPages
        onClose={() => { setLineChannelSummary(loadLineChannel()); setLinePage(false); }}
        addToast={addToast}
        characters={characters}
        userProfile={userProfile}
        apiConfig={apiConfig}
      />}

      {confirmDialog}
    </div>
  );
};

// Initialise editable drafts only after persisted settings have been restored.
export default function SettingsEntry() {
    const { isDataLoaded } = useOS();
    return isDataLoaded ? <Settings /> : <div role="status">正在讀取設定…</div>;
}
