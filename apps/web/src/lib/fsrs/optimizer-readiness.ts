import type { SupabaseClient } from "@supabase/supabase-js";
import { countUsableTrainingItems, type TrainingLogRow } from "@/lib/fsrs/training-items";

/** The optimizer's ceiling on review logs, so worst-case memory and runtime stay bounded. */
export const MAX_TRAINING_LOGS = 50_000;

/** PostgREST caps a response at 1,000 rows, so the logs are read a page at a time. */
const TRAINING_LOG_PAGE = 1000;

/**
 * The user's review logs (undone ones left out) oldest first, up to `max`.
 * Paged with a stable order: one request would stop at PostgREST's row cap.
 */
export async function fetchTrainingLogs(
  supabase: SupabaseClient,
  userId: string,
  columns: string,
  max = MAX_TRAINING_LOGS,
): Promise<{ rows: TrainingLogRow[]; error: string | null }> {
  const rows: TrainingLogRow[] = [];
  for (let from = 0; from < max; from += TRAINING_LOG_PAGE) {
    const to = Math.min(from + TRAINING_LOG_PAGE, max) - 1;
    const { data, error } = await supabase
      .from("review_logs")
      .select(columns)
      .eq("undone", false)
      .eq("user_id", userId)
      .order("review", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
    if (error) return { rows, error: error.message };
    const page = (data ?? []) as unknown as TrainingLogRow[];
    rows.push(...page);
    if (page.length < to - from + 1) break;
  }
  return { rows, error: null };
}

export interface OptimizerReadiness {
  /** Total review-log rows scanned (bounded by MAX_TRAINING_LOGS). */
  totalLogs: number;
  /** Reviews usable for training — repeat reviews of cards followed since they were new. */
  usableItems: number;
}

/**
 * Compute how much of the user's review history the FSRS optimizer can actually
 * train on. This mirrors the optimizer's grouping/interval logic exactly (via
 * the shared training-items builder) and reads the same logs, so the profile
 * meter never disagrees with the real optimize gate.
 */
export async function getOptimizerReadiness(
  supabase: SupabaseClient,
  userId: string,
): Promise<OptimizerReadiness> {
  const { rows, error } = await fetchTrainingLogs(
    supabase,
    userId,
    "card_id, cloze_ord, rating, state, review",
  );

  if (error) {
    console.warn("[getOptimizerReadiness]", error);
    return { totalLogs: 0, usableItems: 0 };
  }

  return { totalLogs: rows.length, usableItems: countUsableTrainingItems(rows) };
}
