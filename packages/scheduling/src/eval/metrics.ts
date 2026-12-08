import { seededRandom } from "../exam/simulate.js";

/**
 * Scores for recall predictions, following Campbell and Randazzo's
 * "Evaluating memory models" (April 2026): normalised entropy, Brier skill
 * score, SmoothECE, AUC and the confusion rates at fixed thresholds. They
 * compare models; none of them is a training loss.
 *
 * `predicted[i]` is the probability of recall given before the answer, and
 * `recalled[i]` is whether the card was recalled (any rating but Again).
 */

/** Predictions are clipped this far from 0 and 1 so one certain miss can't cost infinity. */
export const PROBABILITY_FLOOR = 1e-6;

export const DEFAULT_THRESHOLDS = [0.85, 0.9, 0.95] as const;

export function clipProbability(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1 - PROBABILITY_FLOOR, Math.max(PROBABILITY_FLOOR, value));
}

function assertSameLength(predicted: ArrayLike<number>, recalled: ArrayLike<boolean | number>): void {
  if (predicted.length !== recalled.length) {
    throw new Error(`predictions (${predicted.length}) and outcomes (${recalled.length}) differ in length`);
  }
}

/** Share of reviews recalled. NaN when there are none. */
export function baseRate(recalled: ArrayLike<boolean | number>): number {
  if (recalled.length === 0) return Number.NaN;
  let hits = 0;
  for (let i = 0; i < recalled.length; i++) if (recalled[i]) hits++;
  return hits / recalled.length;
}

/** Log loss of one prediction, in nats. */
export function logLossOf(predicted: number, recalled: boolean | number): number {
  const p = clipProbability(predicted);
  return recalled ? -Math.log(p) : -Math.log(1 - p);
}

/** Mean log loss in nats. Lower is better. */
export function logLoss(predicted: ArrayLike<number>, recalled: ArrayLike<boolean | number>): number {
  assertSameLength(predicted, recalled);
  if (predicted.length === 0) return Number.NaN;
  let total = 0;
  for (let i = 0; i < predicted.length; i++) total += logLossOf(predicted[i], recalled[i]);
  return total / predicted.length;
}

/** Entropy of a coin with the given success rate: the log loss of always predicting that rate. */
export function bernoulliEntropy(rate: number): number {
  if (!(rate > 0 && rate < 1)) return 0;
  return -(rate * Math.log(rate) + (1 - rate) * Math.log(1 - rate));
}

/**
 * Log loss divided by the log loss of predicting the base rate for every
 * review. Below 1 beats the base rate. It removes the difference in base rate
 * between datasets, so it is the form to quote across them. NaN when every
 * review has the same outcome.
 */
export function normalizedEntropy(predicted: ArrayLike<number>, recalled: ArrayLike<boolean | number>): number {
  const reference = bernoulliEntropy(baseRate(recalled));
  return reference > 0 ? logLoss(predicted, recalled) / reference : Number.NaN;
}

/** Mean squared error of the probabilities. Lower is better. */
export function brierScore(predicted: ArrayLike<number>, recalled: ArrayLike<boolean | number>): number {
  assertSameLength(predicted, recalled);
  if (predicted.length === 0) return Number.NaN;
  let total = 0;
  for (let i = 0; i < predicted.length; i++) {
    const error = (recalled[i] ? 1 : 0) - predicted[i];
    total += error * error;
  }
  return total / predicted.length;
}

/** 1 minus Brier score over the base-rate predictor's. Above 0 beats the base rate; 1 is perfect. */
export function brierSkillScore(predicted: ArrayLike<number>, recalled: ArrayLike<boolean | number>): number {
  const rate = baseRate(recalled);
  const reference = rate * (1 - rate);
  return reference > 0 ? 1 - brierScore(predicted, recalled) / reference : Number.NaN;
}

/**
 * Area under the ROC curve: the chance a recalled review was given a higher
 * probability than a forgotten one, ties counting half. Measures ranking only,
 * so it can be high while the probabilities themselves are off.
 */
