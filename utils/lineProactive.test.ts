// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LineChannelConfig } from './lineChannel';

const config: LineChannelConfig = {
  workerUrl: 'https://sullyos-line.example.workers.dev',
  token: 'tok',
  characterId: 'char-1',
  enabled: true,
};

function statusResponse(overrides: Record<string, unknown> = {}): any {
  return {
    ok: true,
    proactive: {
      enabled: false,
      dailyCap: 3,
      nextAllowedAt: 0,
      todaySent: 0,
      nextAllowedAtIso: null,
      taipeiNow: '2026-12-16 06:40',
      quietHours: '0:00–7:00 Asia/Taipei',
      ...overrides,
    },
    limits: { minSpacingMs: 3600000, defaultDailyCap: 3 },
  };
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('fetchLineProactiveStatus', () => {
  it('正規化 GET /proactive-status：開關、上限、今日已發、安靜時段、間隔都讀得到', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => statusResponse({ enabled: false, dailyCap: 3, todaySent: 0 }) })));
    const { fetchLineProactiveStatus } = await import('./lineProactive');
    const status = await fetchLineProactiveStatus(config);
    expect(status).toMatchObject({
      enabled: false,
      dailyCap: 3,
      todaySent: 0,
      nextAllowedAt: 0,
      quietHours: '0:00–7:00 Asia/Taipei',
      minSpacingMs: 3600000,
      defaultDailyCap: 3,
    });
    expect(fetch).toHaveBeenCalledWith(
      'https://sullyos-line.example.workers.dev/proactive-status',
      { headers: { Authorization: 'Bearer tok' } },
    );
  });

  it('連不上／非 200 都回 null、不拋錯；上次已知狀態還讀得到', async () => {
    const { fetchLineProactiveStatus, loadLastKnownLineProactiveStatus } = await import('./lineProactive');
    // 先成功一次，寫下 last-known。
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => statusResponse({ dailyCap: 5 }) })));
    const first = await fetchLineProactiveStatus(config);
    expect(first?.dailyCap).toBe(5);
    expect(loadLastKnownLineProactiveStatus()?.dailyCap).toBe(5);

    // 再來連不上：回 null，last-known 還在。
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect(await fetchLineProactiveStatus(config)).toBeNull();
    expect(loadLastKnownLineProactiveStatus()?.dailyCap).toBe(5);

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, text: async () => '' })));
    expect(await fetchLineProactiveStatus(config)).toBeNull();
  });
});

