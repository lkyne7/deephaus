import { describe, expect, it } from "vitest";
import { computeHeatmapStats } from "../../packages/shared/src/heatmap-stats";

describe("computeHeatmapStats", () => {
  const today = new Date(2026, 11, 10, 15);

  it("averages from the first review, not from January", () => {
    const stats = computeHeatmapStats({ "2026-12-07": 10, "2026-12-10": 6 }, 2026, today);
    expect(stats.dailyAverage).toBe(4);
    expect(stats.daysLearnedPct).toBe(0.5);
  });

  it("counts the whole year for someone who started before it", () => {
    const stats = computeHeatmapStats({ "2025-12-31": 5, "2026-01-01": 344 }, 2026, today);
    expect(stats.dailyAverage).toBe(1);
  });

  it("counts every day across a clock change", () => {
    const stats = computeHeatmapStats({ "2026-03-01": 30 }, 2026, new Date(2026, 2, 30));
    expect(stats.dailyAverage).toBe(1);
  });

  it("is zero with no reviews, and for a year that hasn't started", () => {
    expect(computeHeatmapStats({}, 2026, today)).toMatchObject({ dailyAverage: 0, daysLearnedPct: 0 });
    expect(computeHeatmapStats({}, 2027, today)).toMatchObject({ dailyAverage: 0, daysLearnedPct: 0 });
  });
});
