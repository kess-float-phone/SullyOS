import React, { useEffect, useState } from 'react';

export function CompanionVideoStatus({ active, analyzing, paused, configured, clip, lastSeen, problem, retry, configure }: {
  active: boolean; analyzing: boolean; paused: boolean; configured: boolean;
  clip?: { from: number; to: number }; lastSeen?: number; problem: string;
  retry(): void; configure(): void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  if (!active) return null;
  const age = (timestamp: number) => Math.max(0, Math.floor((now - timestamp) / 1000));
  return <div className="companion-video-status" aria-label="影片理解狀態" data-state={paused ? 'paused' : analyzing ? 'analyzing' : 'recording'}>
    <div><strong>{!configured ? '僅實時預覽' : paused ? '影片理解已暫停' : analyzing ? '正在分析一段影片' : '正在採集下一段影片'}</strong>
      {configured && paused && <button type="button" onClick={retry}>重試影片理解</button>}
      {!configured && <button type="button" onClick={configure}>配置影片 API</button>}
    </div>
    <small>{analyzing && clip ? `分析中的片段：${Math.max(1, Math.round((clip.to - clip.from) / 1000))} 秒，结束于 ${age(clip.to)} 秒前。` : ''}
      {lastSeen !== undefined ? ` 最近已理解的画面结束于 ${age(lastSeen)} 秒前${age(lastSeen) > 20 ? '，可能已过时' : ''}。` : ' 尚無影片理解結果。'}</small>
    {problem && <p role="alert">{problem} 實時預覽仍保留。</p>}
  </div>;
}
