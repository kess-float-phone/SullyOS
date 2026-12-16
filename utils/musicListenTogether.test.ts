/**
 * 一起听互动三件套的单元守卫（Kess 2026-12-16 09:13 的目标）：
 *  (a) user 点邀请 → 下一轮 prompt 让 char 回一句"来了"（justInvitedToListen）
 *  (b) 一起听时 char 会自然地聊聊这首歌，而不是只当背景音晾着
 *  (c) YouTube 的歌能收进角色自己的歌单（按 videoId 存）；本地导入的文件不行
 */
import { describe, it, expect } from 'vitest';
import { canAddSongToCharPlaylist } from '../context/MusicContext';
import { ContextBuilder } from './context';

const ytSong: any = {
    id: -123456, name: '没有如果', artists: '梁静茹', album: '', albumPic: '', duration: 272000, fee: 0,
    source: 'youtube', videoId: 'dQw4w9WgXcQ',
};
const localFileSong: any = { ...ytSong, id: 55, source: undefined, videoId: undefined, localFileId: 7 };
const generatedSong: any = { ...ytSong, id: 12, source: undefined, videoId: undefined, local: true, localAssetKey: 'k' };

describe('canAddSongToCharPlaylist 收歌单守门', () => {
    it('YouTube 的歌可以：歌单是角色本机的一份列表，按 videoId 存，不经过 YouTube API', () => {
        expect(canAddSongToCharPlaylist(ytSong)).toBe(true);
    });

    it('本地导入的文件不行：歌单条目没有可跨设备播放的引用', () => {
        expect(canAddSongToCharPlaylist(localFileSong)).toBe(false);
    });

    it('生成的歌不行：音频在本地资产里，歌单条目没地方挂', () => {
        expect(canAddSongToCharPlaylist(generatedSong)).toBe(false);
    });

    it('没在放歌时返回 true（守门交给 addSongToCharPlaylist）', () => {
        expect(canAddSongToCharPlaylist(null)).toBe(true);
        expect(canAddSongToCharPlaylist(undefined)).toBe(true);
    });
});

describe('buildMusicActionGuide 收歌用法开关', () => {
    it('没一起听 + 能收 → join / add / join_and_add 都教', () => {
        const guide = ContextBuilder.buildMusicActionGuide(false, true, { isYouTube: true });
        expect(guide).toContain('[[MUSIC_ACTION:join]]');
        expect(guide).toContain('[[MUSIC_ACTION:add]]');
        expect(guide).toContain('join_and_add');
        expect(guide).toContain('YouTube 音乐工具');
    });

    it('没一起听 + 不能收（本地导入的文件）→ 只留 join，不教 add', () => {
        const guide = ContextBuilder.buildMusicActionGuide(false, false, { isYouTube: true });
        expect(guide).toContain('[[MUSIC_ACTION:join]]');
        expect(guide).not.toContain('MUSIC_ACTION:add');
    });

    it('已经一起听 + 能收 → 不再教 join，但还教 add（听着听着让 char 把这首收起来）', () => {
        const guide = ContextBuilder.buildMusicActionGuide(true, true, { isYouTube: true });
        expect(guide).toContain('收进自己的歌单');
        expect(guide).toContain('[[MUSIC_ACTION:add]]');
        expect(guide).not.toContain('[[MUSIC_ACTION:join]]');
    });

    it('已经一起听 + 不能收 → 只剩 YouTube 工具块', () => {
        const guide = ContextBuilder.buildMusicActionGuide(true, false, { isYouTube: true });
        expect(guide).toContain('YouTube 音乐工具');
        expect(guide).not.toContain('MUSIC_ACTION:add');
        expect(guide).not.toContain('[[MUSIC_ACTION:join]]');
    });
});

describe('buildMusicAtmosphere 一起听时的反应邀请', () => {
    const char: any = { id: 'c1', name: '阿一' };
    const ytListening = { songName: '没有如果', artists: '梁静茹', lyricWindow: [] as string[], activeIdx: -1 };
    const localListening = { songName: '本地歌', artists: '歌手', lyricWindow: ['第一句歌词'], activeIdx: 0 };

    it('一起听 + 刚被邀请 → 回一句"来了"，并邀请聊聊这首歌（YouTube 没歌词，不逐句点评）', () => {
        const block = ContextBuilder.buildMusicAtmosphere(char, '对方', ytListening, null, true, null, true, null);
        expect(block).toContain('刚邀请你一起听这首歌');
        expect(block).toContain('可以自然地聊聊它');
        expect(block).toContain('手上没有歌词');
    });

    it('一起听但不是刚邀请 → 不提"来了"，照样邀请聊聊这首歌', () => {
        const block = ContextBuilder.buildMusicAtmosphere(char, '对方', ytListening, null, true, null, false, null);
        expect(block).not.toContain('刚邀请你一起听');
        expect(block).toContain('可以自然地聊聊它');
    });

    it('一起听 + 本地歌有歌词 → 不写"手上没有歌词"', () => {
        const block = ContextBuilder.buildMusicAtmosphere(char, '对方', localListening, null, true, null, false, null);
        expect(block).toContain('可以自然地聊聊它');
        expect(block).not.toContain('手上没有歌词');
    });

    it('没一起听 → 保持克制措辞（安静陪着），不邀请聊歌', () => {
        const block = ContextBuilder.buildMusicAtmosphere(char, '对方', ytListening, null, false, null, false, null);
        expect(block).toContain('安静地陪着就好');
        expect(block).not.toContain('聊聊它');
        expect(block).not.toContain('刚邀请你一起听');
    });
});

describe('buildMusicAtmosphere 位置行（Dot 的设计：歌名 + 播到第几秒）', () => {
    const char: any = { id: 'c1', name: '阿一' };

    it('正在播：写「正在播到 1:23 / 4:32」', () => {
        const block = ContextBuilder.buildMusicAtmosphere(char, '对方',
            { songName: '没有如果', artists: '梁静茹', lyricWindow: [], activeIdx: -1, positionSec: 83, durationSec: 272, playing: true },
            null, true, null, false, null);
        expect(block).toContain('正在播到 1:23 / 4:32');
    });

    it('暂停：写「现在停在 1:23 / 4:32」，不写正在播到', () => {
        const block = ContextBuilder.buildMusicAtmosphere(char, '对方',
            { songName: '没有如果', artists: '梁静茹', lyricWindow: [], activeIdx: -1, positionSec: 83, durationSec: 272, playing: false },
            null, true, null, false, null);
        expect(block).toContain('现在停在 1:23 / 4:32');
        expect(block).not.toContain('正在播到');
    });

    it('没进度信息：不写位置行', () => {
        const block = ContextBuilder.buildMusicAtmosphere(char, '对方',
            { songName: '没有如果', artists: '梁静茹', lyricWindow: [], activeIdx: -1 },
            null, true, null, false, null);
        expect(block).not.toContain('正在播到');
        expect(block).not.toContain('现在停在');
    });
});
