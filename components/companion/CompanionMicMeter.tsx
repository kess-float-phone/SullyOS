import React from 'react';
import type { ListeningDiagnostics } from '../../utils/companion/listening';
import './CompanionMicMeter.css';

// Only the open diagnostic meter subscribes to the five audio packets per second.
export class CompanionMicLevels {
  private latest?: ListeningDiagnostics;
  private events = new EventTarget();
  snapshot = () => this.latest;
  subscribe = (notify: () => void) => {
    this.events.addEventListener('change', notify);
    return () => this.events.removeEventListener('change', notify);
  };
  update = (data?: ListeningDiagnostics) => {
    this.latest = data;
    this.events.dispatchEvent(new Event('change'));
  };
}

export function LiveCompanionMicMeter({ levels, active }: { levels: CompanionMicLevels; active: boolean }) {
  const data = React.useSyncExternalStore(levels.subscribe, levels.snapshot);
  return <CompanionMicMeter data={data} active={active}/>;
}

export function CompanionMicMeter({ data, active }: { data?: ListeningDiagnostics; active: boolean }) {
  if (!data) return null;
  const db = data.rms > 0 ? 20 * Math.log10(data.rms) : -60;
  const level = Math.round(Math.max(0, Math.min(100, (db + 60) / 60 * 100)));
  const note = !active ? '已停止收音，畫面保留最後一次的資料。' : data.muted ? '目前沒有收到聲音，請確認麥克風是否靜音。'
    : data.contextState !== 'running' ? '瀏覽器還沒開始收音，請回到這個頁面重新開啟。'
    : !data.packets ? '正在等待麥克風收音…'
    : data.quietSeconds >= 5 ? '最近 5 秒音量很小或沒有聲音。如果你正在說話，請確認瀏覽器選的是哪一支麥克風。'
    : data.responses ? '豆包已回應，確認文字後才會傳給角色。' : '正在傳送錄音，等候豆包辨識。';
  return <div className="companion-mic-meter" aria-label="麥克風收音狀態">
    <div className="companion-mic-device">麥克風：{data.device}</div>
    <div className="companion-mic-level"><span>輸入音量</span><meter aria-label="麥克風輸入音量" min={0} max={100} value={level}/><span>{level}%</span></div>
    <div>已傳送 {(data.packets * 0.2).toFixed(1)} 秒 · {data.packets} 包 · 收到 {data.responses} 次回應</div>
    <small>{note}</small>
  </div>;
}
