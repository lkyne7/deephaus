import {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  buildBatch,
  clonePlannerState,
  createPlannerState,
  nextStudyDayStartMs,
  sessionMinimum,
  sessionReadyCount,
  startNewStudyDay,
  studyDayStartMs,
  studyNightStartMs,
} from "./planner.js";
import type { ExamContext, ExamSpec, ExamTouchpoint, ExamUnit } from "./types.js";

/** Coarser checks further out, where only the day matters. */
function gridStepMs(aheadMs: number): number {
  if (aheadMs < 6 * HOUR_MS) return 10 * MINUTE_MS;
  if (aheadMs < 48 * HOUR_MS) return 30 * MINUTE_MS;
  if (aheadMs < 10 * DAY_MS) return 2 * HOUR_MS;
  return 6 * HOUR_MS;
}

export interface TouchpointOptions {
  /** Fewest ready cards that make a session worth opening (default {@link sessionMinimum}). */
  minBatch?: number;
}

/**
 * When the next study session for this exam is worth doing, assuming no
 * reviews happen in between. Drives "next pass at 4:30 pm" and reminders.
 */
export function nextTouchpoint(
  units: readonly ExamUnit[],
  exam: ExamSpec,
  context: ExamContext,
  options: TouchpointOptions = {},
): ExamTouchpoint {
  const state = clonePlannerState(createPlannerState(units, exam, context));
  const nowMs = context.now.getTime();
  const minutesFor = (count: number) => Math.ceil((count * state.secondsPerReview) / 60);
  const none: ExamTouchpoint = { readyNow: 0, minutesNow: 0, nextAt: null, nextCount: 0 };
  if (nowMs >= state.examMs) return none;

  // Cards count as ready only once they make a session, so "Study now", the
  // next-session time and the plan's calendar agree.
  const sessionAt = (atMs: number) =>
    sessionReadyCount(state, atMs, options.minBatch ?? sessionMinimum(state, atMs));
  const readyNow = sessionAt(nowMs);
  const result: ExamTouchpoint = {
    readyNow,
    minutesNow: minutesFor(readyNow),
    nextAt: readyNow > 0 ? context.now : null,
    nextCount: readyNow,
  };
  if (readyNow > 0) return result;

  // Look all the way to the exam, as the plan does, so a quiet stretch
  // longer than a few days still names the day study resumes.
  const endMs = state.examMs;
  const countAt = (atMs: number) => buildBatch(state, atMs, { countOnly: true }).entries.length;
  let dayStart = studyDayStartMs(state, nowMs);
  let nextDayStart = nextStudyDayStartMs(state, dayStart);
  let nightStart = studyNightStartMs(state, dayStart);
  let best: { atMs: number; count: number } | null = null;
  let prev = nowMs;
  for (let at = nowMs + gridStepMs(0); at < endMs; at = prev + gridStepMs(prev - nowMs)) {
    // Never step over the end of the evening: whether a session opens before
    // midnight decides its day. The small hours count as the next day's.
    const evening = nightStart - MINUTE_MS;
    if (prev < evening && at > evening) at = evening;
    else if (prev < nextDayStart && at >= nightStart) at = nextDayStart;
    if (at >= endMs) break;
    if (at >= nextDayStart) {
      startNewStudyDay(state);
      dayStart = nextDayStart;
      nextDayStart = nextStudyDayStartMs(state, dayStart);
      nightStart = studyNightStartMs(state, dayStart);
    }
    const ready = sessionAt(at);
    if (ready > 0) {
      // Coarse steps far out: narrow down when it opened within the same day.
      let openAt = at;
      if (prev >= dayStart) {
        for (let fine = prev + 10 * MINUTE_MS; fine < at; fine += 10 * MINUTE_MS) {
          if (sessionAt(fine) > 0) {
            openAt = fine;
            break;
          }
        }
      }
      return { ...result, nextAt: new Date(openAt), nextCount: sessionAt(openAt) };
    }
    const count = countAt(at);
    if (count > 0 && (!best || count > best.count)) best = { atMs: at, count };
    prev = at;
  }
  // Never enough for a full session: point at the fullest moment instead.
  return best ? { ...result, nextAt: new Date(best.atMs), nextCount: best.count } : result;
}