export function auc(predicted: ArrayLike<number>, recalled: ArrayLike<boolean | number>): number {
  assertSameLength(predicted, recalled);
  const n = predicted.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => predicted[a] - predicted[b]);
  let positives = 0;
  let positiveRankSum = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && predicted[order[j + 1]] === predicted[order[i]]) j++;
    // Tied predictions share the average of the ranks they span (1-based).
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      if (recalled[order[k]]) {
        positives++;
        positiveRankSum += rank;
      }
    }
    i = j + 1;
  }
  const negatives = n - positives;
  if (positives === 0 || negatives === 0) return Number.NaN;
  return (positiveRankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

export interface SmoothEce {
  /** Smoothed calibration error: 0 is perfectly calibrated. */
  value: number;
  /** The kernel width the error was measured at, which equals the error itself. */
  bandwidth: number;
}

/**
 * SmoothECE (Błasiok and Nakkiran, 2023). The residuals `recalled − predicted`
 * are smoothed along the prediction axis with a Gaussian kernel reflected at 0
 * and 1, and the absolute smoothed residual is integrated. The kernel width is
 * not a free choice: it is the one width at which the error equals the width,
 * found by bisection. Unlike binned calibration error (and RMSE(bins)) the
 * result does not depend on where bin edges fall.
 */
export function smoothEce(
  predicted: ArrayLike<number>,
  recalled: ArrayLike<boolean | number>,
  gridSize = 1000,
): SmoothEce {
  assertSameLength(predicted, recalled);
  const n = predicted.length;
  if (n === 0) return { value: Number.NaN, bandwidth: Number.NaN };

  // Residual mass per grid cell, then mirrored so the signal has period 2:
  // convolving the mirror on a circle is the same as reflecting the kernel at
  // both ends of [0, 1].
  const size = 2 * gridSize;
  const mirrored = new Float64Array(size);
  for (let i = 0; i < n; i++) {
    const p = Math.min(1, Math.max(0, predicted[i]));
    const cell = Math.min(gridSize - 1, Math.floor(p * gridSize));
    const residual = ((recalled[i] ? 1 : 0) - p) / n;
    mirrored[cell] += residual;
    mirrored[size - 1 - cell] += residual;
  }

  const errorAt = (sigma: number): number => {
    // Wrapped Gaussian density at each offset round the circle of length 2.
    const kernel = new Float64Array(size);
    const reach = Math.min(gridSize, Math.ceil(6 * sigma * gridSize));
    const norm = 1 / (sigma * Math.sqrt(2 * Math.PI));
    const wraps = Math.max(1, Math.ceil((6 * sigma) / 2));
    // A kernel that spans the whole circle meets itself at the far side; count that cell once.
    const last = reach === gridSize ? reach - 1 : reach;
    for (let d = -reach; d <= last; d++) {
      let density = 0;
      for (let k = -wraps; k <= wraps; k++) {
        const x = d / gridSize + 2 * k;
        density += norm * Math.exp(-(x * x) / (2 * sigma * sigma));
      }
      kernel[(d + size) % size] = density;
    }
    let total = 0;
    for (let t = 0; t < gridSize; t++) {
      let smoothed = 0;
      for (let d = -reach; d <= last; d++) {
        const source = mirrored[(t - d + size) % size];
        if (source !== 0) smoothed += source * kernel[(d + size) % size];
      }
      total += Math.abs(smoothed);
    }
    return total / gridSize;
  };

  // The error falls as the kernel widens, so `error(sigma) − sigma` crosses 0 once.
  let low = 1 / gridSize;
  let high = 1;
  if (errorAt(low) <= low) return { value: errorAt(low), bandwidth: low };
  for (let step = 0; step < 24; step++) {
    const mid = (low + high) / 2;
    if (errorAt(mid) > mid) low = mid;
    else high = mid;
  }
  const bandwidth = (low + high) / 2;
  return { value: errorAt(bandwidth), bandwidth };
}

/** The eight rates of a confusion matrix. "Positive" is a predicted recall at or above the threshold. */
export interface ConfusionRates {
  threshold: number;
  truePositives: number;
  falsePositives: number;
  trueNegatives: number;
  falseNegatives: number;
  /** Of the reviews recalled, the share predicted to be (sensitivity, recall). */
  truePositiveRate: number;
  /** Of the reviews forgotten, the share predicted to be (specificity). */
  trueNegativeRate: number;
  falsePositiveRate: number;
  falseNegativeRate: number;
  /** Of the reviews predicted recalled, the share that were (precision). */
  positivePredictiveValue: number;
  negativePredictiveValue: number;
  falseDiscoveryRate: number;
  falseOmissionRate: number;
}

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : Number.NaN);

