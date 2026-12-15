// utils/lineSnapshot.ts
// LINE 快照：把 Worker 自己算不出来的东西在浏览器里算好，上传到 Worker 的 /line-snapshot，
// 再从 /line-sync 把 LINE 上的对话拉回来，写进 App 里跟夏以晝的私聊（source: 'line'）。
// 上传失败只记日志、绝不阻塞 App 打开；同步用 DB.saveMessageOnce 去重。
import { ContextBuilder } from './context';
import { resolveDialogueApi } from './characterApi';
import { loadCharacterContextMessages } from './chatContextRange';
import { getLastInnerState } from './emotionState';
import { getCachedUserHolidayReminder } from './userHolidays';
import { getUserLocationContext } from './userLocation';
import { DB } from './db';
import type { APIConfig, CharacterProfile, UserProfile } from '../types';
import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';

/** 与 worker/line/src/types.ts LineSnapshot 同形的 JSON（version 1）。 */
export interface LineSnapshotPayload {
  version: 1;
  characterId: string;
  snapshotVersion: number;
  uploadedAt: number;
  char: CharacterProfile;
  user: { name: string; bio?: string };
  recentMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string; timestamp?: number }>;
  dialogueApi?: { baseUrl?: string; model?: string; temperature?: number; maxTokens?: number };
  thinkingActive?: boolean;
  scheduleText?: string;
  anniversaryHint?: string;
  innerState?: string;
  holidayReminder?: string;
  locationContext?: string;
  deviceTimeZone?: string;
  memoryPalaceInjection?: string;
  recallSummary?: string;
  lastInteractionTs?: number;
}

export interface LineSyncMessage {
  role: 'user' | 'assistant';
  content: string;
  source: string;
  lineEventId: string | null;
  lineUserId: string | null;
  createdAt: number;
}

const RECENT_MESSAGE_LIMIT = 30;

/** 组装快照。世界书不过滤关键字：关键字要由 Worker 拿 LINE 那句新消息现匹配，
// 前端按 App 旧记录预筛会把只在 LINE 里出现的关键字条目漏掉；只去掉已停用的书省体积。 */
export const buildLineSnapshot = async (
  char: CharacterProfile,
  user: UserProfile,
  globalApi: APIConfig,
): Promise<LineSnapshotPayload> => {
  const [recent, scheduleText, anniversaryHint, locationContext] = await Promise.all([
    loadCharacterContextMessages(char).catch(() => []),
    ContextBuilder.buildCurrentScheduleContext(char).catch(() => ''),
    ContextBuilder.todayAnniversaryHint(char.id).catch(() => ''),
    getUserLocationContext(user.name, char.id, false).catch(() => ''),
  ]);
  const recentMessages = recent
    .filter(message => (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string' && message.content.trim())
    .slice(-RECENT_MESSAGE_LIMIT)
    .map(message => ({ role: message.role as 'user' | 'assistant', content: message.content, timestamp: message.timestamp }));
  const lastInteractionTs = recentMessages.length ? recentMessages[recentMessages.length - 1].timestamp : Date.now();
  // 对话 API 取角色→全局的解析结果；apiKey 绝不上云，Worker 用自己的 JUZI_API_KEY。
  const effective = resolveDialogueApi(globalApi, char);
  const dialogueApi = {
    baseUrl: effective.baseUrl || undefined,
    model: effective.model || undefined,
    temperature: typeof effective.temperature === 'number' ? effective.temperature : undefined,
    maxTokens: typeof effective.maxTokens === 'number' ? effective.maxTokens : undefined,
  };
  let innerState = '';
  try { innerState = getLastInnerState(char.id) || ''; } catch { /* localStorage 不可用时留空 */ }
  let holidayReminder = '';
  try { holidayReminder = getCachedUserHolidayReminder(user.name) || ''; } catch { /* 留空 */ }
  let deviceTimeZone = '';
  try { deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* 留空 */ }
  return {
    version: 1,
    characterId: char.id,
    snapshotVersion: 1,
    uploadedAt: Date.now(),
    char: {
      ...char,
      mountedWorldbooks: (char.mountedWorldbooks || []).filter(book => !book.disable),
    },
    user: { name: user.name, bio: user.bio },
    recentMessages,
    dialogueApi,
    thinkingActive: char.showThinkingChain === true,
    scheduleText,
    anniversaryHint,
    innerState,
    holidayReminder,
    locationContext,
    deviceTimeZone,
    memoryPalaceInjection: char.memoryPalaceInjection || '',
    recallSummary: '',
    lastInteractionTs,
  };
};

/** 上传快照到 Worker。成功回 true；失败抛错（调用方只提示，不阻塞）。 */
export const uploadLineSnapshot = async (
  config: LineChannelConfig,
  snapshot: LineSnapshotPayload,
): Promise<boolean> => {
  const headers = lineAuthHeaders(config);
  if (!config.workerUrl.trim() || !headers) throw new Error('请先填 Worker 地址和 LINE_WORKER_TOKEN');
  const res = await fetch(`${config.workerUrl.trim().replace(/\/+$/, '')}/line-snapshot`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`快照上传失败（${res.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`);
  }
  return true;
};

/** 一步到位：组装＋上传当前角色的快照。 */
export const uploadCurrentLineSnapshot = async (
  config: LineChannelConfig,
  char: CharacterProfile,
  user: UserProfile,
  globalApi: APIConfig,
): Promise<boolean> => uploadLineSnapshot(config, await buildLineSnapshot(char, user, globalApi));

/** 从 Worker 拉回 LINE 对话，写进 App 私聊；按 line 事件去重，重复拉取不产生重复消息。 */
export const syncLineMessages = async (
  config: LineChannelConfig,
  characterId: string,
  since = 0,
): Promise<{ pulled: number; saved: number }> => {
  const headers = lineAuthHeaders(config);
  if (!config.workerUrl.trim() || !headers) throw new Error('请先填 Worker 地址和 LINE_WORKER_TOKEN');
  if (!characterId) throw new Error('请先绑定角色');
  const url = `${config.workerUrl.trim().replace(/\/+$/, '')}/line-sync?characterId=${encodeURIComponent(characterId)}&since=${since}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`同步失败（${res.status}）`);
  const data = await res.json() as { messages?: LineSyncMessage[] };
  const messages = Array.isArray(data.messages) ? data.messages : [];
  let saved = 0;
  for (const message of messages) {
    if (!message.content || (message.role !== 'user' && message.role !== 'assistant')) continue;
    const deliveryId = `line:${message.lineEventId || 'unknown'}:${message.role}`;
    const id = await DB.saveMessageOnce(deliveryId, {
      charId: characterId,
      role: message.role,
      type: 'text',
      content: message.content,
      timestamp: message.createdAt || Date.now(),
      metadata: { source: 'line', lineUserId: message.lineUserId, lineEventId: message.lineEventId, deliveryId },
    });
    if (id) saved += 1;
  }
  return { pulled: messages.length, saved };
};
