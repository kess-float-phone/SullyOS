# YouTube 音乐与一起听

入口：音乐 App（`apps/MusicApp.tsx`）、全局播放上下文（`context/MusicContext.tsx`）、
搜索服务与播放器适配器（`utils/youtubeMusic.ts`）、角色音乐工具（`utils/musicTools.ts`）、
中心 Worker 代理（`worker/index.js` 的 `/youtube/search`，可选路径）。

## Key 放在哪里（给后来部署的人）

**主路径：App 連線設定裡的 `youtubeApiKey`（BYOK）。** 每个部署 SullyOS 的人去
Google Cloud Console 建一个免费 Key（只启用 YouTube Data API v3，不用开通结算；
建议再限制成「仅这个 API」+ HTTP 来源只限自己的网址），粘贴到音乐 App 首页的
YouTube 連接卡片（或連線設定頁的 YouTube API Key）裡就能搜歌。搜歌时浏览器拿这个 Key
直接调 YouTube Data API v3，不用搭服务器。这是和橘子汽水 Key 一模一样的做法。

- Key 只存在本機連線設定（localStorage `sully_music_cfg_v1`），备份时按
  `utils/backupSecrets.ts` 的登记去掉（`sully_music_cfg_v1: /^youtubeApiKey$/`；
  注意：这张表的规则是按字段名逐项登记的，`apiKey` 后缀不会自动覆盖——漏登记会让 Key
  跟着备份文件走，见 `utils/backupSecrets.test.ts` 的覆盖测试）。
- **绝不放 `VITE_` 环境变量**：构建产物会把 `VITE_*` 打进前端 JS，人人打开页面都能看到。

**可选路径：Worker 代理 `/youtube/search`。** 只有連線設定裡沒填 Key 的部署才走這裡。
Worker 按顺序读 `env.YOUTUBE_API_KEY`（Worker Secret）→ 请求头 `X-YouTube-Key`。
代理不是必需的；主路徑（App 連線設定 Key）自己就能工作。

沒有 Key 時搜歌會提示未配置（或走 Worker 代理，如果部署了的話）。

音樂設定清單（T-45）：齒輪進的是「連線設定」頁，只有連線憑證——線上音樂來源
（YouTube／Apple Music）、Apple Music 開發者權杖、YouTube API Key；編輯走草稿，
按「儲存」才真的存檔，直接返回不套用。播放模式（列表循環／單曲循環／隨機播放）
在播放頁切換，同樣存 `MusicCfg.playMode` 持久化，重開 App 沿用。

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
音乐页只预留空间。音乐页和聊天切换时，只要宿主仍在前景且尺寸足够，就持续使用同一播放实例。音樂 App 以子視圖信號（`utils/musicPlayerSurface.ts`）告訴宿主目前頁面：播放主頁全寬，其他子視圖（搜尋／連線設定／本機／YouTube 連接／角色歌單／我的歌單）精簡控制列；各子視圖預留 246px 避免遮擋，搜尋／本機頁的切歌控制走頁內既有 MiniPlayer。尺寸：YouTube 規定至少 200×200，16:9 要沒有黑邊，高 200 就得寬 356，音樂 App 子頁的精簡版就是這個寬度。離開音樂 App 則縮成角落小窗：影片 200×200（准許的最小尺寸），上有 24px 拖曳條、下有 36px 控制列；窄於 356 時上下黑邊是 YouTube 自己畫的，不能裁掉也不准蓋住，要沒黑邊就展開。播放主頁與手動展開版最寬 384（16:9，控制列 42px，展開版多上一首／下一首）。螢幕窄於 380px 時仍會剩一點黑邊。控制列用主題色，拖曳條和控制列（按鈕以外）都能拖；展開再收回，小窗回到原本的左右位置；影片是跨來源 iframe，手指按在影片上頁面收不到事件，所以不能從影片拖。
跨 App 持續播放（T-38＋T-51 重修）：聊天室裡不用懸浮窗：播放器停靠在頂欄下方由 `YoutubeChatDockSlot` 留出的空位（`components/os/YoutubeChatDock.tsx`），影片 200×200 在左，右邊是歌名、跟著捲動的歌詞（直接用音樂 App 播放頁的 `lyricTextStyle`／`lyricLineBoxStyle`，整合聊天深色時由 `--chat-dock-lyric-*` 換成深底看得清的同色系；點歌詞到音樂 App），下面是上一首／播放／下一首／收藏／歌單（換整份歌單沿用 `playSong(replaceQueue, startIdx)`，或加入歌單）。卡片上換歌前先呼叫 `keepListeningPartnerAcrossSwitch`：正在一起聽的角色借既有的待加入邀請跟進下一首，換歌記錄照記；別處換歌照舊結束一起聽；iframe 不搬家，只改外框座標。空位被整頁畫面蓋住時才退回角落小窗。從卡片進音樂 App 看歌詞，播放頁的返回直接回聊天室。