export function confusionRates(
  predicted: ArrayLike<number>,
  recalled: ArrayLike<boolean | number>,
  threshold: number,
): ConfusionRates {
  assertSameLength(predicted, recalled);
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (let i = 0; i < predicted.length; i++) {
    const positive = predicted[i] >= threshold;
    if (recalled[i]) positive ? tp++ : fn++;
    else positive ? fp++ : tn++;
  }
  return {
    threshold,
    truePositives: tp,
    falsePositives: fp,
    trueNegatives: tn,
    falseNegatives: fn,
    truePositiveRate: ratio(tp, tp + fn),
    trueNegativeRate: ratio(tn, tn + fp),
    falsePositiveRate: ratio(fp, tn + fp),
    falseNegativeRate: ratio(fn, tp + fn),
    positivePredictiveValue: ratio(tp, tp + fp),
    negativePredictiveValue: ratio(tn, tn + fn),
    falseDiscoveryRate: ratio(fp, tp + fp),
    falseOmissionRate: ratio(fn, tn + fn),
  };
}

/** Every score for one set of predictions. */
export interface MetricPanel {
  count: number;
  baseRate: number;
  logLoss: number;
  normalizedEntropy: number;
  brierScore: number;
  brierSkillScore: number;
  auc: number;
  smoothEce: number;
  smoothEceBandwidth: number;
  confusion: ConfusionRates[];
}

export function metricPanel(
  predicted: ArrayLike<number>,
  recalled: ArrayLike<boolean | number>,
  thresholds: readonly number[] = DEFAULT_THRESHOLDS,
): MetricPanel {
  const calibration = smoothEce(predicted, recalled);
  return {
    count: predicted.length,
    baseRate: baseRate(recalled),
    logLoss: logLoss(predicted, recalled),
    normalizedEntropy: normalizedEntropy(predicted, recalled),
    brierScore: brierScore(predicted, recalled),
    brierSkillScore: brierSkillScore(predicted, recalled),
    auc: auc(predicted, recalled),
    smoothEce: calibration.value,
    smoothEceBandwidth: calibration.bandwidth,
    confusion: thresholds.map((threshold) => confusionRates(predicted, recalled, threshold)),
  };
}

export interface PairedDifference {
  /** Pooled log loss of the first model minus the second's. Negative favours the first. */
  difference: number;
  /** Bounds of the central interval of the resampled differences. */
  low: number;
  high: number;
  /** Share of resamples in which the first model had the lower log loss. */
  firstWins: number;
}

/**
 * Compares two models' log loss on the same reviews by resampling whole
 * learners, since one learner's reviews are not independent of each other.
 * Each entry holds one learner's review count and summed log loss per model.
 */
export function pairedBootstrap(
  learners: readonly { count: number; first: number; second: number }[],
  options: { iterations?: number; seed?: number; interval?: number } = {},
): PairedDifference {
  const { iterations = 2000, seed = 1, interval = 0.95 } = options;
  const pooled = (pick: (index: number) => number) => {
    let count = 0;
    let first = 0;
    let second = 0;
    for (let i = 0; i < learners.length; i++) {
      const learner = learners[pick(i)];
      count += learner.count;
      first += learner.first;
      second += learner.second;
    }
    return count > 0 ? (first - second) / count : Number.NaN;
  };
  const difference = pooled((i) => i);
  if (learners.length === 0) return { difference, low: Number.NaN, high: Number.NaN, firstWins: Number.NaN };

  const random = seededRandom(seed);
  const samples = new Float64Array(iterations);
  let wins = 0;
  for (let s = 0; s < iterations; s++) {
    samples[s] = pooled(() => Math.floor(random() * learners.length));
    if (samples[s] < 0) wins++;
  }
  samples.sort();
  const tail = (1 - interval) / 2;
  const at = (q: number) => samples[Math.min(iterations - 1, Math.max(0, Math.floor(q * iterations)))];
  return { difference, low: at(tail), high: at(1 - tail), firstWins: wins / iterations };
}
