import type { SupabaseClient } from "@supabase/supabase-js";
import { isJobTerminal } from "@/lib/jobs/limits";

/**
 * Continuing a run
 * ---------------------------------------------------------------------
 * A card run that ends before it wrote every section (it was stopped, the
 * person reached their usage limit, its server was lost, the model failed on
 * some sections) keeps the sections it left on its job row
 * (`unfinished_chunks`, written by lib/jobs/processor.ts). Continuing starts a
 * new run of the same source over exactly those sections, so nothing already
 * written is written, or charged, again.
 */
export type UnfinishedRun = { jobId: string; sourceId: string; chunkIndices: number[] };

/** Section indices from a job row, each once and in source order; [] for anything else. */
export function unfinishedSections(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const indices = value.filter((index): index is number => Number.isInteger(index) && index >= 0);
  return [...new Set(indices)].sort((a, b) => a - b);
}

/**
 * An ended run of this person's that left sections; null when there is nothing
 * to continue, and "running" while the run is still going (a run that was just
 * stopped takes a moment to wind down and say what it left).
 */
export async function loadUnfinishedRun(
  supabase: SupabaseClient,
  userId: string,
  jobId: string,
): Promise<UnfinishedRun | "running" | null> {
  const { data } = await supabase
    .from("generation_jobs")
    .select("id, status, source_id, unfinished_chunks, sources!inner(projects!inner(user_id))")
    .eq("id", jobId)
    .eq("sources.projects.user_id", userId)
    .maybeSingle();
  if (!data) return null;
  if (!isJobTerminal(data.status as string)) return "running";
  const chunkIndices = unfinishedSections(data.unfinished_chunks);
  if (chunkIndices.length === 0) return null;
  return { jobId: data.id as string, sourceId: data.source_id as string, chunkIndices };
}

/**
 * Take the run's unfinished sections, so two requests (a double click, two
 * devices) never both continue it. False when another request already has.
 */
export async function claimUnfinishedRun(supabase: SupabaseClient, jobId: string): Promise<boolean> {
  const { data } = await supabase
    .from("generation_jobs")
    .update({ unfinished_chunks: null })
    .eq("id", jobId)
    .not("unfinished_chunks", "is", null)
    .select("id");
  return (data?.length ?? 0) > 0;
}

/** Give the sections back when the continuing run could not start (the usage limit, say). */
export async function restoreUnfinishedRun(supabase: SupabaseClient, run: UnfinishedRun): Promise<void> {
  await supabase
    .from("generation_jobs")
    .update({ unfinished_chunks: run.chunkIndices })
    .eq("id", run.jobId)
    .is("unfinished_chunks", null);
}
