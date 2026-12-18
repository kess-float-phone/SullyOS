import React, { useRef, useState } from 'react';
import { C, BokehBg } from './MusicUI';
import type { LrclibRecord } from '../../utils/lrclib';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * 換歌詞版本／匯入 LRC。只列帶時間戳的 LRCLIB 版本，時長跟正在放的差最少的排前面；
 * 選了或匯入了就存成這首歌的歌詞（見 MusicContext 的 chooseLyricVersion / importLyricsLrc）。
 */
const HEADER_HEIGHT = 48;

const LyricVersionSheet: React.FC<{
  /** 自動找歌詞時用的歌名、歌手，空狀態照實寫出來。 */
  guess: { track: string; artist: string };
  /** YouTube 播放器下緣（離 --chrome-top），搜尋框排在它下面，不被影片蓋住。0 = 沒有影片。 */
  clearTopPx?: number;
  initialCandidates: LrclibRecord[];
  durationSec: number;
  onSearch: (query: string) => Promise<LrclibRecord[]>;
  onChoose: (rec: LrclibRecord) => void;
  onImport: (text: string) => void;
  onAuto: () => void;
  onClose: () => void;
}> = ({ guess, clearTopPx = 0, initialCandidates, durationSec, onSearch, onChoose, onImport, onAuto, onClose }) => {
  const [query, setQuery] = useState(`${guess.artist} ${guess.track}`.trim());
  /** null = 還是自動找的那次。 */
  const [searched, setSearched] = useState<string | null>(null);
  const [list, setList] = useState<LrclibRecord[]>(initialCandidates);
  const [state, setState] = useState<'idle' | 'searching' | 'error'>('idle');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const search = async () => {
    if (!query.trim()) return;
    setState('searching');
    setSearched(query.trim());
    try { setList(await onSearch(query)); setState('idle'); } catch { setState('error'); }
  };

  return (
    <div className="absolute inset-0 z-50 flex flex-col"
      style={{ background: `linear-gradient(180deg, #ffffff 0%, ${C.bg} 60%, ${C.bgDeep} 100%)` }}>
      <BokehBg />
      <div className="relative z-10 shizuku-glass-strong"
        style={{ borderBottom: `1px solid rgba(255,255,255,0.3)`, paddingTop: 'var(--chrome-top)' }}>
        <div className="flex items-center justify-between px-4" style={{ height: HEADER_HEIGHT }}>
          <button onClick={onClose} className="text-[11px] px-2 py-1 rounded-full" style={{ color: C.muted }}>關閉</button>
          <span className="text-[12px] tracking-[0.25em]" style={{ color: C.primary, fontFamily: 'Georgia, serif' }}>選歌詞版本</span>
          <button onClick={() => fileRef.current?.click()} className="text-[11px] font-bold px-3 py-1 rounded-full"
            style={{ background: `linear-gradient(135deg, ${C.primary}, ${C.accent})`, color: 'white' }}>匯入 LRC</button>
          <input ref={fileRef} type="file" accept=".lrc,.txt,text/plain" className="hidden"
            onChange={async e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) onImport(await file.text());
            }} />
        </div>
      </div>

      {clearTopPx > HEADER_HEIGHT && <div className="shrink-0" style={{ height: clearTopPx - HEADER_HEIGHT }} />}
      <div className="relative z-10 px-4 pt-3 flex gap-2 shrink-0">
        <input value={query} onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void search(); }}
          placeholder="歌名 歌手"
          className="flex-1 min-w-0 rounded-full px-3 py-1.5 text-[12px] bg-white/70 outline-none"
          style={{ color: C.primary, border: `1px solid ${C.glow}40` }} />
        <button onClick={() => void search()} disabled={state === 'searching'}
          className="text-[11px] px-3 py-1.5 rounded-full shizuku-glass" style={{ color: C.primary }}>
          {state === 'searching' ? '搜尋中…' : '搜尋'}
        </button>
      </div>

      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-2 shizuku-scrollbar">
        {state === 'error' && <div className="text-[11px] text-center" style={{ color: C.muted }}>連不上歌詞服務，請稍後再試</div>}
        {list.length === 0 && state !== 'searching' && (
          <div className="text-[11px] text-center py-8 leading-relaxed" style={{ color: C.faint }}>
            {searched === null
              ? `查了歌名「${guess.track}」${guess.artist ? `、歌手「${guess.artist}」` : ''}，`
              : `查了「${searched}」，`}
            沒有找到帶時間軸的版本。<br />可以換個關鍵字，或匯入自己的 LRC 檔。
          </div>
        )}
        {list.map(rec => {
          const diff = durationSec > 0 ? Math.round(rec.duration - durationSec) : null;
          return (
            <button key={rec.id} onClick={() => onChoose(rec)}
              className="w-full text-left rounded-2xl px-3 py-2 shizuku-glass active:scale-[0.99] transition-transform">
              <div className="text-[13px] truncate" style={{ color: C.primary }}>{rec.trackName}</div>
              <div className="text-[10px] truncate" style={{ color: C.muted }}>
                {rec.artistName}{rec.albumName ? ` · ${rec.albumName}` : ''} · {fmt(rec.duration)}
                {diff != null && Math.abs(diff) > 2 ? `（比這首${diff > 0 ? '長' : '短'} ${Math.abs(diff)} 秒，可能不是同一版）` : ''}
              </div>
            </button>
          );
        })}
        <button onClick={onAuto} className="w-full text-[11px] py-2" style={{ color: C.muted }}>清掉這首的設定，重新自動找</button>
      </div>
    </div>
  );
};

export default LyricVersionSheet;
