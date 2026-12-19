/** The shared role timeline contains typed claims only. Never persist source text. */
export const ACTIVITY_ORIGINS = [
  'line_dm', 'line_group', 'app_private', 'threads_post', 'threads_reply',
] as const;
export type ActivityOrigin = typeof ACTIVITY_ORIGINS[number];

export const ACTIVITY_KINDS = ['shower', 'retest_report', 'meal', 'exercise', 'meeting'] as const;
export type ActivityKind = typeof ACTIVITY_KINDS[number];
export type ActivityPhase = 'complete' | 'starting';
/** phase 省略＝complete（舊列、舊用戶端）。starting（T-56：說了要去做、還沒做完）帶 until＝預計結束的時刻。 */
export type ActivityFact = { kind: ActivityKind; origin: ActivityOrigin; at: number; phase?: ActivityPhase; until?: number };
export type ActivityClaim = { kind: ActivityKind; phase: ActivityPhase };

export const ACTIVITY_TTL_MS = 48 * 60 * 60_000;
export const ACTIVITY_MAX_FACTS = 64;

const minute = 60_000;
/** 進行中的有效期限依活動性質：預設長度，遇到原生日程換段就在換段時結束（不短於 min、不長於 max）。 */
const startingSpan: Record<ActivityKind, { base: number; min: number; max: number }> = {
  shower: { base: 30 * minute, min: 10 * minute, max: 60 * minute },
  retest_report: { base: 30 * minute, min: 10 * minute, max: 60 * minute },
  meal: { base: 45 * minute, min: 15 * minute, max: 90 * minute },
  exercise: { base: 60 * minute, min: 20 * minute, max: 120 * minute },
  meeting: { base: 60 * minute, min: 15 * minute, max: 180 * minute },
};
export const ACTIVITY_MAX_STARTING_MS = 180 * minute;

/** scheduleBoundaries：快照帶來的原生日程各段開始時刻（ms）。不可信輸入，只取範圍內的整數。 */
export function activityUntil(kind: ActivityKind, at: number, scheduleBoundaries?: readonly unknown[]): number {
  const span = startingSpan[kind];
  const next = (Array.isArray(scheduleBoundaries) ? scheduleBoundaries.slice(0, 96) : [])
    .filter((b): b is number => Number.isSafeInteger(b) && (b as number) >= at + span.min && (b as number) <= at + span.max)
    .sort((a, b) => a - b)[0];
  return next ?? at + span.base;
}

/** 傳輸邊界共用：只有合理的 starting 才保留 phase／until，其餘一律當已完成。 */
export function activityPhaseFields(item: { phase?: unknown; until?: unknown }, at: number): Pick<ActivityFact, 'phase' | 'until'> {
  const { phase, until } = item;
  return phase === 'starting' && Number.isSafeInteger(until) && (until as number) > at
    && (until as number) - at <= ACTIVITY_MAX_STARTING_MS ? { phase: 'starting', until: until as number } : {};
}

/** 還沒到期、之後也沒有同類「做完了」的進行中活動，每類取最新一筆。 */
export function activeStartingFacts(facts: readonly ActivityFact[], now: number): ActivityFact[] {
  const active = new Map<ActivityKind, ActivityFact>();
  for (const f of facts) {
    if (f.phase !== 'starting' || !f.until || f.at > now || f.until <= now) continue;
    if (facts.some(d => d.kind === f.kind && d.phase !== 'starting' && d.at >= f.at && d.at <= now)) continue;
    const prev = active.get(f.kind);
    if (!prev || prev.at < f.at) active.set(f.kind, f);
  }
  return [...active.values()];
}
const recentShowerMs = 60 * 60_000;
const sameReportMs = 12 * 60 * 60_000;
const fallback = '嗯，我在。你接著說。';

