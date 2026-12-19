import { describe, expect, it, vi } from 'vitest';
import {
  YOUTUBE_CHAT_PLAYER_TOP,
  YOUTUBE_CHAT_RESERVE,
  YOUTUBE_COMPACT_HEIGHT,
  YOUTUBE_CORNER_WIDTH,
  YOUTUBE_DRAG_STRIP,
  YOUTUBE_FLOATING_WIDTH,
  YOUTUBE_FULL_HEIGHT,
  YOUTUBE_PLAYER_FOOTER,
  YOUTUBE_SLIM_WIDTH,
  clampYoutubePlayerPos,
  YOUTUBE_PLAYER_TOP,
  youtubeCompactLetterbox,
  getMusicSubview,
  resolveYoutubePlayerMode,
  setMusicSubview,
  subscribeMusicSubview,
  type MusicSubview,
  type YoutubePlayerModeInput,
  type YoutubePlayerSurface,
} from './musicPlayerSurface';

const SUBVIEWS: MusicSubview[] = ['search', 'player', 'settings', 'local', 'youtube', 'playlists', 'my-playlists'];
const SURFACES: YoutubePlayerSurface[] = ['music', 'chat', 'call', 'other'];

const resolve = (patch: Partial<YoutubePlayerModeInput>) => resolveYoutubePlayerMode({
  surface: 'other', subview: 'search', listeningTogether: false, playing: true, collapsedToBar: false, expanded: false,
  ...patch,
});

