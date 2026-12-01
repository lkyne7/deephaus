/**
 * Anki-style "next day starts at" rollover. Reviews before `dayStartHour`
 * count toward the previous study day, and daily new-card limits reset at
 * that hour instead of midnight.
 */

export const DEFAULT_DAY_START_HOUR = 4;

export function clampDayStartHour(hour: unknown): number {
  const n = typeof hour === "number" ? hour : Number(hour);
  if (!Number.isFinite(n)) return DEFAULT_DAY_START_HOUR;
  return Math.min(23, Math.max(0, Math.trunc(n)));
}

/** A calendar date: month is 0-based, like `Date`. */
type CalendarDate = { year: number; month: number; day: number };

/**
 * The calendar date of the study day `now` falls in: the local date, or the
 * day before when the local time is still before the rollover hour.
 */
function studyDayDate(now: Date, hour: number, timeZone?: string | null): CalendarDate {
  if (!timeZone) {
    const local = new Date(now);
    if (local.getHours() < hour) local.setDate(local.getDate() - 1);
    return { year: local.getFullYear(), month: local.getMonth(), day: local.getDate() };
  }
  // The offset at `now` is exact for `now`, so this is the true wall clock.
  const wall = new Date(now.getTime() + timeZoneOffsetMs(now, timeZone));
  if (wall.getUTCHours() < hour) wall.setUTCDate(wall.getUTCDate() - 1);
  return { year: wall.getUTCFullYear(), month: wall.getUTCMonth(), day: wall.getUTCDate() };
}

/**
 * The instant `hour`:00 happens on `date` (`daysLater` days on) in `timeZone`,
 * using the offset in force at that instant, not today's, so a rollover on a
 * daylight-saving change day lands on the right hour.
 */
function rolloverInstant(
  date: CalendarDate,
  daysLater: number,
  hour: number,
  timeZone?: string | null,
): Date {
  if (!timeZone) {
    return new Date(date.year, date.month, date.day + daysLater, hour, 0, 0, 0);
  }
  const wallMs = Date.UTC(date.year, date.month, date.day + daysLater, hour, 0, 0, 0);
  const first = wallMs - timeZoneOffsetMs(new Date(wallMs), timeZone);
  const firstOffset = timeZoneOffsetMs(new Date(first), timeZone);
  const second = wallMs - firstOffset;
  if (second === first) return new Date(first);
  if (timeZoneOffsetMs(new Date(second), timeZone) === firstOffset) return new Date(second);
  // The hour does not exist that day (clocks jumped past it): the day starts
  // when the clocks jump, the later of the two guesses.
  return new Date(Math.max(first, second));
}

/**
 * Start of the current study day: the most recent occurrence of
 * `dayStartHour`:00 in `timeZone` (falls back to the runtime's timezone).
 */
export function startOfStudyDay(
  now: Date,
  dayStartHour: number,
  timeZone?: string | null,
): Date {
  const hour = clampDayStartHour(dayStartHour);
  return rolloverInstant(studyDayDate(now, hour, timeZone), 0, hour, timeZone);
}

/** Start of the next study day: when today's daily limits reset. */
export function startOfNextStudyDay(
  now: Date,
  dayStartHour: number,
  timeZone?: string | null,
): Date {
  const hour = clampDayStartHour(dayStartHour);
  return rolloverInstant(studyDayDate(now, hour, timeZone), 1, hour, timeZone);
}

export function startOfStudyDayIso(
  now: Date,
  dayStartHour: number,
  timeZone?: string | null,
): string {
  return startOfStudyDay(now, dayStartHour, timeZone).toISOString();
}

/**
 * The study day `at` belongs to, as `YYYY-MM-DD`: the user's own calendar
 * date in `timeZone`, shifted back a day before the rollover hour. A review at
 * 2 am with a 4 am rollover counts toward yesterday. The database groups study
 * days the same way (see get_dashboard_metrics).
 */
export function studyDayKey(at: Date, dayStartHour: number, timeZone?: string | null): string {
  const { year, month, day } = studyDayDate(at, clampDayStartHour(dayStartHour), timeZone);
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The `YYYY-MM-DD` key `days` calendar days after `key` (before it when negative). */
export function addDaysToKey(key: string, days: number): string {
  const [year, month, day] = key.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The `YYYY-MM-DD` key of the calendar day before `key`. */
export function previousDayKey(key: string): string {
  return addDaysToKey(key, -1);
}

/**
 * When the study day `key` (a `studyDayKey`) begins: its rollover hour on
 * that date in `timeZone`. Turns a range of study days into the instants
 * that bound it, so a query and the keys it is grouped by agree.
 */
export function startOfStudyDayKey(
  key: string,
  dayStartHour: number,
  timeZone?: string | null,
): Date {
  const [year, month, day] = key.slice(0, 10).split("-").map(Number);
  return rolloverInstant(
    { year, month: month - 1, day },
    0,
    clampDayStartHour(dayStartHour),
    timeZone,
  );
}

/**
 * Consecutive study days ending today, or yesterday when today has no study
 * yet (the streak is still alive until today ends). `dayKeys` and `todayKey`
 * are `YYYY-MM-DD` study-day keys from `studyDayKey` or the database.
 */
export function studyStreak(dayKeys: Iterable<string>, todayKey: string): number {
  const days = new Set<string>();
  for (const key of dayKeys) days.add(String(key).slice(0, 10));
  if (days.size === 0) return 0;
  let cursor = todayKey.slice(0, 10);
  if (!days.has(cursor)) {
    cursor = previousDayKey(cursor);
    if (!days.has(cursor)) return 0;
  }
  let streak = 0;
  while (days.has(cursor)) {
    streak += 1;
    cursor = previousDayKey(cursor);
  }
  return streak;
}

/** Offset of `timeZone` from UTC at `at` in ms (positive when ahead of UTC). */
function timeZoneOffsetMs(at: Date, timeZone: string): number {
  try {
    const dtf = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const parts: Record<string, string> = {};
    for (const part of dtf.formatToParts(at)) parts[part.type] = part.value;
    const asUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour) % 24,
      Number(parts.minute),
      Number(parts.second),
    );
    return asUtc - Math.floor(at.getTime() / 1000) * 1000;
  } catch {
    return 0;
  }
}
