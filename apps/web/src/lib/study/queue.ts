// Pure study-queue domain logic lives in @deephaus/scheduling (shared with
// the offline local-db layer). This module keeps the PostgREST fetchers and
// server-side session assembly, and re-exports the pure helpers so existing
// imports keep working.
import type { SupabaseClient } from "@supabase/supabase-js";
import { studyQueueKey } from "@deephaus/shared";
import type { ReviewOrderSettings } from "@deephaus/shared";
import {
  arrangeStudyAhead,
  arrangeStudyQueue,
  buildNewItemsFromCards,
  clozeOrdForQueue,
  groupReviewsByCard,
  isNewStudyItem,
  sortDueQueueItems,
  sortNewQueueItems,
  LEARN_AHEAD_LIMIT_MINUTES,
  type StudiedUnit,
  type StudyCardMeta,
  type StudyCardRow,
  type StudyQueueItem,
  type StudyReviewRow,
} from "@deephaus/scheduling";
import type { CardReviewRow } from "@/lib/fsrs/scheduler";
import { fetchAllRows } from "@/lib/community/db";

export {
  buildExpandedStudyQueue,
  buildNewQueueItems,
  buildNewItemsFromCards,
  expandCardToQueueItems,
  groupReviewsByCard,
  isDueStudyItem,
  isNewStudyItem,
  reviewFieldsFromItem,
  sortDueQueueItems,
  sortNewQueueItems,
  LEARN_AHEAD_LIMIT_MINUTES,
} from "@deephaus/scheduling";
export type {
  StudyCardMeta,
  StudyCardRow,
  StudyQueueItem,
  StudyReviewRow,
} from "@deephaus/scheduling";

type DueReviewRow = StudyReviewRow & {
  // Only what ordering needs is selected; content is filled in for the cards
  // a response returns (see hydrateQueueItemsContent).
  cards: Pick<StudyCardRow, "id" | "type" | "sort_order"> & Partial<StudyCardRow> & {
    generation_jobs:
      | { sources: { project_id: string } | { project_id: string }[] }
      | Array<{ sources: { project_id: string } | { project_id: string }[] }>;
  };
};

function unwrapProjectId(row: DueReviewRow): string | null {
  const gj = Array.isArray(row.cards.generation_jobs)
    ? row.cards.generation_jobs[0]
    : row.cards.generation_jobs;
  if (!gj) return null;
  const src = Array.isArray(gj.sources) ? gj.sources[0] : gj.sources;
  return src?.project_id ?? null;
}

const DUE_ROW_SELECT = `card_id, cloze_ord, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review, learning_steps, stability_fast, fsrs_version, suspended,
      cards!inner (
        id, type, sort_order,
        generation_jobs!inner ( sources!inner ( project_id ) )
      )`;

/**
 * A deck's unsuspended review rows, with each card's type and position but not
 * its content: a large deck has thousands due, the queue is ordered from all
 * of them, and only the few a response returns need their text (1,000 AnKing
 * cards are about 5 MB of it). Callers page through with a stable order,
 * since PostgREST caps a response at 1,000 rows.
 */
function dueRowsQuery(supabase: SupabaseClient, deckId: string, userId: string) {
  return supabase
    .from("card_reviews")
    .select(DUE_ROW_SELECT)
    .eq("user_id", userId)
    .eq("suspended", false)
    .eq("cards.generation_jobs.sources.project_id", deckId);
}

/** Due reviews for a deck with card content — one row per (card, cloze_ord). */
export async function fetchDueStudyRows(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  nowIso: string,
) {
  const data = await fetchAllRows((from, to) =>
    dueRowsQuery(supabase, deckId, userId)
      .lte("due", nowIso)
      .neq("state", 0)
      .order("card_id")
      .order("cloze_ord")
      .range(from, to),
  );

  return normalizeDueRows(data, deckId);
}

/**
 * Learning/relearning cards due within the learn-ahead window (strictly after
 * `nowIso`). Only used when the deck has nothing else to show right now.
 */
export async function fetchLearnAheadStudyRows(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  nowIso: string,
  learnAheadMinutes = LEARN_AHEAD_LIMIT_MINUTES,
) {
  const horizonIso = new Date(
    new Date(nowIso).getTime() + learnAheadMinutes * 60_000,
  ).toISOString();

  const data = await fetchAllRows((from, to) =>
    dueRowsQuery(supabase, deckId, userId)
      .gt("due", nowIso)
      .lte("due", horizonIso)
      .in("state", [1, 3])
      .order("card_id")
      .order("cloze_ord")
      .range(from, to),
  );

  return normalizeDueRows(data, deckId);
}

