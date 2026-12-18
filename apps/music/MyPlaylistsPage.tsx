/**
 * 我的歌單（T-43）：使用者自己的歌單列表＋詳情。
 * 資料與操作在 utils/myPlaylists.ts（localStorage，沿 CharPlaylist 形狀）；
 * 整單播放由 MusicApp 接既有 playSong(replaceQueue＋startIdx)，不另建播放系統。
 * 非播放主頁：YouTube 播放中時預留 246、宿主精簡收合（沿 T-37 模式）。
 */
import React, { useMemo, useState } from 'react';
import type { Song } from '../../context/MusicContext';
import { isImageValue } from '../../utils/blobRef';
import {
  addSongToMyPlaylist,
  createMyPlaylist,
  deleteMyPlaylist,
  isFavoriteSong,
  loadMyPlaylists,
  moveSongInMyPlaylist,
  myPlaylistPlayableQueue,
  myPlaylistQueueIndex,
  myPlaylistSongFromSong,
  myPlaylistSongKey,
  myPlaylistSongToSong,
  removeSongFromMyPlaylist,
  saveMyPlaylists,
  sortMyPlaylists,
  toggleFavoriteSong,
  toggleMyPlaylistFavorite,
  updateMyPlaylist,
  type MyPlaylist,
  type MyPlaylistSong,
} from '../../utils/myPlaylists';
import { coverGradient } from './CharacterPlaylistPage';
import { BokehBg, C, CoverArt, MizuHeader } from './MusicUI';
import YouTubeSyncPanel from './YouTubeSyncPanel';

type Toast = (msg: string, type?: 'info' | 'success' | 'error') => void;

type Props = {
  onBack: () => void;
  reserveYouTubeSpace?: boolean;
  /** 正在播放的歌（詳情頁可一鍵加入這份歌單）。 */
  currentSong?: Song | null;
  /** 整單／單曲播放：佇列已組好，startIdx 是起播位置。 */
  onPlayQueue: (queue: Song[], startIdx: number) => void;
  onToast?: Toast;
  /** 開音樂「連線設定」（填 YouTube OAuth Client ID／secret）。 */
  onOpenSettings?: () => void;
};

function playlistCoverValue(list: MyPlaylist): string {
  return list.songs[0]?.albumPic || (isImageValue(list.coverStyle) ? list.coverStyle : '');
}

