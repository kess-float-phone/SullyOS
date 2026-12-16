// utils/lineProactive.ts
// LINE 主動訊息使用 Worker 的 /proactive-status 與 /proactive-config；設定由 D1 保存。
// 安靜時段要新版 Worker 才認 quietStartHour/quietEndHour：POST 回應的生效值對不上要求時，
// 回傳的 quietHoursPending 為 true，設定頁顯示「Worker 還沒更新」而不是靜默失敗。
// 開關預設關：App 絕不主動幫她開，只顯示 Worker 現在的狀態，由她自己開。
// Worker 連不上時回 null、呼叫方顯示上次看到的狀態（localStorage），設定頁不 crash。
// Token、API key 絕不進這裡的狀態或 log。
import { lineAuthHeaders, type LineChannelConfig } from './lineChannel';

import { normalizeLineProactiveSpacingMs } from './lineProactiveSpacing';

export interface LineProactiveConfigUpdate {
  enabled?: boolean;
  dailyCap?: number;
  minSpacingMs?: number;
  quietStartHour?: number;
  quietEndHour?: number;
}

/** Worker /proactive-status 回來的 proactive 物件（正規化後）。 */
export interface LineProactiveStatus {
  /** 主動訊息總開關（Worker 端 D1 flag）。 */
  enabled: boolean;
  /** 每天最多主動發幾則（0 = 完全不主動發）。 */
  dailyCap: number;
  /** 今天已經主動發了幾則（回覆不算）。 */
  todaySent: number;
  /** 下一次允許發的時間（ms epoch；0 = 沒有下一次限制）。 */
  nextAllowedAt: number;
  nextAllowedAtIso: string | null;
  /** Worker 看到的現在台北時間（顯示用）。 */
  taipeiNow: string | null;
  /** 安靜時段（Worker 回的字串，例如 "0:00–7:00 Asia/Taipei"）。 */
  quietHours: string | null;
  /** 安靜時段開始小時（台北時間，0–23；新版 Worker 直接給數字，舊版從 quietHours 字串解析）。 */
  quietStartHour: number | null;
  /** 安靜時段結束小時（台北時間，0–23）。 */
  quietEndHour: number | null;
  /** App 剛 POST 改過安靜時段、但 Worker 回的生效值對不上：舊版 Worker 還沒支援這兩個欄位。 */
  quietHoursPending: boolean;
  /** 每則主動訊息至少間隔多少 ms。 */
  minSpacingMs: number | null;
  /** Worker 的預設每日上限（顯示用）。 */
  defaultDailyCap: number | null;
}

/** 上次成功看到的狀態（localStorage）：Worker 連不上時顯示這個，不 crash。 */
export const LINE_PROACTIVE_LAST_KNOWN_KEY = 'sully_line_proactive_last_known_v1';

const DEFAULT_STATUS: LineProactiveStatus = {
  enabled: false,
  dailyCap: 3,
  todaySent: 0,
  nextAllowedAt: 0,
  nextAllowedAtIso: null,
  taipeiNow: null,
  quietHours: null,
  quietStartHour: null,
  quietEndHour: null,
  quietHoursPending: false,
  minSpacingMs: null,
  defaultDailyCap: null,
};

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asHour(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23 ? value : null;
}

/** 舊版 Worker 只給 quietHours 字串（例如 "0:00–7:00 Asia/Taipei"），從裡面拆出起訖小時。 */
function parseQuietHoursLabel(value: string | null): { start: number | null; end: number | null } {
  if (!value) return { start: null, end: null };
  const match = /(\d{1,2})\s*:\s*\d{1,2}\s*[–—-]\s*(\d{1,2})\s*:\s*\d{1,2}/.exec(value);
  if (!match) return { start: null, end: null };
  const start = Number(match[1]);
  const end = Number(match[2]);
  return {
    start: start >= 0 && start <= 23 ? start : null,
    end: end >= 0 && end <= 23 ? end : null,
  };
}

