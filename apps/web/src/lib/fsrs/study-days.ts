import type { SupabaseClient } from "@supabase/supabase-js";
import {
  addDaysToKey,
  startOfStudyDayKey,
  studyDayKey,
  studyStreak,
} from "@deephaus/scheduling";
import type { GlobalStudySettings } from "@/lib/fsrs/user-study-settings";

/** The saved rule that says which study day a moment belongs to. */
export type StudyDayRule = Pick<GlobalStudySettings, "dayStartHour" | "timezone">;

/**
 * The user's own days for statistics: the `YYYY-MM-DD` key a moment falls in
 * (their saved timezone and rollover hour, as the streak counts them) and the
 * instant each day begins. Charts and the streak agree because every day key
 * comes from here, never from the server's clock.
 */
export function studyDays(rule: StudyDayRule, now = new Date()) {
  const keyOf = (at: Date | string) =>
    studyDayKey(typeof at === "string" ? new Date(at) : at, rule.dayStartHour, rule.timezone);
  const today = keyOf(now);
  return {
    today,
    keyOf,
    /** The day `offset` days from today (earlier when negative). */
    key: (offset: number) => addDaysToKey(today, offset),
    /** When the study day `key` begins. */
    startOf: (key: string) => startOfStudyDayKey(key, rule.dayStartHour, rule.timezone),
  };
}

/**
 * How far back study days are read for the streak. Nearly every streak fits
 * the first window; one that fills a window is counted again from the next.
 */
export const STREAK_WINDOWS_DAYS = [200, 800, 3650] as const;

export function streakWindowStart(now: Date, windowDays: number = STREAK_WINDOWS_DAYS[0]): Date {
  const since = new Date(now);
  since.setDate(since.getDate() - windowDays);
  return since;
}

/**
 * The streak ending today. Study days are loaded a window at a time, and a
 * streak that reaches a window's edge is recounted from a longer window, so
 * it is never cut off at how far back the first read went. `firstWindow`
 * passes in days already loaded for the first window.
 */
export async function widenedStreak(
  todayKey: string,
  now: Date,
  loadDays: (since: Date) => Promise<Iterable<string>>,
  firstWindow?: Iterable<string>,
): Promise<number> {
  let streak = 0;
  for (const [index, windowDays] of STREAK_WINDOWS_DAYS.entries()) {
    const days =
      index === 0 && firstWindow ? firstWindow : await loadDays(streakWindowStart(now, windowDays));
    streak = studyStreak(days, todayKey);
    // Short of the window's edge, nothing earlier could extend it.
    if (streak < windowDays - 1) break;
  }
  return streak;
}

/**
 * The user's study days since `since` as `YYYY-MM-DD` keys. The RPC groups
 * reviews by the saved timezone and rollover hour; the fallback does the same
 * here.
 */
export async function fetchStudyDayKeys(
  supabase: SupabaseClient,
  userId: string,
  since: Date,
  rule: StudyDayRule,
): Promise<string[]> {
  const { data, error } = await supabase.rpc("get_user_study_days", {
    p_user_id: userId,
    p_since: since.toISOString(),
  });

  if (!error && data) {
    return (data as Array<{ day: string }>).map((row) => String(row.day).slice(0, 10));
  }

  const { data: logs } = await supabase
    .from("review_logs")
    .select("review")
    .eq("undone", false)
    .eq("user_id", userId)
    .gte("review", since.toISOString())
    .order("review", { ascending: false })
    .limit(2000);

  return ((logs ?? []) as { review: string }[]).map((l) =>
    studyDayKey(new Date(l.review), rule.dayStartHour, rule.timezone),
  );
}
