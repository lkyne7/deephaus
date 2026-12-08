import {
  DEFAULT_DESIRED_RETENTION,
  normalizeAidUsed,
  normalizeDesiredRetention,
  normalizeExamId,
  normalizeResponseMs,
  normalizeReviewContext,
  normalizeReviewSurface,
  studyNow,
  type ReviewContext,
  type ReviewSurface,
} from "@deephaus/shared";
import type { AbstractPowerSyncDatabase } from "@powersync/common";
import {
  buildScheduler,
  type CardReviewRow,
  type FsrsGrade,
  type FsrsWeights,
  type EasyDaysOptions,
  type IntervalPreview,
  type ReviewFields,
} from "@deephaus/scheduling";
import { getLocalReviewHistories, reviewHistoryKey } from "../queries/history";
import { generateUuid } from "../uuid";

export interface GradeCardInput extends EasyDaysOptions {
  userId: string;
  cardId: string;
  clozeOrd: number;
  rating: FsrsGrade;
  /** Current review state; null when the card/ordinal is new. */
  review: CardReviewRow | null;
  /** Weights for this deck: its preset where it has one, else the user's fit. */
  weights?: FsrsWeights;
  desiredRetention?: number;
  /** Stable mutation UUID, also used as the review_logs primary key. */
  mutationId?: string;
  now?: Date;
  rawNow?: Date;
  /** Where the card was answered; ordinary study when omitted. */
  context?: ReviewContext;
  /** The exam this review counted towards. */
  examId?: string | null;
  /** Time from the card being shown to the grade, in ms. */
  responseMs?: number | null;
  /** A hint was on screen before the answer was revealed. */
  hintUsed?: boolean | null;
  /** An explanation was on screen before the card was graded. */
  explainUsed?: boolean | null;
  /** Which app recorded the review. */
  surface?: ReviewSurface | null;
}

/** SQLite keeps booleans as 0/1; null stays "not recorded". */
function aidColumn(value: unknown): number | null {
  const used = normalizeAidUsed(value);
  return used === null ? null : used ? 1 : 0;
}

export interface GradeCardResult {
  reviewId: string;
  logId: string;
  next: ReviewFields;
  intervals: IntervalPreview;
  /** Snapshot for undo. Null when the item was new before this grade. */
  previousReview: CardReviewRow | null;
}

/**
 * Grade a card entirely locally: run FSRS, upsert card_reviews, append
 * review_logs. PowerSync's upload queue pushes both writes to Postgres when
 * online — identical net effect to POST /api/cards/[id]/review.
 */
