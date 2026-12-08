import { seededRandom } from "../exam/simulate.js";
import type { FsrsGrade } from "../fsrs.js";
import {
  clipProbability,
  DEFAULT_THRESHOLDS,
  logLossOf,
  metricPanel,
  pairedBootstrap,
  type MetricPanel,
  type PairedDifference,
} from "./metrics.js";
import type { Predictor, ReviewEvent } from "./predictors.js";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * Which kind of review a prediction was for. Models differ most on first and
 * same-day reviews, and only the later bands decide review intervals, so a
 * single pooled score hides what matters.
 */
export const STRATA = ["first", "sameDay", "days1to7", "days7to30", "days30plus"] as const;
export type Stratum = (typeof STRATA)[number];

export function stratumOf(elapsedMs: number | null): Stratum {
  if (elapsedMs === null) return "first";
  if (elapsedMs < DAY_MS) return "sameDay";
  if (elapsedMs < 7 * DAY_MS) return "days1to7";
  if (elapsedMs < 30 * DAY_MS) return "days7to30";
  return "days30plus";
}

/** Whether a model's forgetting curves behave like forgetting curves. */
export interface TemporalCheck {
  /** Pairs of delays (shorter, longer) the curve was read at. */
  pairs: number;
  /** Share of pairs where predicted recall was higher after the longer delay. 0 for a valid curve. */
  riseShare: number;
  /**
   * Mean fall in predicted recall from the shorter delay to the longer. Near 0
   * means the curves are flat: the model passes the rise check without
   * knowing anything about time.
   */
  meanDrop: number;
}

export interface PredictorReport {
  name: string;
  overall: MetricPanel;
  /** Only strata that had scored reviews. */
  strata: Partial<Record<Stratum, MetricPanel>>;
  /** Scores by study context ('study', 'exam', 'cram'), where reviews carry one. */
  contexts: Record<string, MetricPanel>;
  temporal: TemporalCheck | null;
  /** Per learner: scored reviews and their summed log loss, for paired comparisons. */
  learners: Map<string, { count: number; logLoss: number }>;
}

export interface EvaluationReport {
  cutoffMs: number;
  trainingReviews: number;
  scoredReviews: number;
  scoredLearners: number;
  predictors: PredictorReport[];
}

export interface EvaluationOptions {
  /**
   * One calendar cutoff for everyone. Reviews before it are training data and
   * history; reviews at or after it are scored, and nothing is refitted on
   * them. Models still update their per-card state as scored reviews pass.
   */
  cutoffMs: number;
  thresholds?: readonly number[];
  /** Upper bound on delay pairs read for the temporal check. 0 turns it off. */
  temporalPairs?: number;
  seed?: number;
}

/**
 * Scores each model on the reviews after the cutoff. Every model sees the same
 * reviews in the same order and must predict all of them, first reviews and
 * same-day reviews included, so no model is flattered by skipping the reviews
 * it finds hard.
 */