切到糯米內部其他 App（含桌面）時自動切換為精簡控制列（重置手動展開），回音樂播放主頁恢復全寬，單獨聽歌與一起聽都不中斷、不搬 iframe；其他 App 不逐頁預留空間，播放器浮動覆蓋、可拖曳避開。暫停時可再手動「收合成細條」（只留標題＋播放＋關閉，影片已暫停拆卸、記斷點），細條點「播放」或展開鈕先展開精簡列再從斷點續播；播中永遠維持至少 200×200 可見，不會自動收合成細條。通話中沿「不打擾」慣例隱藏＝暫停，但一起聽期間不套用隱藏。點 × 一律真的停掉並清掉目前這首。
锁屏／切后台，或键盘／视窗导致空间不足时，停止并移除 iframe，保留曲目和
可取得的进度；恢复可见后不会自动播放。拆掉时的进度记在适配器的续播锚点 `resumeAtSec`：
拆掉期间 `getCurrentTime()` 回传它（进度条、歌词和角色看到的位置都停在断点，不归 0），
重建播放器时从这里开始（`playerVars.start`），点一下播放就从断点续播；换别支影片才归 0。
背景播放做不到，落点是前景完整播放＋一点即续。

锁屏控制（Media Session）：播放、暂停、拖进度对 YouTube 也有效，分别交给适配器的
`retryOrPlay` / `pause` / `seekTo`；上一首、下一首照旧。改放 YouTube 时会清掉 `<audio>`
上一首本地歌的 `src`，改放本地歌时会先拆掉 YouTube 播放器，避免锁屏「播放」放出残留的另一路。
iPhone 锁屏上实际能不能控制 iframe 要真机验证。有错误时可用可见的重试按钮或打开原影片。
本地音乐由独立的全局 `<audio>` 继续处理。

IFrame 错误码映射（`YOUTUBE_IFRAME_ERRORS`）：2 参数无效、5 HTML5 播放器出错、
100 视频不存在或私享、101/150 禁止在其他网站播放、153 不可嵌入播放。出错时沿用
`<audio>` 那路的失败处理：清掉一起听伙伴、toast 提示。

## 自动歌词（LRCLIB）

YouTube 歌在播放页自动找带时间戳的歌词，代码在 `utils/lrclib.ts`，状态在 `MusicContext`（`lyricStatus` / `lyricSource` / `lyricCandidates`），换版本页是 `apps/music/LyricVersionSheet.tsx`。本地歌照旧用自己的歌词和「歌词对轴」，不查 LRCLIB。

