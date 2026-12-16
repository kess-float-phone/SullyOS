import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { COMPANION_STAGES, overlapMs, type CompanionDebugStore, type CompanionDebugRequest, type CompanionDebugTurn, type CompanionStage } from '../../utils/companion/debug';

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)}s`;
const statusText = { running: '进行中', done: '结束', cancelled: '已打断', error: '出错', skipped: '跳过' };

function RequestPrompt({ request, title }: { request?: CompanionDebugRequest; title: string }) {
  const body = useMemo(() => request ? JSON.parse(request.body) : undefined, [request?.body]);
  const counts = useMemo(() => body ? {
    bytes: new TextEncoder().encode(request!.body).length,
    text: body.messages.reduce((sum: number, message: { content: unknown }) => sum + (typeof message.content === 'string'
      ? message.content.length : Array.isArray(message.content) ? message.content.reduce((n: number, part: any) => n + (part.type === 'text' ? String(part.text ?? '').length : 0), 0) : 0), 0),
  } : undefined, [body]);
  const [copied, setCopied] = useState('');
  useEffect(() => setCopied(''), [request?.body]);
  if (!request) return <p className="companion-debug-note">{title}：尚未提交請求。</p>;
  return <details className="companion-debug-prompt">
    <summary>{title} · 實際請求提示詞 · {body.messages.length} 條</summary>
    <p>模型：{body.model} · {body.stream ? '串流' : '整包'} · temperature {body.temperature} · max_tokens {body.max_tokens ?? '未指定'}</p>
    <p>文字 {counts!.text.toLocaleString()} 字元 · 請求體 {(counts!.bytes / 1024).toFixed(1)} KiB（含附圖編碼；不是 Token 數）</p>
    <p>傳輸層響應：{request.headers ? `提交后 ${seconds(request.headers.at - request.submitted)} · HTTP ${request.headers.status} · ${request.headers.streaming ? '流式响应' : '整包响应'}` : '尚未收到響應頭'}；收到響應頭不代表已生成正文。</p>
    <p>提交於 +{seconds(request.submitted)}；首段正文：{request.firstDelta === undefined ? '未觀測到（不推算首字耗時）' : `提交后 ${seconds(request.firstDelta - request.submitted)}`}</p>
    <button type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(request.body); setCopied('已复制请求体'); }
      catch { setCopied('复制失败，可选中下方文字复制'); }
    }}>複製完整請求 JSON</button><span role="status">{copied}</span>
    {body.messages.map((message: { role: string; content: unknown }, index: number) => <details key={index} className="companion-debug-message">
      <summary>{index + 1}. {message.role} · {typeof message.content === 'string' ? message.content.length : JSON.stringify(message.content)?.length ?? 0} 字元</summary>
      <pre>{typeof message.content === 'string' ? message.content : JSON.stringify(message.content, null, 2)}</pre>
    </details>)}
    {request.response !== undefined && <details className="companion-debug-message"><summary>生成的回覆全文</summary><pre>{request.response}</pre></details>}
  </details>;
}

function TurnDetails({ turn, elapsed }: { turn: CompanionDebugTurn; elapsed: number }) {
  const total = Math.max(1, turn.end ?? elapsed);
  const recallOverlap = overlapMs(turn.stages.quick_request, turn.stages.memory, total);
  const audioOverlap = overlapMs(turn.stages.quick_audio, turn.stages.full_request, total);
  const quickEnd = turn.delivery.quick?.end;
  const fullStart = turn.stages.full_audio?.start;
  const audioGap = turn.delivery.quick?.mode === 'audio' && turn.delivery.full?.mode === 'audio' && quickEnd !== undefined && fullStart !== undefined
    ? Math.max(0, fullStart - quickEnd) : undefined;
  const textMode = turn.delivery.quick?.mode === 'text' || turn.delivery.full?.mode === 'text';
  const unavailableAudio = textMode ? '不适用（文字模式）' : turn.status === 'running' ? '等待实际出声' : '未完成两段语音播放';
  return <>
    <p className="companion-debug-input">{turn.input}</p>
    {turn.quickEnabled ? <p className="companion-debug-metrics">短回覆 × 召回重疊：{turn.stages.memory?.status === 'skipped' ? '召回已跳過' : recallOverlap === undefined ? '尚未觀測到兩階段' : seconds(recallOverlap)}<br/>
      a 播放 × a′ 生成重疊：{audioOverlap === undefined ? unavailableAudio : seconds(audioOverlap)}<br/>
      兩段語音銜接空隙：{audioGap === undefined ? unavailableAudio : seconds(audioGap)}
    </p> : <p className="companion-debug-metrics">本輪只生成完整回覆 a′。</p>}
    <p className="companion-debug-note">統一從本輪開始計時。橫條按同一時間軸對齊；父階段包含子階段，耗時不能相加。未執行的階段不會畫成 0 秒。</p>
    <div className="companion-debug-table-wrap">
      <table className="companion-debug-table"><caption>本輪時間線 · 0 → {seconds(total)} · {statusText[turn.status]}</caption>
        <thead><tr><th>階段／時間線</th><th>開始 +</th><th>結束 +</th><th>耗時</th></tr></thead>
        <tbody>{(Object.keys(COMPANION_STAGES) as CompanionStage[]).map(key => {
          const span = turn.stages[key];
          if (!span) return null;
          const end = span.end ?? total;
          return <tr key={key} data-stage={key} data-state={span.status}>
            <th scope="row"><span>{COMPANION_STAGES[key]}</span>
              <span className="companion-debug-track"><i style={{ left: `${span.start / total * 100}%`, width: `${Math.max(0, end - span.start) / total * 100}%` }}/></span>
              <small>{statusText[span.status]}{span.note ? ` · ${span.note}` : ''}</small>
            </th>
            <td>{seconds(span.start)}</td><td>{span.end === undefined ? '—' : seconds(span.end)}</td><td>{seconds(end - span.start)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {!turn.stages.memory && <p className="companion-debug-note">記憶召回：{turn.status === 'running' ? '尚未進入' : '本輪未進入'}。</p>}
    <p className="companion-debug-note">請求快照取自提交給共享傳輸層的同一份請求體，未重新拼裝。原生介面仍由共享介面卡轉換；這裡不是底層 HTTP 抓包。未記錄地址、請求頭或憑據。</p>
    {turn.quickEnabled && <RequestPrompt key={`quick-${turn.id}`} request={turn.requests.quick} title="短回复 a"/>}
    <RequestPrompt key={`full-${turn.id}`} request={turn.requests.full} title="长回复 a′"/>
    <p className="companion-debug-note">出聲由播放器事件測量，PCM 約有 80ms 取樣誤差。文字模式不計作語音；被打斷輪次保留截至打斷的耗時，遲到結果不再更新。僅本頁記憶體保留最近 5 輪，離開或換角色清空。</p>
  </>;
}

export function CompanionDebugPanel({ store }: { store: CompanionDebugStore }) {
  const turns = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [selected, setSelected] = useState('latest');
  const [now, setNow] = useState(() => store.now());
  const turn = (selected === 'latest' ? undefined : turns.find(item => String(item.id) === selected)) ?? turns.at(-1);
  useEffect(() => {
    if (turn?.status !== 'running') return;
    setNow(store.now());
    const timer = setInterval(() => setNow(store.now()), 200);
    return () => clearInterval(timer);
  }, [turn?.id, turn?.status, store]);
  return <div className="companion-debug" aria-label="請求與耗時">
    <div className="companion-debug-body">
      {!!turns.length && <label>檢視輪次 <select aria-label="除錯輪次" value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="latest">跟随最新一轮</option>
        {[...turns].reverse().map(item => <option key={item.id} value={item.id}>第 {item.id} 轮 · {statusText[item.status]} · {item.input.slice(0, 20)}</option>)}
      </select></label>}
      {turn ? <TurnDetails turn={turn} elapsed={Math.max(0, now - turn.origin, store.now() - turn.origin)}/> : <p>發一句話後可檢視本輪耗時和實際請求。</p>}
    </div>
  </div>;
}