export function evaluate(
  events: readonly ReviewEvent[],
  predictors: readonly Predictor[],
  options: EvaluationOptions,
): EvaluationReport {
  const { cutoffMs, thresholds = DEFAULT_THRESHOLDS, temporalPairs = 20_000, seed = 1 } = options;
  const ordered = [...events].sort((a, b) => a.atMs - b.atMs);
  const training = ordered.filter((event) => event.atMs < cutoffMs);
  const scoredCount = ordered.length - training.length;

  // The stratum and outcome of each scored review, shared by all models.
  const outcomes: boolean[] = [];
  const strata: Stratum[] = [];
  const contexts: (string | null)[] = [];
  const users: string[] = [];
  const lastReview = new Map<string, number>();
  for (const event of ordered) {
    const id = `${event.userId}\u0000${event.cardKey}`;
    if (event.atMs >= cutoffMs) {
      const previous = lastReview.get(id);
      outcomes.push(event.rating > 1);
      strata.push(stratumOf(previous === undefined ? null : event.atMs - previous));
      contexts.push(event.context ?? null);
      users.push(event.userId);
    }
    lastReview.set(id, event.atMs);
  }

  const probeEvery = temporalPairs > 0 ? Math.max(1, Math.ceil(scoredCount / temporalPairs)) : 0;
  const reports = predictors.map((predictor): PredictorReport => {
    predictor.fit?.(training);
    const predictions: number[] = [];
    const learners = new Map<string, { count: number; logLoss: number }>();
    const random = seededRandom(seed);
    let pairs = 0;
    let rises = 0;
    let dropSum = 0;

    for (const event of ordered) {
      if (event.atMs >= cutoffMs) {
        const prediction = clipProbability(predictor.predict(event));
        predictions.push(prediction);
        const learner = learners.get(event.userId) ?? { count: 0, logLoss: 0 };
        learner.count++;
        learner.logLoss += logLossOf(prediction, event.rating > 1);
        learners.set(event.userId, learner);
      }
      predictor.observe(event);

      if (probeEvery && predictor.recallAfter && event.atMs >= cutoffMs && predictions.length % probeEvery === 0) {
        // Two delays between a minute and three years, even on a log scale.
        const delay = () => MINUTE_MS * Math.exp(random() * Math.log((3 * 365 * DAY_MS) / MINUTE_MS));
        const [shorter, longer] = [delay(), delay()].sort((a, b) => a - b);
        const sooner = predictor.recallAfter(event.userId, event.cardKey, shorter);
        const later = predictor.recallAfter(event.userId, event.cardKey, longer);
        if (sooner !== null && later !== null) {
          pairs++;
          if (later > sooner + 1e-9) rises++;
          dropSum += sooner - later;
        }
      }
    }

    const subset = (keep: (index: number) => boolean) => {
      const predicted: number[] = [];
      const recalled: boolean[] = [];
      for (let i = 0; i < predictions.length; i++) {
        if (!keep(i)) continue;
        predicted.push(predictions[i]);
        recalled.push(outcomes[i]);
      }
      return predicted.length > 0 ? metricPanel(predicted, recalled, thresholds) : null;
    };

    const byStratum: Partial<Record<Stratum, MetricPanel>> = {};
    for (const stratum of STRATA) {
      const panel = subset((i) => strata[i] === stratum);
      if (panel) byStratum[stratum] = panel;
    }
    const byContext: Record<string, MetricPanel> = {};
    for (const context of new Set(contexts)) {
      if (context === null) continue;
      const panel = subset((i) => contexts[i] === context);
      if (panel) byContext[context] = panel;
    }

    return {
      name: predictor.name,
      overall: metricPanel(predictions, outcomes, thresholds),
      strata: byStratum,
      contexts: byContext,
      temporal: pairs > 0 ? { pairs, riseShare: rises / pairs, meanDrop: dropSum / pairs } : null,
      learners,
    };
  });

  return {
    cutoffMs,
    trainingReviews: training.length,
    scoredReviews: scoredCount,
    scoredLearners: new Set(users).size,
    predictors: reports,
  };
}

/**
 * Whether one model's log loss is reliably lower than another's on the same
 * scored reviews, resampling learners. A negative difference favours `first`.
 */
export function compareLogLoss(
  first: PredictorReport,
  second: PredictorReport,
  options: { iterations?: number; seed?: number; interval?: number } = {},
): PairedDifference {
  const learners: { count: number; first: number; second: number }[] = [];
  for (const [userId, mine] of first.learners) {
    const theirs = second.learners.get(userId);
    if (!theirs || theirs.count !== mine.count) {
      throw new Error(`"${first.name}" and "${second.name}" were not scored on the same reviews`);
    }
    learners.push({ count: mine.count, first: mine.logLoss, second: theirs.logLoss });
  }
  return pairedBootstrap(learners, options);
}

/** The columns of `review_logs` the harness reads. */
export interface ReviewLogRow {
  user_id: string;
  card_id: string;
  cloze_ord?: number | null;
  rating: number;
  state?: number | null;
  /** Effective answer time, as an ISO string or epoch milliseconds. */
  review: string | number;
  undone?: boolean | number | null;
  context?: string | null;
  response_ms?: number | null;
}

/** Review events from stored logs, in time order. Undone reviews and invalid rows are left out. */
export function reviewEventsFromLogs(rows: readonly ReviewLogRow[]): ReviewEvent[] {
  const events: ReviewEvent[] = [];
  for (const row of rows) {
    if (row.undone) continue;
    const atMs = typeof row.review === "number" ? row.review : Date.parse(row.review);
    if (!Number.isFinite(atMs)) continue;
    if (!Number.isInteger(row.rating) || row.rating < 1 || row.rating > 4) continue;
    events.push({
      userId: row.user_id,
      cardKey: `${row.card_id}:${row.cloze_ord ?? 0}`,
      atMs,
      rating: row.rating as FsrsGrade,
      state: row.state ?? null,
      responseMs: row.response_ms ?? null,
      context: row.context ?? null,
    });
  }
  return events.sort((a, b) => a.atMs - b.atMs);
}
