// @vitest-environment jsdom
// T-31：鎖屏控制對 YouTube 有效；切到 YouTube 時清掉上一首本地歌殘留的 <audio> src。
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MusicProvider, useMusic, type Song } from '../context/MusicContext';
import { YouTubePlayerAdapter } from './youtubeMusic';

const song = {
  id: -8, name: '合成歌', artists: '合成歌手', album: '', albumPic: '',
  duration: 200, fee: 0, source: 'youtube', videoId: 'AbCdEf012_-',
} as unknown as Song;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

it('lock-screen play / pause / seek drive the YouTube player and residual local src is cleared', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const audios: HTMLAudioElement[] = [];
  vi.stubGlobal('Audio', function FakeAudio() { const a = document.createElement('audio'); audios.push(a); return a; });
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(URL, { revokeObjectURL: revoke }));
  const handlers: Record<string, (d?: any) => void> = {};
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: { setActionHandler: (name: string, cb: (d?: any) => void) => { handlers[name] = cb; }, playbackState: 'none' },
  });
  const pause = vi.spyOn(YouTubePlayerAdapter.prototype, 'pause');
  const seekTo = vi.spyOn(YouTubePlayerAdapter.prototype, 'seekTo');
  const retry = vi.spyOn(YouTubePlayerAdapter.prototype, 'retryOrPlay').mockImplementation(() => {});
  vi.spyOn(YouTubePlayerAdapter.prototype, 'hasTrack').mockReturnValue(true);

  const ref: { music: ReturnType<typeof useMusic> | null } = { music: null };
  function Probe() { ref.music = useMusic(); return null; }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MusicProvider, null, createElement(Probe))));
    audios[0].setAttribute('src', 'blob:old-local-song');
    await act(async () => { await ref.music!.playSong(song); });
    expect(audios[0].getAttribute('src')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:old-local-song');

    act(() => handlers.pause());
    expect(pause).toHaveBeenCalled();
    act(() => handlers.seekto({ seekTime: 30 }));
    expect(seekTo).toHaveBeenCalledWith(30);
    act(() => handlers.play());
    expect(retry).toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete (navigator as any).mediaSession;
  }
});
