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
卡片上有「▶ 在音乐里播放」按钮（`components/chat/MessageItem.tsx`），直接调用
`loadMusicHooks().queueYoutubeTrack(track, { autoplay: true })`。首次点歌先显示可见的
播放器，等 IFrame 就绪再尝试播放。如果浏览器拦截，需点可见的播放键或影片；同首暂停
后从卡片再点会尝试恢复，不重复起播。
点卡片其他地方照旧打开原网页。

注意：播放本身不需要 API Key（IFrame Player API 直接放），Key 只用在搜歌/推荐。
带时间戳的链接（`t=`）第一版从头放，不读 start 秒——`Song` / `queueYoutubeTrack` 没有
start-seconds 入口，留待以后。

## 播放器适配器与可见性（YouTube 政策）

两条播放路径：`YouTubePlayerAdapter`（`utils/youtubeMusic.ts`）包住 IFrame Player，
全局 `<audio>` 元素（`context/MusicContext.tsx`）放本地导入的歌。`MusicContext`
按当前曲目的 `source` 选路：YouTube 歌先停掉 `<audio>`，再经适配器加载。

**播放器必须保持可见，影片视窗至少 200×200 CSS px**：不能藏起来只放背景音、
不能拆音频视频、不能挡广告。音乐页与聊天共用一个在 `PhoneShell` 固定挂载的
`YoutubeMiniPlayer` 宿主（`registerYoutubePlayerContainer(el)`）；导航不搬动 iframe，
音乐页只预留空间。音乐页和聊天切换时，只要宿主仍在前景且尺寸足够，就持续使用同一播放实例。
离开支持的页面、锁屏／切后台，或键盘／视窗导致空间不足时，停止并移除 iframe，保留曲目和
可取得的进度；恢复可见后不会自动播放。有错误时可用可见的重试按钮或打开原影片。
本地音乐由独立的全局 `<audio>` 继续处理。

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
  私聊里也可以直接邀：聊天页 ＋ 号菜单的「一起听」——有歌在播就直接邀他，
  没歌就先打开音乐 App 选歌（`apps/Chat.tsx` 的 `handlePanelAction`，`listen-together`）。
- **角色发起**：模型发出 `[[MUSIC_ACTION:join]]` 标签，或调 `music_invite_listening`
  工具 → `__musicHooks.joinListeningTogether(charId)` → `addListeningPartner(charId)`。
  prompt 里写的是「绝大多数时候什么都不做」，所以角色很少主动加入；想一起听就点
  播放页的邀请按钮。
- **用户刚邀请**：点邀请按钮会记一笔 `recentUserInvite`（`MusicContext`），下一轮
  prompt 经 `deriveJustInvitedToListen`（10 分钟内有效）让角色回一句「来了」——
  不触发主动消息，只在正常回复里说。
- **一起听时角色会聊歌的内容本身**：`buildMusicAtmosphere` 在一起听时让角色聊这首歌
  本身在讲什么——用他对这首歌的认识（歌词、意思、情绪）去聊，不知道就直说、问她，
  别用「旋律挺好听」这种笼统场面话搪塞；不用每句都评。YouTube 的歌没有歌词在手，
  别假装正在听到某一句。没一起听时保持克制措辞（安静陪着）。
- **影片简介也进 prompt**：YouTube 影片的簡介（搜尋 `snippet.description`、
  連結卡片的描述）经 `MusicTrack.description` → `Song.description` →
  `deriveListeningFromSnapshot`（截到 500 字）进上下文，氛围里写一行「影片簡介：…」，
  让角色知道这支影片在讲什么，而不只是歌名。歌名、频道（`artists`）、简介、进度都有了，
  模型本身还是听不到声音、看不到画面——内容是靠准确的身份＋简介＋进度让他知道的。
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

## 打开角色歌单

音乐首页 →「角色歌單」→ 选角色。页面每次打开都读本机 IndexedDB；首次成功收藏一个可播放的
YouTube videoId 时才建立角色音乐档案与默认歌单（或命令指定的新歌单）。同一份歌单以 videoId
去重，旧曲目无可用 videoId 时仍显示但不能点播。点有效曲目走现有的 YouTube 播放队列；
收藏本身不开始播放、不改 YouTube 帐号，也不需要另做 OAuth。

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
| `music_search` | 搜 YouTube，按当前用户空间和角色暂存最近结果（10 分钟），下轮提示词带可信 videoId |
| `music_save_search_result` | 按 videoId 收藏该角色最近搜索中的一条；不采信模型自填的歌曲元数据 |
| `music_search_and_save` | 搜歌并收藏第一条有效结果，一个回合完成；不播放 |
| `music_get_current_track` | 读当前曲目的元数据（标题/艺人/来源/状态/进度） |
| `music_invite_listening` | 邀请对方一起听当前这首（charId 由 chatParser 填入当前角色 id） |
| `music_suggest_track` | 推荐一首 YouTube 曲目（进队列，不自动切歌） |
| `music_queue_track` | 把一首 YouTube 曲目排进队列并播放 |
| `music_pause` | 暂停当前播放 |
| `music_end_session` | 结束这次一起听 |

搜索和收藏工具只在前台、本机执行的一对一私聊开放，不依赖正在播放。提示词由
`buildChatRequestPayload` 添加，主动消息、云端即时对话、群聊和家园不执行这组新增工具。
只搜索的结果不会自行发送第二条回复；希望当轮完成可以直接用 `music_search_and_save`。
查询使用已有的 YouTube BYOK，没设置时用已配置的 Worker 代理；收藏与点播已知 ID 不要求第二把 Key。

原 `[[MUSIC_ACTION:…]]` 仍可用来加入共听、收藏发送该轮时的曲目。等待模型期间切歌，
不会转而收藏新曲目。播放/推荐队列与本机收藏分开，原有共听播放器不变。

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