const labels: Record<ActivityKind, string> = {
  shower: '洗完澡', retest_report: '看完復測報告', meal: '吃完飯', exercise: '運動完', meeting: '開完會',
};
const doing: Record<ActivityKind, string> = {
  shower: '洗澡', retest_report: '看復測報告', meal: '吃飯', exercise: '運動', meeting: '開會',
};
const channelLabels: Record<ActivityOrigin, string> = {
  line_dm: 'LINE 私訊', line_group: 'LINE 群組', app_private: '糯米私聊',
  threads_post: 'Threads 發文', threads_reply: 'Threads 回覆',
};


const shower = /(?:洗|沖|冲)(?:了|過|过|完)?(?:個|个)?(?:熱水|热水|冷水|溫水|温水)?澡|(?:淋浴|洗浴)/u;
const showerDone = /(?:洗|沖|冲)完(?:個|个)?(?:熱水|热水|冷水|溫水|温水)?澡|澡(?:也)?(?:剛|刚)?(?:洗|沖|冲)完|(?:淋浴|洗浴)(?:結束|结束|完)|(?:剛|刚)(?:才)?(?:洗|沖|冲)了(?:個|个)?(?:熱水|热水|冷水|溫水|温水)?澡/u;
const showerStarting = /^(?:我[\s，,]*)?(?:我)?(?:先|準備|准备|要去|打算|正要|現在去|现在去|再去|又要|等下去|待會去|待会去)[^。！？?？]{0,10}(?:洗|沖|冲)/u;
const startLead = /^(?:我[\s，,]*)?(?:我)?(?:也)?(?:先|準備|准备|要去|打算|正要|現在去|现在去|再去|又要|等下去|待會去|待会去|等下要|待會要|待会要)/u;
const negated = /(?:不|別|别|沒|没|不用|不必)(?:要)?(?:去)?(?:洗|沖|冲|吃|運動|运动|跑步|健身|開會|开会)/u;
const mealStarting = /^[^。！？?？，,]{0,10}(?:吃(?:個|个|點|点)?(?:飯|饭|午餐|晚餐|早餐|午飯|午饭|晚飯|晚饭|宵夜|東西|东西))/u;
const exerciseStarting = /^[^。！？?？，,]{0,10}(?:運動|运动|跑步|健身|重訓|重训)/u;
const meetingStarting = /^[^。！？?？，,]{0,10}(?:開會|开会)/u;
const notYet = /(?:還沒|还没|還未|还未|尚未|沒來得及|没来得及)/u;
const report = /(?:復|复)測(?:報|报)告|复测(?:報|报)告|復测(?:報|报)告/u;
const reportDone = /(?:看|讀|读|審|审|閱|阅)(?:過|过)?(?:完|好了)|(?:已經|已经|已)看(?:過|过)/u;
const reportStarting = /(?:先|準備|准备|等下|待會|待会|還沒|还没|還未|还未|尚未|沒來得及|没来得及|正要|開始|开始|打算)[^。！？?？]{0,15}(?:看|讀|读|審|审|閱|阅)|(?:報|报)告[^。！？?？]{0,7}(?:還沒|还没|還未|还未|尚未)(?:看|讀|读|審|审|閱|阅)/u;
const explicitReview = /再(?:看|讀|读|核對|核对|確認|确认)|重(?:看|讀|读|閱|阅)|回(?:頭|头)(?:看|翻)|複查|复查|核對|核对|再翻|重新看/u;
const explicitAnotherReport = /(?:另(?:一|外)(?:份|版|個|个)?|新(?:的|一份|版)|下一份|更新的)(?:.{0,8})(?:復|复)(?:測|测)(?:報|报)告|(?:復|复)(?:測|测)(?:報|报)告(?:的)?(?:新版|第二份|另一份)/u;
const quoted = /「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|「[^」\n]*$|『[^』\n]*$|“[^”\n]*$|"[^"\n]*"/gu;
const sentence = /[^。！？!?；;\n]+[。！？!?；;\n]*|[。！？!?；;\n]+/gu;

