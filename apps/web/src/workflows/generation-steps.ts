import { getStepMetadata } from "workflow";
import { claimPendingJob, prepareNextGenerationJob } from "@/lib/jobs/generation-chain";
import { isJobTerminal } from "@/lib/jobs/limits";
import { processGenerationJob } from "@/lib/jobs/processor";
import type { GenerationRunState } from "@/lib/jobs/run-state";
import type { StepOptions } from "@/lib/jobs/run-steps";
import { createServiceClient } from "@/lib/supabase/server";

/** Whether a step runs inside a workflow: called on its own (a test, the fallback), it has no metadata. */
function stepAttempt(): number {
  try {
    return getStepMetadata().attempt;
  } catch {
    return 1;
  }
}

/**
 * Write the sections one step has time for (about 2½ minutes of them; see
 * `stepWorkMs`) and return where the next step starts, or null when the job
 * has ended. The writer marks the job failed itself when something goes wrong,
 * so a thrown error here means the call itself was cut off: that try is run
 * again, and the cards it already saved are recognised as repeats.
 */
export async function writeGenerationStep(
  jobId: string,
  options: StepOptions,
  resume: GenerationRunState | null,
): Promise<GenerationRunState | null> {
  "use step";

  const service = createServiceClient();
  if (resume) {
    // A job that was stopped, or marked stuck, while it waited for this step is left as it is.
    const { data: job } = await service.from("generation_jobs").select("status").eq("id", jobId).maybeSingle();
    if (!job || isJobTerminal(job.status as string)) return null;
  }
  const attempt = stepAttempt();
  if (attempt > 1) console.warn(`[generation] job ${jobId}: step ${resume?.step ?? 0} is being tried again (try ${attempt})`);
  try {
    return await processGenerationJob(jobId, service, { ...options, resume });
  } catch (error) {
    console.error(`[generation] job ${jobId} failed`, error);
    await markJobFailed(jobId, error instanceof Error ? error.message : "Generation failed");
    return null;
  }
}
writeGenerationStep.maxRetries = 2;

async function markJobFailed(jobId: string, message: string): Promise<void> {
  await createServiceClient()
    .from("generation_jobs")
    .update({ status: "failed", progress: 100, error: message, updated_at: new Date().toISOString() })
    .eq("id", jobId);
}

/**
 * End a job whose step could not be completed in any of its tries: keep the
 * cards written so far, charge for them and say which sections were left, or,
 * when not even the first step finished, mark the job failed.
 */
export async function closeGenerationJob(
  jobId: string,
  options: StepOptions,
  resume: GenerationRunState | null,
): Promise<void> {
  "use step";
  console.warn(`[generation] job ${jobId}: step ${resume?.step ?? 0} failed in every try; closing the run`);
  if (!resume) {
    await markJobFailed(jobId, "Generation was interrupted before any cards were written. Try again.");
    return;
  }
  await processGenerationJob(jobId, createServiceClient(), { ...options, resume, finish: true });
}

/** Take a waiting job for this run; false when another run already has it. */
export async function claimGenerationJob(jobId: string): Promise<boolean> {
  "use step";
  return claimPendingJob(createServiceClient(), jobId);
}

/** After a job ended, the job for the next source of its run, or null when the run is over. */
export async function nextSourceJob(jobId: string): Promise<string | null> {
  "use step";
  return prepareNextGenerationJob(jobId);
}
