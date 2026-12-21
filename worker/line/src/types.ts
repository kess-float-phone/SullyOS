// worker/line/src/types.ts
// LINE Worker 用的最小結構型別：只描述快照 JSON 裡實際用到的欄位，
// 與前端 types.ts 的 CharacterProfile / UserProfile / MountedWorldbook 對照，
// 不 import 前端型別（Worker bundle 不碰瀏覽器模組）。

export type WorldbookPosition = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type WorldbookDepthRole = 0 | 1 | 2;
export type WorldbookSelectiveLogic = 0 | 1 | 2 | 3;

export interface LineWorldbook {
  id: string;
  title?: string;
  content?: string;
  category?: string;
  key?: string[];
  keysecondary?: string[];
  constant?: boolean;
  selective?: boolean;
  selectiveLogic?: WorldbookSelectiveLogic;
  order?: number;
  position?: WorldbookPosition;
  disable?: boolean;
  group?: string;
  bookDisabled?: boolean;
  probability?: number;
  useProbability?: boolean;
  depth?: number;
  role?: WorldbookDepthRole;
  scanDepth?: number | null;
  caseSensitive?: boolean | null;
  matchWholeWords?: boolean | null;
  sourceUid?: number;
  scenes?: string[];
}

export interface LineCharacter {
  id: string;
  name: string;
  description?: string;
  systemPrompt?: string;
  worldview?: string;
  mountedWorldbooks?: LineWorldbook[];
  refinedMemories?: Record<string, string>;
  memories?: Array<{ date: string; summary: string; mood?: string }>;
  activeMemoryMonths?: string[];
  impression?: unknown;
  selfInsights?: string[];
  buffInjection?: string;
  emotionConfig?: { enabled?: boolean };
  memoryPalaceEnabled?: boolean;
  memoryPalaceInjection?: string;
  roomPlatesInjection?: string;
  scheduleFeatureEnabled?: boolean;
  scheduleStyle?: string;
  timeAwarenessEnabled?: boolean;
  customTimezoneEnabled?: boolean;
  customTimezone?: string;
  userPersona?: { name?: string; appearance?: string; supplement?: string };
  homeDefinition?: { kind: string; notes: string };
  home3D?: unknown;
  showThinkingChain?: boolean;
  // 快照裡帶的是解析後的對話 API（baseUrl / model / temperature / maxTokens），
  // 不含 apiKey——使用者在獨立的加密 BYOK 保管區提供。
  dialogueApi?: {
    baseUrl?: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
  };
}

export interface LineUser {
  name: string;
  bio?: string;
}

export interface LineHistoryMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp?: number;
}

/**
 * 快照（瀏覽器上傳到 /line-snapshot 的那份）。
 * 凡是 Worker 自己算不出來的，一律由快照預先帶好、Worker 原樣拼入，
 * 絕不在 Worker 裡讀 DB / localStorage / 定位：
 * - scheduleText：瀏覽器用 ContextBuilder.buildCurrentScheduleContext 算好的日程注入文字
 * - anniversaryHint：瀏覽器用 ContextBuilder.todayAnniversaryHint 算好的今日紀念日文字
 * - innerState：瀏覽器 localStorage 的 getLastInnerState
 * - holidayReminder：瀏覽器 getCachedUserHolidayReminder 的結果文字
 * - 她的位置一律不進快照（T-59／T-61：快照存 D1，位置只能是不留存的單次資料）；/line-snapshot 收到也丟掉
 * - deviceTimeZone：瀏覽器 Intl.DateTimeFormat().resolvedOptions().timeZone
 * - memoryPalaceInjection / recallSummary：瀏覽器算好的召回文字（Worker 不做向量檢索）
 * - lastInteractionTs：最近一則對話的時間戳（距離上次聯繫的提示用）
 */
