import React,{useEffect,useState} from 'react';
import {readHomeCompanionDebug} from '../utils/homeCompanionDebug';
const names:Record<string,string>={look:'看向用户',react:'互动回应',approach:'靠近',follow:'跟随',sit:'坐下',idle:'环顾',wander:'短途走动',phone:'看手机',furniture:'家具交互',stand:'起身',pet:'陪伴宠物'};
export default function HomeCompanionDebug(){
 const [,update]=useState(0);
 useEffect(()=>{const timer=setInterval(()=>update(n=>n+1),1000);return()=>clearInterval(timer);},[]);
 const d=readHomeCompanionDebug(),now=Date.now(),s=d?.snapshot;
 return <details className="border-b border-white/10 py-3" open><summary className="cursor-pointer text-xs font-bold text-amber-200">家園自主行為</summary>
 {!d?<p className="mt-2 text-xs text-white/50">尚無資料，進入角色家園後開始觀察。</p>:<div className="mt-2 space-y-2 text-xs leading-relaxed">
 <div className="font-bold">{d.name} · {d.active?'觀察中':'已停止'}</div>
 <div role="status">{d.status}</div>
 <div className="text-white/60">{Math.floor((now-d.updatedAt)/1000)} 秒前更新 · 下次決策冷卻 {Math.max(0,Math.ceil((d.nextAt-now)/1000))} 秒</div>
 {s&&<><div>{s.posture||'姿勢未知'} · {s.canMove?'可走動':'暫不可走動'} · {s.canIdle?'可做空閒動作':'暫不可做空閒動作'}</div><div>距離：{Number.isFinite(s.distance)?s.distance.toFixed(1)+' 房间单位':'不在同一現場'} · 附近空座：{s.canSit?'有':'暫無'}</div>{!!s.blockers?.length&&<div className="text-amber-100">限制：{s.blockers.join('；')}</div>}{!!s.manualRemaining&&<div>手動讓行約 {Math.max(0,Math.ceil((s.manualRemaining-(now-d.updatedAt))/1000))} 秒</div>}{s.userFurniture&&<div className="text-white/60">使用者正佔用傢俱動作槽；角色仍可獨立走動、回應，日程傢俱動作暫不可並行。</div>}</>}
 <div>判斷 {d.checks} 次 · 嘗試 {d.attempts} 次 · 啟動 {d.started} 次 · 未啟動 {d.failed} 次</div>
 <details><summary className="cursor-pointer text-white/60">等待原因統計（判斷次數）</summary>{Object.entries(d.reasons).sort((a,b)=>b[1]-a[1]).map(([reason,count])=><div key={reason}>{reason}：{count}</div>)}</details>
 <details><summary className="cursor-pointer text-white/60">最近動作嘗試</summary>{d.recent.length?d.recent.map((r,i)=><div key={i}>{Math.floor((now-r.at)/1000)} 秒前 · {names[r.action]||r.action}：{r.result}</div>):<div>尚未嘗試動作</div>}</details>
 <p className="text-[10px] text-white/40">僅本次家園對話，不上傳、不儲存聊天內容。啟動次數不等於完成次數。</p>
 </div>}</details>;
}
