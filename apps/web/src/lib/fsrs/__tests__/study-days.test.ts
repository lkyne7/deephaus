import { describe, expect, it, vi } from "vitest";
import { STREAK_WINDOWS_DAYS, studyDays, widenedStreak } from "@/lib/fsrs/study-days";
import { consecutiveDays } from "./fake-db";

const LA = { dayStartHour: 4, timezone: "America/Los_Angeles" };

describe("studyDays", () => {
  // 6:30 pm on Dec 1 in Los Angeles; already Dec 2 in UTC.
  const days = studyDays(LA, new Date("2026-12-02T02:30:00Z"));

  it("keys moments by the user's day, not the server's", () => {
    expect(days.today).toBe("2026-12-01");
    expect(days.keyOf("2026-12-02T02:00:00Z")).toBe("2026-12-01");
    // 2 am on Dec 2 is before the rollover: still Dec 1's study day.
    expect(days.keyOf("2026-12-02T10:00:00Z")).toBe("2026-12-01");
    expect(days.keyOf("2026-12-02T12:00:00Z")).toBe("2026-12-02");
  });

  it("bounds a run of days by the instants they begin", () => {
    expect(days.key(-6)).toBe("2026-11-25");
    expect(days.startOf(days.key(1)).toISOString()).toBe("2026-12-02T12:00:00.000Z");
    expect(days.keyOf(days.startOf("2026-11-25"))).toBe("2026-11-25");
  });
});

describe("widenedStreak", () => {
  const now = new Date("2026-12-01T20:00:00Z");
  const today = "2026-12-01";

  it("reads only the first window for an ordinary streak", async () => {
    const load = vi.fn(async () => consecutiveDays(today, 12));
    expect(await widenedStreak(today, now, load)).toBe(12);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("counts a streak longer than the first window instead of stopping at its edge", async () => {
    const all = consecutiveDays(today, 300);
    const load = vi.fn(async (since: Date) => all.filter((key) => key >= since.toISOString().slice(0, 10)));

    expect(await widenedStreak(today, now, load)).toBe(300);
    expect(load).toHaveBeenCalledTimes(2);
    const daysBack = (since: Date) => Math.round((now.getTime() - since.getTime()) / 86_400_000);
    expect(load.mock.calls.map(([since]) => daysBack(since))).toEqual(STREAK_WINDOWS_DAYS.slice(0, 2));
  });

  it("starts from days already loaded for the first window", async () => {
    const load = vi.fn(async () => consecutiveDays(today, 300));
    expect(await widenedStreak(today, now, load, consecutiveDays(today, 30))).toBe(30);
    expect(load).not.toHaveBeenCalled();
    expect(await widenedStreak(today, now, load, consecutiveDays(today, 201))).toBe(300);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