- **查法**：`guessSongFromYouTube` 从影片标题和频道猜歌名、歌手（去掉 Official MV／Lyrics 这类括号，认「歌手 - 歌名」「歌手【歌名】」「歌名 | 歌手」；有破折号就以破折号那组为准，后面书名号里的歌词 hook 拿掉，如「张齐山DanieL - 死磕到底『我们能走到…』」查「死磕到底」，频道去掉 `- Topic`、`VEVO`）。拿到时长后先打 `GET https://lrclib.net/api/get`（歌名＋歌手＋时长），查不到再 `/api/search`（歌名＋歌手 → 关键字 → 中英并列只留中日韩那段），一首最多 4 个请求，同一首的结果留在内存里不重查。浏览器不能改 User-Agent，按 LRCLIB 文件改带 `Lrclib-Client` 头。不需要 Key，LRCLIB 开着 CORS，不经过 Worker。
- **只有版本吻合才自动用**：必须有 `syncedLyrics`（纯文字歌词、纯音乐不算），歌名、歌手都对得上（去掉括号附注、标点、空白后完整相同；中英并列的查询词，整串、中日韩那段或英文那段任一段完整相同即可。部分相同如 Daylight Again 对 Daylight、Band Alpha 对 Band A，或繁简写法不同，都只列候选），而且时长和正在放的版本差不超过 2 秒（和 `/api/get` 的比对规则一致）；`/api/get` 回来的也要再核对一遍，因为它的歌名歌手是模糊比对。还没拿到时长、猜不到歌手、或时长一样但歌手不同，都不自动用，只列候选。使用者在查询途中手选版本或汇入 LRC 后，晚到的自动结果只更新候选，不覆盖。对不上就显示「找不到对得上这个版本的歌词」和「选版本或汇入 LRC」：可以改关键字重搜、挑一个带时间戳的版本，或汇入 LRC 文件（`parseLyric` 读得出时间戳才收）。选版本页没有结果时写出查了哪个歌名、歌手（手动搜的写关键字）；放 YouTube 时搜索框排在影片下面（`YOUTUBE_PLAYER_BOTTOM`），不被影片盖住。
- **存哪里**：使用者选过的版本和汇入的 LRC 按曲目存在 localStorage `sully_music_lyrics_v1`（键是 `yt:<videoId>`），最多 80 首、单首 6 万字，最旧的先丢。自动查到的不存，只留内存缓存。这个键不进备份、不进 `lsMirror`：歌词可以再查或再汇入。
- **进对话**：`MusicPlaybackSnapshot.lyricSynced` 为真（自动对上、选过的版本或汇入的 LRC）时，`deriveListeningFromSnapshot` 才把 YouTube 歌的歌词窗口和目前那一行放进提示词；没对上照旧只有歌名、简介和进度，简介仍不当歌词。
- **失败**：429 或连不上只显示「歌词服务暂时连不上」，不重试、不缓存失败；下一首或重载同一首会再试。

## LINE 同步正在放的歌（T-36）

`MusicContext` 在曲目、播放／暫停、一起聽名單變動時發布 `utils/musicPlaybackStatus.ts`；
LINE 快照同步聽到就重推，快照多一個 `listeningNow`（歌名、歌手、是否和綁定角色一起聽、
開始與預計結束時間，沒在放就不帶，不含 videoId）。Worker 只在她本人的 1 對 1 私訊把它拼進
提示詞，群組、聊天室與主動訊息都不帶；歌預計播完 1 分鐘後（不知道長度時 10 分鐘後）不再提，
因為 App 進背景後 iOS 會停播、快照不一定來得及更新。

同樣在她本人的 1 對 1，Worker 有拼 `listeningNow` 時也教角色原生的 `[[MUSIC_ACTION:…]]`（T-01-2）。
標籤不上 LINE，連同角色看到的歌名、歌手存進 outbox，App 同步收件時（`utils/lineNativeActions.ts`）
只在播放器在、而且還在放同一首時，才交給 chatParser 照私聊的路收歌單或加入一起聽、留音樂卡；
換歌、停了或播放器還沒掛上就不做，記一筆「沒做成」讓角色下一輪自己更正。仍不傳 videoId。

## LINE 記得最近放過的歌（實機回報 2026-12-21）

