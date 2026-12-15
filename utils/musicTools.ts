/**
 * 角色的音乐工具：LLM 输出结构化 JSON 命令，前端校验后执行。
 *
 * 命令格式（LLM 在回复里用一个 fenced 代码块发出，每轮最多一个）：
 *   ```music-tool
 *   {"tool": "music_invite_listening", "charId": "xxx"}
 *   ```
 * 前端（chatParser）先 parseMusicToolCommand 校验：工具名、必填字段、
 * 字段类型都对不上就整条丢弃，不执行、不留卡片、不谎报成功。
 * 校验通过后 executeMusicToolCommand 经 MusicToolRuntime 执行，状态
 * 按 requested → accepted → executed / failed 走，记进 musicToolLog
 *（内存日志，供排障；不进备份）。
 *
 * 工具清单：
 *   music_search            搜 YouTube（只在提交时调一次；结果先存起来，
 *                           下一轮 prompt 里告诉角色，不直接塞进本轮回复）
 *   music_get_current_track 读当前曲目的元数据（标题/艺人/来源/状态/进度）
 *   music_invite_listening  邀请对方一起听当前这首
 *   music_suggest_track     推荐一首 YouTube 曲目（进队列，不自动切歌）
 *   music_queue_track       把一首 YouTube 曲目排进队列并播放
 *   music_pause             暂停当前播放
 *   music_end_session       结束这次一起听
 *
 * 注意：角色只能知道元数据，听不到声音本身；它也不知道用户是不是真的
 * 在听 —— 状态以播放器为准。
 */
import type { ListeningSession, MusicTrack, YouTubeSearchItem } from './youtubeMusic';
import { youtubeTrackId } from './youtubeMusic';

export const MUSIC_TOOL_NAMES = [
  'music_search',
  'music_get_current_track',
  'music_invite_listening',
  'music_suggest_track',
  'music_queue_track',
  'music_pause',
  'music_end_session',
] as const;
export type MusicToolName = (typeof MUSIC_TOOL_NAMES)[number];

export type MusicToolCommand =
  | { tool: 'music_search'; query: string }
  | { tool: 'music_get_current_track' }
  | { tool: 'music_invite_listening'; charId?: string }
  | { tool: 'music_suggest_track'; track: MusicTrack }
  | { tool: 'music_queue_track'; track: MusicTrack }
  | { tool: 'music_pause' }
  | { tool: 'music_end_session' };

export type MusicToolStatus = 'requested' | 'accepted' | 'executed' | 'failed';

export interface MusicToolLogEntry {
  id: number;
  tool: MusicToolName;
  status: MusicToolStatus;
  at: number;
  detail?: string;
}

export interface MusicToolResult {
  tool: MusicToolName;
  status: 'executed' | 'failed';
  detail?: string;
  /** 读类工具的返回数据（当前曲目 / 搜索结果数等） */
  data?: unknown;
}

