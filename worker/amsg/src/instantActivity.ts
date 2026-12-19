import {
  ACTIVITY_KINDS, ACTIVITY_MAX_FACTS, ACTIVITY_ORIGINS, ACTIVITY_TTL_MS,
  activityPhaseFields, buildActivityPrompt, guardActivityReply, type ActivityFact,
} from '../../line/src/activity-timeline';

const HEADING = '【角色活動時間線，生成正文前先對照】';
const isActivityRow = (row: { role: string; content: unknown }): boolean =>
  row.role === 'system' && typeof row.content === 'string' && row.content.startsWith(`${HEADING}\n`);

/** Private task input only. Project types, not arbitrary input properties. */
export function readInstantActivityFacts(input: unknown, now: number): ActivityFact[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const valid: ActivityFact[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const { kind, origin, at } = item;
    if (!ACTIVITY_KINDS.includes(kind) || !ACTIVITY_ORIGINS.includes(origin)
      || !Number.isSafeInteger(at) || at <= 0 || at > now || now - at >= ACTIVITY_TTL_MS) continue;
    valid.push({ kind, origin, at, ...activityPhaseFields(item, at) });
    if (valid.length === ACTIVITY_MAX_FACTS) break;
  }
  return valid;
}

/** Replace the backwards-compatible row in place, preserving multimodal blocks and timely positioning. */
export function renderInstantActivities<T extends { role: string; content: unknown }>(
  messages: readonly T[], facts: readonly ActivityFact[], now: number, timeZone: string,
  insertion: number,
): { messages: Array<T | { role: 'system'; content: string }>; insertion: number } {
  const clean: Array<T | { role: 'system'; content: string }> = [];
  let rendered = false;
  let shiftedInsertion = insertion;
  const row = facts.length ? { role: 'system' as const, content: buildActivityPrompt(facts, 'app_private', now, timeZone) } : null;
  messages.forEach((message, i) => {
    if (!isActivityRow(message)) { clean.push(message); return; }
    if (row && !rendered) { clean.push(row); rendered = true; return; }
    if (i < insertion) shiftedInsertion -= 1;
  });
  if (row && !rendered) {
    const finalUser = clean.map(message => message.role).lastIndexOf('user');
    const activityAt = finalUser < 0 ? shiftedInsertion : finalUser;
    clean.splice(activityAt, 0, row);
    if (activityAt <= shiftedInsertion) shiftedInsertion += 1;
  }
  return { messages: clean, insertion: shiftedInsertion };
}

/** Downstream uses these same payloads for persistence and for OS notification. */
export function guardInstantActivityPayload(
  payload: Record<string, unknown>, facts: readonly ActivityFact[] | undefined, now: number,
): Record<string, unknown> {
  const metadata = { ...payload.metadata as Record<string, unknown> | undefined };
  // Task metadata is caller-supplied; only this post-classification path attests kinds.
  delete metadata.amsgActivityKinds;
  delete metadata.amsgActivityStartingKinds;
  if (!facts || typeof payload.message !== 'string') return { ...payload, metadata };
  const canonical = guardActivityReply(payload.message, facts, now);
  const safeMessage = canonical.blocked.length ? canonical.text : payload.message;
  let visibleKinds = canonical.completed;
  // T-57：即時喚醒自己說的「要去」也由 Worker 背書，App 落庫後上傳 starting。
  let visibleStartingKinds = canonical.starting.filter(kind => !visibleKinds.includes(kind));
  let displayBlocked = canonical.blocked.length > 0;
  const surface = metadata.amsgSarSurface as { surface?: unknown } | undefined;
  if (typeof surface?.surface === 'string') {
    const display = guardActivityReply(surface.surface, facts, now);
    displayBlocked = display.blocked.length > 0;
    visibleKinds = visibleKinds.filter(kind => display.completed.includes(kind));
    visibleStartingKinds = visibleStartingKinds.filter(kind => display.starting.includes(kind));
    if (display.blocked.length) metadata.amsgSarSurface = { ...surface, surface: display.text };
  }
  if (visibleKinds.length) metadata.amsgActivityKinds = visibleKinds;
  if (visibleStartingKinds.length) metadata.amsgActivityStartingKinds = visibleStartingKinds;
  const notification = payload.notification as { body?: unknown } | undefined;
  const safeBanner = typeof notification?.body === 'string'
    ? guardActivityReply(notification.body, facts, now) : null;
  return {
    ...payload, message: safeMessage, metadata,
    ...(safeBanner && (safeBanner.blocked.length || displayBlocked) ? {
      notification: {
        ...notification,
        // A separately clipped SAR banner may have lost the words needed to detect a claim.
        body: safeBanner.blocked.length ? safeBanner.text : guardActivityReply('', facts, now).text,
      },
    } : {}),
  };
}