export async function gradeCardLocally(
  db: AbstractPowerSyncDatabase,
  input: GradeCardInput,
): Promise<GradeCardResult> {
  const now = input.now ?? studyNow();
  const nowIso = now.toISOString();
  const rawNowIso = (input.rawNow ?? input.now ?? new Date()).toISOString();
  const scheduler = buildScheduler({
    weights: input.weights,
    requestRetention: input.desiredRetention,
    easyDays: input.easyDays,
    timezone: input.timezone,
    dayStartHour: input.dayStartHour,
  });

  const previousReview = input.review;
  const cardKey = reviewHistoryKey(input.cardId, input.clozeOrd);
  // The card's own history lets the scheduler rebuild its FSRS-7 memory.
  const history =
    (await getLocalReviewHistories(db, [input.cardId])).get(cardKey) ?? [];
  const result = scheduler.grade({
    cardKey,
    review: previousReview,
    history,
    now,
    rating: input.rating,
  });
  const next = result.next;

  const existing = await db.getOptional<{ id: string; version: number | null }>(
    `SELECT id, version FROM card_reviews
     WHERE card_id = ? AND cloze_ord = ? LIMIT 1`,
    [input.cardId, input.clozeOrd],
  );
  const reviewId = existing?.id ?? generateUuid();
  const logId = input.mutationId ?? generateUuid();
  const baseVersion = Number(existing?.version ?? 0);

  await db.writeTransaction(async (tx) => {
    if (existing) {
      await tx.execute(
        `UPDATE card_reviews SET
           due = ?, stability = ?, difficulty = ?, elapsed_days = ?,
           scheduled_days = ?, learning_steps = ?, reps = ?, lapses = ?,
           state = ?, last_review = ?, stability_fast = ?, fsrs_version = ?,
           version = version + 1, updated_at = ?
         WHERE id = ?`,
        [
          next.due,
          next.stability,
          next.difficulty,
          next.elapsed_days,
          next.scheduled_days,
          next.learning_steps,
          next.reps,
          next.lapses,
          next.state,
          next.last_review,
          next.stability_fast,
          next.fsrs_version,
          nowIso,
          reviewId,
        ],
      );
    } else {
      // A card whose rows are all suspended is suspended as a whole. A first
      // answer to another of its ordinals (a session opened before the card
      // was suspended elsewhere) is recorded but must not bring the card
      // back, so the new row is suspended too, as apply_card_review_legacy
      // creates it. No rows yet: not suspended.
      await tx.execute(
        `INSERT INTO card_reviews (
           id, card_id, user_id, cloze_ord, due, stability, difficulty,
           elapsed_days, scheduled_days, learning_steps, reps, lapses, state,
           last_review, stability_fast, fsrs_version, suspended, version,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           COALESCE((SELECT MIN(COALESCE(sr.suspended, 0) != 0)
                     FROM card_reviews sr WHERE sr.card_id = ?), 0),
           1, ?, ?)`,
        [
          reviewId,
          input.cardId,
          input.userId,
          input.clozeOrd,
          next.due,
          next.stability,
          next.difficulty,
          next.elapsed_days,
          next.scheduled_days,
          next.learning_steps,
          next.reps,
          next.lapses,
          next.state,
          next.last_review,
          next.stability_fast,
          next.fsrs_version,
          input.cardId,
          nowIso,
          nowIso,
        ],
      );
    }

    await tx.execute(
      `INSERT INTO review_logs (
         id, card_id, user_id, cloze_ord, rating, state, due, stability,
         difficulty, elapsed_days, last_elapsed_days, scheduled_days, review,
         base_version, created_at, next_state, previous_state, raw_review,
         context, exam_id, response_ms, hint_used, explain_used, surface,
         desired_retention
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        logId,
        input.cardId,
        input.userId,
        input.clozeOrd,
        input.rating,
        result.log.state,
        result.log.due,
        result.log.stability,
        result.log.difficulty,
        result.log.elapsed_days,
        result.log.last_elapsed_days,
        result.log.scheduled_days,
        result.log.review,
        baseVersion,
        nowIso,
        JSON.stringify(next),
        JSON.stringify(previousReview),
        rawNowIso,
        // The server drops values it cannot use; keep the local row the same.
        normalizeReviewContext(input.context),
        normalizeExamId(input.examId),
        normalizeResponseMs(input.responseMs),
        aidColumn(input.hintUsed),
        aidColumn(input.explainUsed),
        normalizeReviewSurface(input.surface),
        // The target the scheduler above aimed for.
        normalizeDesiredRetention(input.desiredRetention ?? DEFAULT_DESIRED_RETENTION),
      ],
    );
  });

  return {
    reviewId,
    logId,
    next,
    // Match the online route (intervals previewed from the new state at its
    // due time) so button labels agree regardless of routing mode.
    intervals: scheduler.previewIntervals({
      cardKey,
      review: next,
      history: [
        ...history,
        { rating: input.rating, state: result.log.state, review: result.log.review },
      ],
      now: new Date(next.due),
    }),
    previousReview,
  };
}

/** Suspend / unsuspend an ordinal locally (creates the row for new items). */
export async function setCardSuspendedLocally(
  db: AbstractPowerSyncDatabase,
  input: {
    userId: string;
    cardId: string;
    clozeOrd: number;
    suspended: boolean;
  },
): Promise<void> {
  const nowIso = new Date().toISOString();
  const existing = await db.getOptional<{ id: string }>(
    `SELECT id FROM card_reviews WHERE card_id = ? AND cloze_ord = ? LIMIT 1`,
    [input.cardId, input.clozeOrd],
  );
  if (existing) {
    await db.execute(
      `UPDATE card_reviews SET suspended = ?, updated_at = ? WHERE id = ?`,
      [input.suspended ? 1 : 0, nowIso, existing.id],
    );
    return;
  }
  if (!input.suspended) return;
  await db.execute(
    `INSERT INTO card_reviews (
       id, card_id, user_id, cloze_ord, due, stability, difficulty,
       elapsed_days, scheduled_days, learning_steps, reps, lapses, state,
       last_review, suspended, version, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, NULL, 1, 0, ?, ?)`,
    [
      generateUuid(),
      input.cardId,
      input.userId,
      input.clozeOrd,
      nowIso,
      nowIso,
      nowIso,
    ],
  );
}
