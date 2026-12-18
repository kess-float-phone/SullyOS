import { describe, expect, it, vi } from 'vitest';
import { appleCatalogUrl, readApplePlaylists, searchAppleCatalog, toAppleMusicSong, type AppleMusicPlayer } from './appleMusic';
import { buildMusicPlaylistPrompt, clearAppleRoleMusic, executeMusicToolCommand, shareApplePlaylistTitles, type MusicToolRuntime } from './musicTools';
import { stripLocalValue } from './backupSecrets';
const url = 'https://music.apple.com/tw/song/test/1234';
const resource = { id: '1234', attributes: { name: '測試歌曲', artistName: '測試歌手', durationInMillis: 192250, url } };
describe('Apple Music source and consent', () => {
  it('normalizes catalog metadata, reads library only on authorization and strips a backup token', async () => {
    const music = vi.fn().mockResolvedValue({ data: { results: { songs: { data: [resource] } } } });
    const p = { isAuthorized: false, storefrontId: 'tw', api: { music } } as unknown as AppleMusicPlayer;
    expect(await searchAppleCatalog(p, '歌曲')).toMatchObject([{ id: '1234', duration: 192.25, url }]);
    expect(music).toHaveBeenCalledWith('/v1/catalog/tw/search', { term: '歌曲', types: 'songs', limit: 20 });
    await expect(readApplePlaylists(p)).rejects.toThrow();
    expect(music).toHaveBeenCalledTimes(1);
    expect(appleCatalogUrl('https://music.apple.com.example.test/song')).toBe('');
    expect(JSON.parse(stripLocalValue('sully_music_cfg_v1', JSON.stringify({ onlineSource: 'apple-music', appleMusicDeveloperToken: 'synthetic' }))!))
      .toEqual({ onlineSource: 'apple-music', appleMusicDeveloperToken: '' });
  });
  it('gates catalog share by recent data, role and source without silent YouTube fallback', async () => {
    try {
      const searchYouTube = vi.fn(), queueTrack = vi.fn();
      let provider: 'apple-music' | 'youtube' = 'apple-music';
      const runtime = { onlineProvider: () => provider, turnProvider: 'apple-music', searchYouTube, queueTrack,
        searchApple: vi.fn(async () => [toAppleMusicSong(resource)!]) } as unknown as MusicToolRuntime;
      await executeMusicToolCommand({ tool: 'music_search', query: '歌曲' }, runtime, 'r1');
      const command = { tool: 'music_share_apple_result' as const, catalogId: '1234' };
      expect((await executeMusicToolCommand(command, runtime, 'r1')).sharedAppleUrl).toBe(url);
      expect((await executeMusicToolCommand(command, runtime, 'r2')).status).toBe('failed');
      provider = 'youtube';
      expect((await executeMusicToolCommand({ tool: 'music_search', query: '歌曲' }, runtime, 'r1')).status).toBe('failed');
      expect(searchYouTube).not.toHaveBeenCalled();
      expect(queueTrack).not.toHaveBeenCalled();
    } finally { clearAppleRoleMusic(); }
  });
  it('shares a bounded title set only with the chosen role and provider until revoked', () => {
    try {
      expect(shareApplePlaylistTitles('r1', ['選定一', '選定二', '選定三', '選定四', '選定五', '未選第六'])).toBe(5);
      expect(buildMusicPlaylistPrompt('r1', 'apple-music')).toContain('選定一');
      expect(buildMusicPlaylistPrompt('r1', 'apple-music')).not.toContain('未選第六');
      expect(buildMusicPlaylistPrompt('r2', 'apple-music')).not.toContain('選定一');
      expect(buildMusicPlaylistPrompt('r1', 'youtube')).not.toContain('選定一');
      shareApplePlaylistTitles('r1', []);
      expect(buildMusicPlaylistPrompt('r1', 'apple-music')).not.toContain('選定一');
    } finally { clearAppleRoleMusic(); }
  });
});
