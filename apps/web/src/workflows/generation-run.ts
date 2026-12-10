import type { GenerationRunState } from "@/lib/jobs/run-state";
import type { StepOptions } from "@/lib/jobs/run-steps";
import {
  claimGenerationJob,
  closeGenerationJob,
  nextSourceJob,
  writeGenerationStep,
} from "@/workflows/generation-steps";

/**
 * A card run as a durable workflow
 * ---------------------------------------------------------------------
 * A whole textbook takes longer to write than one server call may last, so a
 * job is written in steps of a few minutes each (lib/jobs/processor.ts). Each
 * step used to start the next by calling this app's own internal route, and
 * Vercel refuses a function that keeps calling its own deployment in a chain
 * (HTTP 508 from the 5th call on), so a long book stopped part way through.
 *
 * Here Vercel Workflows starts every step instead: each step is a durable unit
 * whose result is saved, so the run carries on through deploys and crashes,
 * and no step ever calls the app itself. When the job ends, the same run goes
 * on to the next source of a run over several sources.
 */
export type GenerationRunInput = {
  jobId: string;
  chunkIndices?: number[];
  scopeText?: string;
  /** The run carries on an earlier one over the sections it left. */
  continued?: boolean;
  /** Where an earlier server call left the job, for a run handed over mid-way. */
  resume?: GenerationRunState | null;
  /** The job is still waiting and has to be taken first, so it is never written twice. */
  claim?: boolean;
};

export async function generationRunWorkflow(input: GenerationRunInput): Promise<void> {
  "use workflow";

  let jobId: string | null = input.jobId;
  let options: StepOptions = {
    chunkIndices: input.chunkIndices,
    scopeText: input.scopeText,
    continued: input.continued,
  };
  let state: GenerationRunState | null = input.resume ?? null;
  let claim = input.claim ?? false;

  while (jobId) {
    // Someone else took the job: it is theirs to finish, and its run with it.
    if (claim && !(await claimGenerationJob(jobId))) return;
    do {
      try {
        state = await writeGenerationStep(jobId, options, state);
      } catch {
        // Every try of the step was cut off: end the job with what it has.
        await closeGenerationJob(jobId, options, state);
        state = null;
      }
    } while (state);

    jobId = await nextSourceJob(jobId);
    options = {};
    claim = true;
  }
}