`listeningNow` 播完就不提，隔天在 LINE 問「昨天聽的歌叫什麼」角色答不出來。`publishMusicPlaybackStatus`
每次發布時順手記一筆收聽紀錄（`utils/musicListenHistory.ts`，本機 localStorage、按使用者空間分鍵、
設備狀態不進備份）：同一首連續放、隔不到 30 分鐘算同一筆，期間一起聽的角色都記下；最多 30 筆、7 天。
LINE 快照多一個 `recentListening`（近 3 天最多 8 首：歌名、歌手、開始時間、是否和綁定角色一起聽，
不含 videoId），Worker 一樣只在她本人的 1 對 1 私訊拼成背景資料，群組、聊天室與主動訊息都不帶，
並交代沒列出來的不要編。紀錄從這版開始累積，更新前聽過的歌不會補回。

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
- 位置估算 `P(t) = P0 + (t - t0) * r`，只有 `playing` 才往前走。只有两种情况会用
  `recalibrateSession` 重新打锚（`updatedAt` 与 `revision` 一起换）：播放／暂停翻转，以及拖进度
  （播放页或锁屏的 seek）。缓冲和广告没有单独处理：YouTube 缓冲时播放器状态不是 `playing`，
  会被当成暂停打一次锚；本地 `<audio>` 缓冲不打锚。这个估算只在没有实时进度时当后备（见下）。
- **不用快照同步**：第一版只在本机维护会话、经 `MusicPlaybackSnapshot` 进 prompt，
  不走 WebSocket、不做跨设备同步。专用 `/music/session` 端点是后续的事。
- 角色只能知道元数据（标题/艺人/来源/状态/进度——包括播到第几秒），**听不到声音本身**；
  也别假装听到了（prompt 里写明了）。
- **用户发起**：播放页的「♪ 一起听」区（`apps/MusicApp.tsx` 的
  `TogetherListenSection`）——点「邀请他一起听这首」，再点角色头像就把 TA 加进来；
  已加入的角色显示在下面，可踢出、可结束。YouTube 和本地的歌都能邀请。
  私聊里也可以直接邀：聊天页 ＋ 号菜单的「一起听」发一张邀请卡（`music_card` 的 `intent: 'invite'`，
  `listenInviteCardMessage`）并触发一次回复；发卡不等于加入，角色用 `[[MUSIC_ACTION:join]]` 答应或婉拒。
  有歌在播用那首；没歌、或已经在一起听，先在聊天室里挑歌（`components/chat/ListenSongPicker.tsx`，
  搜索、最近、收藏和歌单都沿用音乐 App 的元件与资料），选的歌成为目前这首才发卡。
  他答应后直接把这张卡标成已加入（`status: 'accepted'`，`acceptListenInviteCard`），不再另出「一起听」卡；
  角色请她挑歌的卡片（`intent: 'pick'`）也用这个面板，选完留在聊天室。
  面板层级低于播放器（z-53 < z-54），不盖住 YouTube。
  也可以直接在私聊里说「一起听」：前景私聊会告诉角色现在的状态——没歌时角色看当下自然选：
  自己挑一首放（照话题、她的心情、自己的个性口味、自己的歌单来选：`music_search_and_play`，
  或用 `music_play` 放上一轮搜到的／自己歌单里的歌，提示词里列出歌单里可直接放的 videoId），
  或请她挑（`music_offer_pick`：请她去音乐 App 挑、或从角色某个歌单里挑，她选好歌就自动加入）；
  Apple Music 只能请她挑。还没放起来就不会说成已经在放；有歌但角色看不到歌名时，被明确邀请可以 `join`（接着目前进度，
  不从头放）；看得到歌名时音乐引导里也写明「被明确邀请就 join、不要再排同一首」
  （`utils/listenTogether.ts` 的 `buildListenTogetherHint`、`ContextBuilder.buildMusicActionGuide`）。
