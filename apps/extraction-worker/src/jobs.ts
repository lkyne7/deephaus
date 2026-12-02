import type { SupabaseClient } from "@supabase/supabase-js";

export type ExtractionJobRow = {
  id: string;
  source_id: string;
  /** 'extract' = hybrid PDF extraction; 'preview' = Office→PDF conversion. */
  kind: "extract" | "preview";
  storage_path: string;
  filename: string;
  file_size: number | null;
  status: "pending" | "processing" | "ready" | "failed";
  phase: string;
  progress: number;
  pages_total: number | null;
  pages_completed: number;
  requested_generation: {
    generate?: boolean;
    settings?: Record<string, unknown>;
    chunkIndices?: number[];
  } | null;
  extract_images: boolean;
  attempts: number;
  credit_transaction_id?: string | null;
  plan_priority?: number;
};

export type JobPatch = Partial<
  Pick<
    ExtractionJobRow,
    | "status"
    | "phase"
    | "progress"
    | "pages_total"
    | "pages_completed"
  >
> & {
  heartbeat_at?: string;
  extractor_version?: string;
  quality_score?: number;
  generation_job_id?: string;
  generation_status?:
    | "not_requested"
    | "pending"
    | "started"
    | "quota_exhausted"
    | "failed";
  generation_error?: string | null;
  credit_transaction_id?: string | null;
  error?: string | null;
  file_sha256?: string;
  reused_from_job_id?: string;
};

export async function claimNextJob(
  supabase: SupabaseClient,
): Promise<ExtractionJobRow | null> {
  const { data, error } = await supabase.rpc("claim_source_extraction_job");
  if (error) throw new Error(error.message);
  const row = data as ExtractionJobRow | null;
  return row?.id ? row : null;
}

export async function updateJob(
  supabase: SupabaseClient,
  id: string,
  patch: JobPatch,
): Promise<void> {
  const { error } = await supabase
    .from("source_extraction_jobs")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

/**
 * Whether a failed job is worth another attempt. Status codes count only as
 * errors format them, "(503)" or "HTTP 503": a bare 5xx also matched page
 * numbers in permanent errors ("could not read page 512"), and each of those
 * retries ran a book's whole OCR again.
 */
export function isTransient(message: string): boolean {
  return /\((?:429|5\d\d)\)|\b(?:HTTP|status) (?:429|5\d\d)\b|timeout|timed out|network|fetch failed|temporar|unavailable/i.test(
    message,
  );
}

/**
 * Hand a job back to the queue when the worker is told to stop mid-job (a
 * deploy), without counting the interrupted attempt against it. Only a job
 * still marked processing is touched, so one that finished meanwhile stays
 * finished.
 */
export async function releaseJobForShutdown(
  supabase: SupabaseClient,
  job: Pick<ExtractionJobRow, "id" | "attempts">,
): Promise<void> {
  const { error } = await supabase
    .from("source_extraction_jobs")
    .update({
      status: "pending",
      phase: "queued",
      progress: 0,
      pages_completed: 0,
      attempts: Math.max(0, job.attempts - 1),
      updated_at: new Date().toISOString(),
    })
    .eq("id", job.id)
    .eq("status", "processing");
  if (error) throw new Error(error.message);
}