/** 执行器依赖的运行时：由 MusicContext 提供，不直接 import Context。 */
export interface MusicToolRuntime {
  getCurrentTrack: () => MusicTrack | null;
  getListeningSession: () => ListeningSession | null;
  searchYouTube: (query: string) => Promise<YouTubeSearchItem[]>;
  queueTrack: (track: MusicTrack, opts?: { autoplay?: boolean }) => Promise<boolean>;
  inviteListening: (charId: string) => void;
  pausePlayback: () => void;
  endListeningSession: () => void;
  notify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

const parseTrackArg = (v: unknown): MusicTrack | null => {
  if (!isRecord(v)) return null;
  const videoId = typeof v.videoId === 'string' ? v.videoId.trim() : '';
  const title = typeof v.title === 'string' ? v.title.trim() : '';
  if (!videoId || !title) return null;
  return {
    id: youtubeTrackId(videoId),
    source: 'youtube',
    title,
    artist: typeof v.artist === 'string' ? v.artist : '',
    ...(typeof v.coverUrl === 'string' && v.coverUrl ? { coverUrl: v.coverUrl } : {}),
    ...(typeof v.duration === 'number' && v.duration > 0 ? { duration: v.duration } : {}),
    videoId,
  };
};

/**
 * 校验一条原始 JSON 命令。返回 ok=false 时 detail 说明哪一项不对，
 * 调用方直接丢弃、不执行。
 */
export function parseMusicToolCommand(raw: unknown): { ok: true; command: MusicToolCommand } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: '音乐工具命令必须是 JSON 对象' };
  const tool = raw.tool;
  if (typeof tool !== 'string' || !(MUSIC_TOOL_NAMES as readonly string[]).includes(tool)) {
    return { ok: false, error: `未知的音乐工具：${String(tool ?? '')}` };
  }
  switch (tool) {
    case 'music_search': {
      if (!isNonEmptyString(raw.query)) return { ok: false, error: 'music_search 缺少 query' };
      if (raw.query.length > 200) return { ok: false, error: 'music_search 的 query 太长' };
      return { ok: true, command: { tool, query: raw.query.trim() } };
    }
    case 'music_get_current_track':
      return { ok: true, command: { tool } };
    case 'music_invite_listening': {
      // charId 可省：调用方（chatParser）会填入当前聊天的角色 id；直接调
      // 执行器时没给就失败，不静默加一个空 id 进名单。
      if (raw.charId !== undefined && !isNonEmptyString(raw.charId)) {
        return { ok: false, error: 'music_invite_listening 的 charId 格式不对' };
      }
      return {
        ok: true,
        command: { tool, ...(isNonEmptyString(raw.charId) ? { charId: raw.charId.trim() } : {}) },
      };
    }
    case 'music_suggest_track':
    case 'music_queue_track': {
      const track = parseTrackArg(raw.track);
      if (!track) return { ok: false, error: `${tool} 的 track 缺少 videoId 或 title` };
      return { ok: true, command: { tool, track } };
    }
    case 'music_pause':
      return { ok: true, command: { tool } };
    case 'music_end_session':
      return { ok: true, command: { tool } };
    default:
      return { ok: false, error: `未知的音乐工具：${tool}` };
  }
}

// ── fenced 代码块提取 ──

const MUSIC_TOOL_FENCE_RE = /```music-tool\s*\n([\s\S]*?)\n?```/g;

/**
 * 从回复正文里抽出 ```music-tool JSON ``` 块。返回去掉这些块后的正文
 * 和逐块解析出的原始值（未校验；校验在 parseMusicToolCommand 做）。
 * 每轮最多认第一个块，其余的直接删掉不执行。
 */
export function extractMusicToolBlocks(content: string): { cleaned: string; raws: unknown[] } {
  const raws: unknown[] = [];
  let first = true;
  const cleaned = content.replace(MUSIC_TOOL_FENCE_RE, (_m, body: string) => {
    if (!first) return '';
    first = false;
    try {
      raws.push(JSON.parse(String(body).trim()));
    } catch {
      raws.push({ __parseError: true, body: String(body).slice(0, 200) });
    }
    return '';
  }).trim();
  return { cleaned, raws };
}

// ── 状态日志（内存） ──

let logSeq = 0;
const toolLog: MusicToolLogEntry[] = [];

export function recordMusicToolEvent(tool: MusicToolName, status: MusicToolStatus, detail?: string): MusicToolLogEntry {
  const entry: MusicToolLogEntry = { id: ++logSeq, tool, status, at: Date.now(), detail };
  toolLog.push(entry);
  if (toolLog.length > 50) toolLog.splice(0, toolLog.length - 50);
  return entry;
}

export function getMusicToolLog(): MusicToolLogEntry[] {
  return toolLog.slice();
}

/** 测试用。 */
export const __clearMusicToolLog = () => { toolLog.length = 0; logSeq = 0; };

