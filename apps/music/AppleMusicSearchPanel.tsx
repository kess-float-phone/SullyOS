import React, { useEffect, useRef, useState } from 'react';
import type { Song } from '../../context/MusicContext';
import { appleMusicToSong, prepareAppleMusic, readApplePlaylists, searchAppleCatalog,
  type AppleMusicPlayer, type AppleMusicSong } from '../../utils/appleMusic';
import { SearchBar, SongRow } from './MusicUI';
import { shareApplePlaylistTitles } from '../../utils/musicTools';

export default function AppleMusicSearchPanel({ developerToken, openSettings, current, characters, playSong, disconnect }: {
  developerToken: string; openSettings: () => void; current: Song | null;
  characters: readonly { id: string; name: string }[];
  playSong: (song: Song) => Promise<void>; disconnect: () => Promise<void>;
}) {
  const [player, setPlayer] = useState<AppleMusicPlayer | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [songs, setSongs] = useState<AppleMusicSong[]>([]);
  const [playlists, setPlaylists] = useState<{ id: string; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [recipient, setRecipient] = useState('');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  const operation = useRef(0);
  useEffect(() => {
    const id = ++operation.current;
    setPlayer(null); setAuthorized(false); setError(''); setBusy(false); setSongs([]); setPlaylists(null); setSelected([]); setRecipient(''); setNotice('');
    if (developerToken.trim()) void prepareAppleMusic(developerToken).then(p => {
      if (operation.current === id) { setPlayer(p); setAuthorized(p.isAuthorized); }
    }).catch((e: unknown) => {
      if (operation.current === id) setError(e instanceof Error ? e.message : '無法連線 Apple Music。');
    });
    return () => { ++operation.current; };
  }, [developerToken, retry]);
  const run = async (action: (id: number) => Promise<void>, label: string) => {
    const id = operation.current; setBusy(true); setError('');
    try { await action(id); }
    catch { if (operation.current === id) setError(label); }
    finally { if (operation.current === id) setBusy(false); }
  };
  if (!developerToken.trim()) return <button className="p-4" type="button" onClick={openSettings}>設定 Apple Music 開發者權杖</button>;
  return <>
    <div className="px-5 py-2 relative z-10 space-y-2 text-xs">
      {!player && !error && <span>正在載入 Apple Music…</span>}
      {error && <p role="alert">{error}</p>}
      {!player && error && <button type="button" onClick={() => setRetry(n => n + 1)}>重試</button>}
      {player && !authorized && <button type="button" disabled={busy} onClick={() => { void run(async id => {
        await player.authorize();
        if (operation.current === id) setAuthorized(player.isAuthorized);
      }, 'Apple Music 登入未完成，請再試一次。'); }}>登入 Apple Music</button>}
      {player && authorized && <>
        <button className="mr-4" type="button" disabled={busy} onClick={() => { void run(async id => {
          const rows = await readApplePlaylists(player);
          if (operation.current === id) { setPlaylists(rows); setSelected([]); }
        }, '無法讀取 Apple Music 歌單。'); }}>顯示我的前 25 份歌單</button>
        <button type="button" disabled={busy} onClick={() => { void run(async id => {
          await disconnect();
          if (operation.current === id) { setAuthorized(false); setPlaylists(null); setSongs([]); }
        }, '無法登出 Apple Music。'); }}>登出</button>
      </>}
      <p>使用自己的 Apple Music 訂閱帳號。只有按下「顯示我的歌單」才會向 Apple 讀取私人歌單，不會自動送給角色。</p>
      <p>自動找歌詞會把歌名、歌手與歌曲長度送給 LRCLIB，不會傳送 Apple 帳號、權杖或歌單。</p>
    </div>
    {player && authorized && <>
      <SearchBar value={query} onChange={setQuery} searching={busy} onSearch={() => { void run(async id => {
        if (!query.trim()) return;
        const results = await searchAppleCatalog(player, query);
        if (operation.current === id) setSongs(results);
      }, '暫時無法搜尋 Apple Music。'); }} />
      <div className="flex-1 overflow-y-auto px-2 pb-[calc(6rem+var(--home-indicator-inset,0px))] relative z-10">
        {playlists && <section className="px-3 py-2 text-xs">
          <h3>我的 Apple Music 歌單</h3>
          <ul>{playlists.map(list => <li key={list.id}><label>
            <input type="checkbox" checked={selected.includes(list.id)} disabled={!selected.includes(list.id) && selected.length >= 5}
              onChange={e => setSelected(old => e.target.checked ? [...old, list.id].slice(0, 5) : old.filter(id => id !== list.id))} />
            {' '}{list.name}</label></li>)}</ul>
          {!playlists.length && <p>沒有可顯示的歌單。</p>}
        </section>}
        {characters.length > 0 && <section className="px-3 py-2 text-xs space-y-2">
          <label>分享給角色 <select value={recipient} onChange={e => { setRecipient(e.target.value); setNotice(''); }}>
            <option value="">選擇角色</option>
            {characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
          </select></label>
          <p>只分享勾選的歌單名稱（最多 5 個）。10 分鐘內，這個角色的本機私聊會把名稱傳給你使用的模型，不包含曲目、歌單 ID 或帳號。取消分享不會收回已送出的訊息。</p>
          <button type="button" className="mr-4" disabled={!recipient || !selected.length} onClick={() => {
            const count = shareApplePlaylistTitles(recipient, playlists?.filter(item => selected.includes(item.id)).map(item => item.name) ?? []);
            setNotice(`已分享 ${count} 個歌單名稱。`);
          }}>分享勾選名稱</button>
          <button type="button" disabled={!recipient} onClick={() => { shareApplePlaylistTitles(recipient, []); setNotice('已取消歌單名稱分享。'); }}>取消分享</button>
          {notice && <p role="status">{notice}</p>}
        </section>}
        {songs.map(song => <div key={song.id}>
          <SongRow name={song.name} artists={song.artist} album={song.album} albumPic={song.artwork}
            duration={song.duration > 0 ? `${Math.floor(song.duration / 60)}:${String(Math.floor(song.duration % 60)).padStart(2, '0')}` : '—'}
            isVip={false} isActive={current?.appleMusicId === song.id} onClick={() => { void playSong(appleMusicToSong(song)); }} />
          {song.url && <a className="text-xs px-3" href={song.url} target="_blank" rel="noopener noreferrer">在 Apple Music 開啟／分享連結</a>}
        </div>)}
      </div>
    </>}
  </>;
}
