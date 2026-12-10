/**
 * Month grids for plain calendar dates (YYYY-MM-DD). Everything is worked out
 * in UTC so a date never shifts with the reader's time zone.
 */

export const DOW_LABELS = ["S", "M", "T", "W", "T", "F", "S"] as const;

export type CalendarCell = { key: string; day: number; inMonth: boolean };

/** A moment's date in this browser's zone. */
export function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Months since year 0, so neighbouring months are one apart. */
export function monthIndex(key: string): number {
  return Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1;
}

export function formatDateKey(key: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(`${key}T12:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}

export function addDays(key: string, days: number): string {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The same day some months on, or that month's last day when it is shorter. */
export function addMonths(key: string, months: number): string {
  const index = monthIndex(key) + months;
  const year = Math.floor(index / 12);
  const month = index % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(Number(key.slice(8, 10)), lastDay);
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

/** The month padded out to full Sunday-start weeks. */
export function monthCells(index: number): CalendarCell[] {
  const year = Math.floor(index / 12);
  const month = index % 12;
  const last = new Date(Date.UTC(year, month + 1, 0));
  const cursor = new Date(Date.UTC(year, month, 1));
  cursor.setUTCDate(cursor.getUTCDate() - cursor.getUTCDay());
  const cells: CalendarCell[] = [];
  while (cursor.getTime() <= last.getTime() || cells.length % 7 !== 0) {
    cells.push({
      key: cursor.toISOString().slice(0, 10),
      day: cursor.getUTCDate(),
      inMonth: cursor.getUTCMonth() === month,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return cells;
}
