import { describe, expect, it } from "vitest";
import {
  billingUsage,
  formatUsageReset,
  isUsageLimitMessage,
  planUsageLabel,
  usageLimitReachedMessage,
  usagePercent,
  usagePercentLabel,
} from "@deephaus/shared";

const NOW = new Date("2026-12-02T15:00:00.000Z");

describe("usage limits as people see them", () => {
  it("rounds to whole percents, showing any use as at least 1% and only a full limit as 100%", () => {
    expect(usagePercent(0, 250)).toBe(0);
    expect(usagePercent(1, 8000)).toBe(1);
    expect(usagePercent(120, 3000)).toBe(4);
    expect(usagePercent(7999, 8000)).toBe(99);
    expect(usagePercent(8000, 8000)).toBe(100);
    expect(usagePercent(9000, 8000)).toBe(100);
  });

  it("says when the limit resets: a time today, a weekday this week, otherwise a date", () => {
    expect(formatUsageReset("2026-12-02T20:00:00.000Z", NOW, "UTC")).toBe("at 8:00 PM");
    expect(formatUsageReset("2026-12-04T09:30:00.000Z", NOW, "UTC")).toBe("Friday at 9:30 AM");
    expect(formatUsageReset("2027-01-01T00:00:00.000Z", NOW, "UTC")).toBe("on Jan 1");
    expect(formatUsageReset("2027-01-01T00:00:00.000Z", NOW, "America/Toronto")).toBe("on Dec 31 at 7:00 PM");
    expect(formatUsageReset(null, NOW)).toBeNull();
  });

  it("words a reached limit with its reset and an upgrade only where one applies", () => {
    const resetsAt = "2027-01-01T00:00:00.000Z";
    expect(usageLimitReachedMessage({ resetsAt, now: NOW, timeZone: "UTC" })).toBe(
      "You've reached your usage limit. It resets on Jan 1.",
    );
    expect(usageLimitReachedMessage({ resetsAt, canUpgrade: true, now: NOW, timeZone: "UTC" })).toBe(
      "You've reached your usage limit. It resets on Jan 1. Upgrade for a higher limit.",
    );
    expect(usagePercentLabel(42)).toBe("42% of your usage limit used");
  });

  it("recognises the new wording and the old credit errors still saved on past jobs", () => {
    expect(isUsageLimitMessage("You've reached your usage limit. It resets on Jan 1.")).toBe(true);
    expect(isUsageLimitMessage("AI_CREDITS_EXHAUSTED:250:250:5")).toBe(true);
    expect(isUsageLimitMessage("Monthly AI credits exhausted.")).toBe(true);
    expect(isUsageLimitMessage("You're out of AI credits for now.")).toBe(true);
    expect(isUsageLimitMessage("Something went wrong")).toBe(false);
  });

  it("reads usage from a new or an older billing status", () => {
    expect(billingUsage({ usage: { percentUsed: 37, resetsAt: "x", limitReached: false } })).toEqual({
      percentUsed: 37,
      resetsAt: "x",
      limitReached: false,
    });
    expect(billingUsage({ credits: { allowance: 100, used: 60, reserved: 5, periodEnd: "2027-01-01" } })).toEqual({
      percentUsed: 65,
      resetsAt: "2027-01-01",
      limitReached: false,
    });
  });

  it("describes plans relative to Basic, never in credits", () => {
    expect(planUsageLabel("basic")).toBe("Standard usage limit");
    expect(planUsageLabel("plus")).toBe("12× the usage of Basic");
    expect(planUsageLabel("pro")).toBe("32× the usage of Basic");
  });
});