/** 把 Worker 回的 JSON（status 或 config 兩種形狀）正規化成同一份狀態。 */
export function normalizeLineProactiveStatus(data: unknown, previous: LineProactiveStatus | null = null): LineProactiveStatus | null {
  if (!data || typeof data !== 'object') return null;
  const root = data as Record<string, unknown>;
  // /proactive-status 包一層 proactive＋limits；/proactive-config 也包 proactive。
  const raw = (root.proactive && typeof root.proactive === 'object' ? root.proactive : root) as Record<string, unknown>;
  const limits = (root.limits && typeof root.limits === 'object' ? root.limits : {}) as Record<string, unknown>;
  const base = previous ?? DEFAULT_STATUS;
  const dailyCap = asFiniteNumber(raw.dailyCap);
  const todaySent = asFiniteNumber(raw.todaySent);
  const nextAllowedAt = asFiniteNumber(raw.nextAllowedAt);
  const quietHours = asNonEmptyString(raw.quietHours) ?? base.quietHours;
  // 新版 Worker 直接給數字；舊版只有字串，從字串解析；都沒有就沿用上次已知值。
  const parsedLabel = parseQuietHoursLabel(quietHours);
  const quietStartHour = asHour(raw.quietStartHour) ?? parsedLabel.start ?? base.quietStartHour;
  const quietEndHour = asHour(raw.quietEndHour) ?? parsedLabel.end ?? base.quietEndHour;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    dailyCap: dailyCap !== null ? Math.max(0, Math.floor(dailyCap)) : base.dailyCap,
    todaySent: todaySent !== null ? Math.max(0, Math.floor(todaySent)) : base.todaySent,
    nextAllowedAt: nextAllowedAt !== null ? Math.max(0, nextAllowedAt) : base.nextAllowedAt,
    nextAllowedAtIso: asNonEmptyString(raw.nextAllowedAtIso) ?? base.nextAllowedAtIso,
    taipeiNow: asNonEmptyString(raw.taipeiNow) ?? base.taipeiNow,
    quietHours,
    quietStartHour,
    quietEndHour,
    // 這是「剛改完、對不上」的瞬時驗證結果，不是 Worker 的狀態：正規化一律歸零，
    // 只有 updateLineProactiveConfig 在 POST 回應對不上時才把它打開。
    quietHoursPending: false,
    minSpacingMs: normalizeLineProactiveSpacingMs(raw.minSpacingMs) ?? normalizeLineProactiveSpacingMs(limits.minSpacingMs) ?? base.minSpacingMs,
    defaultDailyCap: asFiniteNumber(limits.defaultDailyCap) ?? base.defaultDailyCap,
  };
}

export function loadLastKnownLineProactiveStatus(): LineProactiveStatus | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LINE_PROACTIVE_LAST_KNOWN_KEY);
    if (!raw) return null;
    return normalizeLineProactiveStatus(JSON.parse(raw));
  } catch {
    return null;
  }
}

function saveLastKnownLineProactiveStatus(status: LineProactiveStatus): void {
  try {
    if (typeof localStorage !== 'undefined') {
      // quietHoursPending 是「剛改完對不上」的瞬時驗證結果，不進 last-known：
      // 下次打開設定頁重讀 Worker 才是準的，舊的 pending 提示不能留著誤導。
      const { quietHoursPending: _pending, ...persisted } = status;
      localStorage.setItem(LINE_PROACTIVE_LAST_KNOWN_KEY, JSON.stringify(persisted));
    }
  } catch { /* 顯示用的快取寫不進去不影響功能。 */ }
}

function workerBase(config: LineChannelConfig): string | null {
  const headers = lineAuthHeaders(config);
  if (!config.workerUrl.trim() || !headers) return null;
  return config.workerUrl.trim().replace(/\/+$/, '');
}

/** 讀 Worker 現在的主動訊息狀態。連不上／非 200／格式不對都回 null（不拋錯）。 */
export async function fetchLineProactiveStatus(config: LineChannelConfig): Promise<LineProactiveStatus | null> {
  const base = workerBase(config);
  const headers = lineAuthHeaders(config);
  if (!base || !headers) return null;
  try {
    const res = await fetch(`${base}/proactive-status`, { headers });
    if (!res.ok) return null;
    const status = normalizeLineProactiveStatus(await res.json(), loadLastKnownLineProactiveStatus());
    if (!status) return null;
    saveLastKnownLineProactiveStatus(status);
    return status;
  } catch {
    return null;
  }
}

