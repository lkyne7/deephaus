import { describe, expect, it } from "vitest";
import {
  canStartFirstSession,
  dateFromKey,
  defaultExamDate,
  examInstant,
  firstSessionNewLimit,
  localDateKey,
  onboardingMetadata,
  signedInHref,
  writingStatus,
} from "../lib/onboarding";

const NEW_ACCOUNT = "2026-12-08T10:00:00Z";
const OLD_ACCOUNT = "2026-03-01T10:00:00Z";

describe("where a signed-in person goes", () => {
  it("sends a new account to setup once", () => {
    expect(signedInHref({ created_at: NEW_ACCOUNT, user_metadata: {} })).toBe("/onboarding");
    expect(signedInHref({ created_at: NEW_ACCOUNT, user_metadata: { onboarding_completed: true } })).toBe("/home");
  });

  it("leaves accounts from before setup alone, unless marked otherwise", () => {
    expect(signedInHref({ created_at: OLD_ACCOUNT, user_metadata: {} })).toBe("/home");
    expect(signedInHref({ created_at: OLD_ACCOUNT, user_metadata: { onboarding_completed: false } })).toBe(
      "/onboarding",
    );
  });
});

describe("the exam date", () => {
  it("round-trips a local day", () => {
    const day = new Date(2027, 2, 14);
    expect(localDateKey(day)).toBe("2027-03-14");
    expect(dateFromKey("2027-03-14")?.getTime()).toBe(day.getTime());
    expect(dateFromKey("14/03/2027")).toBeNull();
  });

  it("puts a date-only exam at 9 in the morning, local time", () => {
    const iso = examInstant("2027-03-14");
    expect(iso).not.toBeNull();
    const at = new Date(iso!);
    expect([at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()]).toEqual([
      2027, 2, 14, 9, 0,
    ]);
    expect(examInstant("soon")).toBeNull();
  });

  it("starts the picker four weeks out", () => {
    expect(localDateKey(defaultExamDate(new Date(2026, 11, 8, 15, 30)))).toBe("2027-01-05");
  });
});

describe("the saved answers", () => {
  const now = new Date("2026-12-08T12:00:00Z");

  it("saves the date only for goals that have one", () => {
    expect(
      onboardingMetadata({ goal: "exam", minutes: 20, examDate: "2027-03-14", platform: "ios", now }),
    ).toEqual({
      onboarding_completed: true,
      onboarding: {
        goal: "exam",
        daily_minutes: 20,
        exam_date: "2027-03-14",
        platform: "ios",
        completed_at: "2026-12-08T12:00:00.000Z",
      },
    });
    expect(
      onboardingMetadata({ goal: "lang", minutes: 30, examDate: "2027-03-14", platform: "android", now })
        .onboarding.exam_date,
    ).toBeNull();
    expect(
      onboardingMetadata({ goal: "cert", minutes: 30, examDate: "nope", platform: "ios", now }).onboarding
        .exam_date,
    ).toBeNull();
  });
});

describe("the first session", () => {
  it("raises today's new cards only when the budget gives fewer than five", () => {
    expect(firstSessionNewLimit(10)).toBe(5);
    expect(firstSessionNewLimit(20)).toBeNull();
  });

  it("starts at five cards, or with fewer once writing is done", () => {
    expect(canStartFirstSession(null)).toBe(false);
    expect(canStartFirstSession({ status: "running", cardsAdded: 4 })).toBe(false);
    expect(canStartFirstSession({ status: "running", cardsAdded: 5 })).toBe(true);
    expect(canStartFirstSession({ status: "ready", cardsAdded: 3 })).toBe(true);
    expect(canStartFirstSession({ status: "ready", cardsAdded: 0 })).toBe(false);
    expect(canStartFirstSession({ status: "failed", cardsAdded: 0 })).toBe(false);
    expect(canStartFirstSession({ status: "failed", cardsAdded: 2 })).toBe(true);
  });

  it("says how writing is going", () => {
    expect(writingStatus({ status: "running", phase: "uploading" })).toBe("Uploading");
    expect(writingStatus({ status: "running", cardsAdded: 7 })).toBe("Writing the rest · 7 cards ready");
    expect(writingStatus({ status: "ready", cardsAdded: 1 })).toBe("1 card ready");
    expect(writingStatus({ status: "failed", cardsAdded: 0 })).toBe("Those cards couldn't be written");
  });
});
