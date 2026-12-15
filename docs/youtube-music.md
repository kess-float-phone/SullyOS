# YouTube 音乐与一起听

入口：音乐 App（`apps/MusicApp.tsx`）、全局播放上下文（`context/MusicContext.tsx`）、
搜索服务与播放器适配器（`utils/youtubeMusic.ts`）、角色音乐工具（`utils/musicTools.ts`）、
中心 Worker 代理（`worker/index.js` 的 `/youtube/search`，可选路径）。

## Key 放在哪里（给后来部署的人）

**主路径：App 设置里的 `youtubeApiKey`（BYOK）。** 每个部署 SullyOS 的人去
Google Cloud Console 建一个免费 Key（只启用 YouTube Data API v3，不用开通结算；
建议再限制成「仅这个 API」+ HTTP 来源只限自己的网址），粘贴到「音乐 → 设置 →
YouTube API Key」里就能搜歌。搜歌时浏览器拿这个 Key 直接调 YouTube Data API v3，
不用搭服务器。这是和橘子汽水 Key 一模一样的做法。

- Key 只存在本机音乐设置（localStorage `sully_music_cfg_v1`），备份时按
  `utils/backupSecrets.ts` 的登记去掉（`sully_music_cfg_v1: /^(?:cookie|youtubeApiKey)$/`；
  注意：这张表的规则是按字段名逐项登记的，`apiKey` 后缀不会自动覆盖——漏登记会让 Key
  跟着备份文件走，见 `utils/backupSecrets.test.ts` 的覆盖测试）。
- **绝不放 `VITE_` 环境变量**：构建产物会把 `VITE_*` 打进前端 JS，人人打开页面都能看到。

**可选路径：Worker 代理 `/youtube/search`。** 只有设置里没填 Key 的部署才走这里。
Worker 按顺序读 `env.YOUTUBE_API_KEY`（Worker Secret）→ 请求头 `X-YouTube-Key`。
代理不是必需的；主路径（App 设置 Key）自己就能工作。

**待办（Kess）：** Key 还没创建——由 parent agent 的浏览器在 Google Cloud Console
（Gmail `xyz.919.caleb@gmail.com`，免费额度、不开通结算）建好后，Kess 粘贴进 App 设置。
没有 Key 时搜歌会提示未配置（或走 Worker 代理，如果部署了的话）。

## 链路分工

| 一段 | 代码 | 说明 |
|---|---|---|
| 搜索（主路径） | `utils/youtubeMusic.ts` 的 `searchYouTube` | 浏览器直调 `www.googleapis.com/youtube/v3/search`，参数 `part=snippet`、`type=video`、`videoEmbeddable=true`、`videoSyndicated=true`、`maxResults=15`（只返回可嵌入播放的视频）；再打一次 `/videos?part=contentDetails` 补时长。只在提交时调，不要按 keystroke 调（每次搜索花 100 + 1 配额单位）。短期缓存 5 分钟。 |
| 搜索（可选路径） | `worker/index.js` 的 `/youtube/search` | 同样参数转发；搜索结果是公开数据，边缘缓存 300 秒、不按用户分桶，缓存键只有查询词、不含 Key。 |
| 播放 | `YouTubePlayerAdapter`（`utils/youtubeMusic.ts`） | IFrame Player API。播放不经过任何代理，浏览器直连 YouTube。 |
| 统一曲目 | `MusicTrack`（`utils/youtubeMusic.ts`） | `{ id, source: netease \| youtube, title, artist, coverUrl?, duration?, videoId?, audioUrl? }`；和 `Song` 用 `songToMusicTrack` / `musicTrackToSong` 互转。YouTube 曲目进队列时 `Song.id` 用 videoId 的稳定哈希取负数段，不和网易云数字 id 撞。 |

## 播放器适配器与可见性（YouTube 政策）

`MusicPlayerAdapter` 统一两种播放路径：`NetEasePlayerAdapter` 包住全局 `<audio>`
元素（现有路径不动），`YouTubePlayerAdapter` 包住 IFrame Player。`MusicContext`
按当前曲目的 `source` 选路：YouTube 歌先停掉 `<audio>`，再经适配器加载。

**播放器必须保持可见**：不能藏起来只放背景音、不能拆音频视频、不能挡广告。
因此 IFrame 容器挂在音乐 App 播放页里（`apps/MusicApp.tsx` 的 `renderPlayer`），
一切到 YouTube 就自动切进播放页；切出播放页（容器卸载）时适配器 `suspend()` 停掉，
回来从断点续播（`playerVars.start`）。iOS 上首次播放仍需用户点一下（自动播放限制），
`load` 后只 cue、不强行自动播放。

