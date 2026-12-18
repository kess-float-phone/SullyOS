/**
 * The single YouTube host lives outside the keyed app stage. Never move its iframe
 * between DOM nodes: ordinary reparenting destroys the iframe's browsing context.
 */
import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { X } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useMusic } from '../../context/MusicContext';
import { trackEvent } from '../../utils/analytics';
import { AppID } from '../../types';
import {
  YOUTUBE_COMPACT_WIDTH,
  getMusicSubview,
  resolveYoutubePlayerMode,
  subscribeMusicSubview,
} from '../../utils/musicPlayerSurface';

const MIN_SIZE = 200;
const MIN_FOOTER = 42;
const TOP = 52;
/** 播放器下緣離 --chrome-top 的距離。蓋在播放器下面的全螢幕面板（例如選歌詞版本）要從這裡往下排。 */
export const YOUTUBE_PLAYER_BOTTOM = TOP + MIN_SIZE + MIN_FOOTER;
/** 子視圖在頁首下方預留的高度（影片＋控制列＋4px 間隔），與播放頁一致。 */
export const YOUTUBE_PLAYER_RESERVE = MIN_SIZE + MIN_FOOTER + 4;

const YoutubeMiniPlayer: React.FC = () => {
  const { activeApp } = useOS();
  const {
    current, playing, togglePlay, stopCurrentTrack, listeningTogetherWith,
    registerYoutubePlayerContainer, youtubePlaybackIssue,
  } = useMusic();
  const wrapRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const availableRef = useRef(false);
  const [fits, setFits] = useState(false);
  const videoId = current?.source === 'youtube' ? current.videoId : undefined;
  // Music 子視圖信號：播放主頁全寬置中，其他子視圖與聊天室精簡收合（寬 200 靠右，
  // 右緣與全寬版 12px 邊距對齊；影片不縮小、不隱藏）；搜尋／本地頁控制走既有 MiniPlayer。
  const musicSubview = useSyncExternalStore(subscribeMusicSubview, getMusicSubview, getMusicSubview);
  const mode = resolveYoutubePlayerMode(
    activeApp === AppID.Music ? 'music' : activeApp === AppID.Chat ? 'chat' : 'other',
    musicSubview,
  );
  const compact = mode === 'compact';
  const supported = mode !== 'hidden';

  useLayoutEffect(() => {
    function measure() {
      const box = wrapRef.current;
      const slot = slotRef.current;
      const parent = box?.parentElement;
      const viewport = window.visualViewport;
      let eligible = false;
      if (box && slot && parent && videoId && supported && document.visibilityState === 'visible') {
        const outer = parent.getBoundingClientRect();
        const rect = slot.getBoundingClientRect();
        const footer = controlsRef.current?.getBoundingClientRect().height ?? MIN_FOOTER;
        const scrollTop = viewport?.offsetTop ?? 0;
        const scrollLeft = viewport?.offsetLeft ?? 0;
        const bottom = Math.min(outer.bottom, scrollTop + (viewport?.height ?? window.innerHeight));
        const right = Math.min(outer.right, scrollLeft + (viewport?.width ?? window.innerWidth));
        eligible = slot.clientWidth >= MIN_SIZE && slot.clientHeight >= MIN_SIZE
          && rect.left >= Math.max(outer.left, scrollLeft) - 0.5 && rect.right <= right + 0.5
          && rect.top >= Math.max(outer.top, scrollTop) - 0.5
          && rect.bottom + Math.max(footer, MIN_FOOTER) <= bottom + 0.5;
      }
      // Remove an ineligible player before hiding the slot. Never continue invisible playback.
      availableRef.current = eligible;
      if (!eligible) registerYoutubePlayerContainer(null);
      setFits(eligible);
    }

    // Still the same DOM node after a Music↔Chat transition (no lifecycle detachment).
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined;
    if (slotRef.current) observer?.observe(slotRef.current);
    if (wrapRef.current?.parentElement) observer?.observe(wrapRef.current.parentElement);
    if (controlsRef.current) observer?.observe(controlsRef.current);
    document.addEventListener('visibilitychange', measure);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('scroll', measure);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', measure);
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('scroll', measure);
    };
  }, [registerYoutubePlayerContainer, supported, videoId, compact]);

  useLayoutEffect(() => {
    if (fits && availableRef.current && supported && videoId && document.visibilityState === 'visible') {
      registerYoutubePlayerContainer(slotRef.current);
    }
  }, [fits, registerYoutubePlayerContainer, supported, videoId]);

  useLayoutEffect(() => () => registerYoutubePlayerContainer(null), [registerYoutubePlayerContainer]);

  return (
    <div ref={wrapRef} data-youtube-player-surface data-youtube-player-mode={mode}
      className={`absolute z-[54] pointer-events-none ${compact ? 'right-3' : 'left-1/2 -translate-x-1/2'}`}
      style={{
        top: `calc(var(--chrome-top, 0px) + ${TOP}px)`,
        width: compact ? YOUTUBE_COMPACT_WIDTH : 'min(calc(100% - 24px), 384px)',
        visibility: supported && videoId && fits ? 'visible' : 'hidden',
      }}
    >
      <section aria-label="YouTube 播放器"
        className="pointer-events-auto rounded-xl overflow-hidden bg-black text-white shadow-lg">
        <div ref={slotRef} data-youtube-host className="w-full" style={{ height: MIN_SIZE }} />
        <div ref={controlsRef} className="flex items-center justify-between px-2 gap-2 text-xs" style={{ minHeight: MIN_FOOTER }}>
          <button type="button" onClick={togglePlay} aria-label={playing ? '暫停 YouTube' : '播放或重試 YouTube'}
            className="shrink-0 rounded px-2 py-2">{playing ? '暫停' : youtubePlaybackIssue ? '重試' : '播放'}</button>
          <p className="min-w-0 flex-1 truncate" role="status" title={youtubePlaybackIssue ?? undefined}>
            {youtubePlaybackIssue ?? (playing ? current?.name : '沒開始播放？點一下影片或「播放」。')}
          </p>
          {videoId && !compact && <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`} target="_blank" rel="noopener noreferrer"
            className="shrink-0 rounded px-2 py-2">原影片</a>}
          <button type="button" aria-label="停止播放並關閉"
            onClick={() => {
              // 真的停掉並清掉目前這首（不是只藏起來）：結束一起聽的話沿用既有事件計數。
              if (listeningTogetherWith.length > 0) trackEvent('結束和角色的一起聽');
              stopCurrentTrack();
            }}
            className="shrink-0 rounded px-2 py-2">
            <X size={14} weight="bold" />
          </button>
        </div>
      </section>
      {videoId && supported && !fits &&
        <aside role="status" className="pointer-events-auto absolute top-0 w-full rounded bg-white p-2 text-xs text-slate-800 shadow"
          style={{ visibility: 'visible' }}>
          播放器看不到時會暫停。回到畫面後，點「播放」繼續。
          <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`} target="_blank" rel="noopener noreferrer"
            className="ml-2 underline">開啟原影片</a>
        </aside>}
    </div>
  );
};

export default YoutubeMiniPlayer;
