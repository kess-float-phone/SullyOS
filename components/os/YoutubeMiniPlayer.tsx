/**
 * The single YouTube host lives outside the keyed app stage. Never move its iframe
 * between DOM nodes: ordinary reparenting destroys the iframe's browsing context.
 *
 * 精簡（slim）／展開（floating）皆可拖曳，兩者切換不中斷播放；離開音樂 App 自動
 * 切精簡，回播放主頁恢復 full。拖曳把手是影片上方的拖曳條和下方的控制列：iframe 跨來源，
 * 手指按在影片上時頁面收不到任何事件；YouTube 也不准在播放器上疊東西。
 * 位置比照 GlobalMiniPlayer 存 localStorage（裝置狀態、不進備份），夾在外殼可視範圍內。
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowClockwise, ArrowSquareOut, ArrowsOutSimple, CaretDown, DotsSix, DotsSixVertical, Minus, Pause, Play, SkipBack, SkipForward, X } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useMusic } from '../../context/MusicContext';
import { trackEvent } from '../../utils/analytics';
import YoutubeChatDockPanel, { DOCK_COLORS } from './YoutubeChatDock';
import { C } from '../../apps/music/MusicUI';
import { AppID } from '../../types';
import {
  YOUTUBE_BAR_WIDTH,
  YOUTUBE_CHAT_PLAYER_TOP,
  YOUTUBE_CORNER_WIDTH,
  YOUTUBE_DOCK_BAR_HEIGHT,
  YOUTUBE_DOCK_HEIGHT,
  YOUTUBE_DRAG_STRIP,
  YOUTUBE_FLOATING_WIDTH,
  YOUTUBE_FULL_HEIGHT,
  YOUTUBE_PLAYER_FOOTER,
  YOUTUBE_PLAYER_TOP,
  YOUTUBE_SLIM_WIDTH,
  clampYoutubePlayerPos,
  getChatDockSlot,
  getMusicSubview,
  isChatDockCovered,
  resolveYoutubePlayerMode,
  setChatDockHeight,
  subscribeChatDock,
  subscribeMusicSubview,
  type YoutubePlayerPos,
} from '../../utils/musicPlayerSurface';

const MIN_SIZE = 200;
const MIN_FOOTER = YOUTUBE_PLAYER_FOOTER;
const TOP = YOUTUBE_PLAYER_TOP;
const POS_STORAGE_KEY = 'youtubeMiniPlayer.pos.v1';
const DRAG_THRESHOLD = 4;
const SLIM_FOOTER = 36;
/** 播放器下緣離 --chrome-top 的距離。蓋在播放器下面的全螢幕面板（例如選歌詞版本）要從這裡往下排。 */
export const YOUTUBE_PLAYER_BOTTOM = TOP + YOUTUBE_FULL_HEIGHT + MIN_FOOTER;
/** 子視圖在頁首下方預留的高度（影片＋控制列＋4px 間隔），與播放頁一致。 */
export const YOUTUBE_PLAYER_RESERVE = YOUTUBE_FULL_HEIGHT + MIN_FOOTER + 4;