/** Review cards that aren't due yet but will be by `untilIso`, for studying ahead. */
export async function fetchUpcomingStudyRows(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  nowIso: string,
  untilIso: string,
) {
  const data = await fetchAllRows((from, to) =>
    dueRowsQuery(supabase, deckId, userId)
      .eq("state", 2)
      .gt("due", nowIso)
      .lt("due", untilIso)
      .order("due")
      .order("card_id")
      .order("cloze_ord")
      .range(from, to),
  );

  return normalizeDueRows(data, deckId);
}

function normalizeDueRows(data: unknown, deckId: string): DueReviewRow[] {
  return ((data ?? []) as unknown[]).flatMap((raw) => {
    const row = raw as Record<string, unknown>;
    const cardsRaw = row.cards;
    const card = Array.isArray(cardsRaw) ? cardsRaw[0] : cardsRaw;
    if (!card || typeof card !== "object") return [];
    const normalized = { ...row, cards: card } as DueReviewRow;
    return unwrapProjectId(normalized) === deckId ? [normalized] : [];
  });
}

export async function fetchDeckCardMetadata(
  supabase: SupabaseClient,
  deckId: string,
): Promise<StudyCardMeta[]> {
  const { data, error } = await supabase
    .from("cards")
    .select("id, type, cloze_text, sort_order, generation_jobs!inner(sources!inner(project_id))")
    .eq("generation_jobs.sources.project_id", deckId)
    .order("sort_order");

  if (error) throw new Error(error.message);
  return (data ?? []) as StudyCardMeta[];
}

/** One scheduled review, as the forecast simulator reads it. */
export type ScheduledReviewRow = Pick<
  StudyReviewRow,
  | "stability"
  | "difficulty"
  | "state"
  | "due"
  | "last_review"
  | "scheduled_days"
  | "reps"
  | "lapses"
  | "learning_steps"
  | "stability_fast"
  | "fsrs_version"
>;

/**
 * A deck's scheduled reviews (not new, not suspended) in one call. Paging the
 * table took a request per 1,000 schedules, each row checked by row security:
 * over 20 seconds on a 34,000-schedule deck.
 */
export async function fetchDeckScheduledReviews(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
): Promise<ScheduledReviewRow[]> {
  const { data, error } = await supabase.rpc("get_deck_scheduled_reviews", {
    p_deck_id: deckId,
    p_user_id: userId,
  });
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : []) as ScheduledReviewRow[];
}

/** Card ids per request when loading content, to keep the URL short. */
const CONTENT_ID_CHUNK = 100;

export async function fetchCardContentByIds(
  supabase: SupabaseClient,
  cardIds: string[],
): Promise<Map<string, StudyCardRow>> {
  if (cardIds.length === 0) return new Map();

  const chunks: string[][] = [];
  for (let i = 0; i < cardIds.length; i += CONTENT_ID_CHUNK) {
    chunks.push(cardIds.slice(i, i + CONTENT_ID_CHUNK));
  }
  const pages = await Promise.all(
    chunks.map(async (ids) => {
      const { data, error } = await supabase
        .from("cards")
        .select("id, type, front, back, cloze_text, extra, occlusion_data, tags, sort_order")
        .in("id", ids);
      if (error) throw new Error(error.message);
      return (data ?? []) as StudyCardRow[];
    }),
  );

  return new Map(pages.flat().map((row) => [row.id, row]));
}

export function mapDueRowToQueueItem(row: DueReviewRow): StudyQueueItem {
  const card = dueRowToCard(row);
  const clozeOrd = clozeOrdForQueue(card, row.cloze_ord);
  return {
    card,
    cloze_ord: clozeOrd,
    review: {
      card_id: row.card_id,
      cloze_ord: row.cloze_ord,
      due: row.due,
      stability: row.stability,
      difficulty: row.difficulty,
      elapsed_days: row.elapsed_days,
      scheduled_days: row.scheduled_days,
      reps: row.reps,
      lapses: row.lapses,
      state: row.state,
      last_review: row.last_review,
      learning_steps: row.learning_steps,
      stability_fast: row.stability_fast ?? null,
      fsrs_version: row.fsrs_version ?? null,
      suspended: row.suspended,
    },
    queue_key: studyQueueKey(card.id, clozeOrd),
  };
}

export async function hydrateQueueItemsContent(
  supabase: SupabaseClient,
  items: StudyQueueItem[],
): Promise<StudyQueueItem[]> {
  const ids = [...new Set(items.map((item) => item.card.id))];
  const contentById = await fetchCardContentByIds(supabase, ids);

  return items.map((item) => {
    const content = contentById.get(item.card.id);
    if (!content) return item;
    return {
      ...item,
      card: {
        ...content,
        sort_order: item.card.sort_order,
      },
    };
  });
}

