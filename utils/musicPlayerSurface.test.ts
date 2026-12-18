import { describe, expect, it, vi } from 'vitest';
import {
  YOUTUBE_COMPACT_WIDTH,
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
  surface: 'other', subview: 'search', listeningTogether: false, playing: true, collapsedToBar: false,
  ...patch,
});

describe('T-38 跨 App 播放器模式', () => {
  it('音樂播放主頁全寬，其他子視圖與聊天室精簡收合（T-37 不變）', () => {
    for (const playing of [true, false]) {
      for (const listeningTogether of [true, false]) {
        expect(resolve({ surface: 'music', subview: 'player', playing, listeningTogether })).toBe('full');
        for (const view of SUBVIEWS.filter(v => v !== 'player')) {
          expect(resolve({ surface: 'music', subview: view, playing, listeningTogether })).toBe('compact');
        }
        for (const view of SUBVIEWS) {
          expect(resolve({ surface: 'chat', subview: view, playing, listeningTogether })).toBe('compact');
        }
      }
    }
  });

  it('其他 App 播中一律 compact 浮動，單獨聽歌與一起聽皆不中斷', () => {
    for (const view of SUBVIEWS) {
      for (const listeningTogether of [true, false]) {
        expect(resolve({ surface: 'other', subview: view, playing: true, listeningTogether })).toBe('compact');
        // 播中即使留有收合旗標也不得變細條／隱藏。
        expect(resolve({ surface: 'other', subview: view, playing: true, listeningTogether, collapsedToBar: true })).toBe('compact');
      }
    }
  });

  it('其他 App 暫停預設 compact，只有手動收合才是細條', () => {
    for (const listeningTogether of [true, false]) {
      expect(resolve({ surface: 'other', playing: false, listeningTogether })).toBe('compact');
      expect(resolve({ surface: 'other', playing: false, listeningTogether, collapsedToBar: true })).toBe('bar');
    }
  });

  it('通話中非一起聽 hidden（暫停）；一起聽期間不套 hidden', () => {
    for (const playing of [true, false]) {
      expect(resolve({ surface: 'call', playing, listeningTogether: false })).toBe('hidden');
      expect(resolve({ surface: 'call', playing, listeningTogether: false, collapsedToBar: true })).toBe('hidden');
    }
    expect(resolve({ surface: 'call', playing: true, listeningTogether: true })).toBe('compact');
    expect(resolve({ surface: 'call', playing: false, listeningTogether: true })).toBe('compact');
    expect(resolve({ surface: 'call', playing: false, listeningTogether: true, collapsedToBar: true })).toBe('bar');
  });

  it('全矩陣不變量：播中永遠可見（full/compact），bar 只出現在暫停', () => {
    for (const surface of SURFACES) {
      for (const subview of SUBVIEWS) {
        for (const listeningTogether of [true, false]) {
          for (const collapsedToBar of [true, false]) {
            const playingMode = resolve({ surface, subview, listeningTogether, collapsedToBar, playing: true });
            if (surface === 'call' && !listeningTogether) {
              expect(playingMode).toBe('hidden');
            } else {
              expect(['full', 'compact']).toContain(playingMode);
            }
            const pausedMode = resolve({ surface, subview, listeningTogether, collapsedToBar, playing: false });
            if (pausedMode === 'bar') expect(collapsedToBar).toBe(true);
          }
        }
      }
    }
  });

  it('收合寬度不低於影片 200×200 下限', () => {
    expect(YOUTUBE_COMPACT_WIDTH).toBeGreaterThanOrEqual(200);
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
