import type { CharacterProfile } from '../types';

/**
 * 快照裡的角色白名單（與 worker/line/src/types.ts LineCharacter 同形——
 * 只列 Worker 實際讀的欄位）。
 *
 * 過去這裡是 `{ ...char }` 整個角色檔原樣上雲，連同不該上雲的東西一起帶上去：
 * 角色對話 API 的 apiKey（Worker 收到後才在 index.ts 刪掉，是事後補救）、
 * emotionConfig 裡的舊版情緒 API key、appLock 開關、avatar 等 Worker
 * 根本不讀的欄位。現在只投影 Worker 讀的欄位；Worker 那邊要讀新欄位時，
 * 先改 worker/line/src/types.ts LineCharacter，再把欄位加進這裡。
 */
export interface LineSnapshotCharacter {
  id: string;
  name: string;
  description?: string;
  systemPrompt?: string;
  worldview?: string;
  mountedWorldbooks?: CharacterProfile['mountedWorldbooks'];
  refinedMemories?: Record<string, string>;
  memories?: CharacterProfile['memories'];
  activeMemoryMonths?: string[];
  impression?: unknown;
  selfInsights?: string[];
  buffInjection?: string;
  /** 只帶 enabled：舊版 emotionConfig.api 裡有 apiKey，絕不上雲。 */
  emotionConfig?: { enabled?: boolean };
  memoryPalaceEnabled?: boolean;
  memoryPalaceInjection?: string;
  roomPlatesInjection?: string;
  scheduleFeatureEnabled?: boolean;
  scheduleStyle?: string;
  timeAwarenessEnabled?: boolean;
  customTimezoneEnabled?: boolean;
  customTimezone?: string;
  userPersona?: CharacterProfile['userPersona'];
  homeDefinition?: CharacterProfile['homeDefinition'];
  home3D?: unknown;
  showThinkingChain?: boolean;
  /** 只帶 baseUrl／model／temperature／maxTokens：apiKey 絕不上雲，
   *  Worker 用自己的 JUZI_API_KEY。 */
  dialogueApi?: { baseUrl?: string; model?: string; temperature?: number; maxTokens?: number };
}

/** 角色檔投影成快照白名單。世界書一樣只留未停用的（見 buildLineSnapshot 註解）。 */
export function buildLineSnapshotChar(char: CharacterProfile): LineSnapshotCharacter {
  const dialogueApi = char.dialogueApi
    ? {
        baseUrl: char.dialogueApi.baseUrl || undefined,
        model: char.dialogueApi.model || undefined,
        temperature: typeof char.dialogueApi.temperature === 'number' ? char.dialogueApi.temperature : undefined,
        maxTokens: typeof char.dialogueApi.maxTokens === 'number' ? char.dialogueApi.maxTokens : undefined,
      }
    : undefined;
  return {
    id: char.id,
    name: char.name,
    description: char.description,
    systemPrompt: char.systemPrompt,
    worldview: char.worldview,
    mountedWorldbooks: (char.mountedWorldbooks || []).filter(book => !book.disable),
    refinedMemories: char.refinedMemories,
    memories: char.memories,
    activeMemoryMonths: char.activeMemoryMonths,
    impression: char.impression,
    selfInsights: char.selfInsights,
    buffInjection: char.buffInjection,
    emotionConfig: char.emotionConfig ? { enabled: char.emotionConfig.enabled } : undefined,
    memoryPalaceEnabled: char.memoryPalaceEnabled,
    memoryPalaceInjection: char.memoryPalaceInjection,
    roomPlatesInjection: char.roomPlatesInjection,
    scheduleFeatureEnabled: char.scheduleFeatureEnabled,
    scheduleStyle: char.scheduleStyle,
    timeAwarenessEnabled: char.timeAwarenessEnabled,
    customTimezoneEnabled: char.customTimezoneEnabled,
    customTimezone: char.customTimezone,
    userPersona: char.userPersona,
    homeDefinition: char.homeDefinition,
    home3D: char.home3D,
    showThinkingChain: char.showThinkingChain,
    dialogueApi,
  };
}

/** 与 worker/line/src/types.ts LineSnapshot 同形的 JSON（version 1）。 */
