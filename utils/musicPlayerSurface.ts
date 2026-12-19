/**
 * Music 子視圖信號＋YouTube 播放器呈現模式解析。
 *
 * 宿主（PhoneShell 的 YoutubeMiniPlayer）固定掛載、永遠不搬 iframe；
 * 本模組只決定它在目前畫面上的形態。影片播中永遠可見且不小於 200×200
 * （見 docs/youtube-music.md）；隱藏一律等於暫停（宿主拆 iframe、記斷點）。
 * 細條（bar）只用於暫停狀態，且只能由使用者手動收合——buffering 時
 * playing 也是 false，自動收合會誤殺載入中的播放。
 *
 * T-51 重修（實機驗收不通過後）：舊 compact 是 200×200 正方形，16:9 影片
 * 上下黑邊各約 43.75px，且播中沒有任何收合入口、離開音樂 App 也只變成
 * 同一個正方形，使用者感受不到「切換精簡控制列」。新形態分兩級，兩者
 * 高度都守 200 下限（真正的細條會拆 iframe 暫停，違反不中斷播放）：
 * - slim（精簡控制列）：260×200，黑邊各約 26.9px，控制列在影片下方（不疊在播放器上）；
 *   離開音樂 App（含桌面／聊天）自動切換，音樂其他子視圖亦同。
 * - floating（浮動窗）：320×200，黑邊各約 10px；使用者在精簡列手動展開，
 *   可再收合回精簡列，兩者切換不卸載 iframe、不中斷播放。
 * 精簡在寬度，不在高度：高度低於 200 即違反可見下限；控制列也不能疊進黑邊（YouTube 規範不准蓋住播放器任何部分）。
 */

export type MusicSubview = 'search' | 'player' | 'settings' | 'local' | 'youtube' | 'playlists' | 'my-playlists';

/**
 * full：音樂播放主頁全寬。
 * floating：320×200 浮動窗（手動展開，黑邊最小）。
 * slim：260×200 精簡控制列（離開音樂 App 自動切換／手動收合）。
 * bar：暫停時使用者手動收合的細條（只留標題＋播放＋關閉，影片已暫停拆卸）。
 * hidden：不呈現，宿主移除 iframe 暫停（通話中且非一起聽）。
 */
export type YoutubePlayerMode = 'full' | 'floating' | 'slim' | 'bar' | 'hidden';

/** 宿主所在的畫面種類：音樂 App／聊天室／通話／其他 App（含桌面）。 */
export type YoutubePlayerSurface = 'music' | 'chat' | 'call' | 'other';

/** 精簡控制列寬度：比舊 200 正方形寬，16:9 黑邊由 43.75 降至約 26.9。 */
export const YOUTUBE_SLIM_WIDTH = 260;

/** 浮動窗寬度：16:9 黑邊只剩約 10px，再寬就幾乎佔滿手機寬、遮擋更多。 */
export const YOUTUBE_FLOATING_WIDTH = 320;

/** 收合影片槽高度＝影片下限高，不可再小。 */
export const YOUTUBE_COMPACT_HEIGHT = 200;

/** 相容舊名：收合（精簡列）寬度。 */
export const YOUTUBE_COMPACT_WIDTH = YOUTUBE_SLIM_WIDTH;

/** 一般畫面播放器上緣離 --chrome-top 的距離（音樂 App 頁首高 52）。 */
export const YOUTUBE_PLAYER_TOP = 52;

/**
 * 聊天室播放器上緣離 --chrome-top 的距離（T-51）。
 * 聊天頂欄比音樂頁首高（min-height 96px，含 token 用量與右上按鈕），
 * 沿用 52 會壓住頂欄下半與 token；下移到 104 讓出整個頂欄。
 */
export const YOUTUBE_CHAT_PLAYER_TOP = 104;

/**
 * 聊天訊息區頂部預留（T-51）：播放器下緣（104＋200＋控制列 42）減去頂欄底緣
 * 約 chrome-top+64，再加 4px 間隔。頂欄因 buff／主題更高時預留只會
 * 多留、不會不足；訊息捲到最上時不被精簡列蓋住（比照音樂子視圖
 * 預留 246 的既有做法）。使用者拖走播放器後預留仍在，屬保守空間，
 * 不因拖曳即時改版面（避免訊息跳動）。
 */
/** 影片槽下方控制列高度（控制列不可疊在播放器上，見 YouTube Required Minimum Functionality）。 */
export const YOUTUBE_PLAYER_FOOTER = 42;

