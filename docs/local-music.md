# 本地音乐

音乐 App 里的「本地音乐」：用户从系统文件选择器导入自己的音频文件，在 App 里播放。网页版、安卓包、iOS 包都有；音源是 YouTube + 本地音乐（网易云已移除）。

## 能做什么

- **导入**：页头的「+」打开系统文件选择器（可多选）。accept 除了 `audio/*` 还写明常见扩展名（`AUDIO_FILE_ACCEPT`，`utils/localMusic.ts`）：iOS 的文件选择器只认 `audio/*` 时会把音频文件全部置灰，选不了。曲名取文件名去掉扩展名，不读标签、不取封面、不带歌词。带了非音频 MIME 的文件跳过；没有 MIME 的照常导入，交给播放器去认。
- **播放**：点一首，整个本地列表成为播放队列。播放 / 暂停、上一首下一首、进度条、锁屏控件和 YouTube 的歌共用全局播放器（`context/MusicContext.tsx`；本地走全局 `<audio>`，YouTube 走 IFrame，见 [`youtube-music.md`](./youtube-music.md)）。
- **删除**：每行的 ✕，应用内确认后删掉文件；正在放的那首会停下并移出队列。

入口：音乐 App 搜索页右上角「本地音乐」。

## 存在哪

- 独立的 IndexedDB 库 `sully-local-music`（[`utils/localMusic.ts`](../utils/localMusic.ts)），两张表：`tracks` 存曲名、类型、大小、导入时间；`files` 按同一个 id 存文件本身。列曲目只读 `tracks`，不碰文件。
- 文件原样存成 Blob，不解码、不转 base64。播放时取出 Blob 生成 object URL，换歌或删除时释放。
- 每个文件一个写事务：导入中途空间不够时，前面已经导入的保留，界面提示后面的没有导入。
- 各用户空间共用一份。这是这台设备上的文件，和小屋资源包同一类。
- 曲目 id 是负数。播放队列里写歌 App 生成的歌（正数 id）、YouTube 的歌（videoId 哈希取负数段，`utils/youtubeMusic.ts` 的 `youtubeSongNumericId`）和本地曲目共用同一个 `Song.id`，负数段不会和正数 id 撞上。
- 设置「使用情况」页的存储用量面板记在「音乐」这一行（`utils/storageStats.ts` 的 `categoryOfDatabase`）。
- 设置里的「格式化」目前不清这个库（小屋资源包也一样）。

## 为什么不进备份

一首音频就是几 MB，曲库放进备份会让备份体积膨胀几百 MB；文件本来就在用户手里，换设备重新导入即可。所以曲目和文件都不进备份。

备份只遍历各用户空间的主库和协同工作库（见 [`backup-pipeline.md`](./backup-pipeline.md)），独立库不在其中，导出天然不带它；曲库也没有新增本地设置键。随备份走的播放队列里可能留着本地曲目的引用，恢复到别的设备后点到它会提示文件丢失。

## 和角色的联动

- 角色能知道用户在听哪首（只用曲名），可以「一起听」。导入的文件没有歌手，提示词里只写《曲名》，不带「— 歌手」。
- 本地导入的歌不能加入角色歌单（没有可跨设备播放的引用）；YouTube 的歌可以收（按 videoId 存进歌单，见 [`youtube-music.md`](./youtube-music.md) 的「一起听会话」）。
- 播放页没有「喜欢」：导入的文件不进「一起写的歌」。

## 使用统计

导入结果、删除和在本地音乐页点歌各有计数，只报写死的枚举，曲名、文件名、大小、时长都不上报。事件和取值见 [`analytics.md`](./analytics.md) 的「音乐」清单。

## iOS 包

iOS 包里的音乐 App 和网页版一样：YouTube 搜歌 + 本地音乐，打开是 YouTube 搜索。
网易云功能已从全平台移除，不再发任何网易云请求。旧备份里的网易云凭据在读取音乐
设置时丢弃（`context/MusicContext.tsx` 的 `loadCfg`），歌单数据保留；收歌只对 YouTube 的歌开放，本地导入的文件进不了歌单。

## 验证

```bash
node_modules/.bin/vitest run utils/localMusic.test.ts utils/localMusicAnalytics.test.ts utils/musicListeningVisibility.test.ts utils/storageStats.test.ts
```
