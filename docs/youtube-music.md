# YouTube 音乐与一起听

入口：音乐 App（`apps/MusicApp.tsx`）、全局播放上下文（`context/MusicContext.tsx`）、
搜索服务与播放器适配器（`utils/youtubeMusic.ts`）、角色音乐工具（`utils/musicTools.ts`）、
中心 Worker 代理（`worker/index.js` 的 `/youtube/search`，可选路径）。

## Key 放在哪里（给后来部署的人）

**主路径：App 设置里的 `youtubeApiKey`（BYOK）。** 每个部署 SullyOS 的人去
Google Cloud Console 建一个免费 Key（只启用 YouTube Data API v3，不用开通结算；
建议再限制成「仅这个 API」+ HTTP 来源只限自己的网址），粘贴到音乐 App 首页的
YouTube 连接卡片（或设置页的 YouTube API Key）里就能搜歌。搜歌时浏览器拿这个 Key
直接调 YouTube Data API v3，不用搭服务器。这是和橘子汽水 Key 一模一样的做法。

- Key 只存在本机音乐设置（localStorage `sully_music_cfg_v1`），备份时按
  `utils/backupSecrets.ts` 的登记去掉（`sully_music_cfg_v1: /^youtubeApiKey$/`；
  注意：这张表的规则是按字段名逐项登记的，`apiKey` 后缀不会自动覆盖——漏登记会让 Key
  跟着备份文件走，见 `utils/backupSecrets.test.ts` 的覆盖测试）。
- **绝不放 `VITE_` 环境变量**：构建产物会把 `VITE_*` 打进前端 JS，人人打开页面都能看到。

**可选路径：Worker 代理 `/youtube/search`。** 只有设置里没填 Key 的部署才走这里。
Worker 按顺序读 `env.YOUTUBE_API_KEY`（Worker Secret）→ 请求头 `X-YouTube-Key`。
代理不是必需的；主路径（App 设置 Key）自己就能工作。

没有 Key 时搜歌会提示未配置（或走 Worker 代理，如果部署了的话）。

## 链路分工

| 一段 | 代码 | 说明 |
|---|---|---|
| 搜索（主路径） | `utils/youtubeMusic.ts` 的 `searchYouTube` | 浏览器直调 `www.googleapis.com/youtube/v3/search`，参数 `part=snippet`、`type=video`、`videoEmbeddable=true`、`videoSyndicated=true`、`maxResults=15`（只返回可嵌入播放的视频）；再打一次 `/videos?part=contentDetails` 补时长。只在提交时调，不要按 keystroke 调（每次搜索花 100 + 1 配额单位）。短期缓存 5 分钟。 |
| 搜索（可选路径） | `worker/index.js` 的 `/youtube/search` | 同样参数转发；搜索结果是公开数据，边缘缓存 300 秒、不按用户分桶，缓存键只有查询词、不含 Key。 |
| 播放 | `YouTubePlayerAdapter`（`utils/youtubeMusic.ts`） | IFrame Player API。播放不经过任何代理，浏览器直连 YouTube。 |
| 统一曲目 | `MusicTrack`（`utils/youtubeMusic.ts`） | `{ id, source: 'youtube' \| 'local', title, artist, coverUrl?, duration?, videoId?, audioUrl? }`；和 `Song` 用 `songToMusicTrack` / `musicTrackToSong` 互转。YouTube 曲目进队列时 `Song.id` 用 videoId 的稳定哈希取负数段（`youtubeSongNumericId`），不和写歌 App 生成的正数 id 撞；本地导入的歌也是负数段（`utils/localMusic.ts`），三方共用 `Song.id`。 |

## 贴链接 → 点播放（聊天里直接放歌）

