/**
 * Exams: the wire types shared by the web API, the offline replica and the
 * phone. An exam is a date, a target and a selection of cards; everything
 * else here is derived from the cards' real memory by @deephaus/scheduling.
 */

export const EXAM_STATUSES = ["active", "completed", "archived"] as const;
export type ExamStatus = (typeof EXAM_STATUSES)[number];

export const EXAM_TARGET_MIN = 0.7;
export const EXAM_TARGET_MAX = 0.97;
export const EXAM_DEFAULT_TARGET = 0.9;
export const EXAM_DAILY_MINUTES_MAX = 720;
/**
 * An exam saved with a date but no time is planned for this local hour, so
 * study finishes before a morning sitting instead of running through the day.
 * Every client must use it, or the same exam would plan differently by device.
 */
export const EXAM_DATE_ONLY_HOUR = 9;

export type ExamSelectionSpec = {
  deck_ids: string[];
  source_ids: string[];
  chunk_ids: string[];
  tags: string[];
  card_ids: string[];
};

function uniqueStrings(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return [
    ...new Set(
      values
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

/** A stored or submitted selection, tolerant of JSON text and missing keys. */
export function normalizeExamSelection(raw: unknown): ExamSelectionSpec {
  let spec = raw;
  if (typeof spec === "string") {
    try {
      spec = JSON.parse(spec);
    } catch {
      spec = null;
    }
  }
  const record = spec && typeof spec === "object" ? (spec as Record<string, unknown>) : {};
  return {
    deck_ids: uniqueStrings(record.deck_ids),
    source_ids: uniqueStrings(record.source_ids),
    chunk_ids: uniqueStrings(record.chunk_ids),
    tags: uniqueStrings(record.tags),
    card_ids: uniqueStrings(record.card_ids),
  };
}

export function isEmptyExamSelection(spec: ExamSelectionSpec): boolean {
  return (
    spec.deck_ids.length === 0 &&
    spec.source_ids.length === 0 &&
    spec.chunk_ids.length === 0 &&
    spec.tags.length === 0 &&
    spec.card_ids.length === 0
  );
}

/** Preferred study times as minutes after local midnight, sorted and unique. */
export function normalizeStudyWindows(raw: unknown): number[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((entry): entry is number => typeof entry === "number" && Number.isFinite(entry))
        .map((entry) => Math.round(entry))
        .filter((entry) => entry >= 0 && entry < 1440),
    ),
  ].sort((a, b) => a - b);
}

/** public.exams, as stored. */
export type ExamRow = {
  id: string;
  user_id: string;
  name: string;
  exam_at: string;
  timezone: string;
  has_time: boolean;
  target_recall: number;
  daily_minutes_cap: number | null;
  selection_spec: ExamSelectionSpec;
  study_windows: number[];
  result_score: number | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

/** Archived wins; otherwise an exam is over once its time has passed. */
export function examStatus(
  exam: Pick<ExamRow, "exam_at" | "archived_at">,
  now: Date = new Date(),
): ExamStatus {
  if (exam.archived_at) return "archived";
  const examAt = Date.parse(exam.exam_at);
  return Number.isFinite(examAt) && examAt <= now.getTime() ? "completed" : "active";
}

export type ExamStageName = "learn" | "strengthen" | "lock-in" | "exam-day" | "done";

export type ExamSnapshotDto = {
  stage: ExamStageName;
  /** Things to review: a card, or each blank of a cloze or occlusion card. */
  total: number;
  /** Different cards behind `total`. Absent from older servers and builds. */
  cards?: number;
  unseen: number;
  /** Seen, but predicted below target at exam time. */
  at_risk: number;
  /** Predicted at or above target at exam time. */
  locked_in: number;
  /** Mean predicted recall if the exam were now. */
  recall_now: number;
  /** Mean predicted recall at exam time with no further study. */
  recall_at_exam: number;
  share_at_target: number;
};

export type ExamPlanDayDto = {
  /** Local date the study day starts on, YYYY-MM-DD. */
  date: string;
  reviews: number;
  new_cards: number;
  minutes: number;
  /** Mean predicted exam-time recall once this day's work is done. */
  recall_at_exam: number;
};

export type ExamScorePointDto = {
  /** Null is "as long as the plan asks for". */
  minutes_per_day: number | null;
  recall_at_exam: number;
};

export type ExamPlanDto = {
  days: ExamPlanDayDto[];
  projected: { recall_at_exam: number; share_at_target: number; unseen: number };
  on_track: boolean;
  /** Without a time cap: a typical day, the heaviest day, and the total. */
  needed: { typical_minutes: number; peak_minutes: number; total_minutes: number };
  curve: ExamScorePointDto[];
};

export type ExamDeckBreakdownDto = {
  project_id: string;
  name: string | null;
  total: number;
  unseen: number;
  at_risk: number;
  locked_in: number;
  recall_at_exam: number;
};

/**
 * An exam's ready cards from one deck. Regular study and an exam often want
 * the same cards, so a combined count needs to know which are which.
 */
export type ExamReadyDeckDto = {
  project_id: string;
  /** Never studied. Meeting them also uses up the deck's own new cards for today. */
  new: number;
  /** Already due in regular study too. */
  due: number;
  /** Not due in regular study yet: the exam is asking for them early. */
  early: number;
};

export type ExamSummaryDto = {
  id: string;
  name: string;
  exam_at: string;
  timezone: string;
  has_time: boolean;
  target_recall: number;
  daily_minutes_cap: number | null;
  selection_spec: ExamSelectionSpec;
  study_windows: number[];
  result_score: number | null;
  status: ExamStatus;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  snapshot: ExamSnapshotDto;
  /** Cards worth studying right now, and how long they take. */
  ready_now: number;
  minutes_now: number;
  /** The ready cards deck by deck, set against what regular study already offers. */
  ready_by_deck: ExamReadyDeckDto[];
  /** When the next session is worth doing; null when nothing more is needed. */
  next_session_at: string | null;
};

export type ExamInsightDto = {
  snapshot: ExamSnapshotDto;
  plan: ExamPlanDto;
  decks: ExamDeckBreakdownDto[];
};

export type ExamDetailDto = ExamInsightDto & { exam: ExamSummaryDto };

export type ExamListResponse = { exams: ExamSummaryDto[] };

export type ExamSelectionBody = {
  deck_ids?: string[];
  source_ids?: string[];
  tags?: string[];
};

export type CreateExamBody = ExamSelectionBody & {
  name: string;
  exam_at: string;
  timezone?: string;
  has_time?: boolean;
  target_recall?: number;
  daily_minutes_cap?: number | null;
  study_windows?: number[];
};

export type UpdateExamBody = Partial<CreateExamBody> & {
  result_score?: number | null;
};

export type PreviewExamBody = ExamSelectionBody & {
  exam_at: string;
  timezone?: string;
  target_recall?: number;
  daily_minutes_cap?: number | null;
};

/**
 * `suspend_cards` takes the exam's cards out of all future study: the "let
 * them go" choice once an exam is over.
 */
export type ExamAction = "archive" | "unarchive" | "suspend_cards";

/** Why a card is in an exam session. */
export type ExamCardReason = "learning" | "first-learning" | "strengthen" | "lock-in" | "new";

type ExamGradeLabel = "again" | "hard" | "good" | "easy";

/** One card of an exam session. The shape Study Mode already reads, plus why. */
export type ExamQueueCard = {
  id: string;
  queue_key: string;
  cloze_ord: number | null;
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: unknown;
  /** Cloze cards: the asked blanks are revealed one at a time. */
  one_by_one?: boolean;
  tags: string[];
  state: number;
  due: string;
  reps: number;
  lapses: number;
  is_new: boolean;
  intervals: Record<ExamGradeLabel, string>;
  deck_id: string;
  deck_name: string;
  reason: ExamCardReason;
};

export type ExamQueueResponse = {
  /** The session's title for Study Mode: the exam, standing in for a deck. */
  deck: { id: string; name: string };
  cards: ExamQueueCard[];
  counts: { due: number; new: number; learning: number; total: number };
  day_start_hour: number;
  /** IANA timezone the rollover hour is read in (missing from older servers). */
  timezone?: string | null;
  learn_ahead: boolean;
  /**
   * The student's study default for new cards ("after" | "mixed" | "before").
   * With "after", a session holds the exam's new cards back until every
   * review is done, the exam's and each deck's (see chainStudyQueues).
   */
  new_card_position?: string;
  exam: ExamSummaryDto;
  /** Ready cards left out because today's time cap is spent. */
  skipped: number;
  /** When the next card not yet ready becomes ready, if that is today. */
  next_ready_at: string | null;
};

export type ExamSelectorDeck = {
  id: string;
  name: string;
  card_count: number;
  /** When it was made, to tell apart decks that share a name. */
  created_at?: string | null;
};
export type ExamSelectorSource = {
  id: string;
  name: string;
  deck_id: string;
  deck_name: string | null;
  type: string;
  card_count: number;
  /** When it was added, to tell apart sources that share a name. */
  created_at?: string | null;
};
export type ExamSelectorTag = { tag: string; count: number };

export type ExamSelectorOptions = {
  options: {
    decks: ExamSelectorDeck[];
    sources: ExamSelectorSource[];
    tags: ExamSelectorTag[];
  };
};

/** What one deck offers in regular study today. */
export type DeckStudyToday = { id: string; due: number; new: number };

export type ExamStudyOverlap = {
  /** Cards the exams add on top of regular study: early ones, and new cards beyond the decks' own. */
  extra: number;
  /** Per deck, how much of its regular work the exams' sessions will already have done. */
  byDeck: Map<string, { due: number; new: number }>;
};

/**
 * How the active exams' ready cards overlap with regular study. A combined
 * "cards ready" figure is regular due + regular new + `extra`; a combined
 * session that studies exams first takes `byDeck` off each deck's own counts.
 * Two exams covering the same card count it twice; that is rare and small.
 */
export function examStudyOverlap(
  exams: readonly Pick<ExamSummaryDto, "status" | "ready_by_deck">[],
  decks: readonly DeckStudyToday[],
): ExamStudyOverlap {
  const wanted = new Map<string, { new: number; due: number; early: number }>();
  for (const exam of exams) {
    if (exam.status !== "active") continue;
    for (const deck of exam.ready_by_deck ?? []) {
      const sum = wanted.get(deck.project_id) ?? { new: 0, due: 0, early: 0 };
      sum.new += deck.new;
      sum.due += deck.due;
      sum.early += deck.early;
      wanted.set(deck.project_id, sum);
    }
  }
  const regular = new Map(decks.map((deck) => [deck.id, deck]));
  const byDeck = new Map<string, { due: number; new: number }>();
  let extra = 0;
  for (const [projectId, sum] of wanted) {
    const deck = regular.get(projectId);
    const deckNew = deck?.new ?? 0;
    const deckDue = deck?.due ?? 0;
    extra += sum.early + Math.max(0, sum.new - deckNew) + Math.max(0, sum.due - deckDue);
    byDeck.set(projectId, { due: Math.min(deckDue, sum.due), new: Math.min(deckNew, sum.new) });
  }
  return { extra, byDeck };
}