/** Conservative first-person or unambiguous subject-omitted status claims. */
export function detectActivityClaims(text: string): ActivityClaim[] {
  let t = text.replace(quoted, '').trim();
  if (!t || /[?？]/u.test(t)) return [];
  if (/^(?:你[說说問问]|她[說说問问]|他[說说問问]|(?:你|妳|她|他|對方|对方)(?:剛|刚|已|在|也|還|还|洗|沖|冲|看|做|先)|如果|假如|假設|假设|要是|聽說|听说|例如|舉例|举例|其實沒有|其实没有)/u.test(t)) return [];
  // Remove a short neutral conversational lead-in; do not infer historical or hypothetical activities.
  t = t.replace(/^(?:嗯|好|欸|喔|哦)[，,、\s]+/u, '');
  if (/^(?:我)?(?:昨天|前天|上次|往常|平常|以前|原本|本來|本来|明天|剛才你|刚才你)/u.test(t)) return [];
  const result: ActivityClaim[] = [];
  const lead = startLead.exec(t);
  const startingRest = lead && !negated.test(t) ? t.slice(lead[0].length) : null;
  if (shower.test(t)) {
    if (showerStarting.test(t) && !negated.test(t)) result.push({ kind: 'shower', phase: 'starting' });
    else if (showerDone.test(t) && !/(?:沒|没|未)(?:有)?(?:洗|沖|冲)|(?:等|還沒|还没).{0,8}澡/u.test(t)) {
      result.push({ kind: 'shower', phase: 'complete' });
    }
  }
  if (report.test(t) && !explicitReview.test(t) && !explicitAnotherReport.test(t)) {
    if (reportStarting.test(t)) result.push({ kind: 'retest_report', phase: 'starting' });
    else if (reportDone.test(t) && !/(?:還沒|还没|沒有|没有|尚未).{0,5}(?:看|審|审|讀|读)/u.test(t)) {
      result.push({ kind: 'retest_report', phase: 'complete' });
    }
  }
  if (/^(?:我)?(?:也)?(?:剛|刚|已經|已经|已)?(?:吃完(?:飯|饭)|(?:飯|饭)吃完)(?:了|[，,。\s]|$)/u.test(t)) {
    result.push({ kind: 'meal', phase: 'complete' });
  } else if (startingRest !== null && mealStarting.test(startingRest)) result.push({ kind: 'meal', phase: 'starting' });
  if (/^(?:我)?(?:剛|刚|已經|已经|已)?(?:運動完|运动完|跑完步)(?:了|[，,。\s]|$)/u.test(t)) {
    result.push({ kind: 'exercise', phase: 'complete' });
  } else if (startingRest !== null && exerciseStarting.test(startingRest)) result.push({ kind: 'exercise', phase: 'starting' });
  if (/^(?:我)?(?:剛|刚|已經|已经|已)?(?:開完會|开完会)(?:了|[，,。\s]|$)/u.test(t)) {
    result.push({ kind: 'meeting', phase: 'complete' });
  } else if (startingRest !== null && meetingStarting.test(startingRest)) result.push({ kind: 'meeting', phase: 'starting' });
  return result;
}

function hasConflict(claim: ActivityClaim, facts: readonly ActivityFact[], now: number): boolean {
  // 進行中：同一件事不再說一次「要去」；說做完了是正常進展，不擋。
  if (claim.phase === 'starting' && activeStartingFacts(facts, now).some(f => f.kind === claim.kind)) return true;
  return facts.some(f => {
    if (f.phase === 'starting') return false;
    const age = now - f.at;
    if (f.kind !== claim.kind || age < 0) return false;
    if (claim.kind === 'shower') return age < recentShowerMs;
    return claim.kind === 'retest_report' && claim.phase === 'starting' && age < sameReportMs;
  });
}

export interface ActivityGuardResult {
  text: string;
  completed: ActivityKind[];
  /** 說了要去做、沒被擋下的活動（同一則也說做完的不算）。 */
  starting: ActivityKind[];
  blocked: ActivityKind[];
}

