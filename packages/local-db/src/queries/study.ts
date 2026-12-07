import type { AbstractPowerSyncDatabase } from "@powersync/common";
import { studyQueueKey, type ReviewOrderSettings } from "@deephaus/shared";
import {
  arrangeStudyAhead,
  arrangeStudyQueue,
  buildNewItemsFromCards,
  clozeOrdForQueue,
  groupReviewsByCard,
  sortDueQueueItems,
  sortNewQueueItems,
  LEARN_AHEAD_LIMIT_MINUTES,
  type StudiedUnit,
  type StudyCardRow,
  type StudyQueueItem,
  type StudyReviewRow,
} from "@deephaus/scheduling";

const REVIEW_COLUMNS =
  "cr.card_id, cr.cloze_ord, cr.due, cr.stability, cr.difficulty, cr.elapsed_days, cr.scheduled_days, cr.reps, cr.lapses, cr.state, cr.last_review, cr.learning_steps, cr.suspended, cr.stability_fast, cr.fsrs_version";

const CARD_COLUMNS =
  "c.id AS c_id, c.type AS c_type, c.front AS c_front, c.back AS c_back, c.cloze_text AS c_cloze_text, c.extra AS c_extra, c.occlusion_data AS c_occlusion_data, c.one_by_one AS c_one_by_one, c.tags AS c_tags, c.sort_order AS c_sort_order";

/** Deck-scoped join: cards belong to decks via generation_jobs -> sources. */
export const DECK_JOIN =
  "JOIN generation_jobs gj ON gj.id = c.job_id JOIN sources s ON s.id = gj.source_id";

/**
 * Study ordinals of card `c`, mirroring expandCardToQueueItems and the
 * ordinal subquery in fetch_new_study_cards / count_new_study_cards: cloze -> distinct {{cN::}} for N in 1..99;
 * image occlusion -> distinct ord (default 1) of enabled rects, or 0 when
 * there are none; anything else -> 0.
 */
const OCCLUSION_ORDINALS = `
  SELECT DISTINCT min(max(
    CASE WHEN json_type(r.value, '$.ord') IN ('integer', 'real')
      THEN CAST(json_extract(r.value, '$.ord') AS INTEGER)
      ELSE 1
    END, 1), 99) AS ord
  FROM json_each(
    CASE WHEN c.type = 'image-occlusion'
      AND json_valid(c.occlusion_data)
      AND json_type(c.occlusion_data, '$.rects') = 'array'
      THEN c.occlusion_data
      ELSE '{"rects":[]}'
    END, '$.rects') r
  WHERE r.type = 'object'
    AND COALESCE(json_type(r.value, '$.enabled'), '') != 'false'`;

/** Cloze numbers 10–99, looked for only in a text that has a two-digit gap at all. */
const TWO_DIGIT_CLOZE_NUMBERS = JSON.stringify(Array.from({ length: 90 }, (_, index) => index + 10));

const CARD_ORDINALS = `
  SELECT n.value AS ord
  FROM json_each('[1,2,3,4,5,6,7,8,9]') n
  WHERE c.type = 'cloze'
    AND instr(lower(COALESCE(c.cloze_text, '')), '{{c' || n.value || '::') > 0
  UNION ALL
  -- One GLOB per card decides whether the 90 two-digit numbers are worth checking.
  SELECT n.value AS ord
  FROM json_each(
    CASE WHEN c.type = 'cloze' AND lower(COALESCE(c.cloze_text, '')) GLOB '*{{c[1-9][0-9]::*'
      THEN '${TWO_DIGIT_CLOZE_NUMBERS}'
      ELSE '[]'
    END) n
  WHERE instr(lower(COALESCE(c.cloze_text, '')), '{{c' || n.value || '::') > 0
  UNION ALL
  SELECT io.ord FROM (${OCCLUSION_ORDINALS}) io
  UNION ALL
  SELECT 0 WHERE c.type != 'cloze' AND NOT EXISTS (${OCCLUSION_ORDINALS})`;

/**
 * Card `c` has at least one new ordinal: no review row for it, or only a
 * non-suspended state=0 row. A card whose review rows are all suspended is
 * suspended as a whole. Mirrors the new-card predicate in fetch_new_study_cards on the server.
 */
export const HAS_NEW_ORDINAL = `
  NOT (
    EXISTS (SELECT 1 FROM card_reviews sr WHERE sr.card_id = c.id AND COALESCE(sr.suspended, 0) != 0)
    AND NOT EXISTS (SELECT 1 FROM card_reviews sr WHERE sr.card_id = c.id AND COALESCE(sr.suspended, 0) = 0)
  )
  AND EXISTS (
    SELECT 1 FROM (${CARD_ORDINALS}) o
    WHERE NOT EXISTS (
      SELECT 1 FROM card_reviews cr
      WHERE cr.card_id = c.id
        AND cr.cloze_ord = o.ord
        AND (COALESCE(cr.suspended, 0) != 0 OR COALESCE(cr.state, 0) != 0)
    )
  )`;

