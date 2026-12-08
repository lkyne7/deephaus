import { describe, expect, it } from "vitest";

import {
  auc,
  brierSkillScore,
  compareLogLoss,
  confusionRates,
  evaluate,
  fsrs7Predictor,
  globalMeanPredictor,
  logLoss,
  movingAveragePredictor,
  normalizedEntropy,
  pairedBootstrap,
  reviewEventsFromLogs,
  smoothEce,
  stratumOf,
  userMeanPredictor,
  type ReviewEvent,
} from "../src/eval";
import { seededRandom } from "../src/exam/simulate";
import { usableFsrs7Weights, type FsrsGrade } from "../src/fsrs";
import { memoryEngine, type Memory } from "../src/memory";

const MINUTE = 60_000;
const DAY = 86_400_000;

describe("recall prediction metrics", () => {
  it("scores log loss in nats", () => {
    expect(logLoss([0.9, 0.9], [true, false])).toBeCloseTo((-Math.log(0.9) - Math.log(0.1)) / 2, 12);
  });

  it("gives the base-rate predictor a normalised entropy of 1 and a Brier skill of 0", () => {
    const outcomes = [true, true, true, false];
    const predictions = outcomes.map(() => 0.75);
    expect(normalizedEntropy(predictions, outcomes)).toBeCloseTo(1, 12);
    expect(brierSkillScore(predictions, outcomes)).toBeCloseTo(0, 12);
    expect(brierSkillScore([1, 1, 1, 0], outcomes)).toBe(1);
  });

  it("ranks with AUC, counting ties as half", () => {
    const outcomes = [false, false, true, true];
    expect(auc([0.1, 0.2, 0.8, 0.9], outcomes)).toBe(1);
    expect(auc([0.9, 0.8, 0.2, 0.1], outcomes)).toBe(0);
    expect(auc([0.5, 0.5, 0.5, 0.5], outcomes)).toBe(0.5);
    expect(auc([0.1, 0.5, 0.5, 0.9], outcomes)).toBe(0.875);
    expect(auc([0.1, 0.2], [true, true])).toBeNaN();
  });

  it("counts the confusion matrix at a threshold", () => {
    const rates = confusionRates([0.95, 0.92, 0.85, 0.5], [true, false, true, false], 0.9);
    expect(rates).toMatchObject({ truePositives: 1, falsePositives: 1, trueNegatives: 1, falseNegatives: 1 });
    expect(rates.positivePredictiveValue).toBe(0.5);
    expect(rates.truePositiveRate + rates.falseNegativeRate).toBe(1);
    expect(rates.trueNegativeRate + rates.falsePositiveRate).toBe(1);
  });

  it("measures calibration error without bins", () => {
    const random = seededRandom(7);
    const truth: number[] = [];
    const outcomes: boolean[] = [];
    for (let i = 0; i < 20_000; i++) {
      const p = 0.5 + random() * 0.5;
      truth.push(p);
      outcomes.push(random() < p);
    }
    // Calibrated predictions score near 0; predictions 0.1 too low score near 0.1.
    expect(smoothEce(truth, outcomes).value).toBeLessThan(0.015);
    const low = smoothEce(
      truth.map((p) => p - 0.1),
      outcomes,
    );
    expect(low.value).toBeGreaterThan(0.085);
    expect(low.value).toBeLessThan(0.105);
    // The reported width is the one at which the error equals the width.
    expect(low.bandwidth).toBeCloseTo(low.value, 3);
  });

  it("compares two models by resampling learners", () => {
    const learners = Array.from({ length: 30 }, (_, i) => ({ count: 100, first: 30 + (i % 3), second: 34 + (i % 5) }));
    const better = pairedBootstrap(learners, { seed: 3 });
    expect(better.difference).toBeLessThan(0);
    expect(better.high).toBeLessThan(0);
    expect(better.firstWins).toBe(1);
    const same = pairedBootstrap(learners.map((l) => ({ ...l, second: l.first })));
    expect(same.difference).toBe(0);
  });
});

/**
 * Learners whose memory really is FSRS-7 with the default weights, reviewing
 * at delays no scheduler chose. A harness that works must find that FSRS-7
 * with those weights is calibrated and beats every model that ignores time.
 */
function syntheticReviews(): ReviewEvent[] {
  const engine = memoryEngine();
  const random = seededRandom(20261208);
  const start = Date.parse("2026-01-01T00:00:00.000Z");
  const events: ReviewEvent[] = [];
  for (let user = 0; user < 40; user++) {
    for (let card = 0; card < 60; card++) {
      let memory: Memory | null = null;
      let atMs = start + random() * 30 * DAY;
      for (let review = 0; review < 8; review++) {
        // The first answer is right 70% of the time; later ones follow the curve.
        const recall: number = memory ? engine.recall(memory, atMs) : 0.7;
        const pick = random();
        const rating: FsrsGrade = random() >= recall ? 1 : pick < 0.15 ? 2 : pick < 0.85 ? 3 : 4;
        events.push({ userId: `user-${user}`, cardKey: `card-${card}:0`, atMs, rating, context: "study" });
        memory = engine.review(memory, atMs, rating);
        // Gaps from ten minutes to sixty days, even on a log scale.
        atMs += 10 * MINUTE * Math.exp(random() * Math.log((60 * DAY) / (10 * MINUTE)));
      }
    }
  }
  return events;
}

