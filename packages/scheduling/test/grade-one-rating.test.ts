import { describe, expect, it } from "vitest";

import { buildScheduler, type CardReviewRow, type FsrsGrade } from "../src/fsrs";

const DAY = 86_400_000;
const NOW = new Date("2026-12-01T15:30:00.000Z");
const GRADES: FsrsGrade[] = [1, 2, 3, 4];

/** Deterministic 32-bit RNG (mulberry32), so a failure can be reproduced. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stored row in any shape the app holds: new, learning, review, relearning; FSRS-6 or FSRS-7. */
function randomRow(next: () => number): CardReviewRow | null {
  const kind = next();
  if (kind < 0.08) return null;
  const state = kind < 0.16 ? 0 : kind < 0.3 ? 1 : kind < 0.88 ? 2 : 3;
  const stability = state === 0 ? 0 : 0.05 + next() ** 3 * 900;
  const lastReviewAgo = next() ** 2 * 400 * DAY;
  const fsrs7 = next() < 0.7;
  return {
    // Overdue, due now and not yet due all occur.
    due: new Date(NOW.getTime() + (next() - 0.6) * stability * DAY).toISOString(),
    stability,
    difficulty: state === 0 ? 0 : 1 + next() * 9,
    elapsed_days: Math.floor(next() * 30),
    scheduled_days: state === 2 ? Math.max(1, Math.round(stability)) : 0,
    reps: state === 0 ? 0 : 1 + Math.floor(next() * 30),
    lapses: Math.floor(next() * 5),
    state,
    last_review: state === 0 ? null : new Date(NOW.getTime() - lastReviewAgo).toISOString(),
    learning_steps: state === 1 || state === 3 ? Math.floor(next() * 2) : 0,
    stability_fast: fsrs7 && state !== 0 ? stability * (0.2 + next() * 12) : null,
    fsrs_version: fsrs7 ? 7 : 6,
  };
}

describe("grading one rating", () => {
  it.each([
    ["without fuzz", { enableFuzz: false }],
    ["with fuzz", { enableFuzz: true }],
    ["at 85% retention", { enableFuzz: true, requestRetention: 0.85 }],
    [
      "with easy days",
      {
        enableFuzz: true,
        easyDays: ["normal", "reduced", "normal", "minimum", "normal", "reduced", "minimum"],
        timezone: "America/Toronto",
      },
    ],
  ] as const)("gives what the preview holds for that rating (%s)", (_name, options) => {
    const scheduler = buildScheduler({ ...options, easyDays: "easyDays" in options ? [...options.easyDays] : undefined });
    const next = rng(20261201);
    for (let i = 0; i < 400; i++) {
      const input = { cardKey: `card-${i}:0`, review: randomRow(next), now: NOW };
      const preview = scheduler.preview(input);
      for (const rating of GRADES) {
        expect(scheduler.grade({ ...input, rating })).toEqual(preview[rating]);
        expect(scheduler.advance({ ...input, rating })).toEqual(preview[rating].next);
      }
    }
  });

  it("gives what the preview holds when the memory is rebuilt from a complete history", () => {
    const scheduler = buildScheduler({ enableFuzz: true });
    const first = new Date(NOW.getTime() - 40 * DAY);
    const second = new Date(NOW.getTime() - 30 * DAY);
    const afterFirst = scheduler.grade({ cardKey: "replayed:0", review: null, now: first, rating: 3 });
    const afterSecond = scheduler.grade({
      cardKey: "replayed:0",
      review: afterFirst.next,
      now: second,
      rating: 3,
    });
    const input = {
      cardKey: "replayed:0",
      review: afterSecond.next,
      now: NOW,
      history: [
        { rating: 3, state: 0, review: first.toISOString() },
        { rating: 3, state: afterFirst.next.state, review: second.toISOString() },
      ],
    };
    const preview = scheduler.preview(input);
    for (const rating of GRADES) {
      expect(scheduler.grade({ ...input, rating })).toEqual(preview[rating]);
      expect(scheduler.advance({ ...input, rating })).toEqual(preview[rating].next);
    }
  });
});
