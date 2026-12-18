// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { YouTubePlayerAdapter, type MusicTrack } from './youtubeMusic';

const track: MusicTrack = { id:'yt:AbCdEf012_-', source:'youtube', title:'Fixture', artist:'', videoId:'AbCdEf012_-' };
type Options = {videoId:string, events:{onReady:()=>void, onStateChange:(e:{data:number})=>void, onError:(e:{data:number})=>void, onAutoplayBlocked:()=>void}};
class FakePlayer {
  static created: FakePlayer[] = [];
  readonly iframe = document.createElement('iframe');
  constructor(where: HTMLElement, readonly opts: Options) {
    FakePlayer.created.push(this);
    where.replaceWith(this.iframe);
  }
  getIframe = () => this.iframe;
  time = 42;
  getCurrentTime = () => this.time;
  seekTo = vi.fn((t: number) => { this.time = t; });
  destroy = vi.fn(() => this.iframe.remove());
  playVideo = vi.fn(() => this.opts.events.onStateChange({data:1}));
  pauseVideo = vi.fn(() => this.opts.events.onStateChange({data:2}));
  cueVideoById = vi.fn();
  loadVideoById = vi.fn();
}
function host(width = 210, height = 200) {
  const el = document.createElement('div');
  Object.defineProperties(el, { clientWidth:{value:width}, clientHeight:{value:height} });
  document.body.append(el);
  return el;
}
async function flush() { await Promise.resolve(); await Promise.resolve(); }
beforeEach(() => {
  FakePlayer.created = [];
  (window as unknown as {YT:unknown}).YT = { Player:FakePlayer };
});
afterEach(() => { document.body.replaceChildren(); });

describe('single visible YouTube host', () => {
  it('loads pending track only when given a usable host; never reparents', async () => {
    const adapter = new YouTubePlayerAdapter();
    adapter.load(track);
    await flush();
    expect(FakePlayer.created).toHaveLength(0);
    adapter.attach(host(199));
    await flush();
    expect(FakePlayer.created).toHaveLength(0);
    const slot = host();
    adapter.attach(slot);
    await flush();
    const instance = FakePlayer.created[0];
    instance.opts.events.onReady();
    adapter.attach(slot);
    await flush();
    expect(FakePlayer.created).toHaveLength(1);
    expect(instance.iframe.parentElement).toBe(slot);
    expect(instance.playVideo).not.toHaveBeenCalled();
    adapter.retryOrPlay();
    expect(instance.playVideo).toHaveBeenCalledTimes(1);
    adapter.pause();
    adapter.retryOrPlay();
    expect(instance.playVideo).toHaveBeenCalledTimes(2);
    expect(FakePlayer.created).toHaveLength(1);
    adapter.detach();
    expect(instance.destroy).toHaveBeenCalledTimes(1);
    expect(slot.querySelector('iframe')).toBeNull();
  });

  it('does not create a hidden player when eligibility is revoked mid-initialization', async () => {
    const adapter = new YouTubePlayerAdapter();
    const slot = host();
    adapter.attach(slot);
    adapter.load(track);
    adapter.detach();
    await flush();
    expect(FakePlayer.created).toHaveLength(0);
    expect(slot.querySelector('iframe')).toBeNull();
  });

  it('attempts the explicit initial request once and only cues after visibility returns', async () => {
    const adapter = new YouTubePlayerAdapter();
    const slot = host();
    adapter.attach(slot);
    adapter.load(track, true);
    await flush();
    const first = FakePlayer.created[0];
    first.opts.events.onReady();
    expect(first.playVideo).toHaveBeenCalledOnce();
    adapter.detach();
    adapter.attach(slot);
    await flush();
    const restored = FakePlayer.created[1];
    restored.opts.events.onReady();
    expect(restored.playVideo).not.toHaveBeenCalled();
    adapter.retryOrPlay();
    expect(restored.playVideo).toHaveBeenCalledOnce();
  });

  it('distinguishes browser activation denial from an iframe error', async () => {
    const adapter = new YouTubePlayerAdapter();
    const blocked = vi.fn();
    const failed = vi.fn();
    adapter.onAutoplayBlocked(blocked);
    adapter.onError(failed);
    const slot = host();
    adapter.attach(slot);
    adapter.load(track);
    await flush();
    const instance = FakePlayer.created[0];
    instance.opts.events.onReady();
    instance.opts.events.onAutoplayBlocked();
    expect(blocked).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
    adapter.retryOrPlay();
    expect(instance.playVideo).toHaveBeenCalledOnce();
    instance.opts.events.onError({data:150});
    expect(failed).toHaveBeenCalledOnce();
    adapter.retryOrPlay();
    await flush();
    expect(instance.destroy).toHaveBeenCalledOnce();
    expect(FakePlayer.created).toHaveLength(2);
  });
});

describe('T-31 resume anchor', () => {
  it('keeps the position while the player is torn down and resumes there after one tap', async () => {
    const adapter = new YouTubePlayerAdapter();
    const slot = host();
    adapter.attach(slot);
    adapter.load(track, true);
    await flush();
    const first = FakePlayer.created[0];
    first.opts.events.onReady();
    expect(adapter.getCurrentTime()).toBe(42);
    adapter.detach(); // back to the home screen
    expect(adapter.getCurrentTime()).toBe(42);
    adapter.attach(slot);
    await flush();
    const restored = FakePlayer.created[1];
    expect((restored.opts as unknown as {playerVars:{start?:number}}).playerVars.start).toBe(42);
    restored.time = 0; // freshly rebuilt, not started yet
    restored.opts.events.onReady();
    expect(adapter.getCurrentTime()).toBe(42);
    adapter.detach();
    adapter.attach(slot);
    await flush();
    expect((FakePlayer.created[2].opts as unknown as {playerVars:{start?:number}}).playerVars.start).toBe(42);
  });

  it('a seek while torn down moves the anchor; a new video starts from 0', async () => {
    const adapter = new YouTubePlayerAdapter();
    const slot = host();
    adapter.attach(slot);
    adapter.load(track);
    await flush();
    FakePlayer.created[0].opts.events.onReady();
    adapter.detach();
    adapter.seekTo(90);
    expect(adapter.getCurrentTime()).toBe(90);
    adapter.load({ ...track, id:'yt:ZyXwVu98765', videoId:'ZyXwVu98765' });
    expect(adapter.getCurrentTime()).toBe(0);
  });
});