- **角色发起**：模型发出 `[[MUSIC_ACTION:join]]` 标签，或调 `music_invite_listening`
  工具 → `__musicHooks.joinListeningTogether(charId)` → `addListeningPartner(charId)`。
  角色自己挑的歌（`music_search_and_play` / `music_play`）**不直接放**：手机浏览器（iOS Safari／PWA）
  拦下没有点击的有声播放（IFrame API `onAutoplayBlocked`），模型回覆里放歌在手机上只会卡在暂停。
  执行器只回 `offeredTrack`，聊天里留一张「他挑了这首」卡（`components/chat/ListenOfferCard.tsx`，
  `music_card` 的 `intent: 'offer'`）：她按「一起听」在点击里开播，再经 `listenTogetherOnTrack`
  在那首成为目前歌曲时加入；按「不要这首」写回 `offerDeclined`，并 `noteMusicActionMiss` 让角色下一轮知道。
  她这一轮亲口邀一起听（`asksToListenTogether`）时，提示词要角色真的出指令或婉拒，并写明是隔着手机线上一起听。
  prompt 里写的是「绝大多数时候什么都不做」，所以角色很少主动加入；想一起听就点
  播放页的邀请按钮，或在私聊里直接说。两条路都会留一张「一起听」卡；已经在一起听的
  角色不会再刷第二张卡。
- **回复对得上播放器**：角色这一轮想加入、放歌、收歌等，但没做成（写回复时她已换歌／
  停掉、没有歌、工具失败、指令写坏），`noteMusicActionMiss` 记一笔（只在本机内存，
  10 分钟），下一轮前景私聊提示角色自然更正、别当它发生过；送出一次就清掉。
- **用户刚邀请**：点邀请按钮会记一笔 `recentUserInvite`（`MusicContext`），下一轮
  prompt 经 `deriveJustInvitedToListen`（10 分钟内有效）告诉角色她刚邀请你，怎么回由角色
  自己决定（不给固定台词；T-34 扩充拆掉了原本的「来了」）。邀请后仍会自动触发一次正常回复
  （`utils/listenInviteReply.ts`），不另发主动消息。这一轮若上一句是角色说的，请求末尾的续说提示改成
  「回应这个邀请和这首歌」（`withChatContinuation` 的 `listenInviteSong`），否则角色会接着讲旧话题。
- **一起聽時可聊歌曲內容**：有本機歌詞時用少量摘錄；手動對過時間的才標示目前是哪句。YouTube 歌只有版本吻合、帶時間戳的歌詞（見「自动歌词」）才給摘錄並標出目前那一句。沒有對過的歌詞只當開頭摘錄，不聲稱是播放器目前唱到的那行。
- **YouTube 用影片簡介，不把它當歌詞**：搜尋或網頁卡片已有的簡介直接沿用；沒有簡介時，只有正在一起聽的角色會按目前影片 ID 向 YouTube Data API `videos.list(part=snippet)` 補查。用 App 原有的 YouTube API Key；沒填 Key 時，要更新有配置金鑰的中心代理 Worker（`GET /youtube/video-details`）。查不到或逾時就照常回覆。
- **沒有歌詞或簡介時**：根據已知的歌名、歌手或上傳頻道自然接話。可以說歌名讓自己想到什麼，但不編故事，不假裝聽到音訊或看過 MV，也不要只把「這首歌在講什麼」丟回給對方。
- **歌名 + 播到第几秒进 prompt**：`MusicPlaybackSnapshot` 带实时 `progress` / `duration`
  （秒；YouTube 每 500ms 从适配器读），`deriveListeningFromSnapshot`
  （`utils/chatRequestPayload.ts`）算出 `positionSec` / `durationSec` / `playing`：
  位置一律先用快照里真实採样的 `progress`，只有还没採样（0）时才用一起听会话的估算当后备；
  歌词那一行也用同一个位置和歌词时间戳算（还没播到第一行就不标），不用快照里的 `activeLyricIdx`；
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

