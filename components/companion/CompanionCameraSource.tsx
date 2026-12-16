import React, { useCallback, useEffect, useRef, useState } from 'react';

import { CallChoice } from '../call/CallChoice';

/** Device identities stay in this page, never in settings, prompts or telemetry. */
export function CompanionCameraSource({ selected, active, change, selectRef }: {
  selected: string; active: boolean; change: (id: string) => void;
  selectRef?: React.Ref<HTMLElement>;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [problem, setProblem] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    if (!navigator.mediaDevices?.enumerateDevices) {
      setProblem('浏览器未提供设备列表，请在浏览器的相机设置中选择输入设备。');
      return;
    }
    setRefreshing(true);
    try {
      const next = await navigator.mediaDevices.enumerateDevices();
      if (current !== generation.current) return;
      setDevices(next.filter(device => device.kind === 'videoinput' && device.deviceId));
      setProblem('');
    } catch {
      if (current === generation.current) setProblem('暂时无法读取摄像头列表，请允许此站使用相机后刷新设备。');
    } finally { if (current === generation.current) setRefreshing(false); }
  }, []);
  useEffect(() => {
    void refresh();
    const media = navigator.mediaDevices;
    const changed = () => { void refresh(); };
    media?.addEventListener?.('devicechange', changed);
    return () => { generation.current++; media?.removeEventListener?.('devicechange', changed); };
  }, [refresh, active]);

  return <div className="companion-camera-source">
    <div>
      <div className="companion-device-picker"><span>攝像頭來源</span>
        <CallChoice label="攝像頭來源" summaryRef={selectRef} value={selected} onChange={change} options={[
          { value: '', label: '自动选择（手机优先后摄）' },
          ...(selected && !devices.some(device => device.deviceId === selected) ? [{ value: selected, label: '所选设备暂不可见，请刷新设备' }] : []),
          ...devices.map((device, index) => ({ value: device.deviceId, label: device.label || `摄像头 ${index + 1}（名称待授权）` })),
        ]}/>
      </div>
      <button type="button" onClick={() => void refresh()} disabled={refreshing}>{refreshing ? '正在重新整理' : '重新整理裝置'}</button>
    </div>
    {problem && <p role="status">{problem}</p>}
    <details><summary>使用 VTS / OBS 虛擬攝像頭</summary>
      <p>先在 VTS 開啟 Activate Virtual Webcam，或在 OBS 點選「啟動虛擬攝像機」，然後重新整理裝置，選擇 VTubeStudioCam 或 OBS Virtual Camera，再點「開啟鏡頭」。切換來源會關閉目前鏡頭並停止本輪迴覆。</p>
      <p>列表不全或沒有裝置名稱時，先在瀏覽器位址列允許此站使用相機，再重新整理裝置；新裝虛擬攝像頭後可能需要重啟瀏覽器。本次選擇僅在目前頁面保留。</p>
    </details>
  </div>;
}
