import { describe, expect, it } from "vitest";

import {
  addDaysToKey,
  previousDayKey,
  startOfNextStudyDay,
  startOfStudyDay,
  startOfStudyDayKey,
  studyDayKey,
  studyStreak,
} from "../src/day-start";
import { applyReviewToCounts, isStillDueToday } from "../src/session-counts";

const NY = "America/New_York";
const SYDNEY = "Australia/Sydney";

const iso = (date: Date) => date.toISOString();

describe("startOfStudyDay", () => {
  it("snaps to the rollover hour in the saved timezone", () => {
    // 10:00 EST on a plain day; 4 am EST is 09:00 UTC.
    expect(iso(startOfStudyDay(new Date("2026-11-30T15:00:00Z"), 4, NY))).toBe(
      "2026-11-30T09:00:00.000Z",
    );
    // 02:00 EST is before the 4 am rollover: still yesterday's study day.
    expect(iso(startOfStudyDay(new Date("2026-11-30T07:00:00Z"), 4, NY))).toBe(
      "2026-11-29T09:00:00.000Z",
    );
  });

  it("uses midnight's own offset on the day clocks fall back", () => {
    // 1 Nov 2026: New York leaves EDT (-4) for EST (-5) at 2 am. At 10 am EST
    // the offset is -5, but midnight that day was still EDT: 04:00 UTC.
    const now = new Date("2026-11-01T15:00:00Z");
    expect(iso(startOfStudyDay(now, 0, NY))).toBe("2026-11-01T04:00:00.000Z");
    // 1 am happens twice that day; the day starts at the first one (EDT).
    expect(iso(startOfStudyDay(now, 1, NY))).toBe("2026-11-01T05:00:00.000Z");
    // 4 am is after the change, so it is EST.
    expect(iso(startOfStudyDay(now, 4, NY))).toBe("2026-11-01T09:00:00.000Z");
  });

  it("uses midnight's own offset on the day clocks spring forward", () => {
    // 8 Mar 2026: New York goes from EST (-5) to EDT (-4) at 2 am.
    const now = new Date("2026-03-08T16:00:00Z"); // noon EDT
    expect(iso(startOfStudyDay(now, 0, NY))).toBe("2026-03-08T05:00:00.000Z");
    expect(iso(startOfStudyDay(now, 1, NY))).toBe("2026-03-08T06:00:00.000Z");
    // 2 am never happens that day: the day starts when clocks jump to 3 am.
    expect(iso(startOfStudyDay(now, 2, NY))).toBe("2026-03-08T07:00:00.000Z");
    expect(iso(startOfStudyDay(now, 4, NY))).toBe("2026-03-08T08:00:00.000Z");
  });

  it("handles a southern-hemisphere change day", () => {
    // 5 Apr 2026: Sydney leaves AEDT (+11) for AEST (+10) at 3 am.
    const now = new Date("2026-04-05T02:00:00Z"); // noon AEST
    expect(iso(startOfStudyDay(now, 0, SYDNEY))).toBe("2026-04-04T13:00:00.000Z");
    expect(iso(startOfStudyDay(now, 4, SYDNEY))).toBe("2026-04-04T18:00:00.000Z");
  });

  it("falls back to UTC for an unknown timezone", () => {
    expect(iso(startOfStudyDay(new Date("2026-11-30T15:00:00Z"), 4, "Not/AZone"))).toBe(
      "2026-11-30T04:00:00.000Z",
    );
  });
});

describe("startOfNextStudyDay", () => {
  it("is the next rollover in the saved timezone, across a clock change", () => {
    // 31 Oct 2026 8 pm EDT; the next midnight is 1 Nov 00:00 EDT = 04:00 UTC,
    // and the 4 am rollover on 1 Nov is after the change: 09:00 UTC.
    const now = new Date("2026-11-01T00:00:00Z");
    expect(iso(startOfNextStudyDay(now, 0, NY))).toBe("2026-11-01T04:00:00.000Z");
    expect(iso(startOfNextStudyDay(now, 4, NY))).toBe("2026-11-01T09:00:00.000Z");
  });
});

describe("studyDayKey", () => {
  it("is the user's own date, not the UTC date", () => {
    // Tuesday 9 pm EST is 02:00 UTC on Wednesday.
    expect(studyDayKey(new Date("2026-12-02T02:00:00Z"), 4, NY)).toBe("2026-12-01");
    // Before the rollover hour counts toward the day before.
    expect(studyDayKey(new Date("2026-12-02T08:30:00Z"), 4, NY)).toBe("2026-12-01");
    expect(studyDayKey(new Date("2026-12-02T09:00:00Z"), 4, NY)).toBe("2026-12-02");
  });

  it("keeps the right day on a clock-change day", () => {
    // 1 Nov 2026 00:30 EDT (04:30 UTC) with a midnight rollover is 1 Nov,
    // though today's EST offset would read it as 23:30 on 31 Oct.
    expect(studyDayKey(new Date("2026-11-01T04:30:00Z"), 0, NY)).toBe("2026-11-01");
  });
});

