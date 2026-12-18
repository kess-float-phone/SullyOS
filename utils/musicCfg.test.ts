// T-45：MusicCfg 擴充（播放模式收編）與舊資料相容。
import { describe, expect, it } from 'vitest';
import { MUSIC_DEFAULT_CFG, normalizeMusicCfg } from '../context/MusicContext';

describe('normalizeMusicCfg', () => {
  it('舊版只有 3 欄位的資料可讀，playMode 補預設 loop', () => {
    const cfg = normalizeMusicCfg({
      youtubeApiKey: 'AIza-old',
      onlineSource: 'apple-music',
      appleMusicDeveloperToken: 'token-old',
    });
    expect(cfg.youtubeApiKey).toBe('AIza-old');
    expect(cfg.onlineSource).toBe('apple-music');
    expect(cfg.appleMusicDeveloperToken).toBe('token-old');
    expect(cfg.playMode).toBe('loop');
  });

  it('合法 playMode 保留（shuffle / single）', () => {
    expect(normalizeMusicCfg({ youtubeApiKey: '', playMode: 'shuffle' }).playMode).toBe('shuffle');
    expect(normalizeMusicCfg({ youtubeApiKey: '', playMode: 'single' }).playMode).toBe('single');
  });

  it('不合法 playMode 回預設，不讓壞資料卡住播放', () => {
    expect(normalizeMusicCfg({ youtubeApiKey: '', playMode: 'repeat-all' }).playMode).toBe('loop');
    expect(normalizeMusicCfg({ youtubeApiKey: '', playMode: 42 }).playMode).toBe('loop');
  });

  it('已移除的舊欄位（cookie / quality / workerUrl）丟掉', () => {
    const cfg = normalizeMusicCfg({
      youtubeApiKey: 'k', cookie: 'c', quality: 'high', workerUrl: 'https://x',
    }) as unknown as Record<string, unknown>;
    expect(cfg.cookie).toBeUndefined();
    expect(cfg.quality).toBeUndefined();
    expect(cfg.workerUrl).toBeUndefined();
  });

  it('空／壞資料回預設設定', () => {
    expect(normalizeMusicCfg(null)).toEqual(MUSIC_DEFAULT_CFG);
    expect(normalizeMusicCfg('junk')).toEqual(MUSIC_DEFAULT_CFG);
    expect(normalizeMusicCfg({ youtubeApiKey: 123 }).youtubeApiKey).toBe('');
  });
});
