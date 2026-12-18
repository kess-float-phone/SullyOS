// 设置页的「推送订阅状态」面板。
//
// 主动消息 2.0 最难自己发现的故障是「静默失联」：任务建得成、界面全绿、到点一条
// 消息都不来。原因通常在推送这条链路上——权限没给、订阅被浏览器吊销、或者 worker
// 上登记的订阅根本不是这台设备。这个面板把这条链路从头到尾摊开，最后一行「云端
// 登记」正是拆穿静默失联的那一行。
//
// 只读诊断走 pushSubscribeShared 的 readBrowserPushState（各推送层共用同一份判定），
// 重置走 ActiveMsgClient 的 amsg2 路径——退订、按 worker 自己的 VAPID 重订、再覆盖
// 登记回 worker。三步缺一不可，少了最后一步就是把这个面板要治的病再犯一遍。

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AmsgIcon } from './AmsgArtwork';
import {
  ActiveMsgClient,
  compareRemotePushSubscription,
  fetchWorkerDiagnostics,
  readAmsgFailKind,
  type AmsgPushRegistrationState,
  type AmsgRemotePushSubscription,
  type ActiveMsg2PushStatus,
} from '../../utils/activeMsgClient';
import {
  judgePushDeliveryFailure,
  type AmsgPushDeliveryProbe,
} from '../../utils/amsgDiagnostics';
import { catchUpMissedPushesManually } from '../../utils/activeMsgRuntime';
import { AMSG_GLOBAL_CONFIG_EVENT, isAmsg2GloballyEnabled, isAmsg2WorkerActive } from '../../utils/amsgGlobalGate';
import { detectCapacitorNative, readBrowserPushState, type BrowserPushState } from '../../utils/pushSubscribeShared';
import { IS_IOS_PACKAGE } from '../../utils/iosPackage';
import {
  describeElapsed,
  describePermission,
  describeServiceWorker,
  describeSubscription,
  describeSupport,
  hasLiveFailure,
  isSupportBad,
  liveFailureKind,
} from '../../utils/pushDiagnosticsView';
import { bucketRetryCount, trackEvent } from '../../utils/analytics';
import {
  buildThirdPartyPushEndpoint,
  getThirdPartyPushProviderMeta,
  validateThirdPartyPushConfig,
  type ThirdPartyPushConfig,
} from '../../utils/amsgThirdPartyPush';

interface PushSubscriptionPanelProps {
  addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onOpenSettings?: () => void;
  active?: boolean;
  workspace?: boolean;
  testResult?: 'idle' | 'sending' | 'sent' | 'failed';
}

/** 连续几次僵尸失败之后，「重置订阅」升级成「深度重置」。 */
const DEEP_RESET_THRESHOLD = 3;

const Row: React.FC<{ label: string; value: string; bad?: boolean; warning?: boolean }> = ({ label, value, bad, warning }) => (
  <div className="amsg-status-row flex items-start justify-between gap-3">
    <span className="amsg-status-label text-slate-500 shrink-0"><AmsgIcon name={label.includes('權限') || label.includes('本機') ? 'device' : label.includes('環境') ? 'signal' : label.includes('投遞') ? 'clock' : label.includes('測試') ? 'bell' : 'link'} />{label}</span>
    <span className={`amsg-status-value text-right font-medium break-words min-w-0 ${bad ? 'text-rose-600' : warning ? 'text-amber-700' : value === '已授權' || value === '已連接' ? 'amsg-status-ok' : 'text-slate-700'}`}>{value}</span>
  </div>
);


const REGISTRATION_TEXT: Record<AmsgPushRegistrationState, { value: string; bad: boolean }> = {
  'worker-unset': { value: '還沒填 Worker 地址', bad: true },
  unreachable: { value: '問不到（Worker 連不上，或版本太舊沒這個介面）', bad: true },
  missing: { value: '沒有登記', bad: true },
  'other-endpoint': { value: '登記的是別的裝置', bad: true },
  matched: { value: '已登記（就是這台裝置）', bad: false },
};