export type StudySessionQueue = {
  /** Learning cards and the reviews shown today, in study order. Cards carry no content. */
  due: StudyQueueItem[];
  newItems: StudyQueueItem[];
  /**
   * The whole day in study order (learning, then reviews and new cards as the
   * deck places them). Due cards carry no content: pass the slice you return
   * through {@link hydrateQueueItemsContent}.
   */
  ordered: StudyQueueItem[];
  newTotal: number;
  /** Due reviews the deck's daily review cap leaves for another day. */
  reviewsHeldBack: number;
  /** True when `due` was filled by pulling learning cards ahead of their due time. */
  usedLearnAhead: boolean;
};

export type StudyDayOptions = {
  reviewOrder: ReviewOrderSettings;
  startOfDayIso: string;
  /** Probability of recall now, for the "most likely forgotten first" order. */
  retrievability?: (item: StudyQueueItem) => number;
  /** With nothing due, bring up reviews due before this time (the end of tomorrow). */
  aheadUntilIso?: string;
  /** With nothing due, learning cards due before this time instead of the usual few minutes. */
  learningUntilIso?: string;
};

/**
 * Grades given in a deck since the study day began: which (card, gap) units
 * were studied, for spacing siblings, and how many were reviews, for the cap.
 */
export async function fetchStudiedToday(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  startOfDayIso: string,
): Promise<{ units: StudiedUnit[]; reviewsDone: number }> {
  // Paged: a long day in a big deck passes PostgREST's 1,000-row cap, and a
  // short list would let reviews past the daily cap and siblings past spacing.
  const data = await fetchAllRows((from, to) =>
    supabase
      .from("review_logs")
      .select("card_id, cloze_ord, state, cards!inner ( generation_jobs!inner ( sources!inner ( project_id ) ) )")
      .eq("user_id", userId)
      .eq("undone", false)
      .gte("review", startOfDayIso)
      .eq("cards.generation_jobs.sources.project_id", deckId)
      .order("review")
      .order("id")
      .range(from, to),
  );
  const rows = data as Array<{ card_id: string; cloze_ord: number | null; state: number }>;
  return {
    units: rows.map((row) => ({ card_id: row.card_id, cloze_ord: row.cloze_ord ?? 0 })),
    reviewsDone: rows.filter((row) => row.state === 2).length,
  };
}

/** Count of new cards available in a deck (excludes suspended). Indexed RPC. */
export async function countNewStudyCards(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
): Promise<number> {
  const { data, error } = await supabase.rpc("count_new_study_cards", {
    p_deck_id: deckId,
    p_user_id: userId,
  });
  if (error) throw new Error(error.message);
  return Number(data ?? 0);
}

/** Count of due review items for a deck — mirrors {@link fetchDueStudyRows} filters. */
export async function countDueStudyCards(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  nowIso: string,
): Promise<number> {
  const { data, error } = await supabase.rpc("count_due_study_cards", {
    p_deck_id: deckId,
    p_user_id: userId,
    p_now: nowIso,
  });

  if (error) {
    // RPC missing before migration is applied — fall back to row fetch.
    if (error.code === "PGRST202" || /count_due_study_cards/i.test(error.message ?? "")) {
      return (await fetchDueStudyRows(supabase, deckId, userId, nowIso)).length;
    }
    throw new Error(error.message || error.details || "count_due_study_cards failed");
  }

  return Number(data ?? 0);
}