## 我的歌單（T-43）

音樂首頁四分類並排：我的歌單／角色歌單／本機音樂／YouTube 搜尋。我的歌單是使用者
自己的歌單（`apps/music/MyPlaylistsPage.tsx`＋`utils/myPlaylists.ts`），形狀沿
CharPlaylist、存本機 localStorage（`sully_my_playlists_v1`，沿播放佇列持久化模式），
不改 YouTube 帳號。可建立／改名編輯／刪除歌單、標星收藏歌單（置頂）、移除歌曲與
上下移排序；內建「我的收藏」系統清單（不可改名刪除），任何來源的歌都能收藏進來
（既有 liked 只限本機歌）。加歌入口：YouTube 搜尋結果與本機音樂每列的「＋」開
加入 sheet（選歌單／新建／我的收藏），歌單詳情可加入正在播放的歌。播放頁
（T-44）所有來源（YouTube／Apple／匯入本機／本地生成）都有收藏愛心與
「加入歌單」：收藏＝加入「我的收藏」預設歌單、再點移出，愛心判定查使用者
歌單（本地生成歌相容既有「一起寫的歌」liked 並同步）；加入歌單開同一份
加入 sheet。整單連續播放
把可播放曲目（略過播不了的、去重、照歌單順序）整份換進既有佇列
（`playSong(queue[startIdx], { replaceQueue: queue, startIdx })`），單曲播放從該首
起播整單；本機歌存 localFileId／localAssetKey 引用回 IndexedDB 取檔。我的歌單頁
屬非播放主頁：宿主精簡收合、預留 246px（沿 T-37）。

## YouTube 帳號同步（T-47）

「我的歌單」頂部的 YouTube 同步區（`apps/music/YouTubeSyncPanel.tsx`）把使用者自己 YouTube
帳號的歌單＋喜歡的影片**單向匯入**成我的歌單。授權在 `utils/youtubeOAuth.ts`，抓取與合併在
`utils/youtubeLibrarySync.ts`。

- **只讀、不寫回**：範圍只有 `https://www.googleapis.com/auth/youtube.readonly`。
- **手動同步**：只有按「立即同步」才抓，沒有背景排程；離線／背景同步之後另定後端方案。
- **授權（Token Model）**：用 Google Identity Services（GIS，`accounts.google.com/gsi/client`）的
  `initTokenClient`，每次按「立即同步」才開 Google 授權彈窗，瀏覽器直接拿到一把短效 access token
  （約 1 小時）。token 只放這次同步的記憶體，用完就丟：**不存 localStorage、不存 refresh token、
  不進備份**。同步區一出現就先載入 GIS 腳本，按鈕的點擊裡同步呼叫 `requestAccessToken`，彈窗才不會被擋。
  不加 Worker、不換授權碼。
- **只填 Client ID**（BYOK，同 `youtubeApiKey`，存 `sully_music_cfg_v1` 的 `youtubeOAuthClientId`，
  絕不放 `VITE_`）。Token Model 不用 client secret；Client ID 本身不是機密，備份不必去掉。
- **抓什麼**：`playlists.list?mine=true`（只回使用者自建的歌單；喜歡的影片、稍後觀看這些系統
  清單不在裡面，YouTube Music 的「喜歡的音樂」LM 也不是它回的一般歌單）＋`videos.list?myRating=like`
  （喜歡的影片，直接帶時長）。YouTube Music 按讚的歌是對同一支影片評「喜歡」，照理會出現在這份
  清單裡，**實際覆蓋範圍要用真帳號驗收確認**。歌單內容走 `playlistItems.list`，已刪除／私人
  影片略過，時長用 `videos.list?part=contentDetails` 50 支一批補。每份清單最多 5000 首
  （`YT_SYNC_MAX_ITEMS_PER_LIST`），超過會提示只匯入前 5000 首。
