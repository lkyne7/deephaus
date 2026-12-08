import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { GenerationSettings } from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assertCanStartGeneration } from "@/lib/jobs/source-with-generation";
import { insertGenerationJob, runGenerationJob } from "@/lib/jobs/run-generation";
import { startGenerationRun } from "@/lib/jobs/start-generation-run";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * Card runs the server carries on by itself
 * ---------------------------------------------------------------------
 * A run over several sources used to be stepped through by the page that
 * started it, one source after another, so closing the page stopped it after
 * the current source. Now the first job carries the sources still to run
 * (`queued_source_ids`) and, when it finishes, the server starts the next one
 * and points to it (`next_job_id`). A page following the run just follows
 * those links, and can pick the run up again after a reload.
 *
 * The whole run is one workflow (workflows/generation-run.ts): it writes each
 * job in steps and, when a job ends, sets up the next source here and writes
 * that too, so no part of a run depends on the request that started it.
 */

function signingKey(): string {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("The server can't sign its own requests.");
  return key;
}

/** A per-job signature: it can only start the job it names, and only while that job is waiting. */
export function jobRunSignature(jobId: string): string {
  return createHmac("sha256", signingKey()).update(`generation-run:${jobId}`).digest("hex");
}

export function verifyJobRunSignature(jobId: string, supplied: string | null | undefined): boolean {
  if (!supplied) return false;
  let expected: Buffer;
  try {
    expected = Buffer.from(jobRunSignature(jobId));
  } catch {
    return false;
  }
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Take a waiting job for processing. Only one caller wins, so a job started
 * twice (a retried start, an older server's call) is never written twice.
 */
export async function claimPendingJob(service: SupabaseClient, jobId: string): Promise<boolean> {
  const { data } = await service
    .from("generation_jobs")
    .update({ status: "chunking", progress: 5, updated_at: new Date().toISOString() })
    .eq("id", jobId)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();
  return Boolean(data);
}

/** Start writing a waiting job, and the rest of its run, in a workflow of its own. */
export async function launchGenerationJob(jobId: string): Promise<void> {
  await startGenerationRun({ jobId, claim: true });
}

function firstRelated<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/**
 * After a job of a run over several sources finished, set up the job for the
 * next source (unless the run was stopped or this job failed), link it from
 * this job and return it for the run to write. When it can't start, the
 * reason is left on the job (`chain_error`) for the page to show.
 */
export async function prepareNextGenerationJob(jobId: string): Promise<string | null> {
  const service = createServiceClient();
  const { data: job } = await service
    .from("generation_jobs")
    .select(
      "id, status, cancel_requested_at, run_id, queued_source_ids, queued_settings, next_job_id, sources!inner(projects!inner(user_id))",
    )
    .eq("id", jobId)
    .maybeSingle();
  if (!job) return null;
  const queued = (job.queued_source_ids as string[] | null) ?? [];
  if (job.status !== "ready" || job.cancel_requested_at || queued.length === 0) return null;
  // Set up already, by an earlier try of this step: carry on with it.
  if (job.next_job_id) return job.next_job_id as string;

  const source = firstRelated(job.sources as unknown as { projects: unknown } | Array<{ projects: unknown }>);
  const project = firstRelated(source?.projects as { user_id: string } | Array<{ user_id: string }> | null);
  if (!project) return null;

  const [nextSourceId, ...rest] = queued;
  const settings = (job.queued_settings as Partial<GenerationSettings> | null) ?? undefined;
  try {
    await assertCanStartGeneration(service, project.user_id);
    const next = await insertGenerationJob(service, nextSourceId!, settings, {
      chain: { runId: (job.run_id as string | null) ?? randomUUID(), queuedSourceIds: rest, settings },
    });
    await service.from("generation_jobs").update({ next_job_id: next.id }).eq("id", jobId);
    // Stop pressed while the next source was being set up: it reached this job, so pass it on.
    const { data: latest } = await service
      .from("generation_jobs")
      .select("cancel_requested_at")
      .eq("id", jobId)
      .maybeSingle();
    if (latest?.cancel_requested_at) {
      await service.from("generation_jobs").update({ cancel_requested_at: latest.cancel_requested_at }).eq("id", next.id);
    }
    return next.id as string;
  } catch (error) {
    const message = error instanceof Error ? error.message : "The next source couldn't start.";
    console.warn(`[generation-chain] next source after ${jobId} didn't start: ${message}`);
    await service.from("generation_jobs").update({ chain_error: message }).eq("id", jobId);
    return null;
  }
}

/**
 * Start a card run over one or more sources. The first job starts now; the
 * rest follow it in the same workflow. `launch: true` only sets the first job
 * up and leaves it to the workflow to take (for work started after the
 * request has ended, like an assistant turn nobody is following).
 */
export async function startSourcesRun(
  supabase: SupabaseClient,
  userId: string,
  sourceIds: string[],
  settings: Partial<GenerationSettings> | undefined,
  options: { launch?: boolean } = {},
): Promise<{ job: Record<string, unknown>; runId: string; launched?: Promise<void> }> {
  if (sourceIds.length === 0) throw new Error("Pick a source to make cards from.");
  await assertCanStartGeneration(supabase, userId);
  const runId = randomUUID();
  const [first, ...rest] = sourceIds;
  const chain = { runId, queuedSourceIds: rest, settings };
  if (options.launch) {
    const job = await insertGenerationJob(supabase, first!, settings, { chain });
    return { job, runId, launched: launchGenerationJob(job.id as string) };
  }
  const { job } = await runGenerationJob(supabase, first!, settings, { async: true, chain });
  if (job.status === "failed") throw new Error((job.error as string | null) ?? "Generation failed");
  return { job, runId };
}
