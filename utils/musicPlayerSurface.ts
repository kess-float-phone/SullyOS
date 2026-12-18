/**
 * Music 子視圖信號＋YouTube 播放器呈現模式解析。
 *
 * 宿主（PhoneShell 的 YoutubeMiniPlayer）固定掛載、永遠不搬 iframe；
 * 本模組只決定它在目前畫面上的形態。影片播中永遠可見且不小於 200×200
 * （見 docs/youtube-music.md）；隱藏一律等於暫停（宿主拆 iframe、記斷點）。
 * 細條（bar）只用於暫停狀態，且只能由使用者手動收合——buffering 時
 * playing 也是 false，自動收合會誤殺載入中的播放。
 */

export type MusicSubview = 'search' | 'player' | 'settings' | 'local' | 'youtube' | 'playlists' | 'my-playlists';

/**
 * full：音樂播放主頁全寬。
 * compact：200×200 精簡收合浮動（音樂其他子視圖／聊天室／其他 App 跨 App 持續播放）。
 * bar：暫停時使用者手動收合的細條（只留標題＋播放＋關閉，影片已暫停拆卸）。
 * hidden：不呈現，宿主移除 iframe 暫停（通話中且非一起聽）。
 */
export type YoutubePlayerMode = 'full' | 'compact' | 'bar' | 'hidden';

/** 宿主所在的畫面種類：音樂 App／聊天室／通話／其他 App（含桌面）。 */
export type YoutubePlayerSurface = 'music' | 'chat' | 'call' | 'other';

/** 收合寬度＝影片下限寬，不可再小。 */
export const YOUTUBE_COMPACT_WIDTH = 200;

/** 收合影片槽高度＝影片下限高，不可再小。 */
export const YOUTUBE_COMPACT_HEIGHT = 200;

/** 一般畫面播放器上緣離 --chrome-top 的距離（音樂 App 頁首高 52）。 */
export const YOUTUBE_PLAYER_TOP = 52;

/**
 * 聊天室播放器上緣離 --chrome-top 的距離（T-51）。
 * 聊天頂欄比音樂頁首高（min-height 96px，含 token 用量與右上按鈕），
 * 沿用 52 會壓住頂欄下半與 token；下移到 104 讓出整個頂欄。
 */
export const YOUTUBE_CHAT_PLAYER_TOP = 104;

/**
 * 聊天訊息區頂部預留（T-51）：播放器下緣（104＋200）減去頂欄底緣
 * 約 chrome-top+64，再加 4px 間隔。頂欄因 buff／主題更高時預留只會
 * 多留、不會不足；訊息捲到最上時不被浮動播放器蓋住（比照音樂子視圖
 * 預留 246 的既有做法）。
 */
export const YOUTUBE_CHAT_RESERVE = YOUTUBE_CHAT_PLAYER_TOP + YOUTUBE_COMPACT_HEIGHT - 64 + 4;

/**
 * 16:9 影片放進 200×200 收合槽的黑邊高度（T-51 盤點）。
 * 影片實際畫面 200×112.5，上下各約 43.75px 是 iframe 內的黑邊，
 * 無法靠縮槽消除（200×200 是下限）；宿主把控制列疊進下黑邊，
 * 卡片總高由 242 收回 200，黑邊改作控制列底。
 */
export function youtubeCompactLetterbox(aspectRatio = 16 / 9): { videoHeight: number; barHeight: number } {
  const videoHeight = Math.min(YOUTUBE_COMPACT_HEIGHT, YOUTUBE_COMPACT_WIDTH / aspectRatio);
  return { videoHeight, barHeight: Math.max(0, (YOUTUBE_COMPACT_HEIGHT - videoHeight) / 2) };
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
  /** 使用者已在其他 App 手動把暫停中的播放器收合成細條。 */
  collapsedToBar: boolean;
}

/**
 * 播放器呈現模式（T-38 跨 App 持續播放，方向 a）：
 * - 音樂播放主頁 full；音樂其他子視圖、聊天室 compact（T-37）。
 * - 其他 App（含桌面）compact 浮動，單獨聽歌與一起聽皆跨 App 不中斷；
 *   暫停且使用者手動收合時才是 bar，播中永遠 compact。
 * - 通話中沿「不打擾」慣例 hidden（＝暫停記斷點）；一起聽期間不套 hidden。
 */
export function resolveYoutubePlayerMode(input: YoutubePlayerModeInput): YoutubePlayerMode {
  const { surface, subview, listeningTogether, playing, collapsedToBar } = input;
  if (surface === 'music') return subview === 'player' ? 'full' : 'compact';
  if (surface === 'chat') return 'compact';
  if (surface === 'call' && !listeningTogether) return 'hidden';
  if (playing) return 'compact';
  return collapsedToBar ? 'bar' : 'compact';
}
