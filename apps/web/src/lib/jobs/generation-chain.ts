import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { GenerationSettings } from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assertCanStartGeneration } from "@/lib/jobs/source-with-generation";
import { insertGenerationJob, runGenerationJob } from "@/lib/jobs/run-generation";
import type { GenerationRunState } from "@/lib/jobs/run-state";
import { runGenerationStepsInBackground, selfOrigin, type StepOptions } from "@/lib/jobs/run-steps";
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
 * Each job runs in its own function call where possible: this server calls
 * its own internal route (signed per job), so a long run never has to fit in
 * the time of the request that started it. Where that call can't be made,
 * the job is processed in the current call instead.
 *
 * A long source is itself written in steps, each in a call of its own
 * (lib/jobs/run-steps.ts), so the call that starts a job is often not the one
 * that ends it. The next source is started by whichever call ends the job.
 */

const RUN_PATH = "/api/internal/generation/run";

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
 * Take a waiting job for processing. Only one caller wins, so a retried
 * internal call and the in-process fallback never process a job twice.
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

/**
 * Where a job asks for its next step, given where this server was reached.
 * That call carries the internal secret, so it only goes to an address the
 * server is configured with (see `selfOrigin`).
 */
export function stepOriginFor(origin: string | undefined): string | null {
  let host: string | null = null;
  try {
    host = origin ? new URL(origin).host : null;
  } catch {
    host = null;
  }
  return selfOrigin(host);
}

/**
 * Run a job's steps from here and, when the job ends in this call, start the
 * next source of its run. A job handed to another call for its next step is
 * left alone: that call does the same when it ends the job.
 */
export async function runJobThenContinueChain(
  jobId: string,
  options: StepOptions,
  stepOrigin: string | null,
  chainOrigin: string | undefined,
  resume?: GenerationRunState | null,
): Promise<void> {
  const ended = await runGenerationStepsInBackground(jobId, options, stepOrigin, resume);
  if (ended) await continueGenerationChain(jobId, chainOrigin);
}

/** Process a waiting job that was claimed here, then start the next source of its run. */
export async function processClaimedJob(jobId: string, origin: string | undefined): Promise<void> {
  const service = createServiceClient();
  if (!(await claimPendingJob(service, jobId))) return;
  await runJobThenContinueChain(jobId, {}, stepOriginFor(origin), origin);
}

/**
 * Start processing a waiting job in a call of its own (see the file comment).
 * Resolves once the job is handed off, or, when this server can't call
 * itself, once it has been processed here.
 */
export async function launchGenerationJob(jobId: string, origin: string | undefined): Promise<void> {
  if (origin) {
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${jobRunSignature(jobId)}`,
      };
      // Previews behind Vercel's deployment protection let the deployment call itself with this.
      const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
      if (bypass) headers["x-vercel-protection-bypass"] = bypass;
      const res = await fetch(`${origin}${RUN_PATH}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ job_id: jobId }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return;
      console.warn(`[generation-chain] self-call answered ${res.status}; processing job ${jobId} here`);
    } catch (error) {
      console.warn(`[generation-chain] self-call failed; processing job ${jobId} here`, error);
    }
  }
  await processClaimedJob(jobId, origin);
}

function firstRelated<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/**
 * After a job of a run over several sources finished, start the next source
 * (unless the run was stopped or this job failed) and link it from this job.
 * When it can't start, the reason is left on the job (`chain_error`) for the
 * page to show.
 */
export async function continueGenerationChain(jobId: string, origin: string | undefined): Promise<void> {
  const service = createServiceClient();
  const { data: job } = await service
    .from("generation_jobs")
    .select(
      "id, status, cancel_requested_at, run_id, queued_source_ids, queued_settings, next_job_id, sources!inner(projects!inner(user_id))",
    )
    .eq("id", jobId)
    .maybeSingle();
  if (!job) return;
  const queued = (job.queued_source_ids as string[] | null) ?? [];
  if (job.status !== "ready" || job.cancel_requested_at || job.next_job_id || queued.length === 0) return;

  const source = firstRelated(job.sources as unknown as { projects: unknown } | Array<{ projects: unknown }>);
  const project = firstRelated(source?.projects as { user_id: string } | Array<{ user_id: string }> | null);
  if (!project) return;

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
    await launchGenerationJob(next.id as string, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The next source couldn't start.";
    console.warn(`[generation-chain] next source after ${jobId} didn't start: ${message}`);
    await service.from("generation_jobs").update({ chain_error: message }).eq("id", jobId);
  }
}

/**
 * Start a card run over one or more sources. The first job starts now; the
 * rest follow it on the server. `launch: true` hands the first job to its own
 * call (for work started after the request has ended, like an assistant turn
 * nobody is following); otherwise it is processed after this response.
 */
export async function startSourcesRun(
  supabase: SupabaseClient,
  userId: string,
  sourceIds: string[],
  settings: Partial<GenerationSettings> | undefined,
  options: { origin?: string; launch?: boolean } = {},
): Promise<{ job: Record<string, unknown>; runId: string; launched?: Promise<void> }> {
  if (sourceIds.length === 0) throw new Error("Pick a source to make cards from.");
  await assertCanStartGeneration(supabase, userId);
  const runId = randomUUID();
  const [first, ...rest] = sourceIds;
  const chain = { runId, queuedSourceIds: rest, settings };
  if (options.launch) {
    const job = await insertGenerationJob(supabase, first!, settings, { chain });
    return { job, runId, launched: launchGenerationJob(job.id as string, options.origin) };
  }
  const { job } = await runGenerationJob(supabase, first!, settings, { async: true, chain, origin: options.origin });
  if (job.status === "failed") throw new Error((job.error as string | null) ?? "Generation failed");
  return { job, runId };
}