/** New-card candidates for a deck — pre-filtered and sorted in SQL (with content). */
export async function fetchNewStudyCandidates(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  limit: number,
): Promise<StudyCardRow[]> {
  if (limit <= 0) return [];
  const { data, error } = await supabase.rpc("fetch_new_study_cards", {
    p_deck_id: deckId,
    p_user_id: userId,
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<Omit<StudyCardRow, "tags">>).map((row) => ({
    ...row,
    tags: [],
  }));
}

/** Full per-(card, ord) review rows for a small set of cards (new-ordinal detection). */
export async function fetchReviewsForCards(
  supabase: SupabaseClient,
  userId: string,
  cardIds: string[],
): Promise<StudyReviewRow[]> {
  if (cardIds.length === 0) return [];
  const { data, error } = await supabase
    .from("card_reviews")
    .select(
      "card_id, cloze_ord, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review, learning_steps, stability_fast, fsrs_version, suspended",
    )
    .eq("user_id", userId)
    .in("card_id", cardIds);

  if (error) throw new Error(error.message);
  return (data ?? []) as StudyReviewRow[];
}

/**
 * Build a study session without loading the whole deck. Due rows come straight
 * from an indexed join; new candidates are fetched pre-filtered/sorted in SQL
 * (bounded by the new-card supply) instead of scanning every card + review.
 */
export async function buildStudySessionQueue(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  nowIso: string,
  newSupply: number,
  day: StudyDayOptions,
): Promise<StudySessionQueue> {
  // Each candidate card yields >=1 new item, so fetching a small multiple of the
  // supply (plus headroom for cloze expansion, and for siblings that spacing
  // holds back) is enough to fill the new slice.
  const candidateLimit = newSupply > 0 ? newSupply * 4 + 50 : 0;

  const [dueRows, newTotal, candidates, studied] = await Promise.all([
    fetchDueStudyRows(supabase, deckId, userId, nowIso),
    countNewStudyCards(supabase, deckId, userId),
    fetchNewStudyCandidates(supabase, deckId, userId, candidateLimit),
    fetchStudiedToday(supabase, deckId, userId, day.startOfDayIso),
  ]);

  let allNew: StudyQueueItem[] = [];
  if (newSupply > 0 && candidates.length > 0) {
    const ids = [...new Set(candidates.map((card) => card.id))];
    const reviewsByCard = groupReviewsByCard(await fetchReviewsForCards(supabase, userId, ids));
    allNew = sortNewQueueItems(buildNewItemsFromCards(candidates, reviewsByCard));
  }

  const arranged = arrangeStudyQueue(dueRows.map(mapDueRowToQueueItem), allNew, {
    ...day.reviewOrder,
    studiedToday: studied.units,
    reviewsDoneToday: studied.reviewsDone,
    newLimit: newSupply,
    retrievability: day.retrievability,
    seed: day.startOfDayIso,
  });
  const newItems = await hydrateQueueItemsContent(supabase, arranged.newItems);
  const hydrated = new Map(newItems.map((item) => [item.queue_key, item]));
  let due = [...arranged.learning, ...arranged.reviews];
  let ordered = arranged.ordered.map((item) => hydrated.get(item.queue_key) ?? item);

  // Anki-style learn ahead: with nothing due and no new cards left, pull in
  // learning cards due within the next few minutes instead of ending the day
  // with the deck in a half-learned state.
  let usedLearnAhead = false;
  if (due.length === 0 && newItems.length === 0) {
    // Studying ahead adds tomorrow's reviews before waiting on a learning step.
    if (day.aheadUntilIso) {
      const rows = await fetchUpcomingStudyRows(supabase, deckId, userId, nowIso, day.aheadUntilIso);
      due = arrangeStudyAhead(rows.map(mapDueRowToQueueItem), {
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
      const aheadRows = await fetchLearnAheadStudyRows(supabase, deckId, userId, nowIso, minutes);
      if (aheadRows.length > 0) {
        due = sortDueQueueItems(aheadRows.map(mapDueRowToQueueItem));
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

export async function countNewReviewsTodayForDeck(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  startOfDayIso: string,
): Promise<number> {
  const { data, error } = await supabase.rpc("count_new_reviews_today_for_deck", {
    p_deck_id: deckId,
    p_user_id: userId,
    p_start_of_day: startOfDayIso,
  });
  if (error) throw new Error(error.message);
  return Number(data ?? 0);
}

export function dueRowToCard(row: DueReviewRow): StudyCardRow {
  return {
    id: row.cards.id,
    type: row.cards.type,
    front: row.cards.front ?? null,
    back: row.cards.back ?? null,
    cloze_text: row.cards.cloze_text ?? null,
    extra: row.cards.extra ?? null,
    occlusion_data: row.cards.occlusion_data ?? null,
    tags: row.cards.tags ?? [],
    sort_order: row.cards.sort_order,
  };
}

/** @deprecated */
export function reviewFieldsFromDueRow(row: DueReviewRow): CardReviewRow & { card_id: string } {
  return {
    card_id: row.card_id,
    due: row.due,
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: row.elapsed_days,
    scheduled_days: row.scheduled_days,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    last_review: row.last_review,
    learning_steps: row.learning_steps,
    stability_fast: row.stability_fast ?? null,
    fsrs_version: row.fsrs_version ?? null,
  };
}

/** @deprecated */
export function sortDueRows(rows: DueReviewRow[]) {
  return [...rows].sort((a, b) => {
    const pa = a.state === 1 || a.state === 3 ? 0 : 1;
    const pb = b.state === 1 || b.state === 3 ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return new Date(a.due).getTime() - new Date(b.due).getTime();
  });
}
