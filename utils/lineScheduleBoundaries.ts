/**
 * T-56：LINE 快照的 scheduleBoundaries——角色今天原生日程各段的開始時刻（ms）。
 * 角色在 LINE 說「先去洗澡」時，Worker 用它決定「正在洗澡」到幾點：遇到換段就在換段時結束。
 * 只帶時刻，不帶活動內容；日程功能關著或今天還沒有日程就不帶。
 */
import type { CharacterProfile } from '../types';
import { getDailyScheduleForChar } from './dailySchedule';
import { isScheduleFeatureOn } from './scheduleFeature';
import { resolveCharTimeZone, wallClockToTimestamp } from './timezone';

type ScheduleChar = Pick<CharacterProfile, 'id' | 'customTimezoneEnabled' | 'customTimezone' | 'scheduleFeatureEnabled' | 'scheduleStyle'>;

export async function buildLineScheduleBoundaries(char: ScheduleChar): Promise<number[] | undefined> {
  if (!isScheduleFeatureOn(char)) return undefined;
  const schedule = await getDailyScheduleForChar(char).catch(() => null);
  if (!schedule?.slots?.length) return undefined;
  const timeZone = resolveCharTimeZone(char);
  const times = schedule.slots
    .filter(slot => /^\d{2}:\d{2}$/.test(slot.startTime))
    .map(slot => wallClockToTimestamp(`${schedule.date} ${slot.startTime}:00`, timeZone))
    .filter(Number.isSafeInteger);
  const sorted = [...new Set(times)].sort((a, b) => a - b).slice(0, 48);
  return sorted.length ? sorted : undefined;
}