describe("studyStreak", () => {
  it("counts a New York evening session that crosses UTC midnight", () => {
    // Monday 6 pm EST (23:00 UTC Mon) and Tuesday 9 pm EST (02:00 UTC Wed):
    // in UTC there is no Tuesday, but the user studied two days running.
    const reviews = ["2026-11-30T23:00:00Z", "2026-12-02T02:00:00Z"];
    const days = reviews.map((at) => studyDayKey(new Date(at), 4, NY));
    expect(days).toEqual(["2026-11-30", "2026-12-01"]);
    // Wednesday 10 am EST, nothing studied yet today: the streak stands at 2.
    const today = studyDayKey(new Date("2026-12-02T15:00:00Z"), 4, NY);
    expect(studyStreak(days, today)).toBe(2);
    // The same reviews grouped by UTC date leave a gap on Tuesday.
    const utcDays = reviews.map((at) => at.slice(0, 10));
    expect(studyStreak(utcDays, "2026-12-02")).toBe(1);
  });

  it("counts across a daylight-saving change", () => {
    // Midnight rollover; studied 31 Oct, 1 Nov (change day) and 2 Nov at
    // 00:30 local each time.
    const reviews = ["2026-10-31T04:30:00Z", "2026-11-01T04:30:00Z", "2026-11-02T05:30:00Z"];
    const days = reviews.map((at) => studyDayKey(new Date(at), 0, NY));
    expect(days).toEqual(["2026-10-31", "2026-11-01", "2026-11-02"]);
    expect(studyStreak(days, "2026-11-02")).toBe(3);
  });

  it("ends when yesterday was missed, and survives until today ends", () => {
    expect(studyStreak(["2026-11-28", "2026-11-29"], "2026-11-30")).toBe(2);
    expect(studyStreak(["2026-11-28"], "2026-11-30")).toBe(0);
    expect(studyStreak(["2026-11-29", "2026-11-30"], "2026-11-30")).toBe(2);
    expect(studyStreak([], "2026-11-30")).toBe(0);
  });

  it("accepts database dates and steps over month and year ends", () => {
    expect(previousDayKey("2027-01-01")).toBe("2026-12-31");
    expect(previousDayKey("2028-03-01")).toBe("2028-02-29");
    expect(studyStreak(["2026-12-31", "2027-01-01T00:00:00"], "2027-01-01")).toBe(2);
  });
});

describe("isStillDueToday", () => {
  it("reads the rollover in the saved timezone", () => {
    // 10 pm EST Monday (03:00 UTC Tue). The study day ends at 4 am EST =
    // 09:00 UTC Tuesday.
    const asOf = Date.parse("2026-12-01T03:00:00Z");
    expect(isStillDueToday("2026-12-01T08:59:00Z", asOf, 4, NY)).toBe(true);
    expect(isStillDueToday("2026-12-01T09:00:00Z", asOf, 4, NY)).toBe(false);
    // In Sydney the same instant is 2 pm Tuesday; the day ends 4 am Wednesday
    // AEDT = 17:00 UTC Tuesday.
    expect(isStillDueToday("2026-12-01T16:59:00Z", asOf, 4, SYDNEY)).toBe(true);
    expect(isStillDueToday("2026-12-01T17:00:00Z", asOf, 4, SYDNEY)).toBe(false);
  });

  it("drives the remaining counts after a review", () => {
    const asOf = Date.parse("2026-12-01T03:00:00Z");
    const counts = { due: 3, learning: 1, new: 5 };
    const before = { is_new: true, state: 0 };
    const learningAgain = { state: 1, due: "2026-12-01T08:00:00Z" };
    expect(applyReviewToCounts(counts, before, learningAgain, 4, asOf, NY)).toEqual({
      due: 4,
      learning: 2,
      new: 4,
    });
    // In UTC the 4 am rollover already passed at 04:00 UTC, so 08:00 is tomorrow.
    expect(applyReviewToCounts(counts, before, learningAgain, 4, asOf, "UTC")).toEqual({
      due: 3,
      learning: 1,
      new: 4,
    });
  });
});

describe("startOfStudyDayKey", () => {
  it("is the instant the keyed study day begins, and the day's own key", () => {
    for (const [key, hour, zone] of [
      ["2026-11-30", 4, NY],
      ["2026-03-08", 2, NY], // 2 am never happens: the day starts at the jump
      ["2026-11-01", 1, NY], // 1 am happens twice: the first one
      ["2026-04-05", 4, SYDNEY],
      ["2026-01-01", 0, null],
    ] as const) {
      const start = startOfStudyDayKey(key, hour, zone);
      expect(studyDayKey(start, hour, zone)).toBe(key);
      expect(studyDayKey(new Date(start.getTime() - 1), hour, zone)).toBe(previousDayKey(key));
    }
    expect(iso(startOfStudyDayKey("2026-11-30", 4, NY))).toBe("2026-11-30T09:00:00.000Z");
  });
});

describe("addDaysToKey", () => {
  it("steps over month and year ends in either direction", () => {
    expect(addDaysToKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToKey("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDaysToKey("2026-11-30", 0)).toBe("2026-11-30");
  });
});