const readPos = (): YoutubePlayerPos | null => {
  try {
    const raw = localStorage.getItem(POS_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (typeof p?.x === 'number' && typeof p?.y === 'number') return p;
  } catch { /* 讀不到就用預設位置 */ }
  return null;
};

const YoutubeMiniPlayer: React.FC = () => {
  const { activeApp } = useOS();
  const {
    current, playing, togglePlay, prevSong, nextSong, stopCurrentTrack, listeningTogetherWith,
    registerYoutubePlayerContainer, youtubePlaybackIssue,
  } = useMusic();
  const wrapRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const availableRef = useRef(false);
  const [fits, setFits] = useState(false);
  const videoId = current?.source === 'youtube' ? current.videoId : undefined;
  // 暫停時使用者手動收合成細條；播中永遠不收合到細條（buffering 時
  // playing 也是 false，自動收合會誤殺載入中的播放）。播中收合是收回
  // 精簡控制列（slim），不拆 iframe、不中斷播放。
  const [collapsedToBar, setCollapsedToBar] = useState(false);
  // 細條點「播放」：先展開 slim，等容器重新註冊後才續播，
  // 否則 adapter 還沒有容器，retryOrPlay 會落空。
  const [resumeRequested, setResumeRequested] = useState(false);
  // 音樂 App 外手動展開浮動窗；離開音樂 App 時重置（自動切精簡控制列）。
  const [expanded, setExpanded] = useState(false);
  // 拖曳位置（父容器座標）；null＝預設右上。記住位置沿用 GlobalMiniPlayer
  // 的 localStorage 做法，不另建持久化系統。
  const [pos, setPos] = useState<YoutubePlayerPos | null>(() => readPos());
  // 展開前小窗的位置：展開版幾乎滿寬，會把 x 擠到左邊，收回時要還原。undefined＝沒展開過。
  const cornerPosRef = useRef<YoutubePlayerPos | null | undefined>(undefined);
  const [measureTick, setMeasureTick] = useState(0);
  const dragRef = useRef<{
    pointerId: number; startX: number; startY: number;
    originX: number; originY: number; moved: boolean;
  } | null>(null);
  // Music 子視圖信號：播放主頁全寬置中，其他子視圖 slim；聊天室與其他
  // App 自動 slim 精簡控制列、手動展開 floating（影片不縮小、不隱藏，
  // 跨 App 不卸載 iframe 持續播放）；搜尋／本地頁控制走既有 MiniPlayer。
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
    expanded,
  });
  // 聊天室裡停靠在頂欄下方的空位，不用懸浮窗；空位被別的頁面蓋住時才退回角落小窗。
  const chatSlot = useSyncExternalStore(subscribeChatDock, getChatDockSlot, getChatDockSlot);
  const dockSlot = surface === 'chat' && videoId ? chatSlot : null;
  const [dockRect, setDockRect] = useState<{ left: number; top: number; width: number } | null>(null);
  const docked = !!dockSlot && !!dockRect;
  const slim = mode === 'slim' || (docked && mode === 'floating');
  const floating = mode === 'floating' && !docked;
  const bar = mode === 'bar';
  const overlayControls = slim || floating;
  const dragStrip = overlayControls && surface !== 'music' && !docked;
  // 只有 full/slim/floating 是可註冊容器的可見宿主；bar（暫停收合）與
  // hidden 都讓 measure 不合格 → register(null) → suspend 記斷點。
  const supported = mode === 'full' || overlayControls;

  useEffect(() => {
    if (playing) { setCollapsedToBar(false); setResumeRequested(false); }
  }, [playing]);

  // 離開音樂 App 自動切精簡控制列：重置手動展開。舊版播中沒有收合入口、
  // 也永遠不自動收合，使用者感受不到切換（T-51 實機驗收不通過根因）。
  const prevSurfaceRef = useRef(surface);
  useEffect(() => {
    if (prevSurfaceRef.current === 'music' && surface !== 'music') setExpanded(false);
    prevSurfaceRef.current = surface;
  }, [surface]);

  useLayoutEffect(() => {
    setChatDockHeight(dockSlot ? (bar ? YOUTUBE_DOCK_BAR_HEIGHT : YOUTUBE_DOCK_HEIGHT) : 0);
    return () => setChatDockHeight(0);
  }, [dockSlot, bar]);
  useLayoutEffect(() => {
    if (!dockSlot) { setDockRect(null); return; }
    const place = () => {
      const player = wrapRef.current, parent = player?.parentElement;
      if (!player || !parent) return;
      const rect = dockSlot.getBoundingClientRect(), outer = parent.getBoundingClientRect();
      const next = rect.width && !isChatDockCovered(dockSlot, player)
        ? { left: rect.left - outer.left, top: rect.top - outer.top, width: rect.width } : null;
      setDockRect(prev => prev && next && prev.left === next.left && prev.top === next.top && prev.width === next.width ? prev : next);
    };
    place();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : undefined;
    observer?.observe(dockSlot);
    window.addEventListener('resize', place);
    // 頂欄高度、開關面板都會影響空位，沒有單一事件可聽。
    const timer = window.setInterval(place, 300);
    return () => { observer?.disconnect(); window.removeEventListener('resize', place); window.clearInterval(timer); };
  }, [dockSlot]);

  useEffect(() => {
    if (!pos) return;
    try { localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(pos)); } catch { /* 存不進去本次照舊 */ }
  }, [pos]);

  const clampToParent = useCallback((next: YoutubePlayerPos): YoutubePlayerPos => {
    const wrap = wrapRef.current;
    const parent = wrap?.parentElement;
    if (!wrap || !parent) return next;
    const parentRect = parent.getBoundingClientRect();
    const rect = wrap.getBoundingClientRect();
    if (parentRect.width <= 0 || parentRect.height <= 0 || rect.width <= 0) return next;
    const cs = window.getComputedStyle(parent);
    return clampYoutubePlayerPos(next, {
      parentW: parentRect.width,
      parentH: parentRect.height,
      width: rect.width,
      height: rect.height,
      insetTop: parseFloat(cs.paddingTop) || 0,
      insetBottom: parseFloat(cs.paddingBottom) || 0,
    });
  }, []);

  // 轉向或視窗變小時也夾回畫面內。
  useEffect(() => {
    const onResize = () => setPos(prev => (prev ? clampToParent(prev) : prev));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [clampToParent]);

  // 形態切換（slim↔floating 尺寸不同）時，把記住的位置重新夾回可視範圍。
  useLayoutEffect(() => {
    const corner = cornerPosRef.current;
    if (mode !== 'floating' && corner !== undefined) {
      cornerPosRef.current = undefined;
      // 展開時拖過就沿用新的高度；原本在預設右上角的，收回右邊。
      setPos(prev => (prev ? clampToParent({ x: corner ? corner.x : Number.MAX_SAFE_INTEGER, y: prev.y }) : prev));
      return;
    }
    if (pos) setPos(prev => (prev ? clampToParent(prev) : prev));
    // 只在形態切換時夾一次；pos 本身的變化由拖曳處理，避免迴圈。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, clampToParent]);

  const onDragPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    // 按鈕／連結不啟動拖曳，避免拖曳誤觸播放與控制。
    if ((e.target as HTMLElement).closest('button, a')) return;
    const wrap = wrapRef.current;
    const parent = wrap?.parentElement;
    if (!wrap || !parent) return;
    const parentRect = parent.getBoundingClientRect();
    const rect = wrap.getBoundingClientRect();
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: rect.left - parentRect.left,
      originY: rect.top - parentRect.top,
      moved: false,
    };
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* 不支援就靠 move/up */ }
  }, []);

  const onDragPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
    drag.moved = true;
    setPos(clampToParent({ x: drag.originX + dx, y: drag.originY + dy }));
  }, [clampToParent]);

  const onDragPointerEnd = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch { /* 已釋放 */ }
    // 拖完重新量測資格（位置改變可能影響可見判定），不靠 ResizeObserver。
    if (drag?.moved) setMeasureTick(t => t + 1);
  }, []);

  // 拖曳中攔下原生手勢：否則瀏覽器把快速拖曳當成慣性滑動，接下來約一秒的點擊會被吃掉，
  // iOS 上頁面也可能跟著回彈。React 的 touchmove 是 passive，要自己掛。
  useEffect(() => {
    const handle = sectionRef.current;
    if (!handle) return;
    const onTouchMove = (e: TouchEvent) => { if (dragRef.current && e.cancelable) e.preventDefault(); };
    handle.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => handle.removeEventListener('touchmove', onTouchMove);
  }, []);

  const dragHandlers = {
    onPointerDown: onDragPointerDown,
    onPointerMove: onDragPointerMove,
    onPointerUp: onDragPointerEnd,
    onPointerCancel: onDragPointerEnd,
  };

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
        // 控制列都在影片槽下方（不疊在播放器上），一起算進可見範圍。
        const footer = docked ? 0 : Math.max(controlsRef.current?.getBoundingClientRect().height ?? MIN_FOOTER, MIN_FOOTER);
        const scrollTop = viewport?.offsetTop ?? 0;
        const scrollLeft = viewport?.offsetLeft ?? 0;
        const bottom = Math.min(outer.bottom, scrollTop + (viewport?.height ?? window.innerHeight));
        const right = Math.min(outer.right, scrollLeft + (viewport?.width ?? window.innerWidth));
        eligible = slot.clientWidth >= MIN_SIZE && slot.clientHeight >= MIN_SIZE
          && rect.left >= Math.max(outer.left, scrollLeft) - 0.5 && rect.right <= right + 0.5
          && rect.top >= Math.max(outer.top, scrollTop) - 0.5
          && rect.bottom + footer <= bottom + 0.5;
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
  }, [registerYoutubePlayerContainer, supported, videoId, overlayControls, dragStrip, docked, dockRect, measureTick]);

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

  const dragged = !docked && pos !== null && mode !== 'full';
  const stopPlayback = () => {
    // 真的停掉並清掉目前這首（不是只藏起來）：結束一起聽的話沿用既有事件計數。
    if (listeningTogetherWith.length > 0) trackEvent('結束和角色的一起聽');
    stopCurrentTrack();
  };
  return (
    <div ref={wrapRef} data-youtube-player-surface data-youtube-player-mode={mode}
      className={`absolute z-[54] pointer-events-none ${dragged || docked ? '' : overlayControls || bar ? 'right-3' : 'left-1/2 -translate-x-1/2'}`}
      style={{
        ...(docked ? { left: dockRect!.left, top: dockRect!.top } : dragged
          ? { left: pos.x, top: pos.y }
          : { top: `calc(var(--chrome-top, 0px) + ${surface === 'chat' ? YOUTUBE_CHAT_PLAYER_TOP : TOP}px)` }),
        width: docked ? dockRect!.width : `min(${bar ? YOUTUBE_BAR_WIDTH : !slim ? YOUTUBE_FLOATING_WIDTH : surface === 'music' ? YOUTUBE_SLIM_WIDTH : YOUTUBE_CORNER_WIDTH}px, calc(100% - 24px))`,
        visibility: videoId && (bar || (supported && fits)) ? 'visible' : 'hidden',
      }}
    >
      <section ref={sectionRef} aria-label="YouTube 播放器" {...(!docked && (overlayControls || bar) ? dragHandlers : {})}
        className={`pointer-events-auto relative rounded-xl overflow-hidden text-slate-700 ${docked ? 'flex' : ''}`}
        style={{
          // 外框用陰影畫：真的 border 會把影片槽擠到 200 以下。
          background: docked ? DOCK_COLORS.bg : C.bg, boxShadow: `0 0 0 1px ${docked ? DOCK_COLORS.line : C.bgTint}, ${docked ? '0 1px 3px rgba(15,23,42,0.08)' : '0 8px 20px rgba(15,23,42,0.18)'}`,
          height: docked ? (bar ? YOUTUBE_DOCK_BAR_HEIGHT : YOUTUBE_DOCK_HEIGHT) : undefined,
        }}>
        {dragStrip && <div data-youtube-drag-handle aria-hidden="true"
          className="flex cursor-grab touch-none select-none items-center justify-center active:cursor-grabbing"
          style={{ height: YOUTUBE_DRAG_STRIP, color: C.faint }}><DotsSix size={22} weight="bold" /></div>}
        <div ref={slotRef} data-youtube-host className={docked ? `shrink-0 bg-black ${bar ? 'w-0' : 'w-[200px]'}` : 'w-full bg-black'}
          style={slim || bar ? { height: bar ? 0 : MIN_SIZE } : { aspectRatio: '16 / 9', minHeight: MIN_SIZE }} />
        {/* 控制列一律在影片槽下方：YouTube 規範不准任何元素疊在嵌入播放器前面（含黑邊）。
            非播放主頁時，整條控制列（按鈕以外）都是拖曳把手。 */}
        {docked ? <YoutubeChatDockPanel bar={bar}
          onPlay={() => { if (bar) { setCollapsedToBar(false); setResumeRequested(true); } else togglePlay(); }}
          onCollapse={() => setCollapsedToBar(true)} onExpand={() => setCollapsedToBar(false)} onStop={stopPlayback} />
        : <div ref={controlsRef}
          data-youtube-drag-handle={overlayControls || bar ? '' : undefined}
          className={overlayControls || bar
            ? 'flex cursor-grab touch-none select-none items-center justify-between gap-0.5 pl-1 pr-1.5 text-xs active:cursor-grabbing'
            : 'flex items-center justify-between px-2 gap-2 text-xs'}
          style={{ minHeight: slim ? SLIM_FOOTER : MIN_FOOTER }}>
          {(bar || (overlayControls && !dragStrip)) && <DotsSixVertical size={20} weight="bold" aria-hidden="true" className="shrink-0" style={{ color: C.faint }} />}
          <button type="button"
            onClick={() => {
              if (bar) { setCollapsedToBar(false); setResumeRequested(true); }
              else togglePlay();
            }}
            aria-label={playing ? '暫停 YouTube' : '播放或重試 YouTube'}
            title={playing ? '暫停' : youtubePlaybackIssue ? '重試' : '播放'}
            className="shrink-0 rounded-full p-2 hover:bg-slate-100" style={{ color: C.primary }}>
            {playing ? <Pause size={16} weight="fill" /> : youtubePlaybackIssue ? <ArrowClockwise size={16} weight="bold" /> : <Play size={16} weight="fill" />}
          </button>
          <p className="min-w-0 flex-1 truncate" role="status" title={youtubePlaybackIssue ?? current?.name ?? undefined}>
            {youtubePlaybackIssue ?? (playing || bar || (slim && dragStrip) ? current?.name : '沒開始播放？點一下影片或播放鈕。')}
          </p>
          {videoId && mode === 'full' && <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`} target="_blank" rel="noopener noreferrer"
            aria-label="開啟原影片" title="原影片"
            className="shrink-0 rounded-full p-2 hover:bg-slate-100"><ArrowSquareOut size={16} weight="bold" /></a>}
          {floating && <>
            <button type="button" aria-label="上一首" title="上一首" onClick={prevSong}
              className="shrink-0 rounded-full p-2 hover:bg-slate-100"><SkipBack size={16} weight="fill" /></button>
            <button type="button" aria-label="下一首" title="下一首" onClick={nextSong}
              className="shrink-0 rounded-full p-2 hover:bg-slate-100"><SkipForward size={16} weight="fill" /></button>
          </>}
          {slim && surface !== 'music' &&
            <button type="button" aria-label="展開浮動播放器"
              title="展開浮動播放器"
              onClick={() => { cornerPosRef.current = pos; setExpanded(true); }}
              className="shrink-0 rounded-full p-2 hover:bg-slate-100"><ArrowsOutSimple size={16} weight="bold" /></button>}
          {floating &&
            <button type="button" aria-label="收合成精簡控制列"
              title="收合成精簡控制列"
              onClick={() => setExpanded(false)}
              className="shrink-0 rounded-full p-2 hover:bg-slate-100"><CaretDown size={16} weight="bold" /></button>}
          {overlayControls && surface !== 'music' && !playing &&
            <button type="button" aria-label="收合成細條"
              title="收合成細條"
              onClick={() => setCollapsedToBar(true)}
              className="shrink-0 rounded-full p-2 hover:bg-slate-100"><Minus size={16} weight="bold" /></button>}
          {bar &&
            <button type="button" aria-label="展開精簡控制列"
              title="展開精簡控制列"
              onClick={() => setCollapsedToBar(false)}
              className="shrink-0 rounded-full p-2 hover:bg-slate-100"><ArrowsOutSimple size={16} weight="bold" /></button>}
          <button type="button" aria-label="停止播放並關閉"
            onClick={stopPlayback}
            title="停止播放並關閉"
            className="shrink-0 rounded-full p-2 hover:bg-slate-100">
            <X size={16} weight="bold" />
          </button>
        </div>}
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