/**
 * 改開關／每日上限／安靜時段。成功回正規化後的新狀態（POST 回應缺的欄位沿用上次已知值）；
 * 失敗拋錯（呼叫方 toast，不 crash）。dailyCap 會被 Worker 再夾一次（>= 0 整數）；
 * quietStartHour/quietEndHour 是台北時間整點（0–23），不合法先在本機擋下來。
 * 安靜時段改完會對一次 POST 回應的生效值：舊版 Worker 不認這兩個欄位、回應仍是舊時段，
 * 這時 quietHoursPending 為 true（呼叫方顯示「Worker 還沒更新」的提示），不是靜默失敗。
 */
export async function updateLineProactiveConfig(
  config: LineChannelConfig,
  update: LineProactiveConfigUpdate,
  previous: LineProactiveStatus | null = null,
): Promise<LineProactiveStatus> {
  const base = workerBase(config);
  const headers = lineAuthHeaders(config);
  if (!base || !headers) throw new Error('請先填 Worker 地址和 LINE_WORKER_TOKEN');
  const body: Record<string, unknown> = {};
  if (typeof update.enabled === 'boolean') body.enabled = update.enabled;
  if (typeof update.dailyCap === 'number' && Number.isFinite(update.dailyCap)) {
    body.dailyCap = Math.max(0, Math.floor(update.dailyCap));
  }
  if (update.minSpacingMs !== undefined) {
    if (normalizeLineProactiveSpacingMs(update.minSpacingMs) === null) {
      throw new Error('發送間隔須介於 0.5–24 小時，每次以半小時調整');
    }
    body.minSpacingMs = update.minSpacingMs;
  }
  const wantsQuietHours = typeof update.quietStartHour === 'number' || typeof update.quietEndHour === 'number';
  if (typeof update.quietStartHour === 'number') {
    if (!Number.isInteger(update.quietStartHour) || update.quietStartHour < 0 || update.quietStartHour > 23) {
      throw new Error('安靜時段開始時間必須是 0–23 的整點');
    }
    body.quietStartHour = update.quietStartHour;
  }
  if (typeof update.quietEndHour === 'number') {
    if (!Number.isInteger(update.quietEndHour) || update.quietEndHour < 0 || update.quietEndHour > 23) {
      throw new Error('安靜時段結束時間必須是 0–23 的整點');
    }
    body.quietEndHour = update.quietEndHour;
  }
  const res = await fetch(`${base}/proactive-config`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`主動訊息設定失敗（${res.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`);
  }
  const response: unknown = await res.json();
  const status = normalizeLineProactiveStatus(response, previous ?? loadLastKnownLineProactiveStatus());
  if (!status) throw new Error('主動訊息設定失敗：Worker 回應看不懂');
  // 舊版 Worker 可能回 200 卻忽略新欄位；不能把快取當成成功證據。
  if (update.minSpacingMs !== undefined &&
      normalizeLineProactiveStatus(response)?.minSpacingMs !== update.minSpacingMs) {
    throw new Error('發送間隔未變更，請更新 LINE Worker 後再試');
  }
  // POST 200 但生效值對不上要求 = 舊版 Worker 忽略了安靜時段欄位（400 也會直接進上面的拋錯）。
  const quietHoursPending = wantsQuietHours && (
    (typeof update.quietStartHour === 'number' && status.quietStartHour !== update.quietStartHour) ||
    (typeof update.quietEndHour === 'number' && status.quietEndHour !== update.quietEndHour)
  );
  const next = { ...status, quietHoursPending };
  saveLastKnownLineProactiveStatus(next);
  return next;
}

