/**
 * YouTube 全局悬浮迷你播放器
 *
 * YouTube 的歌切出音乐 App 也继续放：IFrame 播放器必须保持可见（YouTube 政策），
 * 所以它从播放页搬到这里（一个 168×94 的小视频），全程不重建、不停播。
 * 只有当前是 YouTube 的歌、且不在音乐 App 里时才显示；本地歌走 GlobalMiniPlayer。
 *
 * 点 ✕ 隐藏时会先暂停（播放器藏起来就不能出声）；切到下一首 YouTube 的歌时自动再出现。
 * 点视频区或「打开播放页」回到音乐 App 播放页。
 * 拖动条（标题那一行）可以拖动移位；按钮照常点。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Play, Pause, SkipForward, SkipBack, X, ArrowsOut } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useMusic } from '../../context/MusicContext';
import { AppID } from '../../types';
import { clampBubblePos } from '../../utils/floatingBallBounds';

const POS_KEY = 'youtubeMiniPlayer.pos.v1';
const HIDDEN_KEY = 'youtubeMiniPlayer.hidden.v1';
const DRAG_THRESHOLD = 4; // 像素：超过这个位移算拖动，不触发点击

type Pos = { x: number; y: number } | null;

const readPos = (): Pos => {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (typeof p?.x === 'number' && typeof p?.y === 'number') return p;
  } catch {}
  return null;
};

const YoutubeMiniPlayer: React.FC = () => {
  const { activeApp, openApp } = useOS();
  const {
    current, playing, togglePlay, nextSong, prevSong, progress, duration,
    registerYoutubePlayerContainer,
  } = useMusic();

  const [pos, setPos] = useState<Pos>(() => readPos());
  const [hidden, setHidden] = useState<boolean>(() => {
    try { return sessionStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; }
  });

  // 只有用户真正"重新按下播放"（playing 从 false → true）才自动取消隐藏。
  const prevPlayingRef = useRef(playing);
  // 本次会话是否真正播放过。冷启动时 MusicContext 会从 localStorage 恢复 queue+idx，
  // 但新建的播放器尚未播放（playing=false），这种"恢复出来但没在放"的暂停态不弹迷你播放器。
  const [everPlayed, setEverPlayed] = useState(playing);
  useEffect(() => {
    if (playing) {
      setEverPlayed(true);
      if (!prevPlayingRef.current) {
        setHidden(false);
        try { sessionStorage.removeItem(HIDDEN_KEY); } catch {}
      }
    }
    prevPlayingRef.current = playing;
  }, [playing]);

  // 切到下一首 YouTube 的歌时自动再出现（新歌需要一个可见的播放器才能放）。
  // 首次挂载不算换歌，否则本次会话里手动隐藏的状态一进聊天就被清掉。
  const firstTrackRef = useRef(current?.id);
  useEffect(() => {
    if (firstTrackRef.current === current?.id) return;
    firstTrackRef.current = current?.id;
    if (current?.source === 'youtube') {
      setHidden(false);
      try { sessionStorage.removeItem(HIDDEN_KEY); } catch {}
    }
  }, [current?.id, current?.source]);

  // 持久化位置
  useEffect(() => {
    if (!pos) return;
    try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch {}
  }, [pos]);

  // 迷你播放器容器（'mini'）：播放页卸载时 IFrame 搬到这里，不断播。
  // 用稳定回调注册，避免每次渲染都触发卸载/挂载。
  const miniContainerRef = useCallback((el: HTMLElement | null) => {
    registerYoutubePlayerContainer(el, 'mini');
  }, [registerYoutubePlayerContainer]);

  // 拖动（拖动条那一行）：窗口级 move/up 监听，不抢按钮的点击。
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dragState = useRef<{
    startX: number; startY: number;
    offX: number; offY: number;
    parentW: number; parentH: number;
    moved: boolean;
  } | null>(null);
  const onStripPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const el = wrapRef.current;
    if (!el) return;
    const parent = el.parentElement as HTMLElement | null;
    if (!parent) return;
    const parentRect = parent.getBoundingClientRect();
    const wrapRect = el.getBoundingClientRect();
    dragState.current = {
      startX: e.clientX,
      startY: e.clientY,
      offX: e.clientX - wrapRect.left,
      offY: e.clientY - wrapRect.top,
      parentW: parentRect.width,
      parentH: parentRect.height,
      moved: false,
    };
    const onMove = (ev: PointerEvent) => {
      const ds = dragState.current;
      if (!ds) return;
      const dx = ev.clientX - ds.startX;
      const dy = ev.clientY - ds.startY;
      if (!ds.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) ds.moved = true;
      if (!ds.moved) return;
      const parentEl = wrapRef.current?.parentElement as HTMLElement | null;
      if (!parentEl) return;
      const parentRect2 = parentEl.getBoundingClientRect();
      setPos(clampBubblePos(
        ev.clientX - parentRect2.left - ds.offX,
        ev.clientY - parentRect2.top - ds.offY,
        {
          parentW: ds.parentW,
          parentH: ds.parentH,
          insetTop: 0,
          insetBottom: 0,
        },
      ));
    };
    const onUp = () => {
      dragState.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, []);

  const hide = useCallback(() => {
    // 播放器藏起来就不能出声：先暂停，再隐藏。
    if (playing) togglePlay();
    setHidden(true);
    try { sessionStorage.setItem(HIDDEN_KEY, '1'); } catch {}
  }, [playing, togglePlay]);

  const openPlayer = useCallback(() => {
    openApp(AppID.Music);
  }, [openApp]);

  if (!current || current.source !== 'youtube') return null;
  if (!everPlayed && !playing) return null;
  if (activeApp === AppID.Music) return null;
  if (activeApp === AppID.Launcher) return null; // Launcher 的 dock 够用了
  if (activeApp === AppID.Call) return null;     // 通话中不打扰
  if (hidden) return null;

  const pct = duration > 0 ? (progress / duration) * 100 : 0;
  const positional: React.CSSProperties = pos
    ? { left: pos.x, top: pos.y }
    : { right: 12, bottom: 12 };

  return (
    <div
      ref={wrapRef}
      className="sully-floating-ball absolute z-[55] pointer-events-none"
      style={positional}
    >
      <div
        className="pointer-events-auto rounded-2xl overflow-hidden"
        style={{
          width: 168,
          background: 'rgba(20, 24, 35, 0.85)',
          backdropFilter: 'blur(24px) saturate(1.6)',
          WebkitBackdropFilter: 'blur(24px) saturate(1.6)',
          border: '1px solid rgba(255,255,255,0.15)',
          boxShadow: '0 8px 32px rgba(0,0,0,0.35)',
        }}
      >
        {/* 视频：YouTube IFrame 播放器挂在这里，必须保持可见 */}
        <div
          ref={miniContainerRef}
          className="w-full bg-black"
          style={{ height: 94 }}
        />
        {/* 拖动条 + 标题（可拖动移位） */}
        <div
          onPointerDown={onStripPointerDown}
          className="flex items-center gap-1 px-2 py-1.5 cursor-grab active:cursor-grabbing touch-none select-none"
        >
          <div className="flex-1 min-w-0 text-left">
            <div className="text-[10px] font-medium truncate text-white">{current.name}</div>
            <div className="text-[9px] truncate text-white/60">{current.artists}</div>
          </div>
          <button
            onClick={(e) => { e.stopPropagation(); openPlayer(); }}
            className="p-1 rounded-full text-white/70 active:scale-95 transition-transform shrink-0"
            aria-label="打开播放页"
            title="打开播放页"
          >
            <ArrowsOut size={13} weight="bold" />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); hide(); }}
            className="p-1 rounded-full text-white/70 active:scale-95 transition-transform shrink-0"
            aria-label="隐藏迷你播放器（会先暂停）"
            title="隐藏（会先暂停）"
          >
            <X size={13} weight="bold" />
          </button>
        </div>
        {/* 控制 */}
        <div className="flex items-center justify-center gap-1 px-2 pb-2">
          <button
            onClick={(e) => { e.stopPropagation(); prevSong(); }}
            className="p-1.5 rounded-full text-white/80 active:scale-95 transition-transform"
          >
            <SkipBack size={14} weight="fill" />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); togglePlay(); }}
            className="p-1.5 rounded-full text-white active:scale-95 transition-transform"
            style={{ background: 'rgba(255,255,255,0.15)' }}
          >
            {playing ? <Pause size={14} weight="fill" /> : <Play size={14} weight="fill" />}
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); nextSong(); }}
            className="p-1.5 rounded-full text-white/80 active:scale-95 transition-transform"
          >
            <SkipForward size={14} weight="fill" />
          </button>
        </div>
        {/* 底部细进度条 */}
        <div className="h-[2px] bg-white/20">
          <div
            className="h-full bg-gradient-to-r from-sky-400 to-indigo-400 transition-all duration-150"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    </div>
  );
};

export default YoutubeMiniPlayer;
