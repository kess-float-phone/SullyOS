// @vitest-environment jsdom
// Rafayel 深審：自動查詞晚到時，不能蓋掉使用者已經為同一首手選或匯入的歌詞。
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MusicProvider, useMusic, type Song } from '../context/MusicContext';
import { __clearLyricLookupCache } from './lrclib';

const song = {
  id: -7, name: '周杰倫【告白氣球】Official MV', artists: 'JVR Music', album: '', albumPic: '',
  duration: 215, fee: 0, source: 'youtube', videoId: 'bu7nU9Mhpyo',
} as unknown as Song;
const match = {
  id: 1, trackName: '告白氣球', artistName: '周杰倫', albumName: '', duration: 215,
  instrumental: false, syncedLyrics: '[00:01.00]LRCLIB 的詞',
};

afterEach(() => {
  __clearLyricLookupCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function setup() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  let release!: (r: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (new URL(String(input)).hostname !== 'lrclib.net') throw new Error('unexpected fetch ' + String(input));
    return pending;
  });
  vi.stubGlobal('fetch', fetchMock);
  const ref: { music: ReturnType<typeof useMusic> | null } = { music: null };
  function Probe() { ref.music = useMusic(); return null; }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(MusicProvider, null, createElement(Probe))));
  await act(async () => { await ref.music!.playSong(song); });
  for (let i = 0; i < 20 && !fetchMock.mock.calls.length; i++) await act(async () => new Promise(r => setTimeout(r, 5)));
  expect(fetchMock).toHaveBeenCalled();
  const finish = async () => {
    await act(async () => { release(new Response(JSON.stringify(match), { status: 200 })); await new Promise(r => setTimeout(r, 20)); });
  };
  const cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  return { ref, finish, cleanup };
}

it('查詢還沒回來時使用者匯入 LRC：查詢晚到也不蓋掉', async () => {
  const { ref, finish, cleanup } = await setup();
  try {
    await act(async () => { expect(ref.music!.importLyricsLrc('[00:01.00]我自己匯入的詞')).toBe(true); });
    await finish();
    expect(ref.music!.lyricSource).toBe('manual');
    expect(ref.music!.lyric.map(l => l.text)).toEqual(['我自己匯入的詞']);
    expect(ref.music!.lyricStatus).toBe('found');
  } finally { await cleanup(); }
});

it('查詢還沒回來時使用者手選版本：查詢晚到也不蓋掉', async () => {
  const { ref, finish, cleanup } = await setup();
  try {
    await act(async () => {
      expect(ref.music!.chooseLyricVersion({ ...match, id: 99, syncedLyrics: '[00:01.00]我選的版本' })).toBe(true);
    });
    await finish();
    expect(ref.music!.lyric.map(l => l.text)).toEqual(['我選的版本']);
  } finally { await cleanup(); }
});

it('使用者沒動時，吻合的查詢結果照常自動套用', async () => {
  const { ref, finish, cleanup } = await setup();
  try {
    await finish();
    expect(ref.music!.lyricSource).toBe('lrclib');
    expect(ref.music!.lyric.map(l => l.text)).toEqual(['LRCLIB 的詞']);
  } finally { await cleanup(); }
});
