import { after } from "next/server";
import { start } from "workflow/api";
import type { StepOptions } from "@/lib/jobs/run-steps";
import { generationRunWorkflow, type GenerationRunInput } from "@/workflows/generation-run";
import { claimGenerationJob, nextSourceJob, writeGenerationStep } from "@/workflows/generation-steps";

/**
 * Start a card run as a workflow (see workflows/generation-run.ts). Resolves
 * once the run is recorded, which takes a moment; the writing happens in
 * calls of its own. Should the workflow service be unreachable, the run is
 * written here instead, as far as one server call allows.
 */
export async function startGenerationRun(input: GenerationRunInput): Promise<void> {
  try {
    const run = await start(generationRunWorkflow, [input]);
    console.info(`[generation] job ${input.jobId} runs as workflow ${run.runId}`);
    return;
  } catch (error) {
    if (process.env.TURBOPACK) {
      // The Turbopack dev server builds without workflows (see next.config.ts).
      console.info(`[generation] job ${input.jobId}: written in this dev server (no workflows under Turbopack)`);
    } else {
      console.error(`[generation] job ${input.jobId}: the workflow didn't start; writing it here instead`, error);
    }
  }
  // Started now rather than handed over as a callback: those wait for the
  // response to be received, so a page closed or reloaded in that moment left
  // the run "pending" for good, holding its usage.
  const work = writeRunHere(input);
  try {
    after(work);
  } catch {
    // Outside a request (a test, a script): there is no response to wait for.
    await work;
  }
}

/** The workflow's loop without the workflow: each step is an ordinary call here. */
async function writeRunHere(input: GenerationRunInput): Promise<void> {
  let jobId: string | null = input.jobId;
  let options: StepOptions = {
    chunkIndices: input.chunkIndices,
    scopeText: input.scopeText,
    continued: input.continued,
  };
  let state = input.resume ?? null;
  let claim = input.claim ?? false;
  while (jobId) {
    if (claim && !(await claimGenerationJob(jobId))) return;
    do state = await writeGenerationStep(jobId, options, state);
    while (state);
    jobId = await nextSourceJob(jobId);
    options = {};
    claim = true;
  }
}
