import {
  buildScheduler,
  Rating,
  State,
  type CardReviewRow,
  type FsrsGrade,
  type FsrsWeights,
} from "@deephaus/scheduling";

type Grade = FsrsGrade;

/**
 * FSRS review-load simulator (Anki-style).
 *
 * Runs a day-granularity Monte-Carlo simulation of a deck: existing scheduled
 * cards come due and are re-scheduled with the exact scheduler used for real
 * reviews (each card on the FSRS model it is stored with), and `newPerDay` fresh cards are introduced each day until
 * the backlog runs out. Ratings are sampled from the same distributions
 * fsrs-rs uses for its simulator, with pass probability tied to each card's
 * predicted retrievability at review time.
 *
 * The RNG is seeded so repeated runs with identical inputs produce identical
 * projections (no flickering charts).
 */

const DAY_MS = 86_400_000;
/** Reviews happen at local mid-day to stay clear of midnight/DST edges. */
const REVIEW_HOUR = 12;
/** Safety bound on same-day learning steps per card per day. */
const MAX_SAME_DAY_STEPS = 5;

/**
 * Rating distributions from fsrs-rs's SimulatorConfig defaults.
 * First review of a new card: P(again, hard, good, easy).
 */
const FIRST_RATING_PROB = [0.24, 0.094, 0.495, 0.171] as const;
/** Subsequent successful reviews: P(hard, good, easy) given the card passed. */
const REVIEW_RATING_PROB = [0.224, 0.631, 0.145] as const;

export interface SimulatorCardState {
  stability: number;
  /** FSRS-7 fast trace; absent on cards still scheduled with FSRS-6. */
  stabilityFast?: number | null;
  /** FSRS model the stored memory belongs to (6 or 7). */
  fsrsVersion?: number | null;
  difficulty: number;
  /** ts-fsrs State (1=learning, 2=review, 3=relearning). */
  state: number;
  /** ISO timestamp the card is currently due. */
  due: string;
  /** ISO timestamp of the last review, when known. */
  lastReview: string | null;
  scheduledDays: number;
  reps: number;
  lapses: number;
  learningSteps: number;
}

export interface SimulatorOptions {
  /** Days to project, starting today. */
  days: number;
  /** New cards introduced per day. */
  newPerDay: number;
  /** How many unseen cards remain in the deck. */
  newCardsRemaining: number;
  desiredRetention: number;
  /** FSRS weights per model (each defaults to the model's defaults when omitted). */
  weights?: FsrsWeights;
  /** Optional hard cap on reviews per day; overflow rolls to the next day. */
  maxReviewsPerDay?: number;
  /** Existing scheduled (non-new, non-suspended) cards. */
  cards: SimulatorCardState[];
  seed?: number;
}

export interface SimulatorDayResult {
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /** Scheduled cards reviewed this day (existing + previously introduced). */
  review: number;
  /** New cards introduced this day. */
  new: number;
  total: number;
}

export interface SimulatorResult {
  days: SimulatorDayResult[];
  summary: {
    totalReviews: number;
    totalNew: number;
    averagePerDay: number;
    peak: { date: string; count: number };
  };
}

/** Deterministic 32-bit RNG (mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleFirstRating(rng: () => number): Grade {
  const roll = rng();
  let acc = 0;
  const grades: Grade[] = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy];
  for (let i = 0; i < FIRST_RATING_PROB.length; i++) {
    acc += FIRST_RATING_PROB[i];
    if (roll < acc) return grades[i];
  }
  return Rating.Good;
}

/** Sample a review grade: fail with probability (1 - retrievability). */
function sampleReviewRating(rng: () => number, retrievability: number): Grade {
  if (rng() > retrievability) return Rating.Again;
  const roll = rng();
  const total = REVIEW_RATING_PROB[0] + REVIEW_RATING_PROB[1] + REVIEW_RATING_PROB[2];
  if (roll < REVIEW_RATING_PROB[0] / total) return Rating.Hard;
  if (roll < (REVIEW_RATING_PROB[0] + REVIEW_RATING_PROB[1]) / total) return Rating.Good;
  return Rating.Easy;
}

function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Simulated reviews between two points where the simulation can pause. */
const REVIEWS_PER_STEP = 64;
/** How long the simulation runs before letting other requests have a turn. */
const SLICE_MS = 12;

export function simulateReviews(options: SimulatorOptions): SimulatorResult {
  const run = simulationSteps(options);
  for (;;) {
    const step = run.next();
    if (step.done) return step.value;
  }
}

/**
 * The same projection, computed in short slices. A large deck (3,700
 * scheduled cards over 90 days) is about half a second of solid computing;
 * done in one go on the server it holds up every other request the same
 * process is answering. This hands the thread back every few milliseconds.
 */
export async function simulateReviewsInSlices(
  options: SimulatorOptions,
  sliceMs = SLICE_MS,
): Promise<SimulatorResult> {
  const run = simulationSteps(options);
  let sliceStart = performance.now();
  for (;;) {
    const step = run.next();
    if (step.done) return step.value;
    if (performance.now() - sliceStart >= sliceMs) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      sliceStart = performance.now();
    }
  }
}

