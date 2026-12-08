import { beforeEach, describe, expect, it, vi } from "vitest";

// Without the Workflow compiler the directives are plain strings, so the
// workflow and its steps run here as ordinary functions.
const steps = vi.hoisted(() => ({
  claimGenerationJob: vi.fn(),
  closeGenerationJob: vi.fn(),
  nextSourceJob: vi.fn(),
  writeGenerationStep: vi.fn(),
}));
vi.mock("@/workflows/generation-steps", () => steps);

import type { GenerationRunState } from "@/lib/jobs/run-state";
import { generationRunWorkflow } from "@/workflows/generation-run";

const state = (step: number): GenerationRunState => ({
  step,
  pending: [step + 10],
  existingMin: -100,
  tokenUsage: 0,
  failedChunks: 0,
  savedCards: step * 10,
  occlusionCards: 0,
  occlusionNote: null,
});

describe("a card run as a workflow", () => {
  beforeEach(() => {
    for (const step of Object.values(steps)) step.mockReset();
    steps.nextSourceJob.mockResolvedValue(null);
    steps.claimGenerationJob.mockResolvedValue(true);
  });

  it("writes a long job step after step, each from where the last one stopped", async () => {
    steps.writeGenerationStep
      .mockResolvedValueOnce(state(1))
      .mockResolvedValueOnce(state(2))
      .mockResolvedValueOnce(state(3))
      .mockResolvedValueOnce(state(4))
      .mockResolvedValueOnce(state(5))
      .mockResolvedValueOnce(state(6))
      .mockResolvedValueOnce(null);
    await generationRunWorkflow({ jobId: "job-1", chunkIndices: [1, 2] });
    // Well past the 5th, where Vercel refused the old self-calls.
    expect(steps.writeGenerationStep).toHaveBeenCalledTimes(7);
    expect(steps.writeGenerationStep.mock.calls[0]).toEqual(["job-1", { chunkIndices: [1, 2], scopeText: undefined }, null]);
    expect(steps.writeGenerationStep.mock.calls[6]?.[2]).toEqual(state(6));
    expect(steps.claimGenerationJob).not.toHaveBeenCalled();
    expect(steps.nextSourceJob).toHaveBeenCalledWith("job-1");
  });

  it("carries on a run handed over mid-way from where it was left", async () => {
    steps.writeGenerationStep.mockResolvedValueOnce(null);
    await generationRunWorkflow({ jobId: "job-1", resume: state(4) });
    expect(steps.writeGenerationStep).toHaveBeenCalledWith("job-1", { chunkIndices: undefined, scopeText: undefined }, state(4));
  });

  it("goes on to the next source of the run, taking each job first", async () => {
    steps.writeGenerationStep.mockResolvedValue(null);
    steps.nextSourceJob.mockResolvedValueOnce("job-2").mockResolvedValueOnce("job-3").mockResolvedValueOnce(null);
    await generationRunWorkflow({ jobId: "job-1", chunkIndices: [4] });
    expect(steps.writeGenerationStep.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ["job-1", { chunkIndices: [4], scopeText: undefined }],
      ["job-2", {}],
      ["job-3", {}],
    ]);
    expect(steps.claimGenerationJob.mock.calls).toEqual([["job-2"], ["job-3"]]);
  });

  it("leaves a job, and its run, to whoever already took it", async () => {
    steps.claimGenerationJob.mockResolvedValueOnce(false);
    await generationRunWorkflow({ jobId: "job-1", claim: true });
    expect(steps.writeGenerationStep).not.toHaveBeenCalled();
    expect(steps.nextSourceJob).not.toHaveBeenCalled();
  });

  it("closes a job with what it has when a step fails in every try, then goes on with the run", async () => {
    steps.writeGenerationStep
      .mockResolvedValueOnce(state(1))
      .mockRejectedValueOnce(new Error("cut off"))
      .mockResolvedValueOnce(null);
    steps.nextSourceJob.mockResolvedValueOnce("job-2").mockResolvedValueOnce(null);
    await generationRunWorkflow({ jobId: "job-1" });
    expect(steps.closeGenerationJob).toHaveBeenCalledWith("job-1", { chunkIndices: undefined, scopeText: undefined }, state(1));
    expect(steps.writeGenerationStep.mock.calls[2]?.[0]).toBe("job-2");
  });
});
