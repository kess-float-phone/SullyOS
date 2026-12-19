import { describe, expect, it, vi } from 'vitest';

const schedule = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('./dailySchedule', () => ({ getDailyScheduleForChar: vi.fn(async () => schedule.value) }));
import { buildLineScheduleBoundaries } from './lineScheduleBoundaries';

const role = { id: 'r1', scheduleFeatureEnabled: true, customTimezoneEnabled: true, customTimezone: 'Asia/Taipei' };

describe('T-56 LINE snapshot schedule boundaries', () => {
  it('sends only the start times of today\'s slots, in the role\'s time zone', async () => {
    schedule.value = { id: 'r1_2026-12-16', charId: 'r1', date: '2026-12-16', generatedAt: 1, slots: [
      { startTime: '22:20', activity: '洗澡' }, { startTime: '08:00', activity: '晨跑' }, { startTime: 'bad', activity: 'x' },
    ] };
    expect(await buildLineScheduleBoundaries(role)).toEqual([
      Date.parse('2026-12-16T08:00:00+08:00'), Date.parse('2026-12-16T22:20:00+08:00'),
    ]);
  });

  it('nothing when the schedule feature is off or there is no schedule today', async () => {
    expect(await buildLineScheduleBoundaries({ ...role, scheduleFeatureEnabled: false })).toBeUndefined();
    schedule.value = null;
    expect(await buildLineScheduleBoundaries(role)).toBeUndefined();
  });
});
