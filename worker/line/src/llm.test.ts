// worker/line/src/llm.test.ts
// 對話請求體（buildDialogueRequestBase 同款取值）與輸出標籤過濾。
import { describe, expect, it } from 'vitest';
import { buildDialogueRequestBody, callConfiguredChat, LlmError, stripModelControlTags } from './llm';

describe('buildDialogueRequestBody', () => {
  it('取快照 dialogueApi 的 model / temperature / maxTokens，stream 固定 false', () => {
    const body = buildDialogueRequestBody(
      { baseUrl: 'https://juziqishui.org/v1beta', model: '[薄荷奶绿] gemini-3.1-pro-preview', temperature: 0.9, maxTokens: 4000 },
      false,
      [{ role: 'system', content: 'hi' }],
    );
    expect(body.model).toBe('[薄荷奶绿] gemini-3.1-pro-preview');
    expect(body.temperature).toBe(0.9);
    expect(body.max_tokens).toBe(4000);
    expect(body.stream).toBe(false);
    expect(body.messages).toEqual([{ role: 'system', content: 'hi' }]);
  });

  it('缺省值：temperature 0.85、maxTokens 8000、model 留空', () => {
    const body = buildDialogueRequestBody(undefined, false, []);
    expect(body.temperature).toBe(0.85);
    expect(body.max_tokens).toBe(8000);
    expect(body.model).toBe('');
  });

  it('gemini 不帶思考參數；claude 系＋開思考才帶', () => {
    const gemini = buildDialogueRequestBody({ model: 'gemini-3.1-pro-preview' }, true, []);
    expect(gemini.extraBody).toBeUndefined();
    expect(gemini.temperature).toBe(0.85);
    const claude = buildDialogueRequestBody({ model: 'claude-sonnet-4-5', maxTokens: 8000 }, true, []);
    expect(claude.model).toBe('claude-sonnet-4-5-thinking');
    expect(claude.temperature).toBeUndefined();
    expect((claude.extraBody as { thinking: { budget_tokens: number } }).thinking.budget_tokens).toBe(4000);
  });
});

describe('stripModelControlTags', () => {
  it('去掉 [[...]] 資料標籤，保留正文', () => {
    expect(stripModelControlTags('好啊 [[RECALL]] 明天見 [[MUSIC_ACTION:join]]')).toBe('好啊  明天見');
    expect(stripModelControlTags('沒標籤的正文')).toBe('沒標籤的正文');
    expect(stripModelControlTags('[[SEARCH:xxx]]只有標籤')).toBe('只有標籤');
    // T-01-1：只在呼叫方要時留原生 ADD_EVENT 標籤，其他標籤照剝。
    const tagged = '好 [[ACTION:ADD_EVENT | 看海 | 2027-01-09]] [[RECALL]]';
    expect(stripModelControlTags(tagged)).toBe('好');
    expect(stripModelControlTags(tagged, true)).toBe('好 [[ACTION:ADD_EVENT | 看海 | 2027-01-09]]');
  });

  it('T-01-2：1 對 1 留日記與音樂標籤給後面剝；不留時日記整段連正文拿掉', () => {
    const diary = '晚安\n[[DIARY_START: 海邊 | 開心]]\n今天很好\n[[DIARY_END]]';
    expect(stripModelControlTags(diary)).toBe('晚安');
    expect(stripModelControlTags(diary, true)).toBe(diary);
    expect(stripModelControlTags('好 [[MUSIC_ACTION:add]]', true)).toBe('好 [[MUSIC_ACTION:add]]');
    expect(stripModelControlTags('好 [[LINE_NATIVE_ACTIONS:[]]]', true)).not.toContain('LINE_NATIVE_ACTIONS');
  });
});

describe('callConfiguredChat 端點', () => {
  const body = buildDialogueRequestBody({ model: 'gemini-3.1-pro-preview' }, false, [{ role: 'user', content: '嗨' }]);

  it('uses explicit profile path and blocks credentialed redirects', async () => {
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://provider.example/v1/chat/completions');
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-provider-key');
      return Response.json({ choices: [{ message: { content: 'ok' } }] });
    }) as typeof fetch;
    await callConfiguredChat({apiKey:'fixture-provider-key',baseUrl:'https://provider.example/v1',model:body.model}, body, fetchFn, {retryDelays:[]});
  });
});

describe('callConfiguredChat 重試', () => {
  const body = buildDialogueRequestBody({ model: 'gemini-3.1-pro-preview' }, false, [{ role: 'user', content: '嗨' }]);
  const env = { apiKey:'fixture-provider-key', baseUrl:'https://provider.example/v1', model:body.model };

  it('500 兩次後成功：重試 2 次拿到回覆', async () => {
    let n = 0;
    const fetchFn = (async () => {
      n += 1;
      if (n <= 2) return new Response('err', { status: 500 });
      return Response.json({ choices: [{ message: { content: '回來了' } }] });
    }) as typeof fetch;
    const result = await callConfiguredChat(env, body, fetchFn, { retryDelays: [0, 0] });
    expect(result.text).toBe('回來了');
    expect(result.attempts).toBe(3);
  });

  it('500 三次：拋 server，不回罐頭訊息', async () => {
    const fetchFn = (async () => new Response('err', { status: 500 })) as typeof fetch;
    await expect(callConfiguredChat(env, body, fetchFn, { retryDelays: [0, 0] })).rejects.toMatchObject({ kind: 'server' });
  });

  it('401 不重試：只打一次', async () => {
    let n = 0;
    const fetchFn = (async () => {
      n += 1;
      return new Response('bad', { status: 401 });
    }) as typeof fetch;
    await expect(callConfiguredChat(env, body, fetchFn, { retryDelays: [0, 0] })).rejects.toBeInstanceOf(LlmError);
    expect(n).toBe(1);
  });

  it('does not echo upstream body, including when it repeats a credential', async () => {
    const fetchFn = (async () => new Response('fixture-provider-key', {status:401})) as typeof fetch;
    await expect(callConfiguredChat(env, body, fetchFn, {retryDelays:[]})).rejects.toMatchObject({message:'line_provider_auth_failed'});
    const echo = (async () => Response.json({choices:[{message:{content:'fixture-provider-key'}}]})) as typeof fetch;
    await expect(callConfiguredChat(env, body, echo, {retryDelays:[]})).rejects.toMatchObject({message:'line_provider_sensitive_output'});
  });
});
