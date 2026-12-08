import type { FsrsGrade, FsrsWeights } from "../fsrs.js";
import { memoryEngine, type Memory } from "../memory.js";

/**
 * One review, as a memory model sees it: who, which card, when, and the grade.
 * The outcome to predict is `rating > 1` (anything but Again); the four-way
 * rating stays available to models as an input once the review has happened.
 */
export interface ReviewEvent {
  userId: string;
  /** The scheduling unit: a card, or one cloze or occlusion ordinal of it. */
  cardKey: string;
  atMs: number;
  rating: FsrsGrade;
  /** Card state before the review (0 = new), when recorded. */
  state?: number | null;
  responseMs?: number | null;
  /** Where the review happened: 'study', 'exam' or 'cram'. */
  context?: string | null;
}

/**
 * A memory model under test. The harness walks each learner's reviews in time
 * order, asking for a prediction before showing the outcome:
 * `predict(event)` then `observe(event)`. A model may read `event.rating`
 * only in `observe`.
 */
export interface Predictor {
  name: string;
  /** Called once with every review before the cutoff, in time order, before any prediction. */
  fit?(training: readonly ReviewEvent[]): void;
  /** Probability the card is recalled at this review. */
  predict(event: ReviewEvent): number;
  observe(event: ReviewEvent): void;
  /**
   * Probability of recall `elapsedMs` after the card's latest observed review,
   * if nothing else is reviewed meanwhile. Models that hold a forgetting curve
   * implement this so the harness can check the curve never rises with delay.
   */
  recallAfter?(userId: string, cardKey: string, elapsedMs: number): number | null;
}

const recalled = (event: ReviewEvent) => event.rating > 1;

function meanRecall(events: readonly ReviewEvent[], fallback: number): number {
  if (events.length === 0) return fallback;
  let hits = 0;
  for (const event of events) if (recalled(event)) hits++;
  return hits / events.length;
}

/** Predicts the training set's overall recall rate for every review. */
export function globalMeanPredictor(fallback = 0.9): Predictor {
  let rate = fallback;
  return {
    name: "Global mean",
    fit(training) {
      rate = meanRecall(training, fallback);
    },
    predict: () => rate,
    observe: () => {},
  };
}

/**
 * Predicts each learner's own recall rate so far, pulled towards the global
 * rate while the learner has few reviews (`priorWeight` imagined reviews at
 * the global rate).
 */
export function userMeanPredictor(options: { priorWeight?: number; fallback?: number } = {}): Predictor {
  const { priorWeight = 10, fallback = 0.9 } = options;
  let globalRate = fallback;
  const seen = new Map<string, { count: number; hits: number }>();
  return {
    name: "Learner mean",
    fit(training) {
      globalRate = meanRecall(training, fallback);
    },
    predict(event) {
      const user = seen.get(event.userId);
      if (!user) return globalRate;
      return (user.hits + priorWeight * globalRate) / (user.count + priorWeight);
    },
    observe(event) {
      const user = seen.get(event.userId) ?? { count: 0, hits: 0 };
      user.count++;
      if (recalled(event)) user.hits++;
      seen.set(event.userId, user);
    },
  };
}

/**
 * Predicts a running average of the learner's recent results that forgets old
 * ones: after each review the average moves `rate` of the way to the outcome.
 * It knows nothing about cards or time, so any model worth serving must beat it.
 */
export function movingAveragePredictor(options: { rate?: number; fallback?: number } = {}): Predictor {
  const { rate = 0.05, fallback = 0.9 } = options;
  let globalRate = fallback;
  const averages = new Map<string, number>();
  return {
    name: "Moving average",
    fit(training) {
      globalRate = meanRecall(training, fallback);
    },
    predict: (event) => averages.get(event.userId) ?? globalRate,
    observe(event) {
      const current = averages.get(event.userId) ?? globalRate;
      averages.set(event.userId, current + rate * ((recalled(event) ? 1 : 0) - current));
    },
  };
}

export interface Fsrs7PredictorOptions {
  name?: string;
  /** Weights per learner; a learner without any gets the library defaults. */
  weightsFor?: (userId: string) => FsrsWeights | undefined;
  /** Used for first reviews until `fit` has seen training data. */
  fallback?: number;
}

/**
 * FSRS-7 as the app runs it: each card's memory is updated at every review
 * and read at the next. FSRS has no prediction for a card's first review, so
 * those get the training set's first-review recall rate.
 */
export function fsrs7Predictor(options: Fsrs7PredictorOptions = {}): Predictor {
  const { name = "FSRS-7, default weights", weightsFor, fallback = 0.9 } = options;
  let firstReviewRate = fallback;
  const memories = new Map<string, Memory>();
  const key = (userId: string, cardKey: string) => `${userId}\u0000${cardKey}`;
  const engineFor = (userId: string) => memoryEngine(weightsFor?.(userId));
  return {
    name,
    fit(training) {
      const first = new Set<string>();
      const firsts: ReviewEvent[] = [];
      for (const event of training) {
        const id = key(event.userId, event.cardKey);
        if (first.has(id)) continue;
        first.add(id);
        firsts.push(event);
      }
      firstReviewRate = meanRecall(firsts, fallback);
    },
    predict(event) {
      const memory = memories.get(key(event.userId, event.cardKey));
      return memory ? engineFor(event.userId).recall(memory, event.atMs) : firstReviewRate;
    },
    observe(event) {
      const id = key(event.userId, event.cardKey);
      memories.set(id, engineFor(event.userId).review(memories.get(id) ?? null, event.atMs, event.rating));
    },
    recallAfter(userId, cardKey, elapsedMs) {
      const memory = memories.get(key(userId, cardKey));
      return memory ? engineFor(userId).recall(memory, memory.lastReviewMs + elapsedMs) : null;
    },
  };
}
