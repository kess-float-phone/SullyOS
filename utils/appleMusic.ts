import type { Song } from '../context/MusicContext';
export interface AppleMusicSong { id: string; name: string; artist: string; album: string; duration: number; artwork: string; url: string }
interface Resource { id?: string; attributes?: { name?: string; artistName?: string; albumName?: string; durationInMillis?: number; artwork?: { url?: string }; url?: string } }
interface AppleResponse { data?: { data?: Resource[]; results?: { songs?: { data?: Resource[] } } } }
export interface AppleMusicPlayer {
  isAuthorized: boolean; isPlaying: boolean; currentPlaybackTime: number; currentPlaybackDuration: number; storefrontId: string;
  authorize(): Promise<string>; unauthorize(): Promise<void>; setQueue(options: { song: string }): Promise<unknown>;
  play(): Promise<unknown>; pause(): Promise<unknown> | void; seekToTime(seconds: number): Promise<unknown> | void;
  api: { music(path: string, options?: Record<string, string | number>): Promise<AppleResponse> };
}
interface SDK { configure(config: { developerToken: string; app: { name: string; build: string } }): Promise<AppleMusicPlayer | undefined>; getInstance(): AppleMusicPlayer }
const sdk = () => (window as Window & { MusicKit?: SDK }).MusicKit;
let sdkPromise: Promise<SDK> | undefined;
let configured: { token: string; player: Promise<AppleMusicPlayer> } | undefined;
function loadSDK(): Promise<SDK> {
  if (sdk()) return Promise.resolve(sdk()!);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<SDK>((resolve, reject) => {
    const script = document.createElement('script');
    const cleanup = () => { clearTimeout(timer); document.removeEventListener('musickitloaded', done); };
    const done = () => { const kit = sdk(); if (kit) { cleanup(); resolve(kit); } };
    const fail = () => { cleanup(); script.remove(); reject(new Error('暫時無法載入 Apple Music，請重試。')); };
    const timer = setTimeout(fail, 15_000);
    document.addEventListener('musickitloaded', done);
    script.onload = done; script.onerror = fail;
    script.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js'; script.async = true;
    document.head.append(script);
  }).catch(error => { sdkPromise = undefined; throw error; });
  return sdkPromise;
}
export function prepareAppleMusic(developerToken: string): Promise<AppleMusicPlayer> {
  const token = developerToken.trim();
  if (!token) return Promise.reject(new Error('請先在音樂設定填入 Apple Music 開發者權杖。'));
  if (configured?.token === token) return configured.player;
  if (configured) return Promise.reject(new Error('Apple Music 權杖已更換，請重新整理頁面再連線。'));
  const player = loadSDK().then(async kit => {
    try { return (await kit.configure({ developerToken: token, app: { name: 'SullyOS', build: '1' } })) ?? kit.getInstance(); }
    catch { throw new Error('Apple Music 權杖無法使用，請確認有效期限及網站網址。'); }
  }).catch(error => { if (configured?.token === token) configured = undefined; throw error; });
  configured = { token, player }; return player;
}
export function appleCatalogUrl(value?: string): string {
  try {
    const u = new URL(value ?? '');
    return u.protocol === 'https:' && u.hostname === 'music.apple.com' && !u.username && !u.password && !u.port ? u.href : '';
  } catch { return ''; }
}
export function toAppleMusicSong(r: Resource): AppleMusicSong | null {
  const a = r.attributes;
  if (!r.id || !/^\d+$/.test(r.id) || !a?.name || !a.artistName) return null;
  return { id: r.id, name: a.name, artist: a.artistName, album: a.albumName ?? '',
    duration: Number.isFinite(a.durationInMillis) && a.durationInMillis! > 0 ? a.durationInMillis! / 1000 : 0,
    artwork: a.artwork?.url?.replace('{w}', '300').replace('{h}', '300') ?? '', url: appleCatalogUrl(a.url) };
}
export const appleTrackId = (id: string) => `am:${id}`;
export function appleMusicToSong(track: AppleMusicSong): Song {
  let hash = 0;
  for (const c of track.id) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0;
  return { id: -2147483648 - hash, source: 'apple-music', appleMusicId: track.id, appleMusicUrl: track.url,
    name: track.name, artists: track.artist, album: track.album, albumPic: track.artwork, duration: track.duration, fee: 0 };
}
export async function searchAppleCatalog(p: AppleMusicPlayer, term: string): Promise<AppleMusicSong[]> {
  if (!term.trim()) return [];
  if (!/^[a-z]{2}$/i.test(p.storefrontId)) throw new Error('無法取得 Apple Music 曲庫地區，請先登入。');
  const res = await p.api.music(`/v1/catalog/${p.storefrontId}/search`, { term: term.trim(), types: 'songs', limit: 20 });
  return (res.data?.results?.songs?.data ?? []).map(toAppleMusicSong).filter((v): v is AppleMusicSong => !!v);
}
export async function readApplePlaylists(p: AppleMusicPlayer): Promise<{ id: string; name: string }[]> {
  if (!p.isAuthorized) throw new Error('請先登入自己的 Apple Music 帳號。');
  const res = await p.api.music('/v1/me/library/playlists', { limit: 25 });
  return (res.data?.data ?? []).flatMap(r => r.id && r.attributes?.name ? [{ id: r.id, name: r.attributes.name }] : []);
}
