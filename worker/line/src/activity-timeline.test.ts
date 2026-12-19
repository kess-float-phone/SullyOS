import { describe, expect, it } from 'vitest';
import { activeStartingFacts, activityPhaseFields, activityUntil, buildActivityPrompt, detectActivityClaims, guardActivityReply, type ActivityFact } from './activity-timeline';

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

describe('T-56 activities in progress', () => {
  const t = (hhmm: string) => Date.parse(`2026-12-16T${hhmm}:00+08:00`);
  const going: ActivityFact = { kind: 'shower', origin: 'line_dm', at: t('22:00'), phase: 'starting', until: t('22:30') };

  it('detects saying one is about to do something, but not a negation or "not yet"', () => {
    expect(detectActivityClaims('我先去洗澡。')).toEqual([{ kind: 'shower', phase: 'starting' }]);
    expect(detectActivityClaims('我先去吃飯。')).toEqual([{ kind: 'meal', phase: 'starting' }]);
    expect(detectActivityClaims('等下要開會。')).toEqual([{ kind: 'meeting', phase: 'starting' }]);
    expect(detectActivityClaims('準備去跑步了。')).toEqual([{ kind: 'exercise', phase: 'starting' }]);
    expect(detectActivityClaims('我先不洗澡。')).toEqual([]);
    expect(detectActivityClaims('我先去洗澡，等下再吃飯。')).toEqual([{ kind: 'shower', phase: 'starting' }]);
    expect(guardActivityReply('我先去洗澡。', [], t('22:00')).starting).toEqual(['shower']);
    // Still blocks a repeated "haven't read it" line, but is not "reading it now".
    expect(guardActivityReply('我還沒看復測報告。', [], t('22:00')).starting).toEqual([]);
  });

  it('expiry follows the activity and cuts at the next native schedule slot within its bounds', () => {
    expect(activityUntil('shower', t('22:00'))).toBe(t('22:30'));
    expect(activityUntil('meeting', t('22:00'))).toBe(t('23:00'));
    expect(activityUntil('shower', t('22:00'), [t('21:00'), t('22:05'), t('22:20'), t('22:45')])).toBe(t('22:20'));
    // A boundary sooner than the minimum or past the maximum, or junk input, keeps the default.
    expect(activityUntil('shower', t('22:00'), [t('22:05'), t('23:30'), 'x', 1.5])).toBe(t('22:30'));
  });

  it('keeps knowing the role is in the shower until it expires or is finished', () => {
    const during = buildActivityPrompt([going], 'line_dm', t('22:10'));
    expect(during).toMatch(/你現在還在洗澡（預計到 [^）]*22:30）/u);
    expect(during).toMatch(/22:00（LINE 私訊）　準備洗澡/u);
    expect(buildActivityPrompt([going], 'line_dm', t('22:31'))).not.toContain('你現在還在洗澡');
    const finished: ActivityFact = { kind: 'shower', origin: 'app_private', at: t('22:20') };
    expect(activeStartingFacts([going, finished], t('22:25'))).toEqual([]);
    // The same thing is not announced again; finishing it is normal progress.
    expect(guardActivityReply('我先去洗個澡。', [going], t('22:10')).blocked).toEqual(['shower']);
    expect(guardActivityReply('洗完澡了。', [going], t('22:25'))).toMatchObject({ blocked: [], completed: ['shower'] });
    expect(guardActivityReply('我先去洗個澡。', [going], t('22:31')).blocked).toEqual([]);
  });

  it('a public surface gets only a neutral line for a private in-progress activity', () => {
    const group = buildActivityPrompt([going], 'line_group', t('22:10'));
    expect(group).toContain('本輪不要寫「正要去洗澡」');
    expect(group).not.toMatch(/22:00|22:30|還在洗澡/u);
  });

  it('transport boundary keeps only a sane starting phase', () => {
    expect(activityPhaseFields({ phase: 'starting', until: t('22:30') }, t('22:00'))).toEqual({ phase: 'starting', until: t('22:30') });
    expect(activityPhaseFields({ phase: 'starting', until: t('22:00') }, t('22:00'))).toEqual({});
    expect(activityPhaseFields({ phase: 'starting', until: t('23:59') + 1e9 }, t('22:00'))).toEqual({});
    expect(activityPhaseFields({ phase: 'complete' }, t('22:00'))).toEqual({});
  });
});
