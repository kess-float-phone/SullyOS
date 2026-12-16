export const LINE_PROACTIVE_HOUR_MS = 3600000;
export const LINE_PROACTIVE_MIN_SPACING_HOURS = 0.5;
export const LINE_PROACTIVE_MAX_SPACING_HOURS = 24;
export const LINE_PROACTIVE_SPACING_STEP_HOURS = 0.5;

export function normalizeLineProactiveSpacingMs(value: unknown): number | null {
  const ms = typeof value === 'number' && Number.isFinite(value) ? value : null;
  return ms !== null && ms >= LINE_PROACTIVE_MIN_SPACING_HOURS * LINE_PROACTIVE_HOUR_MS &&
    ms <= LINE_PROACTIVE_MAX_SPACING_HOURS * LINE_PROACTIVE_HOUR_MS &&
    ms % (LINE_PROACTIVE_SPACING_STEP_HOURS * LINE_PROACTIVE_HOUR_MS) === 0 ? ms : null;
}