describe("memory model evaluation", () => {
  const events = syntheticReviews();
  const cutoffMs = [...events].sort((a, b) => a.atMs - b.atMs)[Math.floor(events.length / 2)].atMs;
  const wrongWeights = usableFsrs7Weights(undefined).map((weight, index) => (index < 4 ? weight * 6 : weight));
  const report = evaluate(
    events,
    [
      globalMeanPredictor(),
      userMeanPredictor(),
      movingAveragePredictor(),
      fsrs7Predictor(),
      fsrs7Predictor({ name: "FSRS-7, wrong weights", weightsFor: () => ({ fsrs7: wrongWeights }) }),
    ],
    { cutoffMs },
  );
  const [globalMean, userMean, movingAverage, fsrs7, wrong] = report.predictors;

  it("scores every review after the cutoff and nothing before it", () => {
    expect(report.trainingReviews + report.scoredReviews).toBe(events.length);
    expect(report.scoredReviews).toBe(events.filter((event) => event.atMs >= cutoffMs).length);
    expect(report.scoredLearners).toBe(40);
    for (const predictor of report.predictors) {
      expect(predictor.overall.count).toBe(report.scoredReviews);
      const inStrata = Object.values(predictor.strata).reduce((sum, panel) => sum + panel.count, 0);
      expect(inStrata).toBe(report.scoredReviews);
      expect(predictor.contexts.study.count).toBe(report.scoredReviews);
    }
  });

  it("finds the true model calibrated and ahead of models that ignore time", () => {
    expect(globalMean.overall.normalizedEntropy).toBeGreaterThan(0.99);
    expect(fsrs7.overall.normalizedEntropy).toBeLessThan(userMean.overall.normalizedEntropy - 0.1);
    expect(fsrs7.overall.normalizedEntropy).toBeLessThan(movingAverage.overall.normalizedEntropy - 0.1);
    expect(fsrs7.overall.auc).toBeGreaterThan(0.75);
    expect(fsrs7.overall.smoothEce).toBeLessThan(0.02);
    expect(fsrs7.overall.brierSkillScore).toBeGreaterThan(0.1);

    const versusAverage = compareLogLoss(fsrs7, movingAverage);
    expect(versusAverage.high).toBeLessThan(0);
    expect(versusAverage.firstWins).toBe(1);
  });

  it("catches a model with the wrong weights through calibration", () => {
    expect(wrong.overall.smoothEce).toBeGreaterThan(fsrs7.overall.smoothEce + 0.02);
    expect(wrong.overall.logLoss).toBeGreaterThan(fsrs7.overall.logLoss);
    expect(compareLogLoss(fsrs7, wrong).high).toBeLessThan(0);
  });

  it("reads forgetting curves at two delays and finds they never rise", () => {
    expect(fsrs7.temporal?.pairs).toBeGreaterThan(1000);
    expect(fsrs7.temporal?.riseShare).toBe(0);
    expect(fsrs7.temporal?.meanDrop).toBeGreaterThan(0.05);
    expect(globalMean.temporal).toBeNull();
  });

  it("gives FSRS-7 no edge on a card's first review", () => {
    // FSRS has no prediction before the first review, so it can only match the base rate there.
    const first = fsrs7.strata.first;
    if (first) expect(first.normalizedEntropy).toBeGreaterThan(0.98);
    expect(fsrs7.strata.sameDay?.normalizedEntropy).toBeLessThan(1);
  });
});

describe("review events from stored logs", () => {
  it("keys cloze ordinals separately, drops undone reviews and sorts by time", () => {
    const events = reviewEventsFromLogs([
      { user_id: "u", card_id: "c", cloze_ord: 2, rating: 3, review: "2026-12-02T00:00:00.000Z", response_ms: 4200 },
      { user_id: "u", card_id: "c", rating: 1, review: "2026-12-01T00:00:00.000Z", context: "exam" },
      { user_id: "u", card_id: "c", rating: 4, review: "2026-12-03T00:00:00.000Z", undone: true },
      { user_id: "u", card_id: "c", rating: 0, review: "2026-12-03T00:00:00.000Z" },
      { user_id: "u", card_id: "c", rating: 3, review: "not a date" },
    ]);
    expect(events.map((event) => event.cardKey)).toEqual(["c:0", "c:2"]);
    expect(events[0]).toMatchObject({ rating: 1, context: "exam", responseMs: null });
    expect(events[1].responseMs).toBe(4200);
  });

  it("sorts reviews into strata by time since the card was last seen", () => {
    expect(stratumOf(null)).toBe("first");
    expect(stratumOf(10 * MINUTE)).toBe("sameDay");
    expect(stratumOf(3 * DAY)).toBe("days1to7");
    expect(stratumOf(10 * DAY)).toBe("days7to30");
    expect(stratumOf(90 * DAY)).toBe("days30plus");
  });
});