export interface LineSnapshot {
  version: 1;
  characterId: string;
  snapshotVersion: number;
  uploadedAt: number;
  char: LineCharacter;
  user: LineUser;
  recentMessages: LineHistoryMessage[];
  dialogueApi?: {
    baseUrl?: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
  };
  thinkingActive?: boolean;
  scheduleText?: string;
  /** T-56：今天原生日程各段的開始時刻（ms）。角色說要去做某事時，用來決定「正在做」到幾點；不可信，用時再驗。 */
  scheduleBoundaries?: number[];
  anniversaryHint?: string;
  innerState?: string;
  holidayReminder?: string;
  deviceTimeZone?: string;
  memoryPalaceInjection?: string;
  recallSummary?: string;
  lastInteractionTs?: number;
  /** 世界認知（T-27）：瀏覽器依同一份設定預算的場景片段，Worker 原樣拼入。 */
  worldCognitionText?: { linePrivate?: string; lineGroup?: string; threadsPublic?: string };
  /** Uploaded by the App: its most important palace nodes created after the cutover. Never read
   *  directly; getSnapshot re-checks each date against the cutover into ownerDmMemory. */
  ownerDmPalace?: Array<{ content: string; createdAt: number; importance: number }>;
  /** Worker-derived after a cutover, never taken from the upload: memory whose date proves it was
   *  written after the cutover. Only the owner's own 1:1 prompt may read it. */
  ownerDmMemory?: Pick<LineCharacter, 'memories' | 'refinedMemories' | 'activeMemoryMonths' | 'memoryPalaceInjection'>;
  /** SHA-256 hex of the App's receipt keys for LINE quotes the owner deleted or excluded.
   *  No text. The owner 1:1 history drops those turns and the replies paired with them. */
  replayTombstones?: string[];
  /** T-36：App 此刻在放的歌（沒在放就不帶）。只在她本人的 1 對 1 私訊由呼叫方明確傳入才拼進提示詞。 */
  listeningNow?: { title: string; artists?: string; together: boolean; startedAt: number; endsAt?: number };
  /** App 最近三天放過的歌（新的在前，最多 8 首）。只在她本人的 1 對 1 私訊由呼叫方明確傳入才拼進提示詞。 */
  recentListening?: Array<{ title: string; artists?: string; at: number; together: boolean }>;
  /** T-01-2：她 App 裡接好的日記本（只有種類，沒有憑證）。只在她本人的 1 對 1 教角色寫日記。 */
  diaryKind?: 'notion' | 'feishu';
  /** T-58：App 用原生天氣感知（開關、逐角色城市、天氣源、快取）算好的天氣段落與讀數時間。
   *  Worker 不查天氣，只在她本人的 1 對 1 由呼叫方傳入才拼進提示詞，過了 expiresAt 不提。 */
  weatherText?: { text: string; fetchedAt: number; expiresAt: number };
  /** T-58 補強：天氣感知開著時的城市與免費源（不含 Key）。weatherText 過期後 Worker 自己取、快取在 D1。不可信，用時再驗。 */
  weatherSource?: { city: string; freeSource: 'open-meteo' | 'wttr'; alerts?: boolean; name?: string; own?: { city: string; name?: string } };
}

export interface LineOutboxRow {
  memory_scope?: string | null;
  memory_replay_source?: string | null;
  memory_text?: string | null;
  verified_kind?: string | null;
  id: number;
  character_id: string;
  role: 'user' | 'assistant';
  content: string;
  source: string;
  line_event_id: string | null;
  line_user_id: string | null;
  created_at: number;
  synced: number;
  /** Written only by trusted owner-DM send paths after confirmed delivery. */
  audience?: 'owner_dm' | null;
  /** T-01-1：owner 1:1 回覆裡角色用的原生功能（JSON，見 nativeActions.ts）。 */
  native_actions?: string | null;
}

// 最小 Cloudflare 類型（沿用 worker/post-office 與 worker/amsg 的做法：
// 不依賴 @cloudflare/workers-types，只寫用到的幾個方法）。
export interface D1PreparedStatement {
  bind(...params: unknown[]): {
    run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
    all<T = unknown>(): Promise<{ results: T[] }>;
    first<T = unknown>(column?: string): Promise<T | null>;
  };
}
export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  exec(sql: string): Promise<unknown>;
  batch?(statements: D1PreparedStatement[]): Promise<unknown[]>;
}
export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}
export interface ScheduledEvent {
  scheduledTime: number;
  cron: string;
}

