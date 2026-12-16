/** The shared role timeline contains typed claims only. Never persist source text. */
export const ACTIVITY_ORIGINS = [
  'line_dm', 'line_group', 'app_private', 'threads_post', 'threads_reply',
] as const;
export type ActivityOrigin = typeof ACTIVITY_ORIGINS[number];

export const ACTIVITY_KINDS = ['shower', 'retest_report', 'meal', 'exercise', 'meeting'] as const;
export type ActivityKind = typeof ACTIVITY_KINDS[number];
export type ActivityFact = { kind: ActivityKind; origin: ActivityOrigin; at: number };
export type ActivityClaim = { kind: ActivityKind; phase: 'complete' | 'starting' };

export const ACTIVITY_TTL_MS = 48 * 60 * 60_000;
export const ACTIVITY_MAX_FACTS = 64;
const recentShowerMs = 60 * 60_000;
const sameReportMs = 12 * 60 * 60_000;
const fallback = '嗯，我在。你接著說。';

const labels: Record<ActivityKind, string> = {
  shower: '洗完澡', retest_report: '看完復測報告', meal: '吃完飯', exercise: '運動完', meeting: '開完會',
};
const channelLabels: Record<ActivityOrigin, string> = {
  line_dm: 'LINE 私訊', line_group: 'LINE 群組', app_private: '糯米私聊',
  threads_post: 'Threads 發文', threads_reply: 'Threads 回覆',
};


const shower = /(?:洗|沖|冲)(?:了|過|过|完)?(?:個|个)?(?:熱水|热水|冷水|溫水|温水)?澡|(?:淋浴|洗浴)/u;
const showerDone = /(?:洗|沖|冲)完(?:個|个)?(?:熱水|热水|冷水|溫水|温水)?澡|澡(?:也)?(?:剛|刚)?(?:洗|沖|冲)完|(?:淋浴|洗浴)(?:結束|结束|完)|(?:剛|刚)(?:才)?(?:洗|沖|冲)了(?:個|个)?(?:熱水|热水|冷水|溫水|温水)?澡/u;
const showerStarting = /^(?:我[\s，,]*)?(?:我)?(?:先|準備|准备|要去|打算|正要|現在去|现在去|再去|又要|等下去|待會去|待会去)[^。！？?？]{0,10}(?:洗|沖|冲)/u;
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
  if (shower.test(t)) {
    if (showerStarting.test(t)) result.push({ kind: 'shower', phase: 'starting' });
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
  }
  if (/^(?:我)?(?:剛|刚|已經|已经|已)?(?:運動完|运动完|跑完步)(?:了|[，,。\s]|$)/u.test(t)) {
    result.push({ kind: 'exercise', phase: 'complete' });
  }
  if (/^(?:我)?(?:剛|刚|已經|已经|已)?(?:開完會|开完会)(?:了|[，,。\s]|$)/u.test(t)) {
    result.push({ kind: 'meeting', phase: 'complete' });
  }
  return result;
}

function hasConflict(claim: ActivityClaim, facts: readonly ActivityFact[], now: number): boolean {
  return facts.some(f => {
    const age = now - f.at;
    if (f.kind !== claim.kind || age < 0) return false;
    if (claim.kind === 'shower') return age < recentShowerMs;
    return claim.kind === 'retest_report' && claim.phase === 'starting' && age < sameReportMs;
  });
}

export interface ActivityGuardResult {
  text: string;
  completed: ActivityKind[];
  blocked: ActivityKind[];
}

/** Same protected rules for LINE, App, Threads; removal never reveals a private fact. */
export function guardActivityReply(text: string, facts: readonly ActivityFact[], now: number, neutral = fallback): ActivityGuardResult {
  const completed = new Set<ActivityKind>();
  const blocked = new Set<ActivityKind>();
  const parts = text.match(sentence) ?? [text];
  const kept = parts.filter(part => {
    const claims = detectActivityClaims(part);
    const conflicts = claims.filter(claim => hasConflict(claim, facts, now));
    if (conflicts.length) {
      conflicts.forEach(claim => blocked.add(claim.kind));
      return false;
    }
    claims.forEach(claim => { if (claim.phase === 'complete') completed.add(claim.kind); });
    return true;
  });
  return { text: kept.join('').trim() || neutral, completed: [...completed], blocked: [...blocked] };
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
  return [
    '【角色活動時間線，生成正文前先對照】',
    `現在時間：${format.format(now)}。`,
    ...projectActivityFacts(facts, destination).map(f =>
      `- ${format.format(f.at)}${publicDestination ? '' : `（${channelLabels[f.origin]}）`}　${labels[f.kind]}`),
    ...constraints,
    '這些是你先前已說且已送出的角色活動，不是對方說過的話。不要引用其他頻道、不要主動洩露時間線或限制的理由。',
    '寫正文前先排除與既有時序矛盾的進展；未記錄的事不要猜。',
  ].join('\n');
}