// ── 最近一次搜索结果（供下一轮 prompt 注入） ──

let lastSearch: { query: string; items: YouTubeSearchItem[]; at: number } | null = null;

export function setLastMusicSearch(query: string, items: YouTubeSearchItem[]): void {
  lastSearch = { query, items: items.slice(0, 5), at: Date.now() };
}

export function loadLastMusicSearch(): { query: string; items: YouTubeSearchItem[]; at: number } | null {
  return lastSearch;
}

/** 测试用。 */
export const __clearLastMusicSearch = () => { lastSearch = null; };

// ── 执行 ──

export async function executeMusicToolCommand(
  command: MusicToolCommand,
  runtime: MusicToolRuntime,
): Promise<MusicToolResult> {
  recordMusicToolEvent(command.tool, 'accepted');
  try {
    switch (command.tool) {
      case 'music_search': {
        const items = await runtime.searchYouTube(command.query);
        setLastMusicSearch(command.query, items);
        recordMusicToolEvent(command.tool, 'executed', `搜到 ${items.length} 条`);
        return { tool: command.tool, status: 'executed', data: { count: items.length } };
      }
      case 'music_get_current_track': {
        const track = runtime.getCurrentTrack();
        const session = runtime.getListeningSession();
        recordMusicToolEvent(command.tool, 'executed');
        return {
          tool: command.tool,
          status: 'executed',
          data: track
            ? {
                title: track.title, artist: track.artist, source: track.source,
                status: session?.status ?? null, videoId: track.videoId ?? null,
              }
            : null,
        };
      }
      case 'music_invite_listening': {
        if (!runtime.getCurrentTrack()) {
          recordMusicToolEvent(command.tool, 'failed', '当前没有在放的歌');
          return { tool: command.tool, status: 'failed', detail: '当前没有在放的歌' };
        }
        if (!command.charId) {
          recordMusicToolEvent(command.tool, 'failed', '缺少 charId（调用方应填入当前角色 id）');
          return { tool: command.tool, status: 'failed', detail: '缺少 charId' };
        }
        runtime.inviteListening(command.charId);
        recordMusicToolEvent(command.tool, 'executed');
        return { tool: command.tool, status: 'executed' };
      }
      case 'music_suggest_track': {
        const ok = await runtime.queueTrack(command.track, { autoplay: false });
        if (!ok) {
          recordMusicToolEvent(command.tool, 'failed', '进队列失败');
          return { tool: command.tool, status: 'failed', detail: '进队列失败' };
        }
        recordMusicToolEvent(command.tool, 'executed', command.track.title);
        return { tool: command.tool, status: 'executed', data: { title: command.track.title } };
      }
      case 'music_queue_track': {
        const ok = await runtime.queueTrack(command.track, { autoplay: true });
        if (!ok) {
          recordMusicToolEvent(command.tool, 'failed', '播放失败');
          return { tool: command.tool, status: 'failed', detail: '播放失败' };
        }
        recordMusicToolEvent(command.tool, 'executed', command.track.title);
        return { tool: command.tool, status: 'executed', data: { title: command.track.title } };
      }
      case 'music_pause': {
        runtime.pausePlayback();
        recordMusicToolEvent(command.tool, 'executed');
        return { tool: command.tool, status: 'executed' };
      }
      case 'music_end_session': {
        runtime.endListeningSession();
        recordMusicToolEvent(command.tool, 'executed');
        return { tool: command.tool, status: 'executed' };
      }
      default: {
        const name = (command as { tool: string }).tool;
        recordMusicToolEvent(name as MusicToolName, 'failed', '未知工具');
        return { tool: name as MusicToolName, status: 'failed', detail: '未知工具' };
      }
    }
  } catch (e: any) {
    const detail = e?.message || '执行失败';
    recordMusicToolEvent(command.tool, 'failed', detail);
    return { tool: command.tool, status: 'failed', detail };
  }
}