describe('T-38 跨 App 播放器模式', () => {
  it('音樂播放主頁全寬，其他子視圖與聊天室自動精簡控制列（T-51 重修）', () => {
    for (const playing of [true, false]) {
      for (const listeningTogether of [true, false]) {
        expect(resolve({ surface: 'music', subview: 'player', playing, listeningTogether })).toBe('full');
        for (const view of SUBVIEWS.filter(v => v !== 'player')) {
          expect(resolve({ surface: 'music', subview: view, playing, listeningTogether })).toBe('slim');
        }
        for (const view of SUBVIEWS) {
          expect(resolve({ surface: 'chat', subview: view, playing, listeningTogether })).toBe('slim');
        }
      }
    }
  });

  it('其他 App 播中自動精簡控制列，單獨聽歌與一起聽皆不中斷', () => {
    for (const view of SUBVIEWS) {
      for (const listeningTogether of [true, false]) {
        expect(resolve({ surface: 'other', subview: view, playing: true, listeningTogether })).toBe('slim');
        // 播中即使留有細條旗標也不得變細條／隱藏（收合只到精簡列）。
        expect(resolve({ surface: 'other', subview: view, playing: true, listeningTogether, collapsedToBar: true })).toBe('slim');
      }
    }
  });

  it('其他 App 暫停預設精簡列，只有手動收合才是細條', () => {
    for (const listeningTogether of [true, false]) {
      expect(resolve({ surface: 'other', playing: false, listeningTogether })).toBe('slim');
      expect(resolve({ surface: 'other', playing: false, listeningTogether, collapsedToBar: true })).toBe('bar');
    }
  });

  it('通話中非一起聽 hidden（暫停）；一起聽期間不套 hidden', () => {
    for (const playing of [true, false]) {
      expect(resolve({ surface: 'call', playing, listeningTogether: false })).toBe('hidden');
      expect(resolve({ surface: 'call', playing, listeningTogether: false, collapsedToBar: true })).toBe('hidden');
    }
    expect(resolve({ surface: 'call', playing: true, listeningTogether: true })).toBe('slim');
    expect(resolve({ surface: 'call', playing: false, listeningTogether: true })).toBe('slim');
    expect(resolve({ surface: 'call', playing: false, listeningTogether: true, collapsedToBar: true })).toBe('bar');
  });

  it('全矩陣不變量：播中永遠可見（full/slim/floating），bar 只出現在暫停', () => {
    for (const surface of SURFACES) {
      for (const subview of SUBVIEWS) {
        for (const listeningTogether of [true, false]) {
          for (const collapsedToBar of [true, false]) {
           for (const expanded of [true, false]) {
            const playingMode = resolve({ surface, subview, listeningTogether, collapsedToBar, expanded, playing: true });
            if (surface === 'call' && !listeningTogether) {
              expect(playingMode).toBe('hidden');
            } else {
              expect(['full', 'slim', 'floating']).toContain(playingMode);
            }
            const pausedMode = resolve({ surface, subview, listeningTogether, collapsedToBar, expanded, playing: false });
            if (pausedMode === 'bar') expect(collapsedToBar).toBe(true);
           }
          }
        }
      }
    }
  });

  it('T-51 重修：手動展開浮動窗、收合回精簡列，播中切換不中斷（皆可見）', () => {
    for (const surface of ['chat', 'other'] as YoutubePlayerSurface[]) {
      expect(resolve({ surface, playing: true })).toBe('slim');
      expect(resolve({ surface, playing: true, expanded: true })).toBe('floating');
      expect(resolve({ surface, playing: false, expanded: true })).toBe('floating');
    }
    expect(resolve({ surface: 'music', subview: 'player', expanded: true })).toBe('full');
    expect(resolve({ surface: 'music', subview: 'search', expanded: true })).toBe('slim');
  });

  it('精簡列／浮動窗寬高不低於影片 200×200 下限', () => {
    expect(YOUTUBE_SLIM_WIDTH).toBeGreaterThanOrEqual(200);
    expect(YOUTUBE_CORNER_WIDTH).toBe(200);
    expect(YOUTUBE_FLOATING_WIDTH).toBeGreaterThan(YOUTUBE_SLIM_WIDTH);
    expect(YOUTUBE_COMPACT_HEIGHT).toBeGreaterThanOrEqual(200);
  });

  it('精簡列與完整版都剛好 16:9、沒有黑邊；窄螢幕放不下時才剩一點', () => {
    expect(youtubeCompactLetterbox(200).barHeight).toBeCloseTo(43.75);
    expect(youtubeCompactLetterbox(YOUTUBE_SLIM_WIDTH).barHeight).toBe(0);
    expect(youtubeCompactLetterbox(YOUTUBE_FLOATING_WIDTH).barHeight).toBe(0);
    expect(youtubeCompactLetterbox().barHeight).toBe(0);
    expect(youtubeCompactLetterbox(351).barHeight).toBeLessThan(1.5);
    expect(YOUTUBE_FLOATING_WIDTH / YOUTUBE_FULL_HEIGHT).toBeCloseTo(16 / 9);
    expect(youtubeCompactLetterbox(YOUTUBE_SLIM_WIDTH, 9 / 16).barHeight).toBe(0);
    expect(youtubeCompactLetterbox(200, 4 / 3).barHeight).toBeCloseTo(25);
  });

  it('拖曳位置夾在可視範圍與安全區內，容器過小時不產生負座標', () => {
    const bounds = { parentW: 375, parentH: 667, width: 260, height: 200, insetTop: 44, insetBottom: 20 };
    expect(clampYoutubePlayerPos({ x: 50, y: 100 }, bounds)).toEqual({ x: 50, y: 100 });
    expect(clampYoutubePlayerPos({ x: -100, y: -100 }, bounds)).toEqual({ x: 8, y: 52 });
    expect(clampYoutubePlayerPos({ x: 999, y: 999 }, bounds)).toEqual({ x: 107, y: 439 });
    expect(clampYoutubePlayerPos({ x: 50, y: 50 }, { parentW: 200, parentH: 200, width: 260, height: 200 }))
      .toEqual({ x: 8, y: 8 });
  });

  it('T-51：聊天室播放器下移避開頂欄/token，訊息預留蓋住播放器下緣', () => {
    expect(YOUTUBE_CHAT_PLAYER_TOP).toBeGreaterThan(YOUTUBE_PLAYER_TOP);
    // 頂欄 min-height 96：播放器上緣須在其下。
    expect(YOUTUBE_CHAT_PLAYER_TOP).toBeGreaterThanOrEqual(96);
    // 預留＋頂欄底緣（約 chrome+64）須達播放器下緣（104+200）再加間隔。
    expect(YOUTUBE_CHAT_RESERVE + 64).toBeGreaterThanOrEqual(YOUTUBE_CHAT_PLAYER_TOP + YOUTUBE_DRAG_STRIP + YOUTUBE_COMPACT_HEIGHT + YOUTUBE_PLAYER_FOOTER);
  });

  it('子視圖信號：寫入通知訂閱者，同值不重複通知，取消訂閱後不再通知', () => {
    setMusicSubview('search');
    const listener = vi.fn();
    const unsubscribe = subscribeMusicSubview(listener);
    setMusicSubview('player');
    expect(getMusicSubview()).toBe('player');
    expect(listener).toHaveBeenCalledTimes(1);
    setMusicSubview('player');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    setMusicSubview('search');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getMusicSubview()).toBe('search');
  });
});