// 最小 Cloudflare Queues 型別（不依賴 @cloudflare/workers-types，
// 只寫本 Worker 用到的幾個方法；正式環境由 wrangler 綁定提供）。
export interface QueueMessage<T = unknown> {
  id: string;
  timestamp: Date;
  body: T;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}
export interface QueueMessageBatch<T = unknown> {
  queue: string;
  messages: QueueMessage<T>[];
  ackAll(): void;
  retryAll(options?: { delaySeconds?: number }): void;
}
export interface QueueProducer {
  send(message: unknown): Promise<void>;
  sendBatch(messages: Array<{ body: unknown }>): Promise<void>;
}

export interface LineEnv {
  /** Emergency fail-closed switch for Worker-only scoped memory. Never restores legacy visibility. */
  LINE_SCOPED_MEMORY_DISABLED?: string;
  LINE_MEMORY_GENERATION?: string;
  /** Operator-confirmed Unix milliseconds. Enables the cutover-only memory protocol. */
  LINE_MEMORY_CUTOVER_MS?: string;
  DB: D1Database;
  /** 'allow' 才讓 Worker 改既有 D1 的結構；未設時已安裝的資料庫完全不執行 DDL。 */
  LINE_SCHEMA_CHANGES?: string;
  LINE_CHANNEL_SECRET?: string;
  LINE_CHANNEL_ACCESS_TOKEN?: string;
  LINE_WORKER_TOKEN?: string;
  LINE_OWNER_USER_ID?: string;
  /** Opt-in: typed, owner-scoped activity continuity. */
  LINE_ACTIVITY_ENABLED?: string;
  /** Explicit comma-separated LINE group/room IDs allowed to use the shared guard. */
  LINE_ACTIVITY_GROUP_IDS?: string;
  /** Public-safe persona text for approved group/room replies; never reuse the private snapshot. */
  LINE_ACTIVITY_GROUP_PERSONA?: string;
  LINE_PROVIDER_ENCRYPTION_KEY?: string;
  LINE_PROVIDER_ALLOWED_ORIGINS?: string;
  /** 可選：語音／影片轉文字的 HTTP 端點；未設時降級為佔位描述。 */
  LINE_ASR_URL?: string;
  /** 可選：覆寫連續訊息合併的等待時間（毫秒；預設安靜期 30000、上限 300000）。
   *  正式環境不填；測試用它把等待縮短，才不用每則訊息真的等一分鐘。 */
  LINE_BURST_QUIET_MS?: string;
  LINE_BURST_MAX_WAIT_MS?: string;
  /** Cloudflare Queue（LINE webhook 入隊用）。部署前需先建 queue（見 wrangler.toml）；未建時 webhook 回 503，等建好再收。 */
  LINE_QUEUE?: QueueProducer;
  /** 可選：Threads App（Meta App Dashboard 建好後填進 Worker Secret；與 LINE 同一台 Worker）。 */  THREADS_APP_ID?: string;
  THREADS_APP_SECRET?: string;
  /** 可選：Threads 雙帳號 long-lived token 初始值。刷新後的新 token 存 D1（line_threads_state），Secret 只當初始值。 */
  THREADS_USER_TOKEN_HER?: string;
  THREADS_USER_TOKEN_HIM?: string;
  /** 可選：§7.4.3 搜尋（Brave Search 免費額度）。未設時搜尋端點回 not-configured，不花錢也不硬查。 */
  BRAVE_API_KEY?: string;
  /** 可選：§7.4.2 天氣（OpenWeatherMap 免費額度或 CWA 授權碼，二選一）。未設時天氣端點回 not-configured。 */
  OPENWEATHER_API_KEY?: string;
  CWA_API_KEY?: string;
}
