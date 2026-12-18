// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  native: true,
  config: vi.fn(), status: vi.fn(), browser: vi.fn(), remote: vi.fn(), diagnostics: vi.fn(),
  compare: vi.fn(), reset: vi.fn(), catchUp: vi.fn(),
}));
vi.mock('./activeMsgClient', () => ({
  ActiveMsgClient: { getGlobalConfig: mock.config, getPushStatus: mock.status, getRemotePushSubscription: mock.remote, resetPushSubscription: mock.reset },
  compareRemotePushSubscription: mock.compare, fetchWorkerDiagnostics: mock.diagnostics,
  readAmsgFailKind: () => 'unknown',
}));
vi.mock('./pushSubscribeShared', () => ({ detectCapacitorNative: () => mock.native, readBrowserPushState: mock.browser }));
vi.mock('./activeMsgRuntime', () => ({ catchUpMissedPushesManually: mock.catchUp }));
vi.mock('./analytics', () => ({ trackEvent: vi.fn(), bucketRetryCount: vi.fn() }));
import PushSubscriptionPanel from '../components/settings/PushSubscriptionPanel';

const nativeReady = { supported: true, permission: 'granted', hasSubscription: true, transport: 'unified-push', localEndpoint: 'https://ntfy.example.test/device', distributor: 'io.heckel.ntfy' };
let root: Root;
let host: HTMLDivElement;
const onOpenSettings = vi.fn();
const addToast = vi.fn();
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.native = true;
  mock.config.mockResolvedValue({ workerUrl: 'https://worker.example.test' });
  mock.status.mockResolvedValue(nativeReady);
  mock.remote.mockResolvedValue({ exists: true, endpoint: nativeReady.localEndpoint, updatedAt: 1 });
  mock.compare.mockReturnValue('matched');
  mock.diagnostics.mockResolvedValue({ reachable: true, report: { storage: { pushDelivery: { probed: true, gone: null } } } });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const render = async () => { await act(async () => root.render(React.createElement(PushSubscriptionPanel, { addToast, onOpenSettings }))); };
const click = async (text: string) => {
  const button = [...host.querySelectorAll('button')].find(button => button.textContent === text);
  expect(button).toBeTruthy(); await act(async () => button!.click());
};

describe('通知状态按实际通道展示', () => {
  it('总开关暂停后打开原生设备状态不发起云端检查', async () => {
    mock.config.mockResolvedValue({ workerUrl: 'https://worker.example.test', enabled: false });
    await render();
    expect(mock.remote).not.toHaveBeenCalled();
    expect(mock.diagnostics).not.toHaveBeenCalled();
    expect(mock.reset).not.toHaveBeenCalled();
    expect(host.textContent).toContain('總開關已暫停');
  });
  it('正常 APK 读取原生状态和端点，不用缺失的浏览器接口判红', async () => {
    await render();
    expect(mock.browser).not.toHaveBeenCalled();
    expect(mock.compare).toHaveBeenCalledWith(nativeReady.localEndpoint, expect.objectContaining({ endpoint: nativeReady.localEndpoint }));
    expect(host.textContent).toContain('已連接');
    expect(host.textContent).toContain('已登記（就是這台裝置）');
    expect(host.querySelector('.text-rose-600')).toBeNull();
    expect(host.textContent).not.toContain('重置訂閱');
    await click('打開設定與通知測試');
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(mock.reset).not.toHaveBeenCalled();
  });
  it('APK 真的缺少 ntfy 或通知权限时给出可处理的提示', async () => {
    mock.status.mockResolvedValue({ ...nativeReady, hasSubscription: false, permission: 'denied', needsDistributor: true, localEndpoint: null });
    mock.compare.mockReturnValue('missing');
    await render();
    expect(host.textContent).toContain('等待連接 ntfy');
    expect(host.textContent).toContain('系統沒有允許 App 顯示通知');
    expect(host.textContent).not.toContain('浏览器的站点设置');
    expect(host.textContent).not.toContain('已連接');
  });
  it('原生桥失败不会误报为无权限或没有登记，也可以重试', async () => {
    mock.status.mockRejectedValueOnce(new Error('bridge unavailable'));
    await render();
    expect(host.textContent).toContain('暫時無法讀取');
    expect(host.textContent).not.toContain('没有登记');
    expect(host.textContent).not.toContain('已連接');
    await click('重新整理');
    expect(host.textContent).toContain('已連接');
    expect(host.textContent).not.toContain('暫時無法讀取');
  });
  it('APK 使用第三方 App 时仍展示选中的第三方通道', async () => {
    mock.config.mockResolvedValue({ workerUrl: 'https://worker.example.test', pushMode: 'third-party', thirdPartyPush: { provider: 'bark', token: 'test-device', serverUrl: 'https://api.day.app' } });
    await render();
    expect(host.textContent).toContain('第三方推播 App');
    expect(host.textContent).toContain('重新登記到 Worker');
    expect(mock.status).not.toHaveBeenCalled();
    expect(mock.browser).not.toHaveBeenCalled();
  });
  it('网页仍检查浏览器权限、Service Worker 和订阅，保留真实故障', async () => {
    mock.native = false;
    mock.browser.mockResolvedValue({ supported: true, permission: 'denied', swState: 'activated', endpoint: null, endpointDead: false, channel: 'FCM', capacitorNative: false });
    mock.compare.mockReturnValue('missing');
    await render();
    expect(host.textContent).toContain('瀏覽器支援');
    expect(host.textContent).toContain('Service Worker');
    expect(host.textContent).toContain('重置訂閱');
    expect(host.querySelector('.text-rose-600')).not.toBeNull();
    expect(mock.status).not.toHaveBeenCalled();
  });
  it('补收为空不据此宣称推送连接正常', async () => {
    mock.catchUp.mockResolvedValue({ written: 0, scanned: 0, stale: 0 });
    await render(); await click('找回沒收到的訊息');
    expect(addToast).toHaveBeenCalledWith('雲端暫時沒有可補收的訊息。', 'info');
  });
});
