import React, { useEffect, useRef, useState } from 'react';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import Modal from '../os/Modal';
import Switch from '../os/Switch';
import { confirmButtonClass } from '../os/ConfirmDialog';
import SettingsDetailPage from '../settings/SettingsDetailPage';
import {
  ActiveMsg2CharacterConfig,
  ActiveMsg2ExpirePolicy,
  ActiveMsg2Mode,
  ActiveMsg2Recurrence,
  ActiveMsg2TaskRecord,
  APIConfig,
  CharacterProfile,
  GroupProfile,
  RealtimeConfig,
  UserProfile,
} from '../../types';
import { ActiveMsgClient, getDefaultActiveMsgFirstSendTime } from '../../utils/activeMsgClient';
import { ActiveMsgStore } from '../../utils/activeMsgStore';
import {
  AMSG_CRON_TRIGGER_EVENT,
  isAmsg2GloballyEnabled,
  isAmsg2WorkerActive,
  isCloudCronPaused,
} from '../../utils/amsgGlobalGate';
import { type AmsgLastSkip, describeLastSkip } from '../../utils/amsgFirePack';
import {
  type AmsgDailySends,
  type AmsgPacingSettings,
  dayKeyInZone,
  describeMinutes,
  pickPacingSettings,
  resolveAmsgLimits,
} from '../../utils/amsgLimits';
import ActiveMsg2PacingModal from './ActiveMsg2PacingModal';
import { isInstantChatReady } from '../../utils/amsgInstantChat';
import { showInstantChatSendHelp } from '../../utils/instantChatSendHelp';
import { syncAmsgLlmCredentials } from '../../utils/amsgStateSync';
import {
  disableCharacterAmsg2Schedule,
  isChatTimeAwarenessOff,
  needsAmsg2TimeAwarenessOverride,
} from '../../utils/amsg2TimeAwarenessGate';
import { buildUserCancelledNotices } from '../../utils/amsg2TaskContext';
import { trackEvent } from '../../utils/analytics';
import {
  applyRemoteTaskDelta,
  applyScheduledTask,
  currentOccurrenceMs,
  describeExpirePolicy,
  describeRecurrence,
  describeRemoteLastError,
  describeTaskMode,
  describeTaskProgress,
  formatTaskTime,
  fromDatetimeLocalValue,
  isAmsg2EnabledForChar,
  isPendingTask,
  isRemoteMissingTask,
  pruneFiredTasks,
  reconcileTasksWithRemote,
  resolveExpirePolicy,
  type RemoteTaskLastError,
  type RemoteTaskProjection,
  toDatetimeLocalValue,
} from '../../utils/amsg2Tasks';

