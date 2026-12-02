import { describe, expect, it } from "vitest";
import {
  simulateReviews,
  simulateReviewsInSlices,
  type SimulatorCardState,
  type SimulatorOptions,
} from "@/lib/fsrs/simulator";

function deck(size: number): SimulatorCardState[] {
  const now = Date.now();
  return Array.from({ length: size }, (_, n) => ({
    stability: 2 + (n % 40),
    stabilityFast: null,
    fsrsVersion: n % 3 === 0 ? 7 : 6,
    difficulty: 3 + (n % 6),
    state: n % 17 === 0 ? 3 : 2,
    // Some overdue, the rest spread over the coming weeks.
    due: new Date(now + ((n % 45) - 5) * 86_400_000).toISOString(),
    lastReview: new Date(now - (1 + (n % 30)) * 86_400_000).toISOString(),
    scheduledDays: 1 + (n % 30),
    reps: 1 + (n % 9),
    lapses: n % 4,
    learningSteps: 0,
  }));
}

const options: SimulatorOptions = {
  days: 60,
  newPerDay: 15,
  newCardsRemaining: 400,
  desiredRetention: 0.9,
  cards: deck(1500),
};

describe("the forecast in slices", () => {
  it("gives the same projection as running it in one go", async () => {
    const whole = simulateReviews(options);
    const sliced = await simulateReviewsInSlices(options);

    expect(sliced).toEqual(whole);
    expect(whole.days).toHaveLength(60);
    expect(whole.summary.totalNew).toBe(400);
    expect(whole.summary.totalReviews).toBeGreaterThan(1500);
  });

  it("lets other work run while it computes", async () => {
    let turns = 0;
    let running = true;
    // Something else the same process is answering.
    const other = (async () => {
      while (running) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        turns += 1;
      }
    })();

    // A slice length of zero hands over at every pause, whatever the machine's speed.
    const sliced = await simulateReviewsInSlices(options, 0);
    running = false;
    await other;

    expect(sliced).toEqual(simulateReviews(options));
    expect(turns).toBeGreaterThan(10);
  });
});
