import { describe, expect, it, vi } from 'vitest';
import {
  YOUTUBE_COMPACT_WIDTH,
  getMusicSubview,
  resolveYoutubePlayerMode,
  setMusicSubview,
  subscribeMusicSubview,
  type MusicSubview,
} from './musicPlayerSurface';

describe('T-37 播放器收合模式', () => {
  it('只有音樂播放主頁全寬，其他子視圖與聊天室精簡收合', () => {
    expect(resolveYoutubePlayerMode('music', 'player')).toBe('full');
    const compactViews: MusicSubview[] = ['search', 'settings', 'local', 'youtube', 'playlists', 'my-playlists'];
    for (const view of compactViews) {
      expect(resolveYoutubePlayerMode('music', view)).toBe('compact');
    }
    expect(resolveYoutubePlayerMode('chat', 'player')).toBe('compact');
    expect(resolveYoutubePlayerMode('chat', 'search')).toBe('compact');
  });

  it('其他 App 維持隱藏（現況）', () => {
    expect(resolveYoutubePlayerMode('other', 'player')).toBe('hidden');
    expect(resolveYoutubePlayerMode('other', 'search')).toBe('hidden');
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
