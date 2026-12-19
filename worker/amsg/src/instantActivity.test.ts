import { describe, expect, it } from 'vitest';
import { ACTIVITY_TTL_MS, type ActivityFact } from '../../line/src/activity-timeline';
import { guardInstantActivityPayload, readInstantActivityFacts, renderInstantActivities } from './instantActivity';

const now = Date.UTC(2026, 11, 16, 12);
const facts: ActivityFact[] = [
  { kind: 'shower', origin: 'line_dm', at: now - 1_000 },
  { kind: 'retest_report', origin: 'line_group', at: now - 60_000 },
];
const heading = '【角色活動時間線，生成正文前先對照】';
const old = { role: 'system', content: `${heading}\n舊內容` };
const user = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] };

describe('cloud Instant Activity', () => {
  it('validates and projects task facts, replacing compatible prompt row once', () => {
    const parsed = readInstantActivityFacts([
      { ...facts[0], raw: 'private transcript', token: 'credential' }, facts[1],
      { ...facts[0], at: now + 1 }, { ...facts[0], at: now - ACTIVITY_TTL_MS },
      { ...facts[0], origin: 'unrecognized' }, { ...facts[0], kind: 'other' },
    ], now);
    expect(parsed).toEqual(facts);
    const plan = renderInstantActivities([old, old, user], parsed!, now, 'Asia/Taipei', 2);
    expect(plan.insertion).toBe(1);
    expect(plan.messages[1]).toBe(user);
    expect(plan.messages[0].content).toContain(heading);
    expect(plan.messages[0].content).toContain('本輪不要寫「還沒看、先看眼或正要開始看同一份復測報告」');
    expect(plan.messages[0].content).not.toMatch(/舊內容|private transcript|credential/);
    expect(renderInstantActivities([old, user], [], now, 'Asia/Taipei', 1)).toEqual({ messages: [user], insertion: 0 });
    expect(renderInstantActivities([user], facts, now, 'Asia/Taipei', 1).messages[1]).toBe(user);
  });

  it('guards both disputed claims on durable reply, SAR surface and banner without changing directives', () => {
    const body = '剛洗完熱水澡出來。我先看眼手邊的復測報告。聽你說。';
    const directives = [{ type: 'stub' }];
    const payload = guardInstantActivityPayload({
      message: body, notification: { title: '角色', body },
      metadata: { directives, amsgSarSurface: { version: 1, surface: body }, amsgActivityKinds: ['meeting'] },
    }, facts, now);
    expect(payload).toEqual({
      message: '聽你說。', notification: { title: '角色', body: '聽你說。' },
      metadata: { directives, amsgSarSurface: { version: 1, surface: '聽你說。' } },
    });
  });

  it('attests actual completed final text only, with legacy output transparent except forged attestations', () => {
    expect(guardInstantActivityPayload({ message: '剛跑完步。' }, facts, now).metadata)
      .toEqual({ amsgActivityKinds: ['exercise'] });
    expect(guardInstantActivityPayload({ message: '剛跑完步。', metadata: { amsgSarSurface: { surface: '我來了。' } } }, facts, now).metadata)
      .not.toHaveProperty('amsgActivityKinds');
    expect(guardInstantActivityPayload({
      message: '剛洗完澡。', metadata: { amsgActivityKinds: ['shower'], keep: true },
    }, undefined, now)).toEqual({ message: '剛洗完澡。', metadata: { keep: true } });
  });
});

describe('T-57 instant starting attestation', () => {
  it('attests a starting claim, strips forged ones, and filters by the SAR surface', () => {
    expect(guardInstantActivityPayload(
      { message: '我先去洗澡。', metadata: { amsgActivityStartingKinds: ['meeting'] } }, [], now,
    ).metadata).toEqual({ amsgActivityStartingKinds: ['shower'] });
    expect(guardInstantActivityPayload({
      message: '我先去洗澡。',
      metadata: { amsgSarSurface: { surface: '我來了。' } },
    }, [], now).metadata).not.toHaveProperty('amsgActivityStartingKinds');
    // 同一則也說做完：只背書完成。
    expect(guardInstantActivityPayload(
      { message: '我先去吃飯。吃完飯了。' }, [], now,
    ).metadata).toEqual({ amsgActivityKinds: ['meal'] });
    expect(guardInstantActivityPayload(
      { message: '我先去洗澡。', metadata: { amsgActivityStartingKinds: ['shower'], keep: true } },
      undefined, now,
    )).toEqual({ message: '我先去洗澡。', metadata: { keep: true } });
  });
});

describe('T-56 in-progress activity in a cloud instant turn', () => {
  it('carries the starting phase into the prompt row', () => {
    const going = { kind: 'shower', origin: 'line_dm', at: now - 60_000, phase: 'starting', until: now + 20 * 60_000 };
    const parsed = readInstantActivityFacts([going, { ...going, until: 'later' }], now);
    expect(parsed).toEqual([going, { kind: 'shower', origin: 'line_dm', at: now - 60_000 }]);
    const row = renderInstantActivities([user], parsed!.slice(0, 1), now, 'Asia/Taipei', 0).messages
      .find(m => m.role === 'system');
    expect(String(row?.content)).toContain('你現在還在洗澡');
  });
});