不用离开聊天：私聊里粘贴一条 YouTube 链接（watch / youtu.be / shorts / embed / live / music.youtube.com），
发送流程先按视频平台走 `parseVideoShareUrl`（`utils/videoParser.ts`，apizero 视频解析），
拿不到就走通用网页抓取，存成一张 `webpage_card`（`extractYouTubeVideoId` 从卡片链接里取 11 位 id，
`youtubeTrackFromWebpage` 把卡片转成可播放的 `MusicTrack`：标题/作者/封面取卡片上已有的）。
卡片上有「▶ 在音乐里播放」按钮（`components/chat/MessageItem.tsx`）：点它就是一次用户手势，
直接调 `loadMusicHooks().queueYoutubeTrack(track, { autoplay: true })` 起播，不依赖自动播放；
已经在放这首就不重播。播起来后右下角迷你播放器接手，MV 贴在里面继续放，留在聊天里边听边聊。
点卡片其他地方照旧打开原网页。

注意：播放本身不需要 API Key（IFrame Player API 直接放），Key 只用在搜歌/推荐。
带时间戳的链接（`t=`）第一版从头放，不读 start 秒——`Song` / `queueYoutubeTrack` 没有
start-seconds 入口，留待以后。

## 播放器适配器与可见性（YouTube 政策）

两条播放路径：`YouTubePlayerAdapter`（`utils/youtubeMusic.ts`）包住 IFrame Player，
全局 `<audio>` 元素（`context/MusicContext.tsx`）放本地导入的歌。`MusicContext`
按当前曲目的 `source` 选路：YouTube 歌先停掉 `<audio>`，再经适配器加载。

**播放器必须保持可见**：不能藏起来只放背景音、不能拆音频视频、不能挡广告。
因此 IFrame 容器不跟音乐 App 的挂载走：`MusicContext` 维护一个容器注册表
（`registerYoutubePlayerContainer(el, owner)`），播放页的容器（`'player'`）优先、
迷你播放器的容器（`'mini'`）兜底；切 App 时播放器在两个容器之间**整个挪过去**
（`appendChild` 移动 IFrame，不重建、不重新加载，播放不中断），而不是销毁重建。
两个容器都没了才延迟 100ms 后 `suspend()` 停掉（这 100ms 是给同一次提交里
卸载又挂载留的窗口，期间有容器注册进来就取消）。切回播放页从断点续播
（`playerVars.start`）。iOS 上首次播放仍需用户点一下（自动播放限制），
`load` 后只 cue、不强行自动播放。

切出音乐 App 后，右下角会出现一个 168×94 的迷你播放器
（`components/os/YoutubeMiniPlayer.tsx`，挂在 `PhoneShell` 上，和全局迷你播放器并列）：
视频画面本身就贴在里面（可见、符合政策），可拖动位置（默认右下角），有播放/暂停、
上一首/下一首、回播放页和隐藏按钮。点隐藏会先暂停（藏起来的播放器不能出声）。
换一首 YouTube 歌时自动重新出现。本地音乐切 App 时照旧由全局 `<audio>` 接着放，
不受影响。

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
- 角色只能知道元数据（标题/艺人/来源/状态/进度——包括播到第几秒），**听不到声音本身**；
  也别假装听到了（prompt 里写明了）。
- **用户发起**：播放页的「♪ 一起听」区（`apps/MusicApp.tsx` 的
  `TogetherListenSection`）——点「邀请他一起听这首」，再点角色头像就把 TA 加进来；
  已加入的角色显示在下面，可踢出、可结束。YouTube 和本地的歌都能邀请。
- **角色发起**：模型发出 `[[MUSIC_ACTION:join]]` 标签，或调 `music_invite_listening`
  工具 → `__musicHooks.joinListeningTogether(charId)` → `addListeningPartner(charId)`。
  prompt 里写的是「绝大多数时候什么都不做」，所以角色很少主动加入；想一起听就点
  播放页的邀请按钮。