describe('updateLineProactiveConfig', () => {
  it('POST /proactive-config 帶對 body 與 Bearer 頭；回應缺的欄位沿用上次已知值', async () => {
    const fetchMock = vi.fn()
      // 第一次：先讀一次 status，記住安靜時段與間隔。
      .mockResolvedValueOnce({ ok: true, json: async () => statusResponse({ dailyCap: 3 }) })
      // 第二次：POST 只回 enabled/dailyCap/todaySent/nextAllowedAt，沒有 quietHours。
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, proactive: { enabled: true, dailyCap: 5, nextAllowedAt: 0, todaySent: 1 } }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const { fetchLineProactiveStatus, updateLineProactiveConfig } = await import('./lineProactive');
    const previous = await fetchLineProactiveStatus(config);
    const next = await updateLineProactiveConfig(config, { enabled: true, dailyCap: 5 }, previous);
    expect(next).toMatchObject({ enabled: true, dailyCap: 5, todaySent: 1 });
    // POST 回應沒給的欄位沿用上次已知值，不會變成 null。
    expect(next.quietHours).toBe('0:00–7:00 Asia/Taipei');
    expect(next.minSpacingMs).toBe(3600000);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://sullyos-line.example.workers.dev/proactive-config',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, dailyCap: 5 }),
      },
    );
  });

  it('每日上限只改上限：body 只有 dailyCap；失敗拋錯', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 401, text: async () => 'unauthorized' });
    vi.stubGlobal('fetch', fetchMock);
    const { updateLineProactiveConfig } = await import('./lineProactive');
    await expect(updateLineProactiveConfig(config, { dailyCap: 2 })).rejects.toThrow('401');
    expect(JSON.parse((fetchMock.mock.calls[0][1] as any).body)).toEqual({ dailyCap: 2 });
  });

  it('沒填 Worker 地址／Token 時直接拋錯、不發請求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { updateLineProactiveConfig } = await import('./lineProactive');
    await expect(updateLineProactiveConfig({ ...config, workerUrl: '' }, { dailyCap: 2 })).rejects.toThrow('LINE_WORKER_TOKEN');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('normalizeLineProactiveStatus', () => {
  it('負數上限夾到 0；沒有 proactive 包裝的裸物件也讀得到', async () => {
    const { normalizeLineProactiveStatus } = await import('./lineProactive');
    expect(normalizeLineProactiveStatus({ enabled: true, dailyCap: -4, todaySent: 2 })?.dailyCap).toBe(0);
    expect(normalizeLineProactiveStatus(null)).toBeNull();
    expect(normalizeLineProactiveStatus({})?.enabled).toBe(false);
  });

  it('新版 Worker 的數字安靜時段直接讀；舊版只給字串時從字串解析', async () => {
    const { normalizeLineProactiveStatus } = await import('./lineProactive');
    const fromNumbers = normalizeLineProactiveStatus(statusResponse({ quietStartHour: 22, quietEndHour: 7 }));
    expect(fromNumbers?.quietStartHour).toBe(22);
    expect(fromNumbers?.quietEndHour).toBe(7);
    const fromLabel = normalizeLineProactiveStatus(statusResponse({ quietHours: '22:00–7:00 Asia/Taipei' }));
    expect(fromLabel?.quietStartHour).toBe(22);
    expect(fromLabel?.quietEndHour).toBe(7);
    const fromDefaultLabel = normalizeLineProactiveStatus(statusResponse({}));
    expect(fromDefaultLabel?.quietStartHour).toBe(0);
    expect(fromDefaultLabel?.quietEndHour).toBe(7);
  });
});

describe('安靜時段設定', () => {
  it('POST /proactive-config 帶 quietStartHour/quietEndHour；回應反映新值時 pending 為 false', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          proactive: { enabled: false, dailyCap: 5, nextAllowedAt: 0, todaySent: 0, quietStartHour: 22, quietEndHour: 7, quietHours: '22:00–7:00 Asia/Taipei' },
          limits: { minSpacingMs: 3600000, defaultDailyCap: 3 },
        }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const { updateLineProactiveConfig } = await import('./lineProactive');
    const next = await updateLineProactiveConfig(config, { quietStartHour: 22, quietEndHour: 7 });
    expect(next.quietStartHour).toBe(22);
    expect(next.quietEndHour).toBe(7);
    expect(next.quietHoursPending).toBe(false);
    expect(JSON.parse((fetchMock.mock.calls[0][1] as any).body)).toEqual({ quietStartHour: 22, quietEndHour: 7 });
  });

  it('舊版 Worker：POST 200 但回應仍是舊時段 → quietHoursPending 為 true（不是靜默失敗）', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, proactive: { enabled: false, dailyCap: 3, nextAllowedAt: 0, todaySent: 0, quietHours: '0:00–7:00 Asia/Taipei' } }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const { updateLineProactiveConfig, loadLastKnownLineProactiveStatus } = await import('./lineProactive');
    const next = await updateLineProactiveConfig(config, { quietStartHour: 22, quietEndHour: 7 });
    expect(next.quietStartHour).toBe(0);
    expect(next.quietEndHour).toBe(7);
    expect(next.quietHoursPending).toBe(true);
    // pending 是瞬時驗證結果，不進 last-known：下次讀回來是 false。
    expect(loadLastKnownLineProactiveStatus()?.quietHoursPending).toBe(false);
    expect(loadLastKnownLineProactiveStatus()?.quietStartHour).toBe(0);
  });

  it('不合法的整點（24、-1、1.5）先在本機擋下來、不發請求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { updateLineProactiveConfig } = await import('./lineProactive');
    await expect(updateLineProactiveConfig(config, { quietStartHour: 24 })).rejects.toThrow('0–23');
    await expect(updateLineProactiveConfig(config, { quietEndHour: -1 })).rejects.toThrow('0–23');
    await expect(updateLineProactiveConfig(config, { quietStartHour: 1.5 })).rejects.toThrow('0–23');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('runLineProactiveNow（立即測試）', () => {
  it('POST /proactive-run 帶 force: true 與 Bearer 頭；發送成功回 sent: true 與草稿', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, decision: 'send', kind: 'morning', draft: '早安，今天天氣很好', reason: '早上打個招呼', sent: true, dryRun: false }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { runLineProactiveNow } = await import('./lineProactive');
    const result = await runLineProactiveNow(config);
    expect(result).toMatchObject({ ok: true, decision: 'send', draft: '早安，今天天氣很好', sent: true });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://sullyos-line.example.workers.dev/proactive-run',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      },
    );
  });

  it('502 推播失敗也帶 decision/draft/reason：照樣回結果，不拋錯', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => ({ ok: false, decision: 'send', kind: 'morning', draft: '早安', reason: 'push_failed:X-Line-Retry-Key 參數無效', sent: false, dryRun: false }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { runLineProactiveNow, describeProactiveRunResult } = await import('./lineProactive');
    const result = await runLineProactiveNow(config);
    expect(result.sent).toBe(false);
    expect(describeProactiveRunResult(result)).toContain('沒發出去');
  });

  it('回應完全看不懂（沒有 decision）才拋錯', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ ok: false }) });
    vi.stubGlobal('fetch', fetchMock);
    const { runLineProactiveNow } = await import('./lineProactive');
    await expect(runLineProactiveNow(config)).rejects.toThrow('500');
  });

  it('沒填 Worker 地址／Token 時直接拋錯、不發請求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { runLineProactiveNow } = await import('./lineProactive');
    await expect(runLineProactiveNow({ ...config, workerUrl: '' })).rejects.toThrow('LINE_WORKER_TOKEN');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('describeProactiveRunResult（人話）', () => {
  it('已發送顯示草稿；安靜時段／發滿／模型決定不發各有說法', async () => {
    const { describeProactiveRunResult } = await import('./lineProactive');
    const base = { ok: true, kind: 'morning', draft: null, dryRun: false } as const;
    expect(describeProactiveRunResult({ ...base, decision: 'send', draft: '早安', reason: '早上打個招呼', sent: true }))
      .toBe('已發送到 LINE：早安');
    expect(describeProactiveRunResult({ ...base, decision: 'skip', reason: 'quiet_hours_taipei', sent: false }))
      .toBe('現在是安靜時段，他不會發');
    expect(describeProactiveRunResult({ ...base, decision: 'skip', reason: 'daily_cap_reached_5/5', sent: false }))
      .toContain('發滿 5 則');
    expect(describeProactiveRunResult({ ...base, decision: 'wait', reason: '現在沒什麼特別的事想說', sent: false }))
      .toBe('這次他決定不發：現在沒什麼特別的事想說');
  });
});

describe('LINE 主動訊息發送間隔', () => {
  it('新版生效值優先於舊 limits，並可從快取讀回', async () => {
    const { fetchLineProactiveStatus, loadLastKnownLineProactiveStatus } = await import('./lineProactive');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok:true, json:async () => statusResponse({minSpacingMs:86400000}) })));
    expect((await fetchLineProactiveStatus(config))?.minSpacingMs).toBe(86400000);
    expect(loadLastKnownLineProactiveStatus()?.minSpacingMs).toBe(86400000);
  });

  it('拒絕非半小時刻度、超界和非有限值，不發請求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { updateLineProactiveConfig } = await import('./lineProactive');
    for (const minSpacingMs of [0, 900000, 2700000, 88200000, Infinity, NaN]) {
      await expect(updateLineProactiveConfig(config, {minSpacingMs})).rejects.toThrow('0.5–24 小時');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
