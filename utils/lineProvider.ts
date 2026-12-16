// LINE uses the same effective dialogue slot as the bound character's App chat.
// Credentials only cross the authenticated provider endpoint, never the snapshot.
import type { APIConfig, ApiPreset, CharacterProfile } from '../types';
import { normalizeApiBaseUrl, normalizeApiCredential, normalizeApiModel } from './apiConfigNormalize';
import { resolveDialogueApi } from './characterApi';
import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';
import { llmApiType } from './llmEndpoint';

export type LineProvider = { baseUrl: string; apiKey: string; model: string };
export type LineProviderSelection = { provider: LineProvider | null; issue?: string };
export class LineProviderSyncError extends Error {}

export function safeLineHttpsUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash ? url : null;
  } catch { return null; }
}

export function lineWorkerEndpoint(workerUrl: string, route: 'line-snapshot' | 'line-provider'): string {
  const url = safeLineHttpsUrl(workerUrl.trim());
  if (!url) throw new LineProviderSyncError('請使用有效的 HTTPS LINE Worker 位址');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${route}`;
  return url.href;
}

export function resolveLineProvider(
  globalApi: APIConfig,
  char: Pick<CharacterProfile, 'dialogueApi'>,
  presets?: readonly ApiPreset[],
): LineProviderSelection {
  const selected = resolveDialogueApi(globalApi, char, undefined, presets);
  const base = normalizeApiBaseUrl(selected.baseUrl);
  const apiKey = normalizeApiCredential(selected.apiKey);
  const model = normalizeApiModel(selected.model);
  // An empty effective App slot disables LINE generation; no worker/environment fallback.
  if (!base || !apiKey || !model) return { provider: null };
  if (llmApiType({ ...selected, baseUrl: base }) !== 'openai') {
    return { provider: null, issue: 'LINE 目前只支援 OpenAI 相容對話 API，已停用 LINE 模型。' };
  }
  const url = safeLineHttpsUrl(base);
  if (!url || base.length > 512 || apiKey.length > 4096 || model.length > 256
      || /[\x00-\x1f\x7f]/.test(apiKey) || /[\x00-\x1f\x7f]/.test(model)) {
    return { provider: null, issue: 'LINE 模型需使用有效的 HTTPS API 位址與設定，已停用 LINE 模型。' };
  }
  url.pathname = url.pathname.replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, '');
  return { provider: { baseUrl: url.href.replace(/\/$/, ''), apiKey, model } };
}

// Only a live page acknowledgement, never persistent. Reconcile on every fresh page,
// and retry any failed update without remembering it as already applied.
let lastAck: { target: LineChannelConfig; provider: LineProvider | null } | null = null;
let pending: Promise<void> = Promise.resolve();

export function sameLineProvider(a: LineProvider | null, b: LineProvider | null): boolean {
  return a === b || (!!a && !!b && a.baseUrl === b.baseUrl && a.model === b.model && a.apiKey === b.apiKey);
}

export function clearLineProviderSyncCache(): void {
  lastAck = null;
}

export function syncLineProvider(
  config: LineChannelConfig,
  provider: LineProvider | null,
  { force = false, isCurrent = () => true }: { force?: boolean; isCurrent?: () => boolean } = {},
): Promise<void> {
  const task = pending.catch(() => {}).then(async () => {
    if (!isCurrent()) return;
    const headers = lineAuthHeaders(config);
    const endpoint = lineWorkerEndpoint(config.workerUrl, 'line-provider');
    if (!headers || !config.characterId.trim()) throw new LineProviderSyncError('請先設定 LINE Worker 並綁定角色');
    if (!force && lastAck?.target.workerUrl === config.workerUrl && lastAck.target.token === config.token
        && lastAck.target.characterId === config.characterId && sameLineProvider(lastAck.provider, provider)) return;

    const send = async (next: LineProvider | null) => {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ characterId: config.characterId, provider: next }),
          credentials: 'omit', cache: 'no-store', redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new LineProviderSyncError('LINE 模型設定同步失敗：無法連線到已綁定的 Worker');
      }
      // Interpret known fields only; provider/Worker errors and bodies are never surfaced.
      const body: unknown = await response.json().catch(() => null);
      const payload = body && typeof body === 'object' ? body as { ok?: unknown; configured?: unknown; error?: unknown } : null;
      if (response.ok && payload?.ok === true && payload.configured === (next !== null)) {
        lastAck = { target: { ...config }, provider: next };
        return { accepted: true } as const;
      }
      const invalid = (response.status === 400 && payload?.error === 'line_provider_bad_config');
      const notAllowed = (response.status === 403 && payload?.error === 'line_provider_not_allowed');
      const reason = notAllowed ? '此 API 位址不在 Worker 許可清單'
        : invalid ? 'Worker 拒絕這組模型設定'
        : response.status === 404 ? 'Worker 尚未支援模型設定同步'
        : [401, 403, 409].includes(response.status) ? 'Worker 授權或角色綁定不符'
        : 'Worker 未確認更新';
      return { accepted: false, invalid: invalid || notAllowed, reason } as const;
    };

    const outcome = await send(provider);
    if (outcome.accepted) return;
    if (provider && outcome.invalid && isCurrent()) {
      // An authenticated, concrete rejection of the still-current App selection
      // must not leave LINE silently generating with yesterday's old App provider.
      const cleared = await send(null).catch(() => null);
      if (cleared?.accepted) throw new LineProviderSyncError(`LINE 模型未啟用：${outcome.reason}，已撤下舊設定`);
      throw new LineProviderSyncError(`LINE 模型設定同步失敗：${outcome.reason}，未能確認舊設定已撤下`);
    }
    throw new LineProviderSyncError(`LINE 模型設定同步失敗：${outcome.reason}`);
  });
  pending = task;
  return task;
}