- **用户刚邀请**：点邀请按钮会记一笔 `recentUserInvite`（`MusicContext`），下一轮
  prompt 经 `deriveJustInvitedToListen`（10 分钟内有效）让角色回一句「来了」——
  不触发主动消息，只在正常回复里说。
- **一起听时角色会聊歌**：`buildMusicAtmosphere` 在一起听时邀请角色自然地聊聊这首歌
  （旋律、感觉、让你想起什么），不用每句都评；YouTube 的歌没有歌词在手，别逐句点评
  没听到的歌词。没一起听时保持克制措辞（安静陪着）。
- **歌名 + 播到第几秒进 prompt**：`MusicPlaybackSnapshot` 带实时 `progress` / `duration`
  （秒；YouTube 每 500ms 从适配器读），`deriveListeningFromSnapshot`
  （`utils/chatRequestPayload.ts`）算出 `positionSec` / `durationSec` / `playing`：
  有一起听会话时位置用会话估算（播放/暂停/拖进度都重新打锚），没有会话用快照实时进度；
  暂停时上下文还在（`playing=false`、位置停在最后那一点），一起听也不要求正在播放。
  氛围里写一行「正在播到 1:23 / 4:32」或「现在停在 1:23 / 4:32」，所以她说
  「我好喜欢这段」时角色知道是哪首歌、播到第几秒。没进度信息时不写这行。
- **收进角色歌单**：YouTube 的歌可以收 —— 歌单是角色本机的一份列表（不是 YouTube
  歌单），按 `videoId` 存、按 `videoId` 播。模型用 `[[MUSIC_ACTION:add…]]` 系列标签
  （`add` / `add|歌单标题` / `add_new|新歌单标题|描述` / `join_and_add…`），经
  `__musicHooks.addSongToCharPlaylist` 落库（`CharPlaylistSong.videoId`，见
  `types.ts`），落完广播 `char-music-profile-updated` 让 OSContext 同步回内存里的角色。
  本地导入的文件收不了（没有可跨设备播放的引用），生成的歌也收不了；收歌失败时不插卡，
  只 toast 一句。播放页没有「喜欢」（喜欢只对写歌 App 生成的歌开放，存在本机）。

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
标签那套有 join 和 add 两系（`join` / `add` / `add_new` / `join_and_add` /
`join_and_add_new`），收歌单的开关是 `canAddSongToCharPlaylist`（YouTube 的歌能收，
本地导入的文件不能），两种通道互不干扰。
**搜歌和推荐下一首都用同一个 BYOK Key**（`music_search` → `searchYouTube` → 直调 Data API；
没填 Key 时走 Worker 代理），不用第二个 Key；`music_suggest_track` 只进队列不自动切歌，
`music_queue_track` 进队列并直接播。

## iOS 安装包

YouTube 和本地音乐在 iOS 包里和网页版一样可用（网易云移除时一并去掉了
`packageHas('neteaseMusic')` 这一项拦截；音乐 App 首页就是 YouTube 搜索）。
iOS 上首次播放仍需用户点一下（自动播放限制），切出音乐 App 后迷你播放器
照常出现、继续放。

## 回归测试

- `utils/youtubeMusic.test.ts`：曲目互转、搜索参数/直调/代理/缓存/错误、会话位置估算与重校准、IFrame 错误码、聊天链接取 videoId 与卡片转曲目。
- `utils/chatRequestPayload.listening.test.ts`：共听上下文推导（位置/时长/暂停状态、会话估算优先、暂停仍一起听）。
- `utils/musicListenTogether.test.ts`：收歌单守门、join/add 指南分支、一起听反应邀请、氛围位置行。
- `utils/musicTools.test.ts`：七个工具的校验、代码块提取、执行器的状态流转。
- `worker/youtubeSearch.test.ts`：代理路由的参数、Key 来源、归一化、边缘缓存。
- `utils/backupSecrets.test.ts`：`sully_music_cfg_v1` 导出时去掉 `youtubeApiKey`、留住其余设置。