interface ActiveMsg2SettingsModalProps {
  isOpen: boolean;
  fullPage?: boolean;
  onClose: () => void;
  char: CharacterProfile;
  apiConfig: APIConfig;
  userProfile: UserProfile;
  groups: GroupProfile[];
  realtimeConfig: RealtimeConfig;
  /**
   * 落盘任务清单与角色级设置。
   *
   * 传的是 updater 而不是整份 config：面板的每次保存都要先 await 网络请求，这期间角色
   * 可能在聊天里用工具排了新任务（写的是同一个 activeMsg2Config）。拿渲染时的旧快照整份
   * 盖回去会把它抹掉——远端照发、面板却看不见，就是各处都在防的幽灵任务。
   * updater 由 OSContext 的函数式 setState 执行，拿到的 prev 是最新排队后的状态。
   */
  onSave: (
    updater: (prev: ActiveMsg2CharacterConfig | undefined) => ActiveMsg2CharacterConfig,
  ) => void;
  addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const MODE_OPTIONS = [
  { id: 'fixed', label: '固定內容', desc: '到點直接發送你寫好的內容，不經過 AI 生成。' },
  { id: 'prompted', label: '指定話題', desc: '到點結合最新的聊天上下文和角色設定，圍繞你指定的話題生成訊息。' },
  { id: 'auto', label: '自由發揮', desc: '到點結合最新的聊天上下文、角色設定和當前時間，由 TA 自己決定聊什麼。' },
] as const;

const RECURRENCE_OPTIONS = [
  { id: 'none', label: '一次' },
  { id: 'daily', label: '每天' },
  { id: 'weekly', label: '每週' },
] as const;

/** 「主动频率」卡片上那一行摘要：只挑三项最能说明「多久找你一次」的。 */
export const describePacingSummary = (config: AmsgPacingSettings | undefined): string => {
  const limits = resolveAmsgLimits(config);
  const gapMinutes = Math.round(limits.minSendGapMs / 60_000);
  return [
    Number.isFinite(limits.maxUnansweredSends) ? `未回覆時主動聯絡 ${limits.maxUnansweredSends} 次` : '未回覆時主動聯絡不限次数',
    gapMinutes > 0 ? `至少隔 ${describeMinutes(gapMinutes).replace('小时', '小時').replace('分钟', '分鐘')}` : '間隔不限',
    Number.isFinite(limits.dailySendCap) ? `每天最多 ${limits.dailySendCap} 次` : '每天不限',
  ].join(' · ');
};

/**
 * 底部主按钮写什么、什么颜色；null = 不显示。
 *
 * 面板上的开关关着时，这颗按钮实际做的是「关掉 2.0 并取消该角色在云端的全部排期」。
 * 已保存的就是关、名下也没有排期（比如从没开过）时，它没有可做的事，整颗不显示，
 * 免得两个开关都关着、最显眼的按钮却写着「关闭」。已保存是关、列表里还挂着排期时，
 * 它做的就只剩取消排期，按这件事来写。
 */
export const describeFooterSubmit = (state: {
  enabled: boolean;
  savedEnabled: boolean;
  globalReady: boolean;
  taskCount: number;
  taskEditorOpen: boolean;
  editing: boolean;
}): { label: string; danger: boolean } | null => {
  if (!state.enabled) {
    if (state.savedEnabled) return { label: '確認關閉', danger: true };
    // 后台没连上时取消不了远端排期，按了也只是再存一次「关」，不给这颗按钮。
    return state.taskCount > 0 && state.globalReady ? { label: '取消全部排期', danger: true } : null;
  }
  if (!state.taskEditorOpen) return null;
  return { label: state.editing ? '儲存修改' : '新增任務', danger: false };
};

/** 后台没连上时给的那一句提示；权限、订阅这些排障细节不放在普通界面上。 */
const describeSetupHint = (pushStatus: Awaited<ReturnType<typeof ActiveMsgClient.getPushStatus>>): string => {
  const pushProblem = pushStatus.transport === 'third-party'
    ? (pushStatus.hasSubscription ? '' : '第三方推送還沒配置好。')
    : !pushStatus.supported
      ? '當前瀏覽器收不到網頁推送，可以在系統設定裡改用第三方推送 App。'
      : pushStatus.permission === 'denied'
        ? '通知權限被拒絕了，需要在瀏覽器設定裡重新允許。'
        : pushStatus.permission !== 'granted'
          ? '還沒開通知權限。'
          : pushStatus.hasSubscription ? '' : '這台設備還沒開啟推送。';
  return `還沒連上主動訊息後台，先到系統設定裡完成「主動訊息 2.0」的配置。${pushProblem}`;
};

const ActiveMsg2SettingsModal: React.FC<ActiveMsg2SettingsModalProps> = ({
  isOpen,
  fullPage = false,
  onClose,
  char,
  apiConfig,
  userProfile,
  groups,
  realtimeConfig,
  onSave,
  addToast,
}) => {
  const saved = char.activeMsg2Config;
  const tasks = saved?.tasks ?? [];
  // 任务列表的判定基准时刻：一次 render 只取一次，同屏卡片不会踩在不同的时刻上。
  const now = Date.now();

  // 开关初值走和工具注入门同一个判定：面板显示「关」而角色其实还能排程，界面就在骗人。
  const [enabled, setEnabled] = useState(() => isAmsg2EnabledForChar(char));
  // 即时对话按角色单独关：undefined = 跟随全局默认开，所以只有显式 false 才显示成关。
  const [instantChatOn, setInstantChatOn] = useState(saved?.instantChatEnabled !== false);
  // 全局那道门开没开（isInstantChatReady 读回来的）。没开时下面那行开关置灰。
  const [globalInstantChatOn, setGlobalInstantChatOn] = useState(false);
  const [mode, setMode] = useState<ActiveMsg2Mode>('auto');
  const [firstSendTime, setFirstSendTime] = useState(getDefaultActiveMsgFirstSendTime());
  const [recurrenceType, setRecurrenceType] = useState<ActiveMsg2Recurrence>('none');
  const [userMessage, setUserMessage] = useState('');
  const [promptHint, setPromptHint] = useState('');
  // 「主动频率」那一页开没开（它自带保存按钮，见 ActiveMsg2PacingModal）。
  const [pacingOpen, setPacingOpen] = useState(false);
  const [globalReady, setGlobalReady] = useState(false);
  const [setupHint, setSetupHint] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  // editingTaskUuid=null → 新建；非 null → 编辑该任务（保存时 replaceTaskUuid）。
  const [editingTaskUuid, setEditingTaskUuid] = useState<string | null>(null);
  const [taskEditorOpen, setTaskEditorOpen] = useState(false);
  const [timeAwareConfirmOpen, setTimeAwareConfirmOpen] = useState(false);
  const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
  const contentRef = useRef<HTMLDivElement>(null);
  const closeTaskEditor = () => { if (!isSubmitting) setTaskEditorOpen(false); };
  useLocalBackHandler(() => { closeTaskEditor(); return true; }, 45, isOpen && taskEditorOpen && !pacingOpen);
  useEffect(() => { if (!isOpen) { setTaskEditorOpen(false); setEditingTaskUuid(null); setTimeAwareConfirmOpen(false); } }, [isOpen]);
  useEffect(() => {
    const scroll = contentRef.current?.closest('.amsg-detail-scroll') ?? contentRef.current?.parentElement;
    const frame = requestAnimationFrame(() => {
      scroll?.scrollTo?.({ top: 0 });
      if (taskEditorOpen) contentRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [taskEditorOpen]);
  const [expirePolicy, setExpirePolicy] = useState<ActiveMsg2ExpirePolicy>('expire');
  // 远端对账底账：打开面板时拉一次全量任务，只留归属本角色的 uuid。null = 没对上账
  // （读失败/未拉完），此时不显示「远端不存在」徽标，免得半个清单误伤。
  // 之后不重拉，靠 applyRemoteTaskDelta 把每次远端操作的结果记进来（见 amsg2Tasks 注释）。
  const [knownRemoteUuids, setKnownRemoteUuids] = useState<Set<string> | null>(null);
  // 远端任务的 status / lastError 投影（对账那次一起拉的）。null = 没拉到，卡片上
  // 不显示失败说明。这份只在打开面板时取一次，不随 delta 维护——取消/重建后任务
  // 换了 uuid，旧条目自然失配，不会串行。
  const [remoteTaskInfo, setRemoteTaskInfo] = useState<Map<string, {
    status?: string;
    lastError: RemoteTaskLastError | null;
  }> | null>(null);
  // 最近一次到点没发的记录（worker 写的）。null = 没有记录 / 没读到。
  const [lastSkip, setLastSkip] = useState<AmsgLastSkip | null>(null);
  // 今天主动找了几次（worker 每次发完累加的那份）。null = 没有记录 / 没读到。
  const [dailySends, setDailySends] = useState<AmsgDailySends | null>(null);
  const [globalPaused, setGlobalPaused] = useState(false);
  const [cloudCronPaused, setCloudCronPaused] = useState(false);
  const [resumingCron, setResumingCron] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onCronChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ enabled?: boolean }>).detail;
      if (detail && typeof detail.enabled === 'boolean') {
        setCloudCronPaused(!detail.enabled);
      }
    };
    window.addEventListener(AMSG_CRON_TRIGGER_EVENT, onCronChanged);
    return () => window.removeEventListener(AMSG_CRON_TRIGGER_EVENT, onCronChanged);
  }, [isOpen]);

  // 表单值重置：面板打开或切换编辑对象时，用被编辑任务的字段填表单（新建则填默认值）。
  useEffect(() => {
    if (!isOpen) return;

    const config = char.activeMsg2Config;
    const list = config?.tasks ?? [];
    // 跟 useState 初值同一个判定：这里自己写三元的话，面板显示的开关状态就会跟
    // 工具注入门分家（见 isAmsg2EnabledForChar 的注释）。
    setEnabled(isAmsg2EnabledForChar(char));
    setInstantChatOn(config?.instantChatEnabled !== false);

    const editing = editingTaskUuid ? list.find((t) => t.taskUuid === editingTaskUuid) : undefined;
    if (editing) {
      setMode(editing.mode);
      setFirstSendTime(toDatetimeLocalValue(editing.firstSendTime));
      setRecurrenceType(editing.recurrenceType);
      setUserMessage(editing.userMessage ?? '');
      setPromptHint(editing.promptHint ?? '');
      setExpirePolicy(resolveExpirePolicy(editing.mode, editing.expirePolicy));
    } else {
      setMode('auto');
      setFirstSendTime(getDefaultActiveMsgFirstSendTime());
      setRecurrenceType('none');
      setUserMessage('');
      setPromptHint('');
      setExpirePolicy('expire');
    }
  }, [isOpen, char.id, char.activeMsg2Config, editingTaskUuid]);

  // 打开面板时的 push 状态检查 + 远端对账（只随 isOpen / 角色变化跑，不随编辑对象重复请求）。
  useEffect(() => {
    if (!isOpen) return;
    // 「主动频率」那一页每次都从关着开始，别带着上回没关的状态直接弹出来。放在这个只认
    // 「打开」的 effect 里：放进上面那个的话，角色在聊天里排一条任务都会把它关掉。
    setPacingOpen(false);
    setTimeAwareConfirmOpen(false);
    setKnownRemoteUuids(null);
    setRemoteTaskInfo(null);
    setCloudCronPaused(false);

    // 全局即时对话开没开（现成的读取函数，别自己另读存储）。读失败按没开置灰。
    void isInstantChatReady().then(setGlobalInstantChatOn).catch(() => setGlobalInstantChatOn(false));

    void (async () => {
      const globalConfig = await ActiveMsgClient.getGlobalConfig();
      const pushStatus = await ActiveMsgClient.getPushStatus();
      const active = isAmsg2WorkerActive(globalConfig);
      setGlobalReady(active);
      const paused = Boolean(globalConfig.workerUrl?.trim()) && !isAmsg2GloballyEnabled(globalConfig);
      setGlobalPaused(paused);
      // 总开关暂停时上面已有横幅说明，这里不再重复。
      setSetupHint(active || paused ? '' : describeSetupHint(pushStatus));
      if (!active) {
        setLastSkip(null);
        setDailySends(null);
        setKnownRemoteUuids(null);
        setCloudCronPaused(false);
        return;
      }

      // 云端定时触发状态直接向 Worker 查询，不依赖本机存储标记。
      void ActiveMsgClient.getCronTriggerState().then((state) => {
        setCloudCronPaused(isCloudCronPaused(state));
      });

      // 防穿帮闸最近拦下了哪次触发、今天主动找了几次。闸是静默的，不说一声的话「让路了」
      // 在用户看来跟「没发出去」一模一样；次数摆出来，用户才知道上限是不是在起作用。
      setDailySends(null);
      void (async () => {
        const status = await ActiveMsgClient.readPanelStatus(char.id);
        setLastSkip(status.lastSkip);
        setDailySends(status.dailySends);
      })();

      void (async () => {
        let remote: Set<string>;
        let remoteTasks: RemoteTaskProjection[];
        try {
          // 全量投影一次拉齐：uuid 当对账底账，status / lastError 给任务卡片说明
          // 「上次到点为什么没发出去」，nextSendAt 给循环任务显示真正会响的时刻。
          remoteTasks = await ActiveMsgClient.listRemoteTasksForChar(char.id);
          remote = new Set(remoteTasks.map((t) => t.uuid));
          setRemoteTaskInfo(new Map(remoteTasks.map((t) => [
            t.uuid, { status: t.status, lastError: t.lastError },
          ])));
        } catch {
          // 对账失败不打扰：null 让「远端不存在」徽标整体不显示，也不清任何任务。
          setKnownRemoteUuids(null);
          return;
        }
        setKnownRemoteUuids(remote);

        // 对账两个方向都走：把已经走完的一次性任务清出列表（不然发过的任务会一直堆在
        // 这儿，得手动一条条取消），同时把远端有、本地没有的接回来——角色自排的任务是
        // 随 push 认领的，那条 push 推失败或被防穿帮闸吞掉，本地就永远不知道它存在，
        // 而它照常到点触发。先拿渲染时这份探一下有没有变化，避免每次开面板都写一次库。
        // 真正落盘时在 updater 里用最新的 prev 重算——面板保存要 await 网络请求，
        // 这期间角色可能在聊天里用工具排了新任务。
        const settle = (tasks: ActiveMsg2TaskRecord[]) =>
          pruneFiredTasks(reconcileTasksWithRemote(tasks, remoteTasks), remote, Date.now());
        const current = char.activeMsg2Config?.tasks ?? [];
        const settled = settle(current);
        const changed = settled.length !== current.length
          || settled.some((t, i) => t !== current[i]);
        if (changed) {
          onSave((prev) => ({
            ...(prev ?? { enabled: true, tasks: [] }),
            tasks: settle(prev?.tasks ?? []),
          }));
        }
      })();
    })();
    // char.activeMsg2Config 只在函数体里读当前值当探针，不进依赖——清理落盘会改它，
    // 进了依赖就是「清理 → 重跑 → 再清理」的自激循环。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, char.id]);

  /**
   * 拼一份要落盘的 config：
   *   - 任务清单以「落盘那一刻的最新清单」为准，面板只通过 tasksOf 声明自己动了哪一条。
   * 别把渲染时的 tasks 整份传下去，原因见 onSave 的注释。
   */
  const buildConfig = (
    prev: ActiveMsg2CharacterConfig | undefined,
    tasksOf: (prevTasks: ActiveMsg2TaskRecord[]) => ActiveMsg2TaskRecord[],
    extra?: Partial<ActiveMsg2CharacterConfig>,
  ): ActiveMsg2CharacterConfig => ({
    // 开关以已保存的为准：关着 2.0 时任务列表照样列出来、照样能单独取消，取消完落盘
    // 不能顺手把 2.0 又打开。要开 / 要关的地方各自经 extra 显式给。
    enabled: prev ? prev.enabled : true,
    ...(prev?.allowWithoutTimeAwareness ? { allowWithoutTimeAwareness: true } : {}),
    tasks: tasksOf(prev?.tasks ?? []),
    // 「主动频率」那几项由它自己那一页保存，这里原样带着最新的，别被表单盖掉。
    ...pickPacingSettings(prev),
    // 开着就存 undefined（= 跟随全局默认开），只有显式关掉才落 false。
    instantChatEnabled: instantChatOn ? undefined : false,
    lastSyncedAt: prev?.lastSyncedAt,
    ...extra,
  });

  const confirmEnableWithoutTimeAwareness = () => {
    setTimeAwareConfirmOpen(false);
    if (!enabled) setEnabled(!enabled);
    // 顺手把面板上其它角色级设置（即时对话开关）一起带上，与
    // buildConfig 的口径一致：这几项本来就只有面板会写。
    const extra: Partial<ActiveMsg2CharacterConfig> = {
      enabled: true,
      allowWithoutTimeAwareness: true,
    };
    onSave((prev) => buildConfig(prev, (list) => list, extra));
    // 上次关 2.0 时云端那份「频率与额度」被写成了关，这里立刻改回开。不等也不报错：
    // 真到要用它的时候（排任务 / 云端聊天）每次都会连同上下文再传一份。
    if (globalReady) {
      void ActiveMsgClient.putCharLimits({
        ...char,
        activeMsg2Config: { ...(char.activeMsg2Config ?? { enabled: true }), ...extra },
      }).catch((error) => console.warn('[ActiveMsg2Settings] 打开 2.0 时同步主动频率失败（下次上传会带上）', error));
    }
  };

  /**
   * 拨开关本身就算一次保存。
   *
   * 这是设置弹窗，用户拨完开关就认为已经生效了。只改 React state 不写库的话，角色的
   * activeMsg2Config 还是空的（= 关）：聊天里不注入排程工具、fire_pack 的
   * selfScheduleEnabled 上传 false、重开面板开关又显示成「关」，全程一句提示都没有。
   *
   * 只有「开」这一侧就地落盘（但若角色关着「聊天 · 时间感知强化」且未经显式覆盖确认，
   * 默认拦住并展开风险确认卡片，防止现实定时与架空剧情时间打架）。
   * 「关」要走底部那颗「确认关闭」按钮：关掉的同时得把该角色在远端的任务全部取消，
   * 这里就地写一个 enabled:false，远端任务没人管，会变成面板看不见却照样到点触发的幽灵任务。
   */
  const handleToggleEnabled = () => {
    const turningOn = !enabled;
    if (turningOn && needsAmsg2TimeAwarenessOverride(char)) {
      setTimeAwareConfirmOpen(true);
      return;
    }
    setTimeAwareConfirmOpen(false);
    setEnabled(!enabled);
    // 顺手把面板上其它角色级设置（即时对话开关）一起带上，与
    // buildConfig 的口径一致：这几项本来就只有面板会写。
    if (turningOn) {
      const extra: Partial<ActiveMsg2CharacterConfig> = {
        enabled: true,
        ...(isChatTimeAwarenessOff(char) ? { allowWithoutTimeAwareness: true } : {}),
      };
      onSave((prev) => buildConfig(prev, (list) => list, extra));
      // 上次关 2.0 时云端那份「频率与额度」被写成了关，这里立刻改回开。不等也不报错：
      // 真到要用它的时候（排任务 / 云端聊天）每次都会连同上下文再传一份。
      if (globalReady) {
        void ActiveMsgClient.putCharLimits({
          ...char,
          activeMsg2Config: { ...(char.activeMsg2Config ?? { enabled: true }), ...extra },
        }).catch((error) => console.warn('[ActiveMsg2Settings] 打开 2.0 时同步主动频率失败（下次上传会带上）', error));
      }
    }
  };

  /**
   * 保存「主动频率」那一页。
   *
   * 先落本地，再单独把这份设置传上云——不等下一次上下文同步：那一份要「有待发任务、
   * 聊完一轮」才会重传，而角色在云端给自己排、手机还没收到的那些任务，要的正是现在
   * 这份上限。传失败不回滚本地：下一次上下文同步会连同它一起带上，这里说一声就行。
   *
   * 关掉「可以排重复的」时，把 TA 现在排着的重复消息一起取消（页面上已经提前说了）。
   */
  const handleSavePacing = async (next: AmsgPacingSettings): Promise<boolean> => {
    const wasAllowingRecurring = resolveAmsgLimits(saved).allowSelfRecurring;
    const toCancel = wasAllowingRecurring && !next.allowSelfRecurring
      ? tasks.filter((t) => t.source === 'character' && t.recurrenceType !== 'none'
        && isPendingTask(t, Date.now()))
      : [];

    onSave((prev) => ({ ...(prev ?? { enabled: true }), ...next }));

    let synced = true;
    if (globalReady) {
      try {
        await ActiveMsgClient.putCharLimits({
          ...char,
          activeMsg2Config: { ...(char.activeMsg2Config ?? { enabled: true }), ...next },
        });
      } catch (error) {
        console.warn('[ActiveMsg2Settings] 主动频率同步到云端失败', error);
        synced = false;
      }
    }

    const failed = new Set<string>();
    if (globalReady) {
      for (const t of toCancel) {
        try { await ActiveMsgClient.cancelTask(t.taskUuid); } catch { failed.add(t.taskUuid); }
      }
      if (toCancel.length) {
        const cancelled = toCancel.filter((t) => !failed.has(t.taskUuid));
        await writeCancelledNotices(cancelled);
        setKnownRemoteUuids((prev) => applyRemoteTaskDelta(prev, { gone: cancelled.map((t) => t.taskUuid) }));
        onSave((prev) => buildConfig(prev, (list) => list
          .filter((x) => !cancelled.some((c) => c.taskUuid === x.taskUuid))
          .map((x) => (failed.has(x.taskUuid) ? { ...x, lastError: '远端取消失败，可重试' } : x))));
      }
    }

    if (failed.size) {
      addToast(`主動頻率已儲存，但 TA 排的重複訊息有 ${failed.size} 次沒能取消，可以在任務列表裡單獨取消。`, 'error');
    } else if (!synced) {
      addToast('主動頻率已儲存在本機，這次沒同步到雲端，下次同步時會自動帶上。', 'error');
    } else if (!globalReady && toCancel.length) {
      addToast('主動頻率已儲存在本機；已排過的重複訊息可在恢復全局連線後於列表中取消。', 'info');
    } else {
      addToast(toCancel.length
        ? `主動頻率已儲存，TA 排過的 ${toCancel.length} 次重複訊息已經取消。`
        : '主動頻率已儲存。', 'info');
    }
    return true;
  };

  /**
   * 即时对话开关也是拨了就落盘（跟上面同一习惯）。它没有远端任务要清，关掉只影响
   * 之后每一轮的路由，所以开关两个方向都能就地保存。注意不能走 buildConfig：那份会
   * 把 enabled 钉成 true，而即时对话和排程是互相独立的两个开关，不能顺手把排程也打开。
   */
  const handleToggleInstantChat = () => {
    const next = !instantChatOn;
    // 全局那个开关有自己的事件，这里单独记：想知道「按角色区分」这件事有没有人真的用。
    trackEvent('切换角色的即时对话', { action: next ? '开' : '关' });
    setInstantChatOn(next);
    onSave((prev) => ({
      ...(prev ?? { enabled: false }),
      // 开着存 undefined（= 跟随全局默认开），只有显式关掉才落 false。
      instantChatEnabled: next ? undefined : false,
    }));
    if (next) showInstantChatSendHelp('cloud', true);
  };

  /**
   * 给角色留一句「这几条被人工取消了」。
   *
   * 聊天历史里那句「明早八点叫你～」是角色自己许的承诺，任务在面板里被删掉之后它并不
   * 知道——下次聊天照旧说「放心我叫你」。所以取消也写进回执台账（按 id 幂等），
   * 下一轮的排程现状块会把它读出来告诉角色。写失败不打断取消本身：任务确实已经没了。
   */
  const writeCancelledNotices = async (cancelled: ActiveMsg2TaskRecord[]) => {
    const notices = buildUserCancelledNotices(char.id, cancelled, Date.now());
    if (!notices.length) return;
    try {
      await ActiveMsgStore.upsertExpiredNotices(char.id, notices);
    } catch (e) {
      console.warn('[ActiveMsg2Modal] 取消回执写入失败（角色可能还以为约定有效）', e);
    }
  };

  const handleCancelTask = async (t: ActiveMsg2TaskRecord) => {
    if (!globalReady) {
      addToast(
        globalPaused
          ? '全局總開關當前處於暫停狀態，恢復總開關後再取消遠端任務。'
          : '請先去系統設定裡完成“主動訊息 2.0”的全局配置。',
        'info',
      );
      return;
    }
    if (!(await requestConfirm({
      title: '取消這條主動訊息排程？',
      message: '取消後，角色不會在原定時間發送。',
      confirmText: '確認取消',
    }))) return;
    // alreadyGone = 远端本来就没有这一条（一次性任务发完就删行）。这也是取消成功，
    // 只是文案上说清楚，免得用户以为自己刚刚拦下了一条还没发的消息。
    let alreadyGone = false;
    try {
      ({ alreadyGone } = await ActiveMsgClient.cancelTask(t.taskUuid));
    } catch (e) {
      // 远端取消失败不移除本地记录（Codex #4）——否则远端照发、面板却看不见了。
      console.warn('[ActiveMsg2Modal] 远端取消失败（保留记录待重试）', e);
      onSave((prev) => buildConfig(prev, (list) =>
        list.map((x) => x.taskUuid === t.taskUuid ? { ...x, lastError: '远端取消失败，可重试' } : x)));
      addToast('任務取消失敗（遠端未確認），稍後重試。', 'error');
      // 排程有埋点、取消没有的话，任务生命周期只记了一半。三个结果各有各的含义：
      // failed = 远端照发但面板以为拦下了，是对账不平里最难受的一种。
      trackEvent('取消定时消息', { result: 'failed' });
      return;
    }
    if (editingTaskUuid === t.taskUuid) setEditingTaskUuid(null);
    await writeCancelledNotices([t]);
    setKnownRemoteUuids((prev) => applyRemoteTaskDelta(prev, { gone: [t.taskUuid] }));
    // 落盘走 onSave → OSContext.updateCharacter，那里在落库成功后会给 amsg2 云端快照
    // 打脏（markAmsgStateDirty）——fire_pack 里角色能看到的排程清单因此不会还留着这条
    // 已取消的任务。别在这里用渲染时的 char 快照自己打脏：它的清单还是旧的。
    onSave((prev) => buildConfig(
      prev,
      (list) => list.filter((x) => x.taskUuid !== t.taskUuid),
      { lastSyncedAt: Date.now() },
    ));
    addToast(alreadyGone
      ? '這條任務在遠端已不存在（多半已經發過了），已從列表移除。'
      : '任務已取消。', 'info');
    trackEvent('取消定时消息', { result: alreadyGone ? '远端已不存在' : 'ok' });
  };

  const runDisableAmsg2 = async (closeAfter: boolean) => {
    setIsSubmitting(true);
    try {
      const outcome = await disableCharacterAmsg2Schedule(char, {
        globalState: { globalReady, globalPaused, globalInstantChatOn },
        instantChatEnabled: instantChatOn,
      });
      if (outcome.cleanupFailed) {
        addToast('ta 在雲端的聊天上下文沒能清掉，可以稍後重開面板再關一次。', 'error');
      }
      onSave((prev) => outcome.applyToConfig(prev, {
        instantChatEnabled: instantChatOn ? undefined : false,
      }));
      if (enabled) setEnabled(!enabled);
      setTimeAwareConfirmOpen(false);
      addToast(outcome.toastMessage, outcome.toastType);
      if (closeAfter) onClose();
    } catch (error: any) {
      const message = error?.message || '主動訊息 2.0 儲存失敗。';
      onSave((prev) => buildConfig(prev, (list) => list, { lastError: message }));
      addToast(message, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (!enabled) {
      await runDisableAmsg2(true);
      return;
    }

    setIsSubmitting(true);
    try {

      if (!globalReady) {
        if (globalPaused) {
          addToast('全局「主動訊息 2.0」總開關當前已暫停，請先到系統設定裡重新開啟後再新增或修改任務。', 'info');
          return;
        }
        throw new Error('請先去系統設定裡完成“主動訊息 2.0”的全局配置。');
      }

      // 时间框里的是用户桌上的钟，先折成绝对时刻再往下传。裸墙钟交出去的话，排程接口
      // 会按角色时区解释它（那条规则是给角色自己排程用的），角色一开自定义时区就差一个
      // 时差。落盘也存这一份，面板显示与远端对账因此认的是同一个时刻。
      const firstSendAt = fromDatetimeLocalValue(firstSendTime);

      // 传给排程接口的这份只用来读角色级设置（封顶校验 / 副 API），不参与落盘。
      const config = buildConfig(saved, () => tasks);
      const result = await ActiveMsgClient.scheduleCharacterTask({
        char, config,
        task: {
          mode, firstSendTime: firstSendAt, recurrenceType,
          promptHint: promptHint.trim() || undefined,
          userMessage: userMessage.trim() || undefined,
          expirePolicy,
        },
        replaceTaskUuid: editingTaskUuid ?? undefined,
        userProfile, groups, realtimeConfig, apiConfig,
      });

      const record: ActiveMsg2TaskRecord = {
        taskUuid: result.uuid,
        clientTaskId: result.clientTaskId,
        mode, firstSendTime: result.firstSendAt, recurrenceType,
        promptHint: promptHint.trim() || undefined,
        userMessage: userMessage.trim() || undefined,
        expirePolicy: resolveExpirePolicy(mode, expirePolicy),
        source: 'user',
        status: 'scheduled',
        createdAt: Date.now(),
      };
      onSave((prev) => buildConfig(
        prev,
        // 并清单的规则（含替换失败时保留旧记录）与角色工具路径共用 applyScheduledTask。
        (list) => applyScheduledTask(list, record, {
          replaceTaskUuid: editingTaskUuid ?? undefined,
          replacedCancelFailed: result.replacedCancelFailed,
        }, Date.now()),
        { lastSyncedAt: Date.now() },
      ));
      // 排程接口回了 success = 这条在远端确实存在，记进底账，别让它被当成「远端不存在」。
      // 编辑时旧任务已被取消才出账；取消失败的话远端新旧并存，旧 uuid 要留着。
      setKnownRemoteUuids((prev) => applyRemoteTaskDelta(prev, {
        present: [result.uuid],
        gone: editingTaskUuid && !result.replacedCancelFailed ? [editingTaskUuid] : [],
      }));
      // 只报枚举构成，内容、时间、编号一概不带。mode/recurrence 虽有 TS 类型，但编辑路径
      // 是从持久化任务记录读回来的（导入的备份可携带任意字符串），上报前运行时收敛一遍。
      trackEvent('排程定时消息', {
        mode: mode === 'fixed' || mode === 'prompted' ? mode : 'auto',
        recurrence: recurrenceType === 'daily' || recurrenceType === 'weekly' ? recurrenceType : 'none',
        source: 'user',
        isEdit: editingTaskUuid ? 'yes' : 'no',
      });
      setEditingTaskUuid(null);
      setTaskEditorOpen(false);
      addToast(result.replacedCancelFailed
        ? '新任務已建立，但舊任務取消失敗，請稍後重試。'
        : (editingTaskUuid
          ? '任務已更新。'
          : '任務已建立。'),
      result.replacedCancelFailed ? 'error' : 'success');

      // 同步主 API，并为存量任务补刷凭据。失败只提示，不把已成功排程标成失败。
      syncAmsgLlmCredentials(apiConfig);
      const otherAiTasks = tasks.filter((t) =>
        t.taskUuid !== result.uuid
        && t.taskUuid !== editingTaskUuid
        && isPendingTask(t, Date.now()));
      if (otherAiTasks.length > 0) {
        try {
          const refresh = await ActiveMsgClient.refreshCharPendingAiTaskCredentials({
            char, config, apiConfig, tasks: otherAiTasks,
          });
          if (refresh.status === 'partial') {
            addToast(`該角色排好的主動訊息裡，有 ${refresh.failed} 次的 API 憑據沒重新整理成功，稍後重新儲存可重試。`, 'error');
          }
        } catch (refreshError) {
          console.warn('[ActiveMsg2Modal] 刷新其余任务的 API 凭据失败', refreshError);
        }
      }
    } catch (error: any) {
      const message = error?.message || '主動訊息 2.0 儲存失敗。';
      onSave((prev) => buildConfig(prev, (list) => list, { lastError: message }));
      addToast(message, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResumeCloudCron = async () => {
    if (resumingCron || isSubmitting) return;
    setResumingCron(true);
    try {
      const res = await ActiveMsgClient.setCronTriggerEnabled(true);
      if (res.ok) {
        setCloudCronPaused(false);
        addToast(res.message, 'success');
        trackEvent('暂停后台任务', { action: 'resume', result: 'ok' });
      } else {
        addToast(res.message, 'error');
        trackEvent('暂停后台任务', { action: 'resume', result: 'failed' });
      }
    } catch (error: any) {
      addToast(error?.message || '網路波動，恢復後台任務失敗，請稍後重試。', 'error');
      trackEvent('暂停后台任务', { action: 'resume', result: 'failed' });
    } finally {
      setResumingCron(false);
    }
  };

  // 「今天」按这台设备的日期（worker 记账用的也是打包设备的时区，两边对得上）。
  const todayCount = dailySends
    && dailySends.day === dayKeyInZone(now, Intl.DateTimeFormat().resolvedOptions().timeZone)
    ? dailySends : null;
  const todayLine = todayCount && todayCount.sends > 0
    ? `今天 TA 已主動找你 ${todayCount.sends} 次`
      + (todayCount.llmCalls ? `，後台共呼叫了 ${todayCount.llmCalls} 次 AI` : '')
    : null;
  // 关掉「可以排重复的」时会一起取消的那几条（在那一页上提前说）。
  const selfRecurringTaskCount = tasks.filter((t) => t.source === 'character'
    && t.recurrenceType !== 'none' && isPendingTask(t, now)).length;

  const hintInput = (
    <textarea
      aria-label={mode === 'prompted' ? '這次想聊什麼' : '補充靈感'}
      value={promptHint}
      onChange={(event) => setPromptHint(event.target.value)}
      placeholder={mode === 'prompted' ? '例如：問問我今天的考試怎麼樣' : '例如：今天下雨，想聊一點輕鬆的'}
      className="w-full h-24 bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-sm resize-none"
    />
  );

  const footerSubmit = describeFooterSubmit({
    enabled,
    savedEnabled: isAmsg2EnabledForChar(char),
    globalReady,
    taskCount: tasks.length,
    taskEditorOpen,
    editing: Boolean(editingTaskUuid),
  });

  const Panel = fullPage ? SettingsDetailPage : Modal;
  return (
    <>
    <Panel
      isOpen={isOpen}
      hidden={fullPage && pacingOpen}
      title={taskEditorOpen ? (editingTaskUuid ? '編輯定時任務' : '手動安排訊息') : fullPage ? `${char.name} · 主動訊息` : '主動訊息 2.0'}
      onClose={() => { if (isSubmitting) return; if (taskEditorOpen) closeTaskEditor(); else onClose(); }}
      footer={(
        <>
          {/* 按钮尺寸跟 ConfirmDialog 一档（px-4 py-2 / text-sm），不用整块大按钮撑满底部。 */}
          <button onClick={taskEditorOpen ? closeTaskEditor : onClose} disabled={isSubmitting} className="flex-1 px-4 py-2 rounded-xl bg-slate-100 text-slate-600 text-sm font-bold active:scale-95 transition-transform disabled:opacity-50">
            {taskEditorOpen ? '返回角色設定' : '完成'}
          </button>
          {footerSubmit && <button
            onClick={handleSubmit}
            disabled={isSubmitting || (enabled && globalPaused)}
            className={`flex-1 ${confirmButtonClass(footerSubmit.danger ? 'danger' : 'info')}`}
          >
            {isSubmitting ? (footerSubmit.danger ? '處理中…' : '儲存中…') : footerSubmit.label}
          </button>}
        </>
      )}
    >
      <div ref={contentRef} tabIndex={-1} className="space-y-4 text-sm text-slate-600 amsg-character-settings">
        {!taskEditorOpen && <>
        {globalPaused ? (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-xs leading-relaxed text-amber-700">
            系統設定裡的「主動訊息 2.0」總開關當前處於暫停狀態，恢復總開關後才會重新連線雲端並生效。
          </div>
        ) : cloudCronPaused ? (
          <div role="status" className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 space-y-2.5 text-xs leading-relaxed text-amber-800">
            <div className="font-bold text-amber-950">雲端後台任務已被暫停</div>
            <p>
              定時主動訊息到點不會發，私聊雲端生成不受影響。恢復後只補發晚到一小時以內的，更早的作廢，重複任務跳到下一次。可在此直接恢復，或前往「設定 → 主動訊息 2.0 → 後台管理 → 後台連線」恢復。
            </p>
            <button
              type="button"
              onClick={() => void handleResumeCloudCron()}
              disabled={resumingCron || isSubmitting}
              className="px-3 py-1.5 rounded-lg bg-amber-500 text-white font-bold active:scale-95 transition-transform disabled:opacity-50"
            >
              {resumingCron ? '恢復中…' : '立即恢復後台任務'}
            </button>
          </div>
        ) : null}
        <section className="amsg-overview-controls" aria-label="角色功能開關">
        <div className="amsg-overview-control">
          <h4>啟用主動訊息 2.0</h4>
          <Switch
            size="sm"
            aria-label="角色主動訊息"
            checked={enabled}
            onChange={handleToggleEnabled}
            disabled={isSubmitting}
          />
        </div>

        {/* 即时对话按角色单独关，和上面的排程开关互相独立（只排程不即时、只即时不排程
            都行），所以不裹在 enabled 里。全局那道门没开时这里只置灰说明，不代替它。 */}
        <div className="amsg-character-instant"><div className="amsg-overview-control">
          <h4>私聊雲端生成</h4>
          <Switch
            size="sm"
            aria-label="角色私聊雲端生成"
            checked={globalInstantChatOn && instantChatOn}
            onChange={handleToggleInstantChat}
            disabled={!globalInstantChatOn || isSubmitting}
          />
        </div></div>
        </section>
        <div className="amsg-overview-footnote">
          <p>僅調整 {char.name}，與系統設定中的角色開關同步。</p>
          {!globalInstantChatOn && <p>私聊雲端生成需先在系統設定的「雲端生成」開啟。</p>}
          {!globalReady && setupHint ? <p>{setupHint}</p> : null}
          {!enabled && isAmsg2EnabledForChar(char) && <p>關閉尚未儲存，請點擊下方「確認關閉」。</p>}
        </div>

        {/* 角色关了聊天时间感知时，主动消息 2.0 仍按现实时间触发和读取作息；默认拦下开启，
            要求用户显式确认已知时间错乱风险才放行，存量已开未确认的也在此引导处理。 */}
        {!enabled && timeAwareConfirmOpen && isChatTimeAwarenessOff(char) ? (
          <div role="region" aria-label="時間感知衝突確認" className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2.5 text-xs leading-relaxed text-amber-900">
            <div className="font-bold text-amber-950">當前角色已關閉「聊天 · 時間感知強化」</div>
            <p className="text-amber-800">
              主動訊息 2.0 固定按現實時間（或角色時區）定時觸發、讀取當日作息並安排後續聯繫，無法跟隨架空劇情裡的虛擬時段推進。強行開啟後，可能出現早晚問候、作息狀態與劇情時間錯亂等問題。
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTimeAwareConfirmOpen(false)}
                className="px-3 py-1.5 rounded-lg bg-amber-900 text-white font-bold active:scale-95 transition-transform"
              >
                保持關閉
              </button>
              <button
                type="button"
                onClick={confirmEnableWithoutTimeAwareness}
                className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-800 font-bold active:scale-95 transition-transform"
              >
                我知道自己在做什麼，仍然開啟
              </button>
            </div>
          </div>
        ) : null}

        {enabled && isChatTimeAwarenessOff(char) ? (
          saved?.allowWithoutTimeAwareness === true ? (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-xs leading-relaxed text-amber-800">
              當前角色已關閉聊天時間感知；主動訊息 2.0 仍按現實時間（或角色時區）運行，可能與架空劇情時段不一致。
            </div>
          ) : (
            <div role="region" aria-label="時間感知衝突提示" className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2.5 text-xs leading-relaxed text-amber-900">
              <div className="font-bold text-amber-950">當前角色已關閉「聊天 · 時間感知強化」</div>
              <p className="text-amber-800">
                主動訊息 2.0 固定按現實時間（或角色時區）定時觸發、讀取當日作息並安排後續聯繫，無法跟隨架空劇情時段，容易出現早晚問候或作息錯亂。建議停用主動訊息 2.0。
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void runDisableAmsg2(false)}
                  className="px-3 py-1.5 rounded-lg bg-amber-900 text-white font-bold active:scale-95 transition-transform disabled:opacity-50"
                >
                  {isSubmitting ? '停用中…' : '停用主動訊息 2.0'}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={confirmEnableWithoutTimeAwareness}
                  className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-800 font-bold active:scale-95 transition-transform disabled:opacity-50"
                >
                  我知道自己在做什麼，繼續使用
                </button>
              </div>
            </div>
          )
        ) : null}

        {/* 「主动频率」：几条上限集中在自己那一页改、自己那一页存，这里只放一行摘要。
            今天主动找了几次摆在摘要下面——上限是不是在起作用，用户一眼能看到。 */}
        {enabled ? (
          <section aria-label="主動頻率" className="amsg-character-pacing">
            <div className="min-w-0 pr-3">
              <div className="font-bold text-slate-700">主動頻率</div>
              <div className="text-xs text-slate-400 mt-1 leading-relaxed">{describePacingSummary(saved)}</div>
              {todayLine ? <div className="text-xs text-primary mt-1 leading-relaxed">{todayLine}</div> : null}
              {/* 「可以排重复的」没开、TA 名下却还挂着重复消息（多半是这项设置出现之前排的）：
                  这些到点会被跳过。不替用户删，说清楚两条路让用户自己选。 */}
              {selfRecurringTaskCount > 0 && !resolveAmsgLimits(saved).allowSelfRecurring ? (
                <div className="text-xs text-amber-600 mt-1 leading-relaxed">
                  TA 之前排過 {selfRecurringTaskCount} 次重複訊息，之後都不會再發了。想留著，就在「調整」裡開啟「允許每天／每週重複」；不要了，可以在下面的列表裡取消。
                </div>
              ) : null}
            </div>
            <button onClick={() => setPacingOpen(true)} className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-600 font-bold text-xs shrink-0">
              調整
            </button>
          </section>
        ) : null}

        {/* 闸拦下一次触发时不发任何推送，远端那行任务却照样被消费掉——不说一声的话，
            「让路了」在用户看来跟「没发出去 / 功能坏了」完全一样。 */}
        {enabled && lastSkip ? (
          <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs leading-relaxed text-slate-600">
            {describeLastSkip(lastSkip, (ms) => formatTaskTime(new Date(ms).toISOString()))}
          </div>
        ) : null}

        {/* 关着 2.0 也照样列出来：关闭时没取消掉的任务还会响，藏起来的话用户只能对着
            一个空面板盲点底部按钮重试。关着时只给「取消」，不给编辑。 */}
          <section className="amsg-character-schedule" aria-label="訊息排期">
            <div className="amsg-schedule-heading"><h4>訊息排期</h4><span>{tasks.length} 項</span></div>
            {tasks.length === 0 && <div className="amsg-schedule-empty">
              <p>暫無排期</p><span>TA 或你安排的訊息會顯示在這裡。</span>
            </div>}
            {/* 一次 render 内所有任务用同一个 now，免得同屏卡片踩在不同的时刻上判定。 */}
            <div className="space-y-2">
              {tasks.map((t) => {
                // 循环任务显示的是「下一次」，不是创建时那个锚点（见 currentOccurrenceMs）。
                const occurrenceMs = currentOccurrenceMs(t, now);
                const missingRemote = isRemoteMissingTask(t, knownRemoteUuids, now);
                const remoteInfo = remoteTaskInfo?.get(t.taskUuid);
                // 远端记录的「上一次没发出去」——worker 只在失败时写、成功不清，
                // 文案里带时间就不会把老记录读成「现在还坏着」。
                const remoteErrorText = describeRemoteLastError(remoteInfo?.lastError, formatTaskTime);
                const progress = describeTaskProgress(t, knownRemoteUuids, now, remoteInfo?.status, cloudCronPaused);
                const isPausedProgress = progress === '后台已暂停' || progress === '已暂停·待恢复';
                return (
                  <div key={t.taskUuid} className={`rounded-xl border px-3 py-2.5 text-xs ${editingTaskUuid === t.taskUuid ? 'border-primary bg-primary/5' : 'border-slate-200 bg-white'}`}>
                    {/* 按钮只跟时间共用第一行，下面的标签和内容占满整宽，不被按钮那一列挤窄。
                        卡片不显示短编号：用户靠时间和内容认任务，编号只在给角色看的清单里有用。 */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-bold text-slate-700 text-[13px] min-w-0">
                        {formatTaskTime(occurrenceMs ?? t.firstSendTime)}
                      </div>
                      <div className="flex gap-2 shrink-0">
                        {enabled ? (
                          <button
                            onClick={() => { setEditingTaskUuid(t.taskUuid); setTaskEditorOpen(true); }}
                            disabled={!globalReady}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-600 font-bold disabled:opacity-40"
                          >
                            編輯
                          </button>
                        ) : null}
                        <button
                          onClick={() => void handleCancelTask(t)}
                          disabled={!globalReady}
                          className="px-2.5 py-1.5 rounded-lg bg-red-50 text-red-500 font-bold disabled:opacity-40"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                    {/* 状态拆成可换行的小标签，不截断：「发没发」排最前，是用户最想先看到的。 */}
                    <div className="flex flex-wrap gap-1 mt-1.5 text-[10px]">
                      {(() => {
                        const tone = progress === '发送失败' ? 'bg-red-50 text-red-500'
                          : isPausedProgress ? 'bg-amber-50 text-amber-700'
                          : progress === '待触发' ? 'bg-primary/10 text-primary' : 'bg-slate-100 text-slate-500';
                        return <span className={`px-1.5 py-0.5 rounded-md font-bold ${tone}`}>{progress}</span>;
                      })()}
                      {[describeRecurrence(t.recurrenceType), describeExpirePolicy(t.expirePolicy), t.source === 'character' ? '角色创建' : '手动创建'].map((label) => (
                        <span key={label} className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500">{label}</span>
                      ))}
                    </div>
                    {/* 提示方向 / 灵感可能很长，完整换行显示，不截断。 */}
                    <div className="text-slate-500 mt-1.5 leading-relaxed break-words">{describeTaskMode(t)}</div>
                    {isPausedProgress ? (
                      <div className="text-amber-700 mt-1 text-[11px] leading-relaxed">
                        {progress === '已暂停·待恢复'
                          ? '後台任務已被暫停，因此到點未觸發；在上方恢復或前往「設定 → 主動訊息 2.0」恢復後台任務後會處理'
                          : '後台任務已被暫停，恢復前到點不會觸發；可在上方直接恢復或前往「設定 → 主動訊息 2.0」恢復'}
                      </div>
                    ) : null}
                    {missingRemote ? (
                      <div className="text-slate-400 mt-1 text-[11px]">⚠ 雲端已無此任務（可能已發送或在別處取消）</div>
                    ) : null}
                    {remoteErrorText ? (
                      <div className="text-amber-600 mt-1 text-[11px]">⚠ {remoteErrorText}</div>
                    ) : null}
                    {/* 上面那行只留得下原因的关键半句，状态码和上游原话的其余部分都截掉了。
                        原文收在这里，排查或者截图问人时点开就能看到全文。stale 是个机器词，没有原文可看。 */}
                    {remoteErrorText && remoteInfo?.lastError?.reason && remoteInfo.lastError.reason !== 'stale' ? (
                      <details className="mt-0.5">
                        <summary className="cursor-pointer text-[10px] font-bold text-slate-400">原文</summary>
                        <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-[10px] leading-relaxed text-slate-500 bg-slate-50 rounded-lg p-2 select-text">
                          {remoteInfo.lastError.reason}
                        </pre>
                      </details>
                    ) : null}
                    {t.lastError ? (
                      <div className="text-red-500 mt-1 text-[11px]">{t.lastError}</div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        {enabled && <section className="amsg-character-manual" aria-label="手動安排">
          <div><h4>手動安排 <small>可選</small></h4><p>指定時間或內容時使用，不是開啟功能的必填項。</p></div>
          <button type="button" className="amsg-button-secondary" disabled={!globalReady || globalPaused || isSubmitting} onClick={() => { setEditingTaskUuid(null); setTaskEditorOpen(true); }}>新增定時任務 <span aria-hidden>→</span></button>
        </section>}
        </>}
        {enabled && taskEditorOpen ? (
          <>
            <div>
              <p className="amsg-caption mb-3">選擇發送方式，再設定時間。</p>
              <div className="amsg-task-modes" aria-label="發送方式">
                {MODE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={mode === option.id}
                    onClick={() => {
                      setMode(option.id);
                      // fixed 进不了 worker 闸（taskNeedsLlm=false），策略统一钉成 force。
                      if (option.id === 'fixed') setExpirePolicy('force');
                    }}
                    className="amsg-task-mode"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p className="amsg-caption mt-2" aria-live="polite">
                {mode === 'fixed' ? <>到點直接發送你寫好的內容，<strong>不經過 AI 生成。</strong></> : MODE_OPTIONS.find(option => option.id === mode)?.desc}
              </p>
            </div>

            <div>
              <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">首次發送時間</label>
              <input
                type="datetime-local"
                value={firstSendTime}
                onChange={(event) => setFirstSendTime(event.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
              />
            </div>

            <div>
              <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2 block pl-1">重複方式</label>
              <div className="grid grid-cols-3 gap-2">
                {RECURRENCE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    onClick={() => setRecurrenceType(option.id)}
                    className={`py-2 rounded-lg text-xs font-bold border transition-all ${recurrenceType === option.id ? 'bg-primary text-white border-primary' : 'bg-white border-slate-200 text-slate-600'}`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="text-[11px] text-slate-400 mt-2 pl-1">
                2.0 標準版目前只支援：一次 / 每天 / 每週。30 分鐘、1 小時、2 小時這類間隔暫時不支援。
              </div>
            </div>

            {mode !== 'fixed' ? (
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2 block pl-1">到點時使用者正在聊天</label>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    { id: 'expire', label: '看情況', desc: 'ta 看著對話決定說不說' },
                    { id: 'force', label: '到點必發', desc: '鬧鐘型，照發' },
                  ] as const).map((option) => (
                    <button
                      key={option.id}
                      onClick={() => setExpirePolicy(option.id)}
                      className={`py-2 rounded-lg text-xs font-bold border transition-all ${expirePolicy === option.id ? 'bg-primary text-white border-primary' : 'bg-white border-slate-200 text-slate-600'}`}
                    >
                      {option.label}
                      <div className={`font-normal mt-0.5 ${expirePolicy === option.id ? 'text-white/80' : 'text-slate-400'}`}>{option.desc}</div>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {mode === 'fixed' ? (
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">固定訊息內容</label>
                <textarea
                  value={userMessage}
                  onChange={(event) => setUserMessage(event.target.value)}
                  placeholder="寫下要發送的原文，TA 不會用 AI 改寫"
                  className="w-full h-28 bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-sm resize-none"
                />
              </div>
            ) : (
              <>
                {mode === 'prompted' ? <div>
                  <label className="text-[10px] font-bold text-slate-400 mb-1.5 block pl-1">這次想聊什麼</label>
                  {hintInput}
                  <p className="amsg-caption mt-1">寫話題或要求，具體訊息由 AI 生成。</p>
                </div> : <details key={editingTaskUuid || 'new'} open={promptHint ? true : undefined}>
                  <summary className="cursor-pointer text-xs text-slate-500 py-2">補充靈感（可選）</summary>
                  <p className="amsg-caption mb-2">僅供參考，TA 仍可自行選擇話題。</p>
                  {hintInput}
                </details>}
              </>
            )}

            {mode !== 'fixed' && <p className="pt-1 border-t border-slate-100 text-xs text-slate-400">
              聊天內容以最近成功同步到後台的為準。AI 生成使用當前聊天主 API，費用由該 API 承擔。
            </p>}
          </>
        ) : null}
      </div>
    </Panel>
    {/* 跟主面板并排渲染而不是塞进它里面：Modal 的卡片带进场动画（transform），嵌在里面的
        fixed 浮层会被困在卡片里、跟着裁掉。后渲染的这个自然盖在上面。 */}
    <ActiveMsg2PacingModal
      isOpen={isOpen && pacingOpen}
      fullPage={fullPage}
      onClose={() => setPacingOpen(false)}
      initial={pickPacingSettings(saved)}
      selfRecurringTaskCount={selfRecurringTaskCount}
      onSubmit={handleSavePacing}
    />
    {confirmDialog}
    </>
  );
};

export default React.memo(ActiveMsg2SettingsModal);
