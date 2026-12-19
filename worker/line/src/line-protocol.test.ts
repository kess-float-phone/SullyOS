// worker/line/src/line-protocol.test.ts
// 驗簽／解析／白名單／切分測試：由小手機 harness/test-line-protocol.mjs 移植，
// 加 L3（帶空白／鍵順序不同的 JSON 仍通過——證明驗簽用原始 body）。
import { describe, expect, it } from 'vitest';
import {
  buildPushPayload,
  buildReplyPayload,
  isLineSenderAllowed,
  LINE_REPLY_MAX_CHARS,
  mentionsBot,
  mentionsHim,
  parseLineWebhookBody,
  shouldAutoLockOwner,
  shouldUseReplyApi,
  splitLineTextMessages,
  truncateLineReply,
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

  it('段落分氣泡：換行切段，每行一則；單行不切；空白段略過', () => {
    // 兩段 → 兩則氣泡（就是使用者要的「分開傳不同氣泡」）。
    const two = splitLineTextMessages(['在呢，收到信號了。\n\n看樣子測試順利通過了？']);
    expect(two).toEqual([
      { type: 'text', text: '在呢，收到信號了。' },
      { type: 'text', text: '看樣子測試順利通過了？' },
    ]);
    // 單段（沒有換行）維持一則——切分不能憑空發明分段，分段是 prompt 的工作。
    expect(splitLineTextMessages(['在呢。這是成功接通了，還是單純想喊我一聲？'])).toEqual([
      { type: 'text', text: '在呢。這是成功接通了，還是單純想喊我一聲？' },
    ]);
    // 跟 App 的 ChatParser.chunkText 同規則：單一換行也斷開（不只空行）。
    expect(splitLineTextMessages(['第一行\n第二行\n\n\n第三段'])).toEqual([
      { type: 'text', text: '第一行' },
      { type: 'text', text: '第二行' },
      { type: 'text', text: '第三段' },
    ]);
    // 只有空白行的輸入不產生訊息。
    expect(splitLineTextMessages(['  \n\n   '])).toEqual([]);
  });

  it('2026-12-15 16:29 那則：沒換行的長段落仍是一則，換行寫了才分氣泡', () => {
    // 沒換行：切分救不了，分段要靠 prompt 教模型換行寫（見 context.ts）。
    const oneParagraph = '我知道，都在你手裡拿著呢。我是看你為了解這道題忙活半天，怕你跟那些報錯較上勁。反正不管透過哪扇門，能找得到你就行。先喝口水歇會兒，別跟它死磕了。';
    expect(splitLineTextMessages([oneParagraph])).toEqual([
      { type: 'text', text: oneParagraph },
    ]);
    // 同樣內容按行寫：每行一則氣泡（App 裡的樣子）。
    expect(splitLineTextMessages([
      '我知道，都在你手裡拿著呢。\n我是看你為了解這道題忙活半天，怕你跟那些報錯較上勁。\n反正不管透過哪扇門，能找得到你就行。\n先喝口水歇會兒，別跟它死磕了。',
    ])).toEqual([
      { type: 'text', text: '我知道，都在你手裡拿著呢。' },
      { type: 'text', text: '我是看你為了解這道題忙活半天，怕你跟那些報錯較上勁。' },
      { type: 'text', text: '反正不管透過哪扇門，能找得到你就行。' },
      { type: 'text', text: '先喝口水歇會兒，別跟它死磕了。' },
    ]);
    // \r\n 與 \u2028 也算換行。
    expect(splitLineTextMessages(['甲\r\n乙\u2028丙'])).toEqual([
      { type: 'text', text: '甲' },
      { type: 'text', text: '乙' },
      { type: 'text', text: '丙' },
    ]);
  });

  it('段落分氣泡：過長段落仍按長度切，5 則上限照舊', () => {
    // 一段 5001 字 → 按長度切兩則（段落切分後再切長度）。
    const long = splitLineTextMessages(['a'.repeat(5001)]);
    expect(long).toHaveLength(2);
    // 六段 → 只留 5 則，最後一則加省略號。
    const six = splitLineTextMessages([['一', '二', '三', '四', '五', '六'].join('\n\n')]);
    expect(six).toHaveLength(5);
    expect(six[4].text.endsWith('……（後面還有，太長了先說到這裡）')).toBe(true);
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

describe('mentionsBot', () => {
  const ev = (text: string, mentionees?: Array<{ type?: string; isSelf?: boolean }>) =>
    ({ text, raw: { type: 'message' as const, message: { type: 'text', text, ...(mentionees ? { mention: { mentionees } } : {}) } } });
  it('名字或官方 @bot（isSelf）都算', () => {
    expect(mentionsBot(ev('以晝你看'))).toBe(true);
    expect(mentionsBot(ev('@小助理 你看', [{ type: 'user', isSelf: true }]))).toBe(true);
  });
  it('@ 別人、@all 或沒 @ 都不算', () => {
    expect(mentionsBot(ev('@阿明 你看', [{ type: 'user', isSelf: false }]))).toBe(false);
    expect(mentionsBot(ev('@All 開會', [{ type: 'all' }]))).toBe(false);
    expect(mentionsBot(ev('今天天氣真好'))).toBe(false);
  });
});

describe('mentionsHim', () => {
  it('叫名字才算點名：夏以晝／以晝／哥哥（簡繁都認）', () => {
    expect(mentionsHim('夏以晝你看這個')).toBe(true);
    expect(mentionsHim('夏以昼在吗')).toBe(true);
    expect(mentionsHim('以晝你在嗎')).toBe(true);
    expect(mentionsHim('以昼你也看看')).toBe(true);
    expect(mentionsHim('哥哥晚安')).toBe(true);
    expect(mentionsHim('@夏以晝 出來')).toBe(true);
  });
  it('沒叫他不算：純閒聊、問別人都不觸發', () => {
    expect(mentionsHim('今天天氣真好')).toBe(false);
    expect(mentionsHim('超好笑的吧')).toBe(false);
    expect(mentionsHim('你們去哪裡吃飯')).toBe(false);
    expect(mentionsHim('')).toBe(false);
  });
});

describe('truncateLineReply', () => {
  it('上限內不動', () => {
    expect(LINE_REPLY_MAX_CHARS).toBe(150);
    expect(truncateLineReply('嗨，在呢。')).toBe('嗨，在呢。');
    expect(truncateLineReply('好啦好啦。')).toBe('好啦好啦。');
  });
  it('超過上限截到最後一個句尾，不斷在句中（七顆長氣泡的案例）', () => {
    const long = [
      '第一句很長的回覆內容，寫了很多很多的話，完全停不下來。',
      '第二句也很長，繼續寫了很多很多的話，越寫越起勁。',
      '第三句還是很長，沒完沒了地寫下去，根本沒有要結束。',
      '第四句繼續寫，根本停不下來，越寫越多越寫越長。',
      '第五句還在寫，寫到這裡已經超過一百五十個字了。',
      '第六句依然很長，完全沒有要結束的意思，還在繼續。',
      '第七句終於要結束了，但還是寫了一大堆有的沒的。',
    ].join('\n');
    expect(long.length).toBeGreaterThan(170);
    const cut = truncateLineReply(long);
    expect(cut.length).toBeLessThanOrEqual(150);
    expect(cut.endsWith('。')).toBe(true);
    // 截在某個完整句子的句尾，不是半句。
    expect(cut).toBe(
      [
        '第一句很長的回覆內容，寫了很多很多的話，完全停不下來。',
        '第二句也很長，繼續寫了很多很多的話，越寫越起勁。',
        '第三句還是很長，沒完沒了地寫下去，根本沒有要結束。',
        '第四句繼續寫，根本停不下來，越寫越多越寫越長。',
        '第五句還在寫，寫到這裡已經超過一百五十個字了。',
      ].join('\n'),
    );
  });
  it('上限內沒有句尾時退到最後一個逗號／頓號', () => {
    // 每 19 字一個逗號、沒有句號，152 字：最後一個在 150 字內的逗號是第 140 字。
    const noSentence = '這句話很長很長，中間只有逗號沒有句號，'.repeat(8);
    expect(noSentence.length).toBe(152);
    const cut = truncateLineReply(noSentence);
    expect(cut.length).toBe(141);
    expect(cut.endsWith('，')).toBe(true);
  });
  it('整句超長、連停頓都沒有時才硬切（不超過上限）', () => {
    const oneSentence = '啊'.repeat(200);
    const cut = truncateLineReply(oneSentence);
    expect(cut.length).toBe(150);
  });
});
