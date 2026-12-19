/**
 * Music 子視圖信號＋YouTube 播放器呈現模式解析。
 *
 * 宿主（PhoneShell 的 YoutubeMiniPlayer）固定掛載、永遠不搬 iframe；
 * 本模組只決定它在目前畫面上的形態。影片播中永遠可見且不小於 200×200
 * （見 docs/youtube-music.md）；隱藏一律等於暫停（宿主拆 iframe、記斷點）。
 * 細條（bar）只用於暫停狀態，且只能由使用者手動收合——buffering 時
 * playing 也是 false，自動收合會誤殺載入中的播放。
 *
 * 尺寸：YouTube 規定播放器至少 200×200，16:9 影片要沒有黑邊，高 200 就得寬 356。
 * - slim 在音樂 App 的子頁：356×200，剛好 16:9。
 * - slim 在其他畫面：角落小窗，影片 200×200（規定的最小尺寸），上有拖曳條、下有控制列；離開音樂 App 自動切換。
 * - full／floating：最寬 384、高度照 16:9，控制列較完整。floating 是在其他 App 手動展開。
 * 角落小窗的上下黑邊是 YouTube 自己畫的，不能裁掉，控制列也不准疊在影片上；要沒黑邊就展開。
 */

export type MusicSubview = 'search' | 'player' | 'settings' | 'local' | 'youtube' | 'playlists' | 'my-playlists';

/**
 * full：音樂播放主頁全寬。
 * floating：在其他 App 手動展開的完整版播放器。
 * slim：精簡播放器（離開音樂 App 自動切換成角落小窗／手動收合）。
 * bar：暫停時使用者手動收合的細條（只留標題＋播放＋關閉，影片已暫停拆卸）。
 * hidden：不呈現，宿主移除 iframe 暫停（通話中且非一起聽）。
 */
export type YoutubePlayerMode = 'full' | 'floating' | 'slim' | 'bar' | 'hidden';

/** 宿主所在的畫面種類：音樂 App／聊天室／通話／其他 App（含桌面）。 */
export type YoutubePlayerSurface = 'music' | 'chat' | 'call' | 'other';

/** 精簡播放器寬度：高 200 時剛好 16:9，沒有黑邊。 */
export const YOUTUBE_SLIM_WIDTH = 356;

/** 音樂 App 以外的角落小窗與細條寬度。影片槽 200×200，是 YouTube 准許的最小尺寸。 */
export const YOUTUBE_CORNER_WIDTH = 200;
export const YOUTUBE_BAR_WIDTH = 240;
/** 影片槽上方拖曳條的高度。 */
export const YOUTUBE_DRAG_STRIP = 24;

/** 完整播放器（音樂播放頁、手動展開）的最大寬度與對應的 16:9 高度。 */
export const YOUTUBE_FLOATING_WIDTH = 384;
export const YOUTUBE_FULL_HEIGHT = YOUTUBE_FLOATING_WIDTH * 9 / 16;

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

export const YOUTUBE_CHAT_RESERVE = YOUTUBE_CHAT_PLAYER_TOP + YOUTUBE_DRAG_STRIP + YOUTUBE_COMPACT_HEIGHT + YOUTUBE_PLAYER_FOOTER - 64 + 4;

/**
 * 16:9 影片放進寬 width、高 200 的槽時，上下各有多少黑邊。
 * 螢幕窄於 380px 時放不下 356，仍會剩一點。
 */
export function youtubeCompactLetterbox(
  width: number = YOUTUBE_SLIM_WIDTH,
  aspectRatio = 16 / 9,
): { videoHeight: number; barHeight: number } {
  const videoHeight = Math.min(YOUTUBE_COMPACT_HEIGHT, width / aspectRatio);
  return { videoHeight, barHeight: Math.max(0, (YOUTUBE_COMPACT_HEIGHT - videoHeight) / 2) };
}

/** 聊天室裡停靠的一起聽卡片：影片 200×200 在左、歌名歌詞按鈕在右；暫停收合後剩一條。 */
export const YOUTUBE_DOCK_HEIGHT = YOUTUBE_COMPACT_HEIGHT;
export const YOUTUBE_DOCK_BAR_HEIGHT = 44;

let dockSlot: HTMLElement | null = null;
let dockHeight = 0;
const dockListeners = new Set<() => void>();
const notifyDock = () => dockListeners.forEach(listener => listener());
export const subscribeChatDock = (listener: () => void): (() => void) => {
  dockListeners.add(listener);
  return () => { dockListeners.delete(listener); };
};
/** 聊天室留給播放器的空位；不在聊天室時是 null。 */
export const getChatDockSlot = (): HTMLElement | null => dockSlot;
export const setChatDockSlot = (el: HTMLElement | null): void => { if (el !== dockSlot) { dockSlot = el; notifyDock(); } };
export const getChatDockHeight = (): number => dockHeight;
export const setChatDockHeight = (height: number): void => { if (height !== dockHeight) { dockHeight = height; notifyDock(); } };

/** 空位上蓋了別的頁面（例如聊天設定）時不停靠，免得播放器擋住那一頁又移不開。半透明遮罩不算。 */
export function isChatDockCovered(slot: HTMLElement, player: HTMLElement): boolean {
  const rect = slot.getBoundingClientRect();
  if (!rect.height || typeof document.elementsFromPoint !== 'function') return false;
  return [0.1, 0.5, 0.9].some(part => {
    const top = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height * part).filter(el => !player.contains(el));
    for (const el of top) {
      if (el === slot || el.contains(slot)) return false;
      const style = window.getComputedStyle(el);
      const color = /^rgba\(.*,\s*([\d.]+)\)$/.exec(style.backgroundColor);
      if (style.backgroundImage !== 'none' || (color ? Number(color[1]) > 0.9 : style.backgroundColor.startsWith('rgb('))) return true;
    }
    return false;
  });
}

/** 從聊天室卡片進音樂 App 看歌詞：返回鍵直接回聊天室。 */
let returnToChat = false;
export const requestMusicReturnToChat = (): void => { returnToChat = true; };
export const peekMusicReturnToChat = (): boolean => returnToChat;
export const clearMusicReturnToChat = (): void => { returnToChat = false; };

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
