import { describe, expect, it } from "vitest";
import {
  MINUTES_PER_DAILY_NEW_CARD,
  WORKLOAD_RAMP,
  newCardsForMinutes,
  workloadRamp,
} from "@deephaus/shared";
import { simulateReviews } from "@/lib/fsrs/simulator";

/** The exam planner's default time per review. */
const SECONDS_PER_REVIEW = 20;

function minutesPerDay(newPerDay: number, from: number, to: number): number {
  const { days } = simulateReviews({
    days: 90,
    newPerDay,
    newCardsRemaining: 100_000,
    desiredRetention: 0.9,
    cards: [],
    seed: 7,
  });
  const window = days.slice(from, to);
  const cards = window.reduce((sum, day) => sum + day.total, 0) / window.length;
  return (cards * SECONDS_PER_REVIEW) / 60;
}

describe("daily minutes → new cards", () => {
  it("turns a time budget into new cards a day", () => {
    expect(newCardsForMinutes(10)).toBe(4);
    expect(newCardsForMinutes(20)).toBe(8);
    expect(newCardsForMinutes(60)).toBe(24);
    expect(newCardsForMinutes(0)).toBe(2);
    expect(newCardsForMinutes(Number.NaN)).toBe(2);
    expect(newCardsForMinutes(10_000)).toBe(200);
  });

  it("matches the simulator: the budget fits month three, not just week one", () => {
    const perDay = newCardsForMinutes(20);
    const monthThree = minutesPerDay(perDay, 77, 90);
    // Within a quarter of the budget, either way.
    expect(monthThree).toBeGreaterThan(20 * 0.75);
    expect(monthThree).toBeLessThan(20 * 1.25);
    expect(monthThree / perDay).toBeCloseTo(MINUTES_PER_DAILY_NEW_CARD, 0);
  });

  it("ramps up the way the simulator does", () => {
    const perDay = 10;
    const settled = minutesPerDay(perDay, 77, 90);
    const week = minutesPerDay(perDay, 0, 7) / settled;
    const month = minutesPerDay(perDay, 21, 28) / settled;
    expect(week).toBeCloseTo(WORKLOAD_RAMP[0]!.share, 1);
    expect(month).toBeCloseTo(WORKLOAD_RAMP[1]!.share, 1);
  });

  it("describes the ramp in minutes", () => {
    expect(workloadRamp(20).map((step) => step.minutes)).toEqual([4, 10, 20]);
  });
});
