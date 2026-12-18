/**
 * The single YouTube host lives outside the keyed app stage. Never move its iframe
 * between DOM nodes: ordinary reparenting destroys the iframe's browsing context.
 */
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowClockwise, ArrowSquareOut, CaretDown, Pause, Play, X } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useMusic } from '../../context/MusicContext';
import { trackEvent } from '../../utils/analytics';
import { AppID } from '../../types';
import {
  YOUTUBE_CHAT_PLAYER_TOP,
  YOUTUBE_COMPACT_WIDTH,
  YOUTUBE_PLAYER_TOP,
  getMusicSubview,
  resolveYoutubePlayerMode,
  subscribeMusicSubview,
} from '../../utils/musicPlayerSurface';

const MIN_SIZE = 200;
const MIN_FOOTER = 42;
const TOP = YOUTUBE_PLAYER_TOP;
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
  // 暫停時使用者手動收合成細條（只在其他 App 提供）；播中永遠不收合，
  // buffering 時 playing 也是 false，自動收合會誤殺載入中的播放。
  const [collapsedToBar, setCollapsedToBar] = useState(false);
  // 細條點「播放」：先展開 compact，等容器重新註冊後才續播，
  // 否則 adapter 還沒有容器，retryOrPlay 會落空。
  const [resumeRequested, setResumeRequested] = useState(false);
  // Music 子視圖信號：播放主頁全寬置中，其他子視圖、聊天室與其他 App 精簡收合
  // （寬 200 靠右，右緣與全寬版 12px 邊距對齊；影片不縮小、不隱藏，跨 App
  // 不卸載 iframe 持續播放）；搜尋／本地頁控制走既有 MiniPlayer。
  // 通話中非一起聽維持 hidden（＝暫停）；一起聽期間不套 hidden。
  const musicSubview = useSyncExternalStore(subscribeMusicSubview, getMusicSubview, getMusicSubview);
  const surface = activeApp === AppID.Music ? 'music'
    : activeApp === AppID.Chat ? 'chat'
    : activeApp === AppID.Call ? 'call' : 'other';
  const mode = resolveYoutubePlayerMode({
    surface,
    subview: musicSubview,
    listeningTogether: listeningTogetherWith.length > 0,
    playing,
    collapsedToBar,
  });
  const compact = mode === 'compact';
  const bar = mode === 'bar';
  // 只有 full/compact 是可註冊容器的可見宿主；bar（暫停收合）與 hidden
  // 都讓 measure 不合格 → register(null) → suspend 記斷點。
  const supported = mode === 'full' || compact;

  useEffect(() => {
    if (playing) { setCollapsedToBar(false); setResumeRequested(false); }
  }, [playing]);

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
        // compact 控制列疊在影片槽內的下黑邊，不佔槽外高度；full/bar 才在槽下方。
        const footer = compact ? 0 : controlsRef.current?.getBoundingClientRect().height ?? MIN_FOOTER;
        const scrollTop = viewport?.offsetTop ?? 0;
        const scrollLeft = viewport?.offsetLeft ?? 0;
        const bottom = Math.min(outer.bottom, scrollTop + (viewport?.height ?? window.innerHeight));
        const right = Math.min(outer.right, scrollLeft + (viewport?.width ?? window.innerWidth));
        eligible = slot.clientWidth >= MIN_SIZE && slot.clientHeight >= MIN_SIZE
          && rect.left >= Math.max(outer.left, scrollLeft) - 0.5 && rect.right <= right + 0.5
          && rect.top >= Math.max(outer.top, scrollTop) - 0.5
          && rect.bottom + (compact ? 0 : Math.max(footer, MIN_FOOTER)) <= bottom + 0.5;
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

  // 細條展開後容器已註冊（上一個 layout effect）才續播；!playing 閘門
  // 避免已在播時誤觸 togglePlay 變成暫停。
  useLayoutEffect(() => {
    if (resumeRequested && fits && supported && videoId && !playing) {
      setResumeRequested(false);
      togglePlay();
    }
  }, [resumeRequested, fits, supported, videoId, playing, togglePlay]);

  useLayoutEffect(() => () => registerYoutubePlayerContainer(null), [registerYoutubePlayerContainer]);

  return (
    <div ref={wrapRef} data-youtube-player-surface data-youtube-player-mode={mode}
      className={`absolute z-[54] pointer-events-none ${compact || bar ? 'right-3' : 'left-1/2 -translate-x-1/2'}`}
      style={{
        top: `calc(var(--chrome-top, 0px) + ${surface === 'chat' ? YOUTUBE_CHAT_PLAYER_TOP : TOP}px)`,
        width: compact ? YOUTUBE_COMPACT_WIDTH : 'min(calc(100% - 24px), 384px)',
        visibility: videoId && (bar || (supported && fits)) ? 'visible' : 'hidden',
      }}
    >
      <section aria-label="YouTube 播放器"
        className="pointer-events-auto relative rounded-xl overflow-hidden bg-black text-white shadow-lg">
        <div ref={slotRef} data-youtube-host className="w-full" style={{ height: bar ? 0 : MIN_SIZE }} />
        {compact &&
          <p className="pointer-events-none absolute inset-x-0 top-0 truncate bg-gradient-to-b from-black/70 to-transparent px-2 pb-3 pt-1.5 text-xs"
            role="status" title={youtubePlaybackIssue ?? current?.name ?? undefined}>
            {youtubePlaybackIssue ?? (playing ? current?.name : '沒開始播放？點一下影片或播放鈕。')}
          </p>}
        <div ref={controlsRef}
          className={compact
            ? 'absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/80 to-transparent px-1.5 pb-1 pt-3 text-xs'
            : 'flex items-center justify-between px-2 gap-2 text-xs'}
          style={{ minHeight: MIN_FOOTER }}>
          <button type="button"
            onClick={() => {
              if (bar) { setCollapsedToBar(false); setResumeRequested(true); }
              else togglePlay();
            }}
            aria-label={playing ? '暫停 YouTube' : '播放或重試 YouTube'}
            title={playing ? '暫停' : youtubePlaybackIssue ? '重試' : '播放'}
            className="shrink-0 rounded-full p-2 hover:bg-white/15">
            {playing ? <Pause size={16} weight="fill" /> : youtubePlaybackIssue ? <ArrowClockwise size={16} weight="bold" /> : <Play size={16} weight="fill" />}
          </button>
          {!compact &&
            <p className="min-w-0 flex-1 truncate" role="status" title={youtubePlaybackIssue ?? current?.name ?? undefined}>
              {youtubePlaybackIssue ?? (playing || bar ? current?.name : '沒開始播放？點一下影片或播放鈕。')}
            </p>}
          {compact && <span className="min-w-0 flex-1" />}
          {videoId && mode === 'full' && <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`} target="_blank" rel="noopener noreferrer"
            aria-label="開啟原影片" title="原影片"
            className="shrink-0 rounded-full p-2 hover:bg-white/15"><ArrowSquareOut size={16} weight="bold" /></a>}
          {compact && surface === 'other' && !playing &&
            <button type="button" aria-label="收合成細條"
              title="收合"
              onClick={() => setCollapsedToBar(true)}
              className="shrink-0 rounded-full p-2 hover:bg-white/15"><CaretDown size={16} weight="bold" /></button>}
          <button type="button" aria-label="停止播放並關閉"
            onClick={() => {
              // 真的停掉並清掉目前這首（不是只藏起來）：結束一起聽的話沿用既有事件計數。
              if (listeningTogetherWith.length > 0) trackEvent('結束和角色的一起聽');
              stopCurrentTrack();
            }}
            title="停止播放並關閉"
            className="shrink-0 rounded-full p-2 hover:bg-white/15">
            <X size={16} weight="bold" />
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