IFrame 错误码映射（`YOUTUBE_IFRAME_ERRORS`）：2 参数无效、5 HTML5 播放器出错、
100 视频不存在或私享、101/150 禁止在其他网站播放、153 不可嵌入播放。出错时沿用
`<audio>` 那路的失败处理：清掉一起听伙伴、toast 提示。

## 一起听会话（ListeningSession）

```ts
ListeningSession {
  sessionId, ownerId, characterId, track: MusicTrack,
  status: 'playing' | 'paused' | 'buffering' | 'ended',
  positionSec, playbackRate, updatedAt, revision, initiatedBy: 'user' | 'character',
}
```

- 会话的生命周期跟 `listeningTogetherWith` 走：有人加入就建、人都走了就结束、
  切歌就结束（换歌后角色重新加入才建新的）。
- 位置估算 `P(t) = P0 + (t - t0) * r`，只有 `playing` 才往前走；缓冲、广告、
  暂停、拖进度（seek）时用 `recalibrateSession` 重新打锚（`updatedAt` 与 `revision` 一起换）。
- **不用快照同步**：第一版只在本机维护会话、经 `MusicPlaybackSnapshot` 进 prompt，
  不走 WebSocket、不做跨设备同步。专用 `/music/session` 端点是后续的事。
- 角色只能知道元数据（标题/艺人/来源/状态/进度），**听不到声音本身**；
  也别假装听到了（prompt 里写明了）。
- YouTube 的歌收不进角色歌单（歌单按网易云歌曲 id 存，`canAddSongToCharPlaylist`
  对 `source === 'youtube'` 返回 false；`chatParser` 的 add 路径同样拦下并 toast 提示）。
  喜欢（`/like`）同样不走 YouTube。

## 角色音乐工具（结构化 JSON 命令）

LLM 在回复里用一个 fenced 代码块发出命令，每轮最多一个（`utils/musicTools.ts`）：

    ```music-tool
    {"tool": "music_invite_listening"}
    ```

`chatParser` 先 `parseMusicToolCommand` 校验（工具名、必填字段、字段类型都对不上就
整条丢弃、不执行、不留痕），再 `executeMusicToolCommand` 经 `MusicToolRuntime`
（由 `MusicContext` 的 `__musicHooks` 提供）执行。状态按
`requested → accepted → executed / failed` 走，记进内存里的 `musicToolLog`
（不进备份）；执行失败不谎报成功（toast 提示）。

| 工具 | 行为 |
|---|---|
| `music_search` | 搜 YouTube（只调一次）；结果先存进 `lastMusicSearch`，下一轮 prompt 里告诉角色，不直接塞进本轮回复 |
| `music_get_current_track` | 读当前曲目的元数据（标题/艺人/来源/状态/进度） |
| `music_invite_listening` | 邀请对方一起听当前这首（charId 由 chatParser 填入当前角色 id） |
| `music_suggest_track` | 推荐一首 YouTube 曲目（进队列，不自动切歌） |
| `music_queue_track` | 把一首 YouTube 曲目排进队列并播放 |
| `music_pause` | 暂停当前播放 |
| `music_end_session` | 结束这次一起听 |

`music_search` 的结果注入见 `ContextBuilder.buildMusicAtmosphere` 的
`lastMusicSearch` 参数（`utils/chatPrompts.ts` 传入）；YouTube 工具的 prompt 说明见
`ContextBuilder.buildMusicActionGuide` 的 `opts.isYouTube` 分支。`[[MUSIC_ACTION:…]]`
标签那套（join/add）原样保留，两种通道互不干扰。

## iOS 安装包

YouTube 搜歌与播放走的不是网易云音源，不受 `packageHas('neteaseMusic')` 的拦截；
但音乐 App 的搜索页、设置页本身只在 `neteaseOn` 时渲染，所以 iOS 包里目前看不到
YouTube 入口（第一版只做网页版）。要放开的话，先读 `docs/ios-package.md` 再动。

## 回归测试

- `utils/youtubeMusic.test.ts`：曲目互转、搜索参数/直调/代理/缓存/错误、会话位置估算与重校准、IFrame 错误码。
- `utils/musicTools.test.ts`：七个工具的校验、代码块提取、执行器的状态流转。
- `worker/youtubeSearch.test.ts`：代理路由的参数、Key 来源、归一化、边缘缓存。
- `utils/backupSecrets.test.ts`：`sully_music_cfg_v1` 导出时去掉 `youtubeApiKey` 与 `cookie`、留住其余设置。
