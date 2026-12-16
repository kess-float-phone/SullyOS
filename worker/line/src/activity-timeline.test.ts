import { describe, expect, it } from 'vitest';
import { buildActivityPrompt, detectActivityClaims, guardActivityReply, type ActivityFact } from './activity-timeline';

const now = Date.parse('2026-12-16T11:19:00+08:00');
const facts: ActivityFact[] = [
  { kind: 'shower', origin: 'line_dm', at: now - 21 * 60_000 },
  { kind: 'retest_report', origin: 'app_private', at: now - 14 * 60_000 },
];

describe('typed role activities', () => {
  it('normalizes the two observed cases without storing raw prose', () => {
    expect(detectActivityClaims('我剛沖完澡出來。')).toEqual([{ kind: 'shower', phase: 'complete' }]);
    expect(detectActivityClaims('復測報告也看完了。')).toEqual([{ kind: 'retest_report', phase: 'complete' }]);
    expect(detectActivityClaims('我先看眼手邊的復測報告。')).toEqual([{ kind: 'retest_report', phase: 'starting' }]);
  });

  it('blocks repeated claims in App, LINE and the future Threads adapter shared guard', () => {
    const reply = guardActivityReply('剛洗完熱水澡出來。我先看眼手邊的復測報告。', facts, now);
    expect(reply.text).toBe('嗯，我在。你接著說。');
    expect(reply.blocked).toEqual(['shower', 'retest_report']);
    expect(reply.completed).toEqual([]);
    expect(guardActivityReply('我又洗完澡了。', facts, now).blocked).toEqual(['shower']);
    expect(buildActivityPrompt(facts, 'threads_reply', now)).not.toMatch(/10:58|11:05/);
    expect(buildActivityPrompt(facts, 'app_private', now)).toMatch(/10:58.*洗完澡/u);
  });

  it('allows explicit review, another report, quoting someone, or later legitimate showers', () => {
    for (const sample of [
      '我再看一下復測報告。', '我先看另一份復測報告。', '你說「剛洗完熱水澡出來」。', '我昨天剛洗完澡時收到訊息。',
    ]) {
      expect(guardActivityReply(sample, facts, now).text).toBe(sample);
    }
    expect(guardActivityReply('剛洗完澡。', facts, now + 60 * 60_000).completed).toEqual(['shower']);
  });
});