/** POST /proactive-run 回來的結果（正規化後）。 */
export interface LineProactiveRunResult {
  ok: boolean;
  decision: 'send' | 'wait' | 'skip';
  kind: string | null;
  draft: string | null;
  reason: string | null;
  sent: boolean;
  dryRun: boolean;
}

function asDecision(value: unknown): LineProactiveRunResult['decision'] {
  return value === 'send' || value === 'wait' ? value : 'skip';
}

/**
 * 立即跑一次主動訊息檢查（跟每 2 小時排程同一條路，POST /proactive-run + force）：
 * 模型仍撰寫內容，但不用它決定是否發送；跳過每日上限與間隔，仍遵守開關、安靜時段與綁定檢查。
 * 502（模型失敗／推播失敗）也會帶 decision/draft/reason：照樣回結果，讓畫面說清楚發生什麼；
 * 只有完全看不懂的回應才拋錯（呼叫方 toast，不 crash）。Token 絕不進 log。
 */
export async function runLineProactiveNow(config: LineChannelConfig): Promise<LineProactiveRunResult> {
  const base = workerBase(config);
  const headers = lineAuthHeaders(config);
  if (!base || !headers) throw new Error('請先填 Worker 地址和 LINE_WORKER_TOKEN');
  let res: Response;
  try {
    res = await fetch(`${base}/proactive-run`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
  } catch {
    throw new Error('連不上 Worker，檢查地址和 Token 是否填對');
  }
  const data: unknown = await res.json().catch(() => null);
  if (!data || typeof data !== 'object' || typeof (data as Record<string, unknown>).decision !== 'string') {
    const detail = data && typeof data === 'object' && typeof (data as Record<string, unknown>).message === 'string'
      ? String((data as Record<string, unknown>).message) : '';
    throw new Error(`主動訊息測試失敗（${res.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`);
  }
  const raw = data as Record<string, unknown>;
  return {
    ok: raw.ok === true,
    decision: asDecision(raw.decision),
    kind: asNonEmptyString(raw.kind),
    draft: asNonEmptyString(raw.draft),
    reason: asNonEmptyString(raw.reason),
    sent: raw.sent === true,
    dryRun: raw.dryRun === true,
  };
}

/**
 * 把一次測試的結果翻成一句人話（畫面顯示用）。Worker 回的擋下原因（例如 quiet_hours_taipei）
 * 是機器字串，這裡翻成她看得懂的說法；模型自己寫的 reason 直接顯示。
 */
export function describeProactiveRunResult(result: LineProactiveRunResult): string {
  if (result.sent) return `已發送到 LINE：${result.draft ?? ''}`;
  const reason = result.reason ?? '';
  if (reason === 'line_disabled') return 'LINE 接入已停用，先啟用再測試';
  if (reason === 'proactive_disabled') return '主動訊息開關是關的，先打開再測試';
  if (reason === 'quiet_hours_taipei') return '現在是安靜時段，他不會發';
  if (reason.startsWith('daily_cap_reached_')) {
    const m = /daily_cap_reached_(\d+)\/(\d+)/.exec(reason);
    return m ? `今天已經發滿 ${m[1]} 則（上限 ${m[2]} 則），要發等明天或調高上限` : '今天已經發滿了';
  }
  if (reason.startsWith('spacing_wait_until_')) return '還沒到下次可發的時間，晚點再試';
  if (reason.startsWith('llm_failed:')) return '模型那邊出錯了，稍後再試一次';
  if (reason === 'decision_parse_failed') return '模型回的決定看不懂，沒發送；再試一次看看';
  if (reason === 'no_character_bound') return '還沒綁角色，先選一個角色';
  if (reason === 'no_snapshot') return '還沒上傳快照，先上傳快照';
  if (reason.startsWith('push_failed:')) {
    const detail = reason.slice('push_failed:'.length).trim().slice(0, 120);
    return `他想發，但沒發出去：${detail || '推播失敗'}`;
  }
  if (result.decision === 'send') return `他想發，但沒發出去：${reason || '原因不明'}`;
  if (!result.ok) return `測試失敗：${reason || '原因不明'}`;
  return `這次他決定不發：${reason || '沒什麼好說的'}`;
}