export default function MyPlaylistsPage({ onBack, reserveYouTubeSpace, currentSong, onPlayQueue, onToast, onOpenSettings }: Props) {
  const [lists, setLists] = useState<MyPlaylist[]>(() => loadMyPlaylists());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const commit = (next: MyPlaylist[]) => {
    setLists(next);
    saveMyPlaylists(next);
  };
  /** 同步用：存進本機才更新畫面，存不進去就維持原本的歌單。 */
  const commitIfSaved = (next: MyPlaylist[]): boolean => {
    if (!saveMyPlaylists(next)) return false;
    setLists(next);
    return true;
  };

  const sorted = useMemo(() => sortMyPlaylists(lists), [lists]);
  const selected = selectedId ? lists.find(l => l.id === selectedId) ?? null : null;

  const openDetail = (list: MyPlaylist) => {
    setSelectedId(list.id);
    setEditTitle(list.title);
    setEditDescription(list.description);
    setConfirmingDelete(false);
  };

  const create = () => {
    const { lists: next, playlist } = createMyPlaylist(lists, newTitle);
    commit(next);
    setNewTitle('');
    openDetail(playlist);
    onToast?.(`已建立歌單「${playlist.title}」`, 'success');
  };

  const playAll = (list: MyPlaylist) => {
    const queue = myPlaylistPlayableQueue(list.songs);
    if (!queue.length) { onToast?.('這份歌單沒有可播放的曲目', 'info'); return; }
    onPlayQueue(queue, 0);
  };

  const playFrom = (list: MyPlaylist, song: MyPlaylistSong) => {
    const queue = myPlaylistPlayableQueue(list.songs);
    const startIdx = myPlaylistQueueIndex(list.songs, myPlaylistSongKey(song));
    if (!queue.length || startIdx < 0) { onToast?.('這首歌目前無法播放', 'info'); return; }
    onPlayQueue(queue, startIdx);
  };

  const toggleSongFavorite = (song: MyPlaylistSong) => {
    const { lists: next, favorited } = toggleFavoriteSong(lists, song);
    commit(next);
    onToast?.(favorited ? '已收藏到「我的收藏」' : '已取消收藏', 'success');
  };

  const currentSnapshot = currentSong ? myPlaylistSongFromSong(currentSong) : null;

  return (
    <div className="relative flex h-full flex-col" style={{ background: C.bg }}>
      <BokehBg />
      <MizuHeader
        title={selected ? selected.title : '我的歌單'}
        onBack={selected ? () => setSelectedId(null) : onBack}
      />
      <div className="relative z-10 min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        {reserveYouTubeSpace && <div aria-hidden="true" className="shrink-0" style={{ height: 246 }} />}

        {!selected && (
          <>
            <YouTubeSyncPanel lists={lists} onLists={commitIfSaved} onOpenSettings={onOpenSettings} onToast={onToast} />
            <p className="mb-3 text-xs" style={{ color: C.muted }}>
              你自己的歌單，存在這臺裝置上，不會改你的 YouTube 歌單。
            </p>
            <div className="flex items-center gap-2">
              <input
                value={newTitle}
                onChange={e => setNewTitle(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') create(); }}
                placeholder="新歌單名稱"
                aria-label="新歌單名稱"
                className="min-w-0 flex-1 rounded-full px-3 py-2 text-sm outline-none"
                style={{ background: 'rgba(255,255,255,0.85)', border: `1px solid ${C.faint}66`, color: C.text }}
              />
              <button
                type="button"
                onClick={create}
                className="shrink-0 rounded-full px-4 py-2 text-sm font-medium text-white"
                style={{ background: C.primary }}
              >
                建立歌單
              </button>
            </div>
            <p className="mt-3 text-xs" style={{ color: C.muted }}>共 {sorted.length} 份歌單</p>
            {sorted.map(list => {
              const playable = myPlaylistPlayableQueue(list.songs).length;
              const title = list.title || '未命名歌單';
              return (
                <section key={list.id} className="mt-3 rounded-2xl bg-white/80 px-3 py-3" aria-label={title}>
                  <div className="flex items-start gap-3">
                    <button
                      type="button"
                      onClick={() => openDetail(list)}
                      aria-label={`開啟歌單 ${title}`}
                      className="flex min-w-0 flex-1 items-start gap-3 text-left"
                    >
                      <CoverArt value={playlistCoverValue(list)} iconSize={22}
                        className="h-14 w-14 shrink-0 rounded-2xl object-cover"
                        style={{ background: coverGradient(list.coverStyle) }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold" title={title} style={{ color: C.text }}>
                          {title}
                        </span>
                        {!!list.description && (
                          <span className="mt-0.5 line-clamp-2 break-words text-xs" title={list.description} style={{ color: C.muted }}>
                            {list.description}
                          </span>
                        )}
                        <span className="mt-1 block text-xs" style={{ color: C.muted }}>
                          {list.youtubeSource ? '來自 YouTube · ' : ''}{list.songs.length} 首 · {playable} 首可播放
                        </span>
                      </span>
                    </button>
                    {!list.system && (
                      <button
                        type="button"
                        aria-label={list.favorite ? `取消收藏歌單 ${title}` : `收藏歌單 ${title}`}
                        aria-pressed={!!list.favorite}
                        title={list.favorite ? '取消收藏（取消置頂）' : '收藏歌單（置頂）'}
                        onClick={() => commit(toggleMyPlaylistFavorite(lists, list.id))}
                        className="shrink-0 rounded-full px-2 py-1 text-base leading-none"
                        style={{ color: list.favorite ? C.vip : C.faint }}
                      >
                        {list.favorite ? '★' : '☆'}
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={!playable}
                    aria-label={`整單播放 ${title}`}
                    onClick={() => playAll(list)}
                    className="mt-3 w-full rounded-full py-2 text-sm font-medium disabled:opacity-50"
                    style={playable
                      ? { color: 'white', background: C.primary }
                      : { color: C.muted, background: C.bgTint }}
                  >
                    {playable ? '整單播放' : '沒有可播放的曲目'}
                  </button>
                </section>
              );
            })}
          </>
        )}

        {selected && (
          <>
            {selected.youtubeSource && (
              <div className="rounded-2xl bg-white/80 px-3 py-3">
                <p className="text-xs" style={{ color: C.muted }}>
                  這份歌單從你的 YouTube 帳號同步，內容跟著 YouTube 更新，這裡不能改歌或改名；
                  要調整請到 YouTube 改好，再回「我的歌單」按「立即同步」。
                </p>
                {!!selected.description && (
                  <p className="mt-1 break-words text-xs" style={{ color: C.muted }}>{selected.description}</p>
                )}
                <button
                  type="button"
                  aria-pressed={!!selected.favorite}
                  onClick={() => commit(toggleMyPlaylistFavorite(lists, selected.id))}
                  className="mt-2 rounded-full px-3 py-1.5 text-sm"
                  style={{ color: selected.favorite ? C.vip : C.muted, border: `1px solid ${C.faint}66` }}
                >
                  {selected.favorite ? '★ 已收藏' : '☆ 收藏歌單'}
                </button>
              </div>
            )}
            {!selected.system && !selected.youtubeSource && (
              <div className="rounded-2xl bg-white/80 px-3 py-3">
                <label className="block text-xs" style={{ color: C.muted }}>
                  歌單名稱
                  <input
                    value={editTitle}
                    onChange={e => setEditTitle(e.target.value)}
                    aria-label="歌單名稱"
                    className="mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none"
                    style={{ background: 'rgba(255,255,255,0.9)', border: `1px solid ${C.faint}66`, color: C.text }}
                  />
                </label>
                <label className="mt-2 block text-xs" style={{ color: C.muted }}>
                  簡介
                  <input
                    value={editDescription}
                    onChange={e => setEditDescription(e.target.value)}
                    aria-label="歌單簡介"
                    placeholder="這份歌單是聽什麼心情的？"
                    className="mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none"
                    style={{ background: 'rgba(255,255,255,0.9)', border: `1px solid ${C.faint}66`, color: C.text }}
                  />
                </label>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      commit(updateMyPlaylist(lists, selected.id, { title: editTitle, description: editDescription }));
                      onToast?.('已儲存歌單', 'success');
                    }}
                    className="rounded-full px-4 py-1.5 text-sm font-medium text-white"
                    style={{ background: C.primary }}
                  >
                    儲存
                  </button>
                  <button
                    type="button"
                    aria-pressed={!!selected.favorite}
                    onClick={() => commit(toggleMyPlaylistFavorite(lists, selected.id))}
                    className="rounded-full px-3 py-1.5 text-sm"
                    style={{ color: selected.favorite ? C.vip : C.muted, border: `1px solid ${C.faint}66` }}
                  >
                    {selected.favorite ? '★ 已收藏' : '☆ 收藏歌單'}
                  </button>
                  {confirmingDelete ? (
                    <button
                      type="button"
                      onClick={() => {
                        commit(deleteMyPlaylist(lists, selected.id));
                        setSelectedId(null);
                        onToast?.('已刪除歌單', 'success');
                      }}
                      className="ml-auto rounded-full px-3 py-1.5 text-sm font-medium text-white"
                      style={{ background: '#c0564f' }}
                    >
                      確定刪除
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingDelete(true)}
                      className="ml-auto rounded-full px-3 py-1.5 text-sm"
                      style={{ color: '#c0564f' }}
                    >
                      刪除歌單
                    </button>
                  )}
                </div>
              </div>
            )}

            <p className="mt-3 text-xs" style={{ color: C.muted }}>
              {selected.songs.length} 首 · {myPlaylistPlayableQueue(selected.songs).length} 首可播放
            </p>
            <button
              type="button"
              disabled={!myPlaylistPlayableQueue(selected.songs).length}
              aria-label={`整單播放 ${selected.title}`}
              onClick={() => playAll(selected)}
              className="mt-2 w-full rounded-full py-2 text-sm font-medium disabled:opacity-50"
              style={myPlaylistPlayableQueue(selected.songs).length
                ? { color: 'white', background: C.primary }
                : { color: C.muted, background: C.bgTint }}
            >
              {myPlaylistPlayableQueue(selected.songs).length ? '整單播放' : '沒有可播放的曲目'}
            </button>

            {currentSnapshot && !selected.youtubeSource && (
              <button
                type="button"
                disabled={selected.songs.some(s => myPlaylistSongKey(s) === myPlaylistSongKey(currentSnapshot))}
                onClick={() => {
                  const { lists: next, added } = addSongToMyPlaylist(lists, selected.id, currentSnapshot);
                  commit(next);
                  onToast?.(added ? `已加入「${currentSnapshot.name}」` : '這首歌已在歌單裡', added ? 'success' : 'info');
                }}
                className="mt-2 w-full truncate rounded-full py-2 text-sm disabled:opacity-50"
                title={currentSnapshot.name}
                style={{ color: C.primary, border: `1px solid ${C.primary}40`, background: 'rgba(255,255,255,0.7)' }}
              >
                {selected.songs.some(s => myPlaylistSongKey(s) === myPlaylistSongKey(currentSnapshot))
                  ? '正在播放的歌已在這份歌單'
                  : `＋ 加入正在播放：${currentSnapshot.name}`}
              </button>
            )}

            {!selected.songs.length ? (
              <p role="status" className="mt-4 text-sm" style={{ color: C.muted }}>
                {selected.youtubeSource
                  ? '這份 YouTube 歌單目前沒有可匯入的影片（已刪除或私人影片會略過）。'
                  : '這份歌單還沒有曲目。去 YouTube 搜尋或本機音樂，點歌曲旁的「＋」加入。'}
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100 rounded-2xl bg-white/80 px-3">
                {selected.songs.map((song, index) => {
                  const key = myPlaylistSongKey(song);
                  const playable = !!myPlaylistSongToSong(song);
                  const favorited = isFavoriteSong(lists, song);
                  const name = song.name || '未命名曲目';
                  const smallBtn = 'shrink-0 rounded-full px-1.5 py-1 text-xs leading-none disabled:opacity-40';
                  return (
                    <li key={`${key}:${index}`} className="flex items-center gap-2 py-2">
                      <CoverArt value={song.albumPic || ''} iconSize={16}
                        className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm" title={name} style={{ color: C.text }}>{name}</p>
                        {!!song.artists && (
                          <p className="truncate text-xs" title={song.artists} style={{ color: C.muted }}>{song.artists}</p>
                        )}
                        {!playable && <p className="text-xs" style={{ color: C.muted }}>無法播放</p>}
                      </div>
                      {!selected.youtubeSource && (
                        <>
                          <button type="button" className={smallBtn} disabled={index === 0}
                            aria-label={`上移 ${name}`} title="上移"
                            onClick={() => commit(moveSongInMyPlaylist(lists, selected.id, key, -1))}
                            style={{ color: C.muted }}>↑</button>
                          <button type="button" className={smallBtn} disabled={index === selected.songs.length - 1}
                            aria-label={`下移 ${name}`} title="下移"
                            onClick={() => commit(moveSongInMyPlaylist(lists, selected.id, key, 1))}
                            style={{ color: C.muted }}>↓</button>
                        </>
                      )}
                      <button type="button" className={smallBtn} aria-pressed={favorited}
                        aria-label={favorited ? `取消收藏 ${name}` : `收藏 ${name}`}
                        title={favorited ? '取消收藏' : '收藏到「我的收藏」'}
                        onClick={() => toggleSongFavorite(song)}
                        style={{ color: favorited ? '#c0564f' : C.faint }}>
                        {favorited ? '♥' : '♡'}
                      </button>
                      {playable && (
                        <button type="button" className={`${smallBtn} px-2.5`}
                          aria-label={`播放 ${name}`}
                          onClick={() => playFrom(selected, song)}
                          style={{ color: C.primary, border: `1px solid ${C.primary}40` }}>
                          播放
                        </button>
                      )}
                      {!selected.youtubeSource && (
                        <button type="button" className={smallBtn}
                          aria-label={`從歌單移除 ${name}`} title="從歌單移除"
                          onClick={() => {
                            commit(removeSongFromMyPlaylist(lists, selected.id, key));
                            onToast?.(`已移除「${name}」`, 'success');
                          }}
                          style={{ color: C.faint }}>✕</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * 加入我的歌單 sheet：搜尋結果／本機音樂的「＋」開啟。
 * 可選既有歌單（含我的收藏＝收藏這首歌），也可直接新建一份再加入。
 */
export function AddToMyPlaylistSheet({ song, onClose, onToast }: {
  song: MyPlaylistSong;
  onClose: () => void;
  onToast?: Toast;
}) {
  const [lists, setLists] = useState<MyPlaylist[]>(() => loadMyPlaylists());
  const [newTitle, setNewTitle] = useState('');
  // 同步來的 YouTube 歌單照 YouTube 鏡像，不能從這裡加歌。
  const sorted = useMemo(() => sortMyPlaylists(lists).filter(l => !l.youtubeSource), [lists]);
  const key = myPlaylistSongKey(song);

  const commit = (next: MyPlaylist[]) => {
    setLists(next);
    saveMyPlaylists(next);
  };

  const addTo = (list: MyPlaylist) => {
    const { lists: next, added } = addSongToMyPlaylist(lists, list.id, song);
    commit(next);
    onToast?.(added ? `已加入「${list.title}」` : `已在「${list.title}」裡`, added ? 'success' : 'info');
    if (added) onClose();
  };

  const createAndAdd = () => {
    const { lists: created, playlist } = createMyPlaylist(lists, newTitle);
    const { lists: next } = addSongToMyPlaylist(created, playlist.id, song);
    commit(next);
    onToast?.(`已建立「${playlist.title}」並加入這首歌`, 'success');
    onClose();
  };

  return (
    <div className="absolute inset-0 z-50 flex items-end" role="dialog" aria-label="加入我的歌單"
      style={{ background: 'rgba(40,36,60,0.35)' }} onClick={onClose}>
      <div className="max-h-[75%] w-full overflow-y-auto rounded-t-3xl px-5 pb-6 pt-4"
        style={{ background: C.bg }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={song.name} style={{ color: C.text }}>
            加入我的歌單：{song.name}
          </h2>
          <button type="button" aria-label="關閉" onClick={onClose}
            className="shrink-0 rounded-full px-2 py-1 text-sm" style={{ color: C.muted }}>✕</button>
        </div>
        <ul className="mt-3 divide-y divide-slate-100 rounded-2xl bg-white/80 px-3">
          {sorted.map(list => {
            const already = list.songs.some(s => myPlaylistSongKey(s) === key);
            return (
              <li key={list.id}>
                <button type="button" disabled={already} onClick={() => addTo(list)}
                  aria-label={`加入歌單 ${list.title}`}
                  className="flex w-full items-center gap-3 py-2.5 text-left disabled:opacity-50">
                  <CoverArt value={playlistCoverValue(list)} iconSize={16}
                    className="h-10 w-10 shrink-0 rounded-lg object-cover"
                    style={{ background: coverGradient(list.coverStyle) }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm" title={list.title} style={{ color: C.text }}>{list.title}</span>
                    <span className="block text-xs" style={{ color: C.muted }}>{list.songs.length} 首</span>
                  </span>
                  <span className="shrink-0 text-xs" style={{ color: already ? C.muted : C.primary }}>
                    {already ? '已加入' : '加入'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-3 flex items-center gap-2">
          <input
            value={newTitle}
            onChange={e => setNewTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') createAndAdd(); }}
            placeholder="或新建歌單名稱"
            aria-label="新建歌單名稱"
            className="min-w-0 flex-1 rounded-full px-3 py-2 text-sm outline-none"
            style={{ background: 'rgba(255,255,255,0.85)', border: `1px solid ${C.faint}66`, color: C.text }}
          />
          <button type="button" onClick={createAndAdd}
            className="shrink-0 rounded-full px-4 py-2 text-sm font-medium text-white"
            style={{ background: C.primary }}>
            建立並加入
          </button>
        </div>
      </div>
    </div>
  );
}