- **合併規則**（`mergeYouTubeLibrary`）：每份同步歌單標 `MyPlaylist.youtubeSource`，id 為
  `yt-pl-<playlistId>`／`yt-likes`；再同步時標題、簡介、歌曲照 YouTube 整份覆蓋（照順序、
  `videoId` 去重），保留標星、封面樣式與同一首歌第一次加入的時間；YouTube 上已刪的歌單本地
  也刪。自建歌單與「我的收藏」完全不碰。任何一步失敗就整次放棄、不動本地；存不進本機
  （空間不足）也不更新畫面並提示。同步歌單在本地唯讀：不能改名、加歌、移歌、排序或刪除
  （store 層也擋），只能播放與標星；加入歌單 sheet 不列同步歌單。
- **配額**：每頁 1 單位（playlists／playlistItems／videos），免費每天 10,000 單位；用完會提示明天再同步。
- **安裝包**（Capacitor／iOS）不是一般網站來源，Google 彈窗授權不支援，暫不開放，介面會說明。

### 設定手冊（給部署者／使用者，約 5 分鐘）

1. 到 [Google Cloud Console](https://console.cloud.google.com/) 建一個專案（或沿用放 YouTube API Key 的那個）。
2. 「API 和服務 → 程式庫」搜尋 **YouTube Data API v3**，按「啟用」。
3. 「API 和服務 → OAuth 同意畫面」：使用者類型選「外部」，填應用程式名稱、使用者支援信箱、
   開發人員聯絡信箱；「範圍」加入 `.../auth/youtube.readonly`。
4. 同意畫面停在「測試中」時，要在「測試使用者」加入自己的 Google 帳號才能授權；也可以按「發佈應用程式」。
   Token Model 不拿 refresh token，所以沒有「測試中 7 天過期」的問題。只讀 YouTube 的範圍屬於敏感範圍，
   未經 Google 驗證時同意畫面會顯示「Google 尚未驗證這個應用程式」，自用按「進階 → 前往（不安全）」繼續即可。
5. 「API 和服務 → 憑證 → 建立憑證 → OAuth 用戶端 ID」，應用程式類型選 **網頁應用程式**；
   「已授權的 JavaScript 來源」貼上連線設定「怎麼建立」裡顯示的網址（只到網域，例如 `https://你的網域`，
   不加路徑或結尾斜線；canary 和正式站同網域就不用另加）。重新導向 URI 不用填。
6. 建立後複製「用戶端 ID」（不需要用戶端密鑰），貼到糯米音樂「連線設定 → YouTube 帳號同步（OAuth）」，按「儲存」。
7. 到「我的歌單」按「立即同步」，在 Google 彈窗選帳號並允許讀取 YouTube；之後每次同步都會再開一次彈窗
   （同意過通常一閃即過）。

常見錯誤：`origin_mismatch`／「不允許的 JavaScript 來源」＝第 5 步網域沒登記或多了路徑；`invalid_client`＝
Client ID 貼錯；「瀏覽器擋下了 Google 授權視窗」＝允許這個網站的彈出視窗；`access_denied`＝沒加測試使用者
或取消了；同步顯示「還沒啟用 YouTube Data API v3」＝第 2 步。要撤銷授權，到 Google 帳號
「安全性 → 第三方存取權」移除；糯米本身不存授權，只要移除同步歌單可按「移除同步歌單」。

## 打开角色歌单

音乐首页 →「角色歌單」→ 用頭像列選角色。页面每次打开都读本机 IndexedDB；首次成功收藏一个可播放的
YouTube videoId 时才建立角色音乐档案与默认歌单（或命令指定的新歌单）。同一份歌单以 videoId
去重，旧曲目无可用 videoId 时仍显示但不能点播。每份歌單卡顯示封面（首曲封面圖，
無圖或載入失敗時用 `coverStyle` 的 gradient-01~06 漸層兜底）、總首數與可播放首數；
點「整單播放」把可播放曲目（略過舊版、去重）整份換進現有播放佇列從第一首播，
沒有可播放曲目時按鈕停用。点有效曲目走现有的 YouTube 播放队列；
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
| `music_search_and_play` | 角色自己挑歌：搜 YouTube 放第一条有效结果，并把角色加进一起听（YouTube 才有） |
| `music_play` | 按 videoId 放该角色上一轮搜到的、或自己歌单里存过的歌；猜的 videoId 一律拒绝 |
| `music_offer_pick` | 请她挑歌：记下来，她 10 分钟内选好歌就把角色加进一起听 |
| `music_pause` | 暂停当前播放 |
| `music_end_session` | 结束这次一起听 |

搜索和收藏工具只在一对一私聊开放，不依赖正在播放。提示词由 `buildChatRequestPayload`
添加；本机回复和云端即时对话都执行（即时对话的回复推回 App 后，`activeMsgRuntime` 带上
`instantReplyMusicTurn` 再交给 chatParser）。amsg Worker 分段时把 ```music-tool 整块挂在
相邻文字段里，不单独成泡、不进通知。主动消息定时路径、群聊和家园不执行这组新增工具。
`music_offer_pick` 成功时落一张「想听你挑的歌」卡片（`music_card`，`metadata.intent: 'pick'`），
点一下打开音乐 App。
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

- `utils/lrclib.test.ts`：标题猜歌名歌手、只收歌名歌手时长都吻合带时间戳的（含时长一样歌手不同、名字只部分相同、繁简不同）、候选排序、429/断线、换版本搜索、本机存取上限。
- `utils/youtubeMusic.test.ts`：曲目互转、搜索参数/直调/代理/缓存/错误、会话位置估算与重校准、IFrame 错误码、聊天链接取 videoId 与卡片转曲目。
- `utils/lyricLookupRace.test.ts`：查询途中手选或汇入的歌词不被晚到的自动结果盖掉。
- `utils/chatRequestPayload.listening.test.ts`：共听上下文推导（位置/时长/暂停状态、会话估算优先、暂停仍一起听）。
- `utils/musicListenTogether.test.ts`：收歌单守门、join/add 指南分支、一起听反应邀请、氛围位置行。
- `utils/listenTogether.test.ts`：没歌／看不到歌名时的一起听提示、没做成的动作下一轮更正、不重复出卡、工具加入留卡、角色自己放歌出卡／放不起来要更正、请她挑歌；歌单歌曲列表与 Apple Music 只请她挑。
- `utils/listenTogetherPendingInvite.test.ts`：没歌时按一起听，选好歌才邀请、只邀一次；角色请她挑歌或自己放歌时，那首成为目前歌曲才加入（不算她邀请的）。
- `utils/musicTools.test.ts`：各工具的校验、代码块提取、执行器的状态流转；角色自己挑歌（只出卡不直接放、挑搜到的或歌單裡的）、請她挑歌、Apple Music 不替她放。
- `worker/youtubeSearch.test.ts`：代理路由的参数、Key 来源、归一化、边缘缓存。
- `utils/backupSecrets.test.ts`：`sully_music_cfg_v1` 导出时去掉 `youtubeApiKey`、留住其余设置。
- `utils/youtubeOAuth.test.ts`：Token Model 只带 Client ID 与唯读范围要 token（不带 secret）、点击当下就开授权、没填 ID 不开窗、取消／没勾范围／彈窗被挡或关掉／Client ID 错各自回报。
- `utils/youtubeLibrarySync.test.ts`：抓歌单（mine=true、翻页、补时长）＋喜欢的影片、截断、配额／授权错误；合并镜像、videoId 去重、YouTube 删了本地也删、自建歌单不碰、同步歌单本地唯读。
- `utils/myPlaylistsPage.test.ts`：同步区指去连线设定；同步歌单标来源、唯读，只能收藏与播放。