/** The simulation as a generator that pauses every {@link REVIEWS_PER_STEP} reviews. */
function* simulationSteps(options: SimulatorOptions): Generator<void, SimulatorResult, void> {
  let sinceStep = 0;
  const days = Math.max(1, Math.floor(options.days));
  const newPerDay = Math.max(0, Math.floor(options.newPerDay));
  const rng = mulberry32(options.seed ?? 1337);

  // Fuzz off: the simulation itself is stochastic; deterministic intervals
  // keep the projection stable for the same inputs.
  const scheduler = buildScheduler({
    enableFuzz: false,
    weights: options.weights,
    requestRetention: options.desiredRetention,
  });

  const base = new Date();
  base.setHours(0, 0, 0, 0);
  const baseMs = base.getTime();

  // Step by *calendar* days rather than fixed 24h blocks, so each day index maps
  // to a unique local date and DST transitions (23h/25h days) don't collapse two
  // indices onto the same date or drift the labels.
  const startOfDayFor = (day: number): Date => {
    const d = new Date(base);
    d.setDate(d.getDate() + day);
    return d;
  };
  const reviewTimeFor = (day: number): Date => {
    const d = startOfDayFor(day);
    d.setHours(REVIEW_HOUR, 0, 0, 0);
    return d;
  };
  // Whole calendar days between today and `date`. The +12h absorbs the ±1h
  // wall-clock skew introduced by a DST change between the two local midnights.
  const dayIndexOf = (date: Date): number => {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return Math.floor((d.getTime() - baseMs + DAY_MS / 2) / DAY_MS);
  };

  // Hydrate existing cards into review rows; null marks a card not yet studied.
  const cards: Array<CardReviewRow | null> = options.cards.map((c) => ({
    due: c.due,
    stability: c.stability,
    stability_fast: c.stabilityFast ?? null,
    fsrs_version: c.fsrsVersion ?? null,
    difficulty: c.difficulty,
    elapsed_days: 0,
    scheduled_days: c.scheduledDays,
    learning_steps: c.learningSteps ?? 0,
    reps: c.reps,
    lapses: c.lapses,
    state: c.state,
    last_review: c.lastReview,
  }));

  // Bucket cards by the day they come due (overdue cards land on day 0).
  const buckets: number[][] = Array.from({ length: days }, () => []);
  cards.forEach((card, index) => {
    const day = Math.max(0, dayIndexOf(new Date(card!.due)));
    if (day < days) buckets[day].push(index);
  });

  /** Review one card "today", resolving same-day learning steps in-place. */
  const reviewCardToday = (
    card: CardReviewRow | null,
    cardKey: string,
    day: number,
    isFirstReview: boolean,
  ): CardReviewRow => {
    let current = card;
    let when = reviewTimeFor(day);
    const nextDayMs = startOfDayFor(day + 1).getTime();
    for (let step = 0; step < MAX_SAME_DAY_STEPS; step++) {
      const grade =
        isFirstReview && step === 0
          ? sampleFirstRating(rng)
          : sampleReviewRating(
              rng,
              !current || current.state === State.New
                ? 0.9
                : scheduler.retrievability(current, when),
            );
      current = scheduler.grade({ cardKey, review: current, now: when, rating: grade }).next;
      const dueMs = Date.parse(current.due);
      if (dueMs >= nextDayMs) return current;
      // Learning step due later today — study it again when it comes up.
      when = new Date(Math.max(dueMs, when.getTime() + 60_000));
    }
    // Still intraday after the step budget: push to tomorrow.
    return { ...current!, due: reviewTimeFor(day + 1).toISOString() };
  };

  const series: SimulatorDayResult[] = [];
  let newRemaining = Math.max(0, Math.floor(options.newCardsRemaining));
  const maxPerDay =
    options.maxReviewsPerDay && options.maxReviewsPerDay > 0
      ? Math.floor(options.maxReviewsPerDay)
      : Infinity;

  for (let day = 0; day < days; day++) {
    let queue = buckets[day];

    // Cap the day's workload; overflow rolls into tomorrow's queue (backlog).
    if (queue.length > maxPerDay) {
      const overflow = queue.slice(maxPerDay);
      queue = queue.slice(0, maxPerDay);
      if (day + 1 < days) buckets[day + 1].unshift(...overflow);
    }

    let reviewCount = 0;
    for (const index of queue) {
      const updated = reviewCardToday(cards[index], `sim:${index}`, day, false);
      cards[index] = updated;
      reviewCount++;
      const nextDay = dayIndexOf(new Date(updated.due));
      if (nextDay > day && nextDay < days) buckets[nextDay].push(index);
      if (++sinceStep >= REVIEWS_PER_STEP) {
        sinceStep = 0;
        yield;
      }
    }

    // Introduce new cards (respecting the daily review cap).
    const capacityLeft = Math.max(0, maxPerDay - reviewCount);
    const introduced = Math.min(newPerDay, newRemaining, capacityLeft);
    for (let i = 0; i < introduced; i++) {
      const index = cards.length;
      const updated = reviewCardToday(null, `sim:${index}`, day, true);
      cards.push(updated);
      const nextDay = dayIndexOf(new Date(updated.due));
      if (nextDay > day && nextDay < days) buckets[nextDay].push(index);
      if (++sinceStep >= REVIEWS_PER_STEP) {
        sinceStep = 0;
        yield;
      }
    }
    newRemaining -= introduced;

    series.push({
      date: toIsoDate(startOfDayFor(day)),
      review: reviewCount,
      new: introduced,
      total: reviewCount + introduced,
    });
  }

  let totalReviews = 0;
  let totalNew = 0;
  let peak = { date: series[0]?.date ?? toIsoDate(base), count: 0 };
  for (const d of series) {
    totalReviews += d.review;
    totalNew += d.new;
    if (d.total > peak.count) peak = { date: d.date, count: d.total };
  }

  return {
    days: series,
    summary: {
      totalReviews,
      totalNew,
      averagePerDay: Math.round(((totalReviews + totalNew) / days) * 10) / 10,
      peak,
    },
  };
}
