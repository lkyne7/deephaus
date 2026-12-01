import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { AnkiImportResult } from "@deephaus/anki-import";

export const ANKI_IMPORT_JOBS_TABLE = "anki_import_jobs";

export type AnkiImportJobStatus = "pending" | "processing" | "ready" | "failed";

export type AnkiImportJobRow = {
  id: string;
  user_id: string;
  storage_path: string;
  filename: string | null;
  file_size: number | null;
  status: AnkiImportJobStatus;
  phase: string | null;
  progress: number;
  scheduling: boolean;
  deck_name_override: string | null;
  result: AnkiImportResult | null;
  error: string | null;
  attempts: number;
  claimed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type AnkiImportJobPatch = Partial<
  Pick<
    AnkiImportJobRow,
    "status" | "phase" | "progress" | "result" | "error" | "claimed_at"
  >
>;

export async function updateAnkiImportJob(
  supabase: SupabaseClient,
  id: string,
  patch: AnkiImportJobPatch,
): Promise<void> {
  await supabase
    .from(ANKI_IMPORT_JOBS_TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id);
}

/** The worker beats once a minute; a few missed beats means it is down. */
const WORKER_STALE_AFTER_MS = 5 * 60_000;

/**
 * Whether the Anki worker has sent a heartbeat recently. Returns null when
 * that can't be read, so callers never fail a job on a guess.
 */
export async function ankiWorkerRunning(service: SupabaseClient): Promise<boolean | null> {
  const { data, error } = await service.rpc("worker_heartbeats");
  if (error) return null;
  const row = ((data ?? []) as Array<{ worker: string; seen_at: string }>).find(
    (beat) => beat.worker === "anki-worker",
  );
  return row != null && Date.now() - Date.parse(row.seen_at) < WORKER_STALE_AFTER_MS;
}
