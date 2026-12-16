// utils/lineChannel.ts
// LINE 接入的本机配置：只存 Worker 地址、LINE_WORKER_TOKEN、绑定的角色、本機綁定版本、总开关。
// LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN 只放 Cloudflare Worker Secret。
// 对话密钥沿用 App 现有 API 设置，独立同步到经过认证的 Worker 模型端点。
// 本 key 已在 utils/backupSecrets.ts 登记为 'whole'：导出备份时整份去掉，恢复时保留本机的。
export const LINE_CHANNEL_STORAGE_KEY = 'sully_line_channel_v1';

export interface LineChannelConfig {
  /** Worker 地址，例如 https://sullyos-line.<子域>.workers.dev（不带结尾斜线）。 */
  workerUrl: string;
  /** LINE_WORKER_TOKEN：只用来调 Worker 的 /line-snapshot、/line-sync、/line-status、/line-admin。 */
  token: string;
  /** 绑定的角色 id（私聊对象，默认夏以晝）。 */
  characterId: string;
  /** 总开关：关掉后 Worker 仍收 webhook 回 200，但不处理、不生成。 */
  enabled: boolean;
  /** Independent of delivery; false does not disable receipt or ACK. */
  memoryImportEnabled?: boolean;
  memoryImportResumeAt?: number;
}

export const EMPTY_LINE_CHANNEL: LineChannelConfig = {
  workerUrl: '',
  token: '',
  characterId: '',
  enabled: true,
};

export const loadLineChannel = (): LineChannelConfig => {
  try {
    const raw = localStorage.getItem(LINE_CHANNEL_STORAGE_KEY);
    if (!raw) return { ...EMPTY_LINE_CHANNEL };
    const parsed = JSON.parse(raw) as Partial<LineChannelConfig>;
    return {
      workerUrl: typeof parsed.workerUrl === 'string' ? parsed.workerUrl.trim().replace(/\/+$/, '') : '',
      token: typeof parsed.token === 'string' ? parsed.token.trim() : '',
      characterId: typeof parsed.characterId === 'string' ? parsed.characterId : '',
      enabled: parsed.enabled !== false,
      memoryImportEnabled: parsed.memoryImportEnabled !== false,
      memoryImportResumeAt: Number.isSafeInteger(parsed.memoryImportResumeAt) ? parsed.memoryImportResumeAt : undefined,
    };
  } catch {
    return { ...EMPTY_LINE_CHANNEL };
  }
};

export function bindingVersion(): string {
  return JSON.parse(localStorage.getItem(LINE_CHANNEL_STORAGE_KEY) || '{}').bindingVersion || 'initial';
}

export const saveLineChannel = (next: LineChannelConfig): void => {
  try {
    const old = loadLineChannel();
    const same = old.workerUrl === next.workerUrl.trim().replace(/\/+$/, '')
      && old.token === next.token.trim() && old.characterId === next.characterId;
    const revision = same ? bindingVersion() : crypto.randomUUID();
    localStorage.setItem(LINE_CHANNEL_STORAGE_KEY, JSON.stringify({
      ...next,
      bindingVersion: revision,
      memoryImportResumeAt: old.memoryImportEnabled === false && next.memoryImportEnabled !== false
        ? Date.now() : old.memoryImportResumeAt,
      workerUrl: next.workerUrl.trim().replace(/\/+$/, ''),
      token: next.token.trim(),
    }));
  } catch { /* localStorage 不可用时静默失败，页面上的状态仍可用 */ }
};

/** Worker 的 webhook 地址（填进 LINE Developers 的 Webhook URL）。 */
export const lineWebhookUrl = (workerUrl: string): string => {
  const base = workerUrl.trim().replace(/\/+$/, '');
  return base ? `${base}/line-webhook` : '';
};

/** 调 Worker 管理接口用的 Authorization 头；没配 token 时回 null（调用方直接报错，不发请求）。 */
export const lineAuthHeaders = (config: Pick<LineChannelConfig, 'token'>): Record<string, string> | null => {
  if (!config.token.trim()) return null;
  return { Authorization: `Bearer ${config.token.trim()}` };
};