export const YOUTUBE_CHAT_RESERVE = YOUTUBE_CHAT_PLAYER_TOP + YOUTUBE_COMPACT_HEIGHT + YOUTUBE_PLAYER_FOOTER - 64 + 4;

/**
 * 16:9 影片放進寬 width、高 200 槽的黑邊高度（T-51 重修盤點）。
 * 舊 200 寬：畫面 200×112.5、黑邊各 43.75；精簡列 260 寬：黑邊各約
 * 26.9；浮動窗 320 寬：黑邊各 10。黑邊無法靠縮高消除（200 是下限），
 * 只能加寬槽讓畫面變高；代價是橫向遮擋變多，故預設精簡列取 260、
 * 320 只在使用者手動展開時用，並提供拖曳避開內容。
 */
export function youtubeCompactLetterbox(
  width: number = YOUTUBE_SLIM_WIDTH,
  aspectRatio = 16 / 9,
): { videoHeight: number; barHeight: number } {
  const videoHeight = Math.min(YOUTUBE_COMPACT_HEIGHT, width / aspectRatio);
  return { videoHeight, barHeight: Math.max(0, (YOUTUBE_COMPACT_HEIGHT - videoHeight) / 2) };
}

export interface YoutubePlayerPos { x: number; y: number }

export interface YoutubePlayerBounds {
  parentW: number;
  parentH: number;
  width: number;
  height: number;
  /** 頂部要讓出的高度（狀態列／安全區），比照 floatingBallBounds 的 inset。 */
  insetTop?: number;
  insetBottom?: number;
  pad?: number;
}

/**
 * 拖曳位置夾限：整個播放器留在父容器（PhoneShell 外殼）可視範圍內，
 * 不拖進安全區。座標系為父容器 padding box 左上原點（同 GlobalMiniPlayer）。
 * 容器比播放器還小時夾到 pad，不產生負座標把播放器拖出畫面外找不回來。
 */
export function clampYoutubePlayerPos(
  pos: YoutubePlayerPos,
  { parentW, parentH, width, height, insetTop = 0, insetBottom = 0, pad = 8 }: YoutubePlayerBounds,
): YoutubePlayerPos {
  const clampRange = (value: number, lo: number, hi: number) =>
    Math.min(Math.max(value, lo), Math.max(lo, hi));
  return {
    x: clampRange(pos.x, pad, parentW - width - pad),
    y: clampRange(pos.y, pad + insetTop, parentH - height - pad - insetBottom),
  };
}

let currentSubview: MusicSubview = 'search';
const listeners = new Set<() => void>();

export function getMusicSubview(): MusicSubview {
  return currentSubview;
}

export function setMusicSubview(view: MusicSubview): void {
  if (view === currentSubview) return;
  currentSubview = view;
  listeners.forEach(listener => listener());
}

export function subscribeMusicSubview(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export interface YoutubePlayerModeInput {
  surface: YoutubePlayerSurface;
  subview: MusicSubview;
  /** 一起聽進行中：不得套用 hidden（T-37 後續小修併入 T-38）。 */
  listeningTogether: boolean;
  playing: boolean;
  /** 使用者已手動把暫停中的播放器收合成細條。 */
  collapsedToBar: boolean;
  /** 使用者在音樂 App 外手動展開浮動窗；離開音樂 App 時宿主會重置為 false（自動精簡列）。 */
  expanded: boolean;
}

/**
 * 播放器呈現模式（T-51 重修）：
 * - 音樂播放主頁 full；音樂其他子視圖 slim（T-37 精簡收合，改寬槽減黑邊）。
 * - 離開音樂 App（聊天室／其他 App／桌面）自動 slim 精簡控制列；使用者
 *   手動展開才是 floating，回音樂播放主頁恢復 full。單獨聽歌與一起聽
 *   皆跨 App 不中斷、不搬 iframe。
 * - 暫停且使用者手動收合時才是 bar 細條；播中永遠 slim/floating 可見，
 *   收合到精簡列不中斷播放。
 * - 通話中沿「不打擾」慣例 hidden（＝暫停記斷點）；一起聽期間不套 hidden。
 */
export function resolveYoutubePlayerMode(input: YoutubePlayerModeInput): YoutubePlayerMode {
  const { surface, subview, listeningTogether, playing, collapsedToBar, expanded } = input;
  if (surface === 'music') return subview === 'player' ? 'full' : 'slim';
  if (surface === 'call' && !listeningTogether) return 'hidden';
  if (!playing && collapsedToBar) return 'bar';
  return expanded ? 'floating' : 'slim';
}
