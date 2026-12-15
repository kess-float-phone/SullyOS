// worker/line/src/line-protocol.test.ts
// 驗簽／解析／白名單／切分測試：由小手機 harness/test-line-protocol.mjs 移植，
// 加 L3（帶空白／鍵順序不同的 JSON 仍通過——證明驗簽用原始 body）。
import { describe, expect, it } from 'vitest';
import {
  buildPushPayload,
  buildReplyPayload,
  isLineSenderAllowed,
  parseLineWebhookBody,
  shouldAutoLockOwner,
  shouldUseReplyApi,
  splitLineTextMessages,
  verifyLineSignature,
} from './line-protocol';

const OFFICIAL_BODY = '{"destination":"U8e742f61d673b39c7fff3cecb7536ef0","events":[]}';
const OFFICIAL_SECRET = '8c570fa6dd201bb328f1c1eac23a96d8';
const OFFICIAL_SIGNATURE = 'GhRKmvmHys4Pi8DxkF4+EayaH0OqtJtaZxgTD9fMDLs=';

describe('verifyLineSignature', () => {
  it('官方測試向量：空事件 webhook 探測簽名通過', async () => {
    expect(await verifyLineSignature(OFFICIAL_BODY, OFFICIAL_SECRET, OFFICIAL_SIGNATURE)).toBe(true);
  });

  it('竄改 body／錯 secret／錯簽名／空簽名皆失敗', async () => {
    expect(await verifyLineSignature(`${OFFICIAL_BODY} `, OFFICIAL_SECRET, OFFICIAL_SIGNATURE)).toBe(false);
    expect(await verifyLineSignature(OFFICIAL_BODY, 'wrong-secret', OFFICIAL_SIGNATURE)).toBe(false);
    expect(await verifyLineSignature(OFFICIAL_BODY, OFFICIAL_SECRET, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')).toBe(false);
    expect(await verifyLineSignature(OFFICIAL_BODY, OFFICIAL_SECRET, '')).toBe(false);
    expect(await verifyLineSignature(OFFICIAL_BODY, '', OFFICIAL_SIGNATURE)).toBe(false);
  });

  it('L3：帶空白／鍵順序不同的 JSON，用原始 body 算仍通過', async () => {
    // 同一份事件、不同排版：簽名是對「收到的原始位元組」算的，
    // 只要簽名是按這份原始 body 簽的就該通過（證明沒用重排後的 JSON 算）。
    const pretty = '{\n  "events": [],\n  "destination": "U8e742f61d673b39c7fff3cecb7536ef0"\n}';
    const key = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(OFFICIAL_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(pretty));
    const bytes = new Uint8Array(mac);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    const signature = btoa(binary);
    expect(await verifyLineSignature(pretty, OFFICIAL_SECRET, signature)).toBe(true);
    // 同一份內容重排後再算，簽名就對不上——這正是 L3 要防的錯誤做法。
    expect(await verifyLineSignature(OFFICIAL_BODY, OFFICIAL_SECRET, signature)).toBe(false);
  });
});

const baseEvent = {
  type: 'message',
  mode: 'active',
  timestamp: 1700000000000,
  source: { type: 'user', userId: 'U111' },
  replyToken: 'reply-token-1',
  webhookEventId: 'ev-1',
  message: { id: 'm1', type: 'text', text: '你好', markAsReadToken: 'read-token-1' },
};

describe('parseLineWebhookBody', () => {
  it('文字訊息事件', () => {
    const { events } = parseLineWebhookBody({ destination: 'Uxxx', events: [baseEvent] });
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('message');
    expect(events[0].userId).toBe('U111');
    expect(events[0].targetId).toBe('U111');
    expect(events[0].text).toBe('你好');
    expect(events[0].replyToken).toBe('reply-token-1');
    // 已讀 token 從 message.markAsReadToken 解析（新版 /v2/bot/chat/markAsRead 用）。
    expect(events[0].markAsReadToken).toBe('read-token-1');
  });

  it('follow 事件進佇列、其他事件標 ignore、壞 JSON 回空', () => {
    const follow = { type: 'follow', timestamp: 1700000000000, source: { type: 'user', userId: 'U222' }, replyToken: 'rt-follow', webhookEventId: 'ev-2' };
    const postback = { type: 'postback', timestamp: 1700000000000, source: { type: 'user', userId: 'U111' }, webhookEventId: 'ev-3' };
    const { events } = parseLineWebhookBody({ events: [follow, postback] });
    expect(events).toHaveLength(2);
    expect(events[0].kind).toBe('follow');
    expect(events[1].kind).toBe('ignore');
    expect(parseLineWebhookBody(null).events).toEqual([]);
    expect(parseLineWebhookBody({ events: 'not-an-array' }).events).toEqual([]);
  });

  it('非文字訊息轉佔位描述、群組目標取 groupId', () => {
    const image = { ...baseEvent, webhookEventId: 'ev-4', message: { id: 'm2', type: 'image' } };
    const group = { ...baseEvent, webhookEventId: 'ev-5', source: { type: 'group', userId: 'U111', groupId: 'C999' } };
    const { events } = parseLineWebhookBody({ events: [image, group] });
    expect(events[0].text).toBe('[對方發來一張圖片]');
    expect(events[0].kind).toBe('message');
    expect(events[1].targetId).toBe('C999');
    expect(events[1].userId).toBe('U111');
  });

  it('空文字訊息不進佇列', () => {
    const empty = { ...baseEvent, webhookEventId: 'ev-6', message: { id: 'm3', type: 'text', text: '   ' } };
    const { events } = parseLineWebhookBody({ events: [empty] });
    expect(events).toHaveLength(0);
  });
});

describe('whitelist', () => {
  it('擁有者／白名單放行、未鎖定放行＋鎖定、其他人擋下、環境擁有者優先', () => {
    const locked = { ownerUserId: 'U111', whitelist: ['U333'] };
    expect(isLineSenderAllowed('U111', locked)).toBe(true);
    expect(isLineSenderAllowed('U333', locked)).toBe(true);
    expect(isLineSenderAllowed('U999', locked)).toBe(false);
    const unlocked = { ownerUserId: null, whitelist: [] };
    expect(isLineSenderAllowed('U999', unlocked)).toBe(true);
    expect(shouldAutoLockOwner(unlocked)).toBe(true);
    expect(shouldAutoLockOwner(locked)).toBe(false);
    expect(shouldAutoLockOwner(unlocked, 'U555')).toBe(false);
    expect(isLineSenderAllowed('U999', unlocked, 'U555')).toBe(false);
    expect(isLineSenderAllowed('U555', unlocked, 'U555')).toBe(true);
  });
});

describe('shouldUseReplyApi', () => {
  it('45 秒內＋有 token 才走 Reply', () => {
    expect(shouldUseReplyApi(0, true)).toBe(true);
    expect(shouldUseReplyApi(45_000, true)).toBe(true);
    expect(shouldUseReplyApi(45_001, true)).toBe(false);
    expect(shouldUseReplyApi(1000, false)).toBe(false);
  });
});

describe('splitLineTextMessages', () => {
  it('短句一則、5001 字切兩則、超過 5 則截斷並加省略號、空字串略過', () => {
    expect(splitLineTextMessages(['你好'])).toEqual([{ type: 'text', text: '你好' }]);
    const two = splitLineTextMessages(['a'.repeat(5001)]);
    expect(two).toHaveLength(2);
    expect(two[0].text.length).toBe(5000);
    expect(two[1].text.length).toBe(1);
    const many = splitLineTextMessages(['x'.repeat(100), 'y'.repeat(100), 'z'.repeat(100), 'a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100)]);
    expect(many).toHaveLength(5);
    expect(many[4].text.endsWith('……（後面還有，太長了先說到這裡）')).toBe(true);
    expect(splitLineTextMessages(['', '   '])).toEqual([]);
  });

  it('不拆代理對（emoji 不會被切成半個）', () => {
    const text = 'a'.repeat(4999) + '😀' + 'b'.repeat(10);
    const parts = splitLineTextMessages([text]);
    expect([...parts[0].text].length).toBe(5000);
    expect(parts[0].text.endsWith('😀')).toBe(true);
    expect(parts[1].text.startsWith('b')).toBe(true);
  });
});

describe('payloads', () => {
  it('reply／push 形狀', () => {
    expect(buildReplyPayload('rt', [{ type: 'text', text: 'hi' }])).toEqual({
      replyToken: 'rt',
      messages: [{ type: 'text', text: 'hi' }],
    });
    expect(buildPushPayload('U111', [{ type: 'text', text: 'hi' }])).toEqual({
      to: 'U111',
      messages: [{ type: 'text', text: 'hi' }],
    });
  });
});