const PushSubscriptionPanel: React.FC<PushSubscriptionPanelProps> = ({ addToast, onOpenSettings, active = true, workspace = false, testResult }) => {
  const native = detectCapacitorNative();
  const [nativeStatus, setNativeStatus] = useState<ActiveMsg2PushStatus | null>(null);
  const [readError, setReadError] = useState('');
  const requestId = useRef(0);
  const [browser, setBrowser] = useState<BrowserPushState | null>(null);
  const [remote, setRemote] = useState<AmsgRemotePushSubscription | null>(null);
  const [pushMode, setPushMode] = useState<'web-push' | 'third-party'>('web-push');
  const [thirdPartyConfig, setThirdPartyConfig] = useState<ThirdPartyPushConfig | null>(null);
  // 「登记的确实是这台设备，但推送根本送不到」——只有 Worker 那侧的投递结果知道这件事。
  // null = 还没问到（没填 Worker / 连不上），那时这一行照实说「没查到」。
  const [delivery, setDelivery] = useState<AmsgPushDeliveryProbe | null>(null);
  const [workerConfigured, setWorkerConfigured] = useState(false);
  const [globallyPaused, setGloballyPaused] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);
  // 连续几次僵尸失败。不落盘：刷新页面就归零，用户不会莫名其妙看到一个红按钮。
  const [zombieStreak, setZombieStreak] = useState(0);

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    setRefreshing(true);
    setReadError('');
    try {
      const config = await ActiveMsgClient.getGlobalConfig();
      const configured = Boolean(config?.workerUrl?.trim());
      const workerActive = isAmsg2WorkerActive(config);
      setGloballyPaused(configured && !isAmsg2GloballyEnabled(config));
      const thirdParty = config?.pushMode === 'third-party';
      // APK 与配置页共用原生通道读数，不能拿 WebView 缺少浏览器接口当作故障。
      // 各项独立失败；原生桥查不到时仍可以查看云端结果，也不伪装成「没订阅」。
      const [local, remoteResult, diagnostic] = await Promise.allSettled([
        thirdParty ? Promise.resolve(null) : native ? ActiveMsgClient.getPushStatus() : readBrowserPushState(),
        workerActive ? ActiveMsgClient.getRemotePushSubscription() : Promise.resolve(null),
        workerActive ? fetchWorkerDiagnostics() : Promise.resolve(null),
      ]);
      if (id !== requestId.current) return;
      setBrowser(!native && local.status === 'fulfilled' ? local.value as BrowserPushState | null : null);
      setNativeStatus(native && local.status === 'fulfilled' ? local.value as ActiveMsg2PushStatus | null : null);
      if (local.status === 'rejected') setReadError('暫時無法讀取這台裝置的通知狀態，請重新整理重試。');
      setPushMode(thirdParty ? 'third-party' : 'web-push');
      setThirdPartyConfig(config?.thirdPartyPush ?? null);
      setWorkerConfigured(configured);
      setRemote(remoteResult.status === 'fulfilled' ? remoteResult.value : null);
      // 「推送有没有真的送出去」是 Worker 那侧算好的（见 /debug 的 pushDelivery）。
      // 这一行和体检面板读的是同一份，不会一个说红一个说绿。
      const probe = diagnostic.status === 'fulfilled' ? diagnostic.value : null;
      setDelivery(probe?.reachable ? probe.report.storage.pushDelivery ?? null : null);
    } catch {
      if (id === requestId.current) setReadError('暫時無法讀取通知設定，請重新整理重試。');
    } finally {
      if (id === requestId.current) setRefreshing(false);
    }
  }, [native]);

  useEffect(() => { if (active) void refresh(); return () => { requestId.current += 1; }; }, [refresh, active]);
  useEffect(() => {
    const onGlobalCfg = () => { if (active) void refresh(); };
    window.addEventListener(AMSG_GLOBAL_CONFIG_EVENT, onGlobalCfg);
    return () => window.removeEventListener(AMSG_GLOBAL_CONFIG_EVENT, onGlobalCfg);
  }, [refresh, active]);

  const isThirdParty = pushMode === 'third-party';
  const tpValidation = isThirdParty ? validateThirdPartyPushConfig(thirdPartyConfig) : null;
  const thirdPartyEndpoint = isThirdParty && tpValidation?.ok && tpValidation.normalized
    ? buildThirdPartyPushEndpoint({
      provider: tpValidation.normalized.provider,
      token: tpValidation.normalized.token,
      serverUrl: tpValidation.normalized.serverOrigin,
    })
    : null;
  const thirdPartyMeta = isThirdParty ? getThirdPartyPushProviderMeta(thirdPartyConfig?.provider) : null;

  const deepMode = !native && !isThirdParty && zombieStreak >= DEEP_RESET_THRESHOLD;

  const handleReset = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      if (deepMode) {
        await ActiveMsgClient.deepResetPushSubscription();
      } else {
        await ActiveMsgClient.resetPushSubscription();
      }
      setZombieStreak(0);
      addToast('訂閱已重建，並登記到了 Worker 上。', 'success');
      // 只报「成不成 / 是哪一档 / 之前失败了几次」，全是源码里写死的枚举。
      trackEvent(deepMode ? '深度重置推送订阅' : '重置推送订阅', {
        result: 'success',
        attempt: bucketRetryCount(zombieStreak),
      });
    } catch (error: any) {
      const failKind = readAmsgFailKind(error);
      // 僵尸端点是「重试也没用」的那一类，攒够次数把按钮升级成深度重置。
      // 别的失败（没配 VAPID、权限被拒、断网）换深度重置一点用没有，不计数。
      if (failKind === '端点僵尸') setZombieStreak((count) => count + 1);
      // 报错原文可能带 push endpoint，只留在 toast 和控制台里，不进上报。
      addToast(error?.message || '重置訂閱失敗。', 'error');
      trackEvent(deepMode ? '深度重置推送订阅' : '重置推送订阅', {
        result: failKind,
        attempt: bucketRetryCount(zombieStreak),
      });
    } finally {
      setResetting(false);
      await refresh();
    }
  };

  /**
   * 手动补收：去云端账本上把没收到的消息捞回来。
   *
   * 结果照实说，不含糊：捞回来几条、翻过多少条都报出来。「一条都没补回来」跟「压根没读成」
   * 是两个结论，用户拿它决定下一步该干嘛（前者说明消息不在账本上、该查别处，后者只是这趟
   * 没读成、再点一次就行），混在一起说等于什么都没说。
   */
  const handleCatchUp = async () => {
    setCatchingUp(true);
    try {
      const { written, scanned, stale } = await catchUpMissedPushesManually();
      if (written > 0) {
        // 补回来了，但同一趟里还有超窗的——两件事都得说，不然用户以为全找回来了。
        addToast(
          stale > 0
            ? `補回 ${written} 條訊息，去聊天裡看看。另有 ${stale} 條超過兩天，拿不回來了。`
            : `補回 ${written} 條訊息，去聊天裡看看。`,
          'success',
        );
      } else if (stale > 0) {
        // 有本该收到的消息、但全都过了两天：说清楚是「丢了」不是「没有」——这是用户
        // 唯一一次知道这件事的机会，含糊过去他会以为链路是好的。
        addToast(`有 ${stale} 條訊息超過兩天沒能收到，已經拿不回來了。`, 'error');
      } else if (scanned > 0) {
        // 账本上有行，但没一条是该上屏的聊天内容（思维链、工具请求这些不进聊天流）。
        addToast('雲端暫存裡沒有未收到的聊天訊息。', 'info');
      } else {
        addToast('雲端暫時沒有可補收的訊息。', 'info');
      }
    } catch (error: any) {
      addToast(error?.message || '讀取雲端暫存訊息失敗，請稍後再試。', 'error');
    } finally {
      setCatchingUp(false);
    }
  };

  const effectiveLocalEndpoint = isThirdParty ? thirdPartyEndpoint : native ? nativeStatus?.localEndpoint : browser?.endpoint;
  const registration: AmsgPushRegistrationState = workerConfigured && !globallyPaused
    ? compareRemotePushSubscription(effectiveLocalEndpoint, remote)
    : 'worker-unset';
  const registrationText = globallyPaused
    ? { value: '總開關已暫停（不連接 Worker）', bad: false }
    : REGISTRATION_TEXT[registration];

  // 上一次推送到底送没送到。判定跟体检面板共用 judgePushDeliveryFailure——两处各写一套的话，
  // 用户会看到一个红一个绿，而这正是他判断该不该重置订阅的唯一依据。
  const deliveryVerdict = judgePushDeliveryFailure(delivery);
  const deliveryText: { value: string; bad: boolean } = globallyPaused
    ? { value: '總開關已暫停', bad: false }
    : !workerConfigured
    ? { value: '尚未設定後台', bad: false }
    : !delivery ? { value: '暫時無法讀取投遞記錄', bad: false }
    : !delivery.probed
      ? { value: delivery.reason === 'unsupported' ? '這台 Worker 還不查' : '沒查成', bad: false }
      : delivery.gone && deliveryVerdict
        ? { value: `被推送服務退回（${delivery.gone.status}）`, bad: true }
        // 有旧账但已经不算数了：说清楚「那是上一条订阅的事」，别让人以为从来没坏过。
        : { value: delivery.gone ? '這條訂閱登記之後沒被退回過' : '沒有被退回的記錄', bad: false };

  const resetLabel = resetting
    ? (deepMode ? '深度重置中…' : '重置中…')
    : isThirdParty
      ? '重新登記到 Worker'
      : (deepMode ? '深度重置' : '重置訂閱');

  return (
    <div className={workspace ? 'amsg-status-workspace' : undefined}>
      <p className="text-xs text-slate-500 mb-3 leading-relaxed">
        {native && !isThirdParty
          ? '這裡檢查 App 的通知權限、通道與雲端登記。是否實際收到通知，請用測試通知確認。'
          : '查看目前通知通道是否登記到妳的 Worker；如果有遺漏，也可以在這裡補收訊息。'}
      </p>
      {readError && <p role="status" className="mb-3 text-xs leading-relaxed text-amber-700">{readError}</p>}

      <div className="amsg-status-box bg-slate-50/70 rounded-2xl p-4 border border-slate-100">
        <div className="flex items-center justify-between mb-3">
          <p className="text-xs font-semibold text-slate-600">{workspace ? '目前連線' : '連線狀態'}</p>
          <button
            onClick={() => {
              // 全是浏览器/设备状态的固定枚举，不含端点地址、也不含任何用户配置值
              if (browser && !native && !isThirdParty) trackEvent('刷新 Web Push 诊断', {
                permission: browser.permission,
                subscription: !browser.endpoint ? 'none' : browser.endpointDead ? 'dead' : 'active',
                swState: browser.swState === 'activated' ? 'activated' : browser.swState === 'none' ? 'none' : 'other',
                platform: browser.capacitorNative ? 'capacitor_native' : browser.iosNeedsPwa ? 'ios_needs_pwa' : 'normal',
                registration,
                // 「接口全在但这台设备就是建不出订阅」的唯一可见出口。取的是共用层那个
                // 固定枚举，不含报错原文。
                lastFailure: liveFailureKind(browser) ?? 'none',
                // 「登记全对但推送被退回」有多普遍。四个取值全是这儿写死的字面量，
                // 不带状态码原文、不带端点、不带失败原因。
                delivery: !delivery || !delivery.probed ? 'unknown'
                  : delivery.gone && deliveryVerdict ? 'gone'
                    : delivery.gone ? 'recovered' : 'clean',
              });
              void refresh();
            }}
            disabled={refreshing || resetting}
            className="text-[10px] px-2.5 py-1 rounded-full bg-white border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:text-slate-300"
          >
            {refreshing ? '讀取中…' : '重新整理'}
          </button>
        </div>

        {isThirdParty ? (
          <div className="space-y-1.5 text-[11px]">
            <Row label="推送模式" value="第三方推播 App" />
            <Row label="推送平台" value={(IS_IOS_PACKAGE ? thirdPartyMeta?.shortLabel : thirdPartyMeta?.label) || 'WxPusher（推薦）'} />
            <Row
              label="本機設定"
              value={tpValidation?.ok ? '已填寫' : (tpValidation?.error || '未填寫')}
              bad={!tpValidation?.ok}
            />
            <Row label="雲端登記" value={registrationText.value} bad={registrationText.bad} />
            <Row label="上次投遞" value={deliveryText.value} bad={deliveryText.bad} />
            {registration === 'other-endpoint' && (
              <div className="mt-2 p-2 bg-rose-50 border border-rose-200 rounded-lg text-[10px] text-rose-700 leading-relaxed">
                Worker 上登記的推送地址與目前本機設定不一致——點下面的「重新登記到 Worker」即可覆蓋更新。
              </div>
            )}
            {registration === 'missing' && tpValidation?.ok && (
              <div className="mt-2 p-2 bg-rose-50 border border-rose-200 rounded-lg text-[10px] text-rose-700 leading-relaxed">
                Worker 上還沒有登記這條推送通道，點下面的「重新登記到 Worker」登記即可。
              </div>
            )}
          </div>
        ) : native ? (
          <div className="space-y-3 text-xs">
            {nativeStatus && <Row label="系統通知權限" value={nativeStatus.permission === 'granted' ? '已授權' : nativeStatus.permission === 'denied' ? '未允許 · 請到系統設定開啟' : nativeStatus.permission === 'unsupported' ? '暫時無法確認' : '尚未授權'} warning={nativeStatus.permission !== 'granted'} />}
            <Row label="執行環境" value={IS_IOS_PACKAGE ? 'iOS App' : 'Android App'} />
            <Row label="通知通道" value={nativeStatus?.transport === 'unified-push' ? '第三方接收 · UnifiedPush / ntfy' : nativeStatus?.transport === 'apns' ? '系統推播（Apple APNs）' : '第三方接收（App）'} />
            {nativeStatus ? <>
              <Row label="本機通道" value={nativeStatus.hasSubscription ? '已連接' : nativeStatus.needsDistributor ? '等待連接 ntfy' : '尚未連接'} warning={!nativeStatus.hasSubscription} />
              <Row label="雲端登記" value={registrationText.value} warning={registrationText.bad} />
              {testResult && <Row label="本次通知測試" value={{ idle: '尚未測試', sending: '正在傳送…', sent: '已發出 · 請查看通知欄', failed: '傳送失敗，請重試' }[testResult]} warning={testResult === 'failed'} />}
              <Row label="上次投遞" value={deliveryText.value} bad={deliveryText.bad} />
              {nativeStatus.detail && <p className="pt-3 border-t border-slate-200 text-slate-500 leading-relaxed">{nativeStatus.detail}</p>}
              {registration === 'other-endpoint' && <p className="text-amber-700 leading-relaxed">雲端登記的是其他通知通道。若要由這台 App 接收，請在設定裡重新開啟通知。</p>}
              {nativeStatus.permission === 'denied' && <p className="text-amber-700 leading-relaxed">系統沒有允許 App 顯示通知，可以在手機的應用設定中開啟。</p>}
            </> : <p role="status" className="text-slate-500">{refreshing ? '正在讀取 App 通知狀態…' : '狀態尚未確認，請重新整理或打開通知設定檢查。'}</p>}
          </div>
        ) : browser ? (
          <div className="space-y-1.5 text-[11px]">
            <Row label="瀏覽器支援" value={describeSupport(browser)} bad={isSupportBad(browser)} />
            <Row label="通知權限" value={describePermission(browser.permission)} bad={browser.permission !== 'granted'} />
            <Row label="Service Worker" value={describeServiceWorker(browser)} bad={browser.swState !== 'activated'} />
            <Row
              label="浏览器订阅"
              value={describeSubscription(browser)}
              bad={!browser.endpoint || browser.endpointDead}
            />
            <Row label="推送通道" value={browser.channel} />
            <Row label="雲端登記" value={registrationText.value} bad={registrationText.bad} />
            {/* 上面每一行答的都是「配好了吗」，这一行答的是「实际推出去了吗」。前面全绿
                后面照样能红——那正是「任务建得成、到点没消息」最难自己发现的一种坏法。 */}
            <Row label="上次投遞" value={deliveryText.value} bad={deliveryText.bad} />

            {browser.endpoint && (
              <div className="pt-2 mt-2 border-t border-slate-200">
                <p className="text-[10px] text-slate-400 mb-1">訂閱端點（前 60 字元）</p>
                <p className={`text-[10px] font-mono break-all leading-relaxed ${browser.endpointDead ? 'text-rose-600' : 'text-slate-500'}`}>
                  {browser.endpoint.slice(0, 60)}…
                </p>
              </div>
            )}

            {browser.capabilityGap && (
              <div className="mt-2 p-2 bg-amber-50 border border-amber-200 rounded-lg text-[10px] text-amber-700 leading-relaxed">
                {browser.capabilityGap}。
              </div>
            )}
            {/* 失败原文以前只走 toast，一闪而过就没了——而这类失败恰恰最需要照着原文
                排查。这里把它固定显示出来，直到订阅真的建起来为止。 */}
            {hasLiveFailure(browser) && browser.lastSubscribeFailure && (() => {
              const failure = browser.lastSubscribeFailure!;
              const elapsed = describeElapsed(failure.at);
              return (
                <div className="mt-2 p-2 bg-rose-50 border border-rose-200 rounded-lg text-[10px] text-rose-700 leading-relaxed">
                  <p className="font-semibold mb-1">上次建訂閱失敗{elapsed && `（${elapsed}）`}</p>
                  <p>{failure.text}。</p>
                  {(failure.kind === 'channel-unreachable' || failure.kind === 'no-subscription') && (
                    <p className="mt-1.5 pt-1.5 border-t border-rose-200">
                      這一類<b>重試多少次都是一樣的結果</b>，問題不在這個站點、也不在權限，
                      換個瀏覽器、換個網路或換台裝置才有用，或者在「主動訊息 2.0」設定裡改用「第三方推送 App（WxPusher / Bark / MeoW）」。
                    </p>
                  )}
                </div>
              );
            })()}
            {browser.endpointDead && (
              <div className="mt-2 p-2 bg-rose-50 border border-rose-200 rounded-lg text-[10px] text-rose-700 leading-relaxed">
                订阅地址变成了 <code className="font-mono">permanently-removed.invalid</code>，
                意思是瀏覽器把這條訂閱吊銷了（常見原因：很久沒打開、通知權限被改過、站點資料被清過）。
                這個網域全球都不會解析，推送發過去必然失敗。點下面的「重置訂閱」重建一條就行。
              </div>
            )}
            {deliveryVerdict?.level === 'bad' && (
              <div className={`mt-2 p-2 border rounded-lg text-[10px] leading-relaxed ${
                deliveryVerdict.level === 'bad'
                  ? 'bg-rose-50 border-rose-200 text-rose-700'
                  : 'bg-amber-50 border-amber-200 text-amber-700'
              }`}>
                <p className="font-semibold mb-1">推送被退回了</p>
                <p>{deliveryVerdict.what}。</p>
                {/* 这段解释只在坐实了的时候说：warn 那档是 Worker 问不到，上面几行本来
                    就红着，再说一句「上面都没问题」只会自相矛盾。 */}
                {deliveryVerdict.level === 'bad' && (
                  <p className="mt-1.5 pt-1.5 border-t border-current/20">
                    上面每一行<b>都沒問題</b>，壞的是那條訂閱本身——它在推送服務
                    （Chrome 走 FCM、Firefox 走 Mozilla、iOS 走 Apple）那側已經作廢了，
                    這件事只有推送服務知道，前面幾行誰都查不出來。點下面的「重置訂閱」換一條新的。
                  </p>
                )}
              </div>
            )}
            {registration === 'other-endpoint' && (
              <div className="mt-2 p-2 bg-rose-50 border border-rose-200 rounded-lg text-[10px] text-rose-700 leading-relaxed">
                Worker 上登記的訂閱不是這台裝置——主動訊息到點會推到<b>別處</b>，這台收不到。
                換過裝置、換過瀏覽器、或者換過 Worker 之後會這樣（一個帳號只存一份訂閱，後登記的頂掉先前的）。
                點「重置訂閱」把它改成這台。
              </div>
            )}
            {/* 通道不通 / 内核不支持的时候不提「点重置订阅」：那一步必挂在建订阅上，
                登记根本轮不到，上面那个失败框才是这台设备真正的结论。 */}
            {registration === 'missing' && !isSupportBad(browser) && (
              <div className="mt-2 p-2 bg-rose-50 border border-rose-200 rounded-lg text-[10px] text-rose-700 leading-relaxed">
                Worker 上一份訂閱都沒有，到點沒地方推。點「重置訂閱」登記一下這台裝置。
              </div>
            )}
            {browser.iosNeedsPwa && (
              <div className="mt-2 p-2 bg-amber-50 border border-amber-200 rounded-lg text-[10px] text-amber-700 leading-relaxed">
                偵測到 iOS Safari，但現在不是從主畫面圖示啟動的。
                iOS 的網頁推送必須先「加入主畫面」、再從主畫面圖示打開才能用；或者去「主動訊息 2.0」設定裡改用「第三方推送 App」。
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-400">{refreshing ? '讀取中…' : '狀態尚未確認，請重新整理重試。'}</p>
        )}

        {native && !isThirdParty ? (
          onOpenSettings && <button type="button" onClick={onOpenSettings} className="mt-4 w-full py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-primary">打開設定與通知測試</button>
        ) : <><button
          disabled={globallyPaused || resetting || refreshing || (!isThirdParty && browser?.capacitorNative)}
          onClick={() => void handleReset()}
          className={`mt-4 w-full py-2 rounded-xl text-xs font-bold border ${
            globallyPaused || resetting || refreshing || (!isThirdParty && browser?.capacitorNative)
              ? 'bg-slate-100 text-slate-400 border-slate-200'
              : deepMode || (!isThirdParty && browser?.endpointDead) || registrationText.bad || deliveryText.bad
                ? 'bg-rose-500 text-white border-rose-500 hover:bg-rose-600'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
          }`}
        >
          {resetLabel}
        </button>
        <p className="text-[10px] text-slate-400 mt-2 leading-relaxed">
          {isThirdParty
            ? '把目前填寫的第三方推送通道重新覆蓋登記到 Worker 上。'
            : '「重置訂閱」會清掉現在這條、重建一條，再登記到 Worker 上。換了瀏覽器、換了 Worker、或者訂閱被吊銷之後點它。'}
          {deepMode && <><br/>連著幾次都沒成，已經切到「深度重置」——它會把 Service Worker 整個裝一遍，更徹底。</>}
        </p>
        </>}

        {/* 上面那条链路修好了也追不回已经丢掉的消息——那些还在云端账本上躺着，得有人去拿。
            平时冷启动和回到前台会自动捞一次，这个按钮是给「我确实少收了东西」的时候用的：
            它连头一趟的账本存量也当补收处理，而自动那条路会把存量整批销掉（分不清哪些是
            真丢的、哪些是当时收到了只是老版本不会销账，倒出来就是重放）。 */}
        {workerConfigured && (
          <>
            <button
              disabled={globallyPaused || catchingUp || resetting || refreshing}
              onClick={() => void handleCatchUp()}
              className={`mt-3 w-full py-2 rounded-xl text-xs font-bold border ${
                globallyPaused || catchingUp || resetting || refreshing
                  ? 'bg-slate-100 text-slate-400 border-slate-200'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {catchingUp ? '正在找…' : '找回沒收到的訊息'}
            </button>
            <p className="text-[10px] text-slate-400 mt-2 leading-relaxed">
              每條訊息發出去之前，雲端都先記了一行，你這邊收到了才銷帳。所以推送要是在路上丟了
              （網路不穩、掛著代理、手機壓後台），內容還留在雲端——點它把最近一天裡漏掉的撈回來。
            </p>
          </>
        )}
      </div>
    </div>
  );
};

export default PushSubscriptionPanel;