type LocalDueRow = Record<string, unknown>;

function parseTags(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function rowToStudyCard(row: LocalDueRow): StudyCardRow {
  return {
    id: String(row.c_id),
    type: String(row.c_type),
    front: (row.c_front as string | null) ?? null,
    back: (row.c_back as string | null) ?? null,
    cloze_text: (row.c_cloze_text as string | null) ?? null,
    extra: (row.c_extra as string | null) ?? null,
    occlusion_data: parseJson(row.c_occlusion_data),
    one_by_one: Number(row.c_one_by_one ?? 0) !== 0,
    tags: parseTags(row.c_tags),
    sort_order: Number(row.c_sort_order ?? 0),
  };
}

function rowToStudyReview(row: LocalDueRow): StudyReviewRow {
  return {
    card_id: String(row.card_id),
    cloze_ord: Number(row.cloze_ord ?? 0),
    due: String(row.due),
    stability: Number(row.stability ?? 0),
    difficulty: Number(row.difficulty ?? 0),
    elapsed_days: Number(row.elapsed_days ?? 0),
    scheduled_days: Number(row.scheduled_days ?? 0),
    reps: Number(row.reps ?? 0),
    lapses: Number(row.lapses ?? 0),
    state: Number(row.state ?? 0),
    last_review: (row.last_review as string | null) ?? null,
    learning_steps: Number(row.learning_steps ?? 0),
    suspended: Number(row.suspended ?? 0) !== 0,
    stability_fast: row.stability_fast == null ? null : Number(row.stability_fast),
    fsrs_version: row.fsrs_version == null ? null : Number(row.fsrs_version),
  };
}

function dueRowToQueueItem(row: LocalDueRow): StudyQueueItem {
  const card = rowToStudyCard(row);
  const review = rowToStudyReview(row);
  const clozeOrd = clozeOrdForQueue(card, review.cloze_ord);
  return {
    card,
    cloze_ord: clozeOrd,
    review,
    queue_key: studyQueueKey(card.id, clozeOrd),
  };
}

/**
 * By card and gap, the order get_deck_due_reviews returns. The queue's sort by
 * due date is stable, so reviews sharing a due time (every Anki-imported card
 * due on one day does) keep this order, and a daily cap then serves the same
 * cards here as the server would. SQLite's own order is whatever it stored.
 */
function inServerOrder(rows: LocalDueRow[]): LocalDueRow[] {
  const key = (row: LocalDueRow) => {
    const fields = row as unknown as { card_id?: unknown; cloze_ord?: unknown };
    return [String(fields.card_id ?? ""), Number(fields.cloze_ord ?? 0)] as const;
  };
  return [...rows].sort((a, b) => {
    const [aCard, aOrd] = key(a);
    const [bCard, bOrd] = key(b);
    return aCard < bCard ? -1 : aCard > bCard ? 1 : aOrd - bOrd;
  });
}

/** Due reviews for a deck with card content — one row per (card, cloze_ord). */
export async function fetchLocalDueRows(
  db: AbstractPowerSyncDatabase,
  deckId: string,
  nowIso: string,
): Promise<StudyQueueItem[]> {
  const rows = await db.getAll<LocalDueRow>(
    `SELECT ${REVIEW_COLUMNS}, ${CARD_COLUMNS}
     FROM card_reviews cr
     JOIN cards c ON c.id = cr.card_id
     ${DECK_JOIN}
     WHERE s.project_id = ?
       AND cr.suspended = 0
       AND cr.due <= ?
       AND cr.state != 0`,
    [deckId, nowIso],
  );
  return inServerOrder(rows).map(dueRowToQueueItem);
}

/** Learning/relearning cards inside the learn-ahead window (strictly after now). */
export async function fetchLocalLearnAheadRows(
  db: AbstractPowerSyncDatabase,
  deckId: string,
  nowIso: string,
  learnAheadMinutes = LEARN_AHEAD_LIMIT_MINUTES,
): Promise<StudyQueueItem[]> {
  const horizonIso = new Date(
    new Date(nowIso).getTime() + learnAheadMinutes * 60_000,
  ).toISOString();
  const rows = await db.getAll<LocalDueRow>(
    `SELECT ${REVIEW_COLUMNS}, ${CARD_COLUMNS}
     FROM card_reviews cr
     JOIN cards c ON c.id = cr.card_id
     ${DECK_JOIN}
     WHERE s.project_id = ?
       AND cr.suspended = 0
       AND cr.due > ?
       AND cr.due <= ?
       AND cr.state IN (1, 3)`,
    [deckId, nowIso, horizonIso],
  );
  return inServerOrder(rows).map(dueRowToQueueItem);
}

/** Mirrors fetchUpcomingStudyRows on the web: reviews due by `untilIso` but not yet. */
export async function fetchLocalUpcomingRows(
  db: AbstractPowerSyncDatabase,
  deckId: string,
  nowIso: string,
  untilIso: string,
): Promise<StudyQueueItem[]> {
  const rows = await db.getAll<LocalDueRow>(
    `SELECT ${REVIEW_COLUMNS}, ${CARD_COLUMNS}
     FROM card_reviews cr
     JOIN cards c ON c.id = cr.card_id
     ${DECK_JOIN}
     WHERE s.project_id = ?
       AND cr.suspended = 0
       AND cr.due > ?
       AND cr.due < ?
       AND cr.state = 2`,
    [deckId, nowIso, untilIso],
  );
  return inServerOrder(rows).map(dueRowToQueueItem);
}

/** Mirrors the count_new_study_cards RPC against the local replica. */
export async function countLocalNewStudyCards(
  db: AbstractPowerSyncDatabase,
  deckId: string,
): Promise<number> {
  const row = await db.get<{ count: number }>(
    `SELECT COUNT(*) AS count
     FROM cards c
     ${DECK_JOIN}
     WHERE s.project_id = ?
       AND ${HAS_NEW_ORDINAL}`,
    [deckId],
  );
  return Number(row?.count ?? 0);
}

/** Mirrors the count_due_study_cards RPC against the local replica. */
export async function countLocalDueStudyCards(
  db: AbstractPowerSyncDatabase,
  deckId: string,
  nowIso: string,
): Promise<number> {
  const row = await db.get<{ count: number }>(
    `SELECT COUNT(*) AS count
     FROM card_reviews cr
     JOIN cards c ON c.id = cr.card_id
     ${DECK_JOIN}
     WHERE s.project_id = ?
       AND cr.suspended = 0
       AND cr.due <= ?
       AND cr.state != 0`,
    [deckId, nowIso],
  );
  return Number(row?.count ?? 0);
}

/** Mirrors count_new_reviews_today_for_deck: new-card intros since day start. */
export async function countLocalNewReviewsToday(
  db: AbstractPowerSyncDatabase,
  deckId: string,
  startOfDayIso: string,
): Promise<number> {
  const row = await db.get<{ count: number }>(
    `SELECT COUNT(*) AS count
     FROM review_logs rl
     JOIN cards c ON c.id = rl.card_id
     ${DECK_JOIN}
     WHERE s.project_id = ?
       AND COALESCE(rl.undone,0)=0
       AND rl.state = 0
       AND rl.review >= ?`,
    [deckId, startOfDayIso],
  );
  return Number(row?.count ?? 0);
}

/** Batch form used by deck lists to avoid one SQLite query per deck. */
export async function countLocalNewReviewsTodayByDeck(
  db: AbstractPowerSyncDatabase,
  startOfDayIso: string,
): Promise<Map<string, number>> {
  const rows = await db.getAll<{ deck_id: string; count: number }>(
    `SELECT s.project_id AS deck_id, COUNT(*) AS count
     FROM review_logs rl
     JOIN cards c ON c.id = rl.card_id
     ${DECK_JOIN}
     WHERE COALESCE(rl.undone,0)=0 AND rl.state = 0
       AND rl.review >= ?
     GROUP BY s.project_id`,
    [startOfDayIso],
  );
  return new Map(rows.map((row) => [row.deck_id, Number(row.count ?? 0)]));
}

/** Mirrors fetch_new_study_cards: new-card candidates with content, sorted. */
export async function fetchLocalNewCandidates(
  db: AbstractPowerSyncDatabase,
  deckId: string,
  limit: number,
): Promise<StudyCardRow[]> {
  if (limit <= 0) return [];
  const rows = await db.getAll<LocalDueRow>(
    `SELECT ${CARD_COLUMNS}
     FROM cards c
     ${DECK_JOIN}
     WHERE s.project_id = ?
       AND ${HAS_NEW_ORDINAL}
     ORDER BY c.sort_order, c.id
     LIMIT ?`,
    [deckId, limit],
  );
  return rows.map(rowToStudyCard);
}

/** Full per-(card, ord) review rows for a set of cards (new-ordinal detection). */
export async function fetchLocalReviewsForCards(
  db: AbstractPowerSyncDatabase,
  cardIds: string[],
): Promise<StudyReviewRow[]> {
  if (cardIds.length === 0) return [];
  const placeholders = cardIds.map(() => "?").join(", ");
  const rows = await db.getAll<LocalDueRow>(
    `SELECT ${REVIEW_COLUMNS}
     FROM card_reviews cr
     WHERE cr.card_id IN (${placeholders})`,
    cardIds,
  );
  return rows.map(rowToStudyReview);
}

export type LocalStudySessionQueue = {
  /** Learning cards and the reviews shown today. */
  due: StudyQueueItem[];
  newItems: StudyQueueItem[];
  /** The whole day in study order. */
  ordered: StudyQueueItem[];
  newTotal: number;
  /** Due reviews the deck's daily review cap leaves for another day. */
  reviewsHeldBack: number;
  usedLearnAhead: boolean;
};

export type LocalStudyDayOptions = {
  reviewOrder: ReviewOrderSettings;
  startOfDayIso: string;
  retrievability?: (item: StudyQueueItem) => number;
  /** With nothing due, bring up reviews due before this time (the end of tomorrow). */
  aheadUntilIso?: string;
  /** With nothing due, learning cards due before this time instead of the usual few minutes. */
  learningUntilIso?: string;
};

/** Mirrors fetchStudiedToday on the web: today's grades in a deck. */
export async function fetchLocalStudiedToday(
  db: AbstractPowerSyncDatabase,
  deckId: string,
  startOfDayIso: string,
): Promise<{ units: StudiedUnit[]; reviewsDone: number }> {
  const rows = await db.getAll<{ card_id: string; cloze_ord: number | null; state: number }>(
    `SELECT rl.card_id, rl.cloze_ord, rl.state
     FROM review_logs rl
     JOIN cards c ON c.id = rl.card_id
     ${DECK_JOIN}
     WHERE s.project_id = ?
       AND COALESCE(rl.undone, 0) = 0
       AND rl.review >= ?`,
    [deckId, startOfDayIso],
  );
  return {
    units: rows.map((row) => ({ card_id: String(row.card_id), cloze_ord: Number(row.cloze_ord ?? 0) })),
    reviewsDone: rows.filter((row) => Number(row.state) === 2).length,
  };
}

/**
 * Local equivalent of the web buildStudySessionQueue: due rows from an indexed
 * join, new candidates bounded by supply, Anki-style learn-ahead fallback.
 */
export async function buildLocalStudySessionQueue(
  db: AbstractPowerSyncDatabase,
  deckId: string,
  nowIso: string,
  newSupply: number,
  day: LocalStudyDayOptions,
): Promise<LocalStudySessionQueue> {
  const candidateLimit = newSupply > 0 ? newSupply * 4 + 50 : 0;

  const [dueItems, newTotal, candidates, studied] = await Promise.all([
    fetchLocalDueRows(db, deckId, nowIso),
    countLocalNewStudyCards(db, deckId),
    fetchLocalNewCandidates(db, deckId, candidateLimit),
    fetchLocalStudiedToday(db, deckId, day.startOfDayIso),
  ]);

  let allNew: StudyQueueItem[] = [];
  if (newSupply > 0 && candidates.length > 0) {
    const ids = [...new Set(candidates.map((card) => card.id))];
    const reviewsByCard = groupReviewsByCard(await fetchLocalReviewsForCards(db, ids));
    allNew = sortNewQueueItems(buildNewItemsFromCards(candidates, reviewsByCard));
  }

  const arranged = arrangeStudyQueue(dueItems, allNew, {
    ...day.reviewOrder,
    studiedToday: studied.units,
    reviewsDoneToday: studied.reviewsDone,
    newLimit: newSupply,
    retrievability: day.retrievability,
    seed: day.startOfDayIso,
  });
  let due = [...arranged.learning, ...arranged.reviews];
  const newItems = arranged.newItems;
  let ordered = arranged.ordered;

  let usedLearnAhead = false;
  if (due.length === 0 && newItems.length === 0) {
    // Studying ahead adds tomorrow's reviews before waiting on a learning step.
    if (day.aheadUntilIso) {
      due = arrangeStudyAhead(await fetchLocalUpcomingRows(db, deckId, nowIso, day.aheadUntilIso), {
        spaceOutSiblings: day.reviewOrder.spaceOutSiblings,
        studiedToday: studied.units,
        retrievability: day.retrievability,
      });
      ordered = due;
    }
    if (due.length === 0) {
      const minutes = day.learningUntilIso
        ? (Date.parse(day.learningUntilIso) - Date.parse(nowIso)) / 60_000
        : undefined;
      const ahead = await fetchLocalLearnAheadRows(db, deckId, nowIso, minutes);
      if (ahead.length > 0) {
        due = sortDueQueueItems(ahead);
        ordered = due;
        usedLearnAhead = true;
      }
    }
  }

  return {
    due,
    newItems,
    ordered,
    newTotal,
    reviewsHeldBack: arranged.reviewsHeldBack,
    usedLearnAhead,
  };
}
