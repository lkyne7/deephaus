import { beforeEach, describe, expect, it, vi } from "vitest";

const { closeInterruptedJob, processGenerationJob, createServiceClient, start } = vi.hoisted(() => ({
  closeInterruptedJob: vi.fn(),
  processGenerationJob: vi.fn(),
  createServiceClient: vi.fn(),
  start: vi.fn(),
}));
vi.mock("@/lib/jobs/processor", () => ({ closeInterruptedJob, processGenerationJob }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("workflow/api", () => ({ start }));
vi.mock("next/server", () => ({
  after: () => {
    throw new Error("outside a request");
  },
}));
vi.mock("@/lib/jobs/run-generation", () => ({ insertGenerationJob: vi.fn(), runGenerationJob: vi.fn() }));
vi.mock("@/lib/jobs/source-with-generation", () => ({ assertCanStartGeneration: vi.fn() }));

import { prepareNextGenerationJob } from "@/lib/jobs/generation-chain";
import type { GenerationRunState } from "@/lib/jobs/run-state";
import { startGenerationRun } from "@/lib/jobs/start-generation-run";
import { closeGenerationJob, writeGenerationStep } from "@/workflows/generation-steps";

const state: GenerationRunState = {
  step: 2,
  pending: [7, 8],
  existingMin: -50,
  tokenUsage: 10,
  failedChunks: 0,
  savedCards: 30,
  occlusionCards: 0,
  occlusionNote: null,
};

/** A service client whose job reads answer with `job`, recording its updates. */
function serviceWith(job: Record<string, unknown> | null) {
  const updates: Array<Record<string, unknown>> = [];
  const client = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: job }) }) }),
      update: (fields: Record<string, unknown>) => {
        updates.push(fields);
        return { eq: async () => ({ error: null }) };
      },
    }),
  };
  createServiceClient.mockReturnValue(client);
  return updates;
}

describe("a step of a card run", () => {
  beforeEach(() => {
    processGenerationJob.mockReset();
    createServiceClient.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("writes from where the last step stopped", async () => {
    serviceWith({ status: "generating" });
    processGenerationJob.mockResolvedValueOnce(null);
    await expect(writeGenerationStep("job-1", { chunkIndices: [7, 8] }, state)).resolves.toBeNull();
    expect(processGenerationJob).toHaveBeenCalledWith("job-1", expect.anything(), { chunkIndices: [7, 8], resume: state });
  });

  it("leaves a job that was stopped or marked stuck while it waited", async () => {
    serviceWith({ status: "failed" });
    await expect(writeGenerationStep("job-1", {}, state)).resolves.toBeNull();
    expect(processGenerationJob).not.toHaveBeenCalled();
  });

  it("marks the job failed when the writer itself throws, instead of trying again", async () => {
    const updates = serviceWith({ status: "generating" });
    processGenerationJob.mockRejectedValueOnce(new Error("Job not found"));
    await expect(writeGenerationStep("job-1", {}, null)).resolves.toBeNull();
    expect(updates[0]).toMatchObject({ status: "failed", error: "Job not found" });
  });

  it("closes a job whose step failed in every try with the cards it has", async () => {
    serviceWith(null);
    await closeGenerationJob("job-1", { chunkIndices: [7, 8] }, state);
    expect(processGenerationJob).toHaveBeenCalledWith("job-1", expect.anything(), {
      chunkIndices: [7, 8],
      resume: state,
      finish: true,
    });
  });

  it("closes a job whose first step never finished, usage hold and all", async () => {
    serviceWith(null);
    await closeGenerationJob("job-1", {}, null);
    expect(processGenerationJob).not.toHaveBeenCalled();
    expect(closeInterruptedJob).toHaveBeenCalledWith("job-1", expect.anything());
  });
});

describe("the next source of a run", () => {
  beforeEach(() => createServiceClient.mockReset());

  it("is the one an earlier try already set up", async () => {
    serviceWith({ id: "job-1", status: "ready", queued_source_ids: ["s2"], next_job_id: "job-2" });
    await expect(prepareNextGenerationJob("job-1")).resolves.toBe("job-2");
  });

  it("is none once the run was stopped, failed or has nothing left", async () => {
    serviceWith({ id: "job-1", status: "ready", queued_source_ids: ["s2"], cancel_requested_at: "now" });
    await expect(prepareNextGenerationJob("job-1")).resolves.toBeNull();
    serviceWith({ id: "job-1", status: "failed", queued_source_ids: ["s2"] });
    await expect(prepareNextGenerationJob("job-1")).resolves.toBeNull();
    serviceWith({ id: "job-1", status: "ready", queued_source_ids: [] });
    await expect(prepareNextGenerationJob("job-1")).resolves.toBeNull();
  });
});

describe("starting a card run", () => {
  beforeEach(() => {
    start.mockReset();
    processGenerationJob.mockReset();
    createServiceClient.mockReset();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("hands the run to a workflow", async () => {
    start.mockResolvedValueOnce({ runId: "wrun_1" });
    await startGenerationRun({ jobId: "job-1", chunkIndices: [3] });
    expect(start).toHaveBeenCalledWith(expect.any(Function), [{ jobId: "job-1", chunkIndices: [3] }]);
    expect(processGenerationJob).not.toHaveBeenCalled();
  });

  it("writes the run here when the workflow service can't be reached", async () => {
    start.mockRejectedValueOnce(new Error("unreachable"));
    // Still being written when the second step looks; no source follows it.
    serviceWith({ id: "job-1", status: "generating", queued_source_ids: [] });
    processGenerationJob.mockResolvedValueOnce(state).mockResolvedValueOnce(null);
    await startGenerationRun({ jobId: "job-1" });
    expect(processGenerationJob).toHaveBeenCalledTimes(2);
    expect(processGenerationJob.mock.calls[1]?.[2]).toMatchObject({ resume: state });
  });
});
