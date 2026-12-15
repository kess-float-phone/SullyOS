// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  LINE_PUSH_MAX_CHARS,
  buildLineSendToolSpec,
  isLinePushAvailable,
  LinePushError,
  maskLineSendCommandForPreview,
  parseLineSendCommand,
  sendLinePush,
} from './linePush';
import type { LineChannelConfig } from './lineChannel';

const config: LineChannelConfig = {
  workerUrl: 'https://sullyos-line.example.workers.dev',
  token: 'tok',
  characterId: 'char-1',
  enabled: true,
};

describe('parseLineSendCommand', () => {
  it('整則回覆就是 line_send 指令時解析出 text', () => {
    expect(parseLineSendCommand('{"tool": "line_send", "text": "晚安，記得喝水"}')).toBe('晚安，記得喝水');
    expect(parseLineSendCommand('```json\n{"tool": "line_send", "text": "晚安"}\n```')).toBe('晚安');
    expect(parseLineSendCommand('  {"tool":"line_send","text":"好"}  ')).toBe('好');
  });

  it('指令外還有別的話、或不是 line_send、或 text 為空／超長 → 不算指令', () => {
    expect(parseLineSendCommand('好，我幫你發：{"tool": "line_send", "text": "晚安"}')).toBeNull();
    expect(parseLineSendCommand('{"tool": "line_send", "text": "晚安"} 收到')).toBeNull();
    expect(parseLineSendCommand('{"tool": "other_tool", "text": "晚安"}')).toBeNull();
    expect(parseLineSendCommand('{"tool": "line_send", "text": "   "}')).toBeNull();
    expect(parseLineSendCommand('{"tool": "line_send"}')).toBeNull();
    expect(parseLineSendCommand('{"tool": "line_send", "text": "晚安"')).toBeNull();
    expect(parseLineSendCommand('晚安')).toBeNull();
    expect(parseLineSendCommand('')).toBeNull();
    expect(parseLineSendCommand(JSON.stringify({ tool: 'line_send', text: 'a'.repeat(LINE_PUSH_MAX_CHARS + 1) }))).toBeNull();
    expect(parseLineSendCommand(JSON.stringify({ tool: 'line_send', text: 'a'.repeat(LINE_PUSH_MAX_CHARS) }))).toBe('a'.repeat(LINE_PUSH_MAX_CHARS));
  });
});

describe('maskLineSendCommandForPreview', () => {
  it('完整的指令從 { 截掉；指令前的一般文字保留', () => {
    expect(maskLineSendCommandForPreview('{"tool": "line_send", "text": "晚安"}')).toBe('');
    expect(maskLineSendCommandForPreview('好，我幫你發{"tool": "line_send", "text": "晚安"}')).toBe('好，我幫你發');
  });

  it('還在寫的指令（沒寫完的 JSON）也扣住；一般文字不動', () => {
    expect(maskLineSendCommandForPreview('{"tool": "line_send", "text": "晚')).toBe('');
    expect(maskLineSendCommandForPreview('{"tool": "line_s')).toBe('');
    expect(maskLineSendCommandForPreview('{"tool": "')).toBe('');
    expect(maskLineSendCommandForPreview('今天天氣很好')).toBe('今天天氣很好');
    expect(maskLineSendCommandForPreview('{"tool": "other_tool"}')).toBe('{"tool": "other_tool"}');
  });
});

describe('isLinePushAvailable', () => {
  it('地址＋Token＋開關都齊才提供工具', () => {
    expect(isLinePushAvailable(config)).toBe(true);
    expect(isLinePushAvailable({ ...config, enabled: false })).toBe(false);
    expect(isLinePushAvailable({ ...config, workerUrl: '' })).toBe(false);
    expect(isLinePushAvailable({ ...config, token: '' })).toBe(false);
  });
});

describe('sendLinePush', () => {
  it('成功時 POST /line-push 帶 text＋idempotencyKey＋Bearer 頭，回 messageId', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, messageId: 'lp_123' }) }));
    const result = await sendLinePush(config, '晚安', 'lp-app-char-1-123', fetchMock as unknown as typeof fetch);
    expect(result).toEqual({ messageId: 'lp_123' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://sullyos-line.example.workers.dev/line-push',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '晚安', idempotencyKey: 'lp-app-char-1-123' }),
      },
    );
  });

  it('404 = Worker 還沒這條路由 → worker_outdated（呼叫方顯示「Worker 需要更新」）', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ ok: false }) }));
    const error = await sendLinePush(config, '晚安', undefined, fetchMock as unknown as typeof fetch).catch(e => e);
    expect(error).toBeInstanceOf(LinePushError);
    expect((error as LinePushError).code).toBe('worker_outdated');
  });

  it('429 帶 retryAfterMs；400 no_owner_bound；連不上是 unreachable；空字／超長先在本機擋下', async () => {
    const rateLimited = vi.fn(async () => ({
      ok: false, status: 429,
      json: async () => ({ ok: false, error: { code: 'rate_limited', message: '太頻繁了，每分鐘最多發 1 則', retryAfterMs: 45000 } }),
    }));
    const rateError = await sendLinePush(config, '晚安', undefined, rateLimited as unknown as typeof fetch).catch(e => e);
    expect((rateError as LinePushError).code).toBe('rate_limited');
    expect((rateError as LinePushError).retryAfterMs).toBe(45000);

    const noOwner = vi.fn(async () => ({
      ok: false, status: 400,
      json: async () => ({ ok: false, error: { code: 'no_owner_bound', message: '尚未鎖定擁有者' } }),
    }));
    const ownerError = await sendLinePush(config, '晚安', undefined, noOwner as unknown as typeof fetch).catch(e => e);
    expect((ownerError as LinePushError).code).toBe('no_owner');

    const down = vi.fn(async () => { throw new Error('down'); });
    const downError = await sendLinePush(config, '晚安', undefined, down as unknown as typeof fetch).catch(e => e);
    expect((downError as LinePushError).code).toBe('unreachable');

    const neverCalled = vi.fn();
    await expect(sendLinePush(config, '   ', undefined, neverCalled as unknown as typeof fetch)).rejects.toMatchObject({ code: 'bad_text' });
    await expect(sendLinePush(config, 'a'.repeat(LINE_PUSH_MAX_CHARS + 1), undefined, neverCalled as unknown as typeof fetch)).rejects.toMatchObject({ code: 'bad_text' });
    expect(neverCalled).not.toHaveBeenCalled();
  });
});

describe('buildLineSendToolSpec', () => {
  it('工具說明包含 line_send 格式與「只有她明確要求才用」的限制', () => {
    const spec = buildLineSendToolSpec();
    expect(spec).toContain('{"tool": "line_send", "text": "要发的内容"}');
    expect(spec).toContain('明确');
    expect(spec).toContain('1000');
  });
});