/** Same protected rules for LINE, App, Threads; removal never reveals a private fact. */
export function guardActivityReply(text: string, facts: readonly ActivityFact[], now: number, neutral = fallback): ActivityGuardResult {
  const completed = new Set<ActivityKind>();
  const starting = new Set<ActivityKind>();
  const blocked = new Set<ActivityKind>();
  const parts = text.match(sentence) ?? [text];
  const kept = parts.filter(part => {
    const claims = detectActivityClaims(part);
    const conflicts = claims.filter(claim => hasConflict(claim, facts, now));
    if (conflicts.length) {
      conflicts.forEach(claim => blocked.add(claim.kind));
      return false;
    }
    claims.forEach(claim => {
      if (claim.phase === 'complete') completed.add(claim.kind);
      // 「還沒看報告」也算 starting 好拿來擋重複，但不是「正在做」，不記成進行中。
      else if (!notYet.test(part)) starting.add(claim.kind);
    });
    return true;
  });
  return {
    text: kept.join('').trim() || neutral, completed: [...completed],
    starting: [...starting].filter(kind => !completed.has(kind)), blocked: [...blocked],
  };
}

export function isPublicActivityOrigin(origin: ActivityOrigin): boolean {
  return origin === 'line_group' || origin === 'threads_post' || origin === 'threads_reply';
}

export function projectActivityFacts(facts: readonly ActivityFact[], destination: ActivityOrigin): ActivityFact[] {
  // Owner surfaces know safe typed facts across channels. Public surfaces still
  // run the send guard against all facts, but do not receive private activity text/times.
  return facts.filter(f => !isPublicActivityOrigin(destination) || isPublicActivityOrigin(f.origin)).slice(0, 12);
}

export function buildActivityPrompt(facts: readonly ActivityFact[], destination: ActivityOrigin, now: number, timeZone = 'Asia/Taipei'): string {
  let format: Intl.DateTimeFormat;
  const options: Intl.DateTimeFormatOptions = { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  try { format = new Intl.DateTimeFormat('zh-TW', { ...options, timeZone }); }
  catch { format = new Intl.DateTimeFormat('zh-TW', { ...options, timeZone: 'Asia/Taipei' }); }
  const publicDestination = isPublicActivityOrigin(destination);
  const constraints: string[] = [];
  if (hasConflict({ kind: 'shower', phase: 'complete' }, facts, now)) {
    constraints.push('本輪不要寫「剛洗完澡」或「正要去洗澡」；略過洗澡，不必解釋這條限制。');
  }
  if (hasConflict({ kind: 'retest_report', phase: 'starting' }, facts, now)) {
    constraints.push('本輪不要寫「還沒看、先看眼或正要開始看同一份復測報告」。真的要查看，寫成「再確認」；不相關就略過。');
  }
  for (const f of activeStartingFacts(facts, now)) {
    // 公開頻道看不到私下說過的事：只給中性的約束，不說正在做什麼、做到幾點。
    constraints.push(publicDestination && !isPublicActivityOrigin(f.origin)
      ? `本輪不要寫「正要去${doing[f.kind]}」；不必解釋這條限制。`
      : `你現在還在${doing[f.kind]}（預計到 ${format.format(f.until!)}）：本輪照這個狀態寫，不要再說一次要去${doing[f.kind]}，也不要寫成還沒開始或在做別的事。`);
  }
  return [
    '【角色活動時間線，生成正文前先對照】',
    `現在時間：${format.format(now)}。`,
    ...projectActivityFacts(facts, destination).map(f =>
      `- ${format.format(f.at)}${publicDestination ? '' : `（${channelLabels[f.origin]}）`}　${f.phase === 'starting'
        ? `準備${doing[f.kind]}（預計到 ${format.format(f.until!)}）` : labels[f.kind]}`),
    ...constraints,
    '這些是你先前已說且已送出的角色活動，不是對方說過的話。不要引用其他頻道、不要主動洩露時間線或限制的理由。',
    '寫正文前先排除與既有時序矛盾的進展；未記錄的事不要猜。',
  ].join('\n');
}
