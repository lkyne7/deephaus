import { beforeEach, describe, expect, it, vi } from "vitest";

const { processGenerationJob } = vi.hoisted(() => ({ processGenerationJob: vi.fn() }));
vi.mock("@/lib/jobs/processor", () => ({ processGenerationJob }));

import {
  generationRunStateSchema,
  settleWithin,
  stepClock,
  stepOutcome,
  stepWorkMs,
  type GenerationRunState,
} from "@/lib/jobs/run-state";
import { internalRequestAuthorized, runGenerationSteps } from "@/lib/jobs/run-steps";

const state: GenerationRunState = {
  step: 1,
  pending: [4, 5, 6],
  existingMin: -512,
  tokenUsage: 1200,
  failedChunks: 0,
  savedCards: 18,
  occlusionCards: 2,
  occlusionNote: null,
};
const env = { EXTRACTION_WORKER_SECRET: "secret" };

describe("stepOutcome", () => {
  it("finishes when every section was written", () => {
    expect(stepOutcome({ step: 0, attempted: 10, unfinished: 0, stopRequested: false })).toEqual({
      next: "finish",
      abandoned: 0,
    });
  });

  it("carries on in a new step when sections are left and some were written", () => {
    expect(stepOutcome({ step: 2, attempted: 10, unfinished: 4, stopRequested: false })).toEqual({
      next: "continue",
      step: 3,
    });
  });

  it("finishes a stopped run with nothing counted as failed", () => {
    expect(stepOutcome({ step: 0, attempted: 10, unfinished: 10, stopRequested: true })).toEqual({
      next: "finish",
      abandoned: 0,
    });
  });

  it("gives up on the rest when a step wrote nothing, instead of repeating it", () => {
    expect(stepOutcome({ step: 3, attempted: 2, unfinished: 2, stopRequested: false })).toEqual({
      next: "finish",
      abandoned: 2,
    });
  });
});

describe("stepWorkMs", () => {
  it("is two and a half minutes unless set", () => {
    expect(stepWorkMs({})).toBe(150_000);
    expect(stepWorkMs({ GENERATION_STEP_SECONDS: "20" })).toBe(20_000);
    expect(stepWorkMs({ GENERATION_STEP_SECONDS: "0" })).toBe(150_000);
  });
});

describe("stepClock", () => {
  it("counts from the start of the server call", () => {
    expect(stepClock({ stepStarted: 0, writeStarted: 9_000, workMs: 150_000 })).toEqual({
      pauseAt: 150_000,
      deadlineAt: 225_000,
    });
  });

  it("still gives a step that was slow to get ready time to write", () => {
    expect(stepClock({ stepStarted: 0, writeStarted: 140_000, workMs: 150_000 }).pauseAt).toBe(170_000);
    expect(stepClock({ stepStarted: 0, writeStarted: 25_000, workMs: 8_000 }).pauseAt).toBe(33_000);
  });

  it("gives long sections more time to finish without ending the step later", () => {
    const step = { stepStarted: 0, writeStarted: 9_000, workMs: 150_000 };
    expect(stepClock({ ...step, longSections: true })).toEqual({ pauseAt: 110_000, deadlineAt: 225_000 });
    const slow = stepClock({ ...step, writeStarted: 140_000, longSections: true });
    expect(slow.pauseAt).toBeGreaterThan(140_000);
    expect(slow.deadlineAt).toBe(stepClock({ ...step, writeStarted: 140_000 }).deadlineAt);
  });

  it("stays inside the 300 seconds a server call is allowed", () => {
    expect(stepClock({ stepStarted: 0, writeStarted: 140_000, workMs: 150_000 }).deadlineAt).toBeLessThan(260_000);
  });
});

describe("settleWithin", () => {
  it("gives the work's answer when it comes in time", async () => {
    await expect(settleWithin(Promise.resolve("done"), 50, () => "late")).resolves.toBe("done");
  });

  it("stops waiting for work that never answers", async () => {
    const never = new Promise<string>(() => undefined);
    await expect(settleWithin(never, 10, () => "late")).resolves.toBe("late");
  });

  it("passes on a failure, and a late answer may be a failure too", async () => {
    await expect(settleWithin(Promise.reject(new Error("broke")), 50, () => "late")).rejects.toThrow("broke");
    const never = new Promise<string>(() => undefined);
    await expect(
      settleWithin(never, 10, () => {
        throw new Error("too long");
      }),
    ).rejects.toThrow("too long");
  });
});

describe("generationRunStateSchema", () => {
  it("accepts a step's state and refuses one with nothing left to do", () => {
    expect(generationRunStateSchema.safeParse(state).success).toBe(true);
    expect(generationRunStateSchema.safeParse({ ...state, pending: [] }).success).toBe(false);
  });
});

describe("internalRequestAuthorized", () => {
  const request = (token?: string) =>
    new Request("https://app.example.com/x", { headers: token ? { authorization: `Bearer ${token}` } : {} });

  it("needs the shared secret", () => {
    expect(internalRequestAuthorized(request("secret"), env)).toBe(true);
    expect(internalRequestAuthorized(request("wrong!"), env)).toBe(false);
    expect(internalRequestAuthorized(request(), env)).toBe(false);
    expect(internalRequestAuthorized(request("secret"), {})).toBe(false);
  });
});

describe("runGenerationSteps", () => {
  beforeEach(() => processGenerationJob.mockReset());

  it("does one step when the run finishes in it", async () => {
    processGenerationJob.mockResolvedValueOnce(null);
    await runGenerationSteps("job-1", {} as never, { chunkIndices: [1] });
    expect(processGenerationJob).toHaveBeenCalledTimes(1);
    expect(processGenerationJob).toHaveBeenCalledWith("job-1", {}, { chunkIndices: [1], resume: undefined });
  });

  it("does every step in this call, each from where the last one stopped", async () => {
    const second = { ...state, step: 2, pending: [6] };
    processGenerationJob.mockResolvedValueOnce(state).mockResolvedValueOnce(second).mockResolvedValueOnce(null);
    await runGenerationSteps("job-1", {} as never, {});
    expect(processGenerationJob).toHaveBeenCalledTimes(3);
    expect(processGenerationJob.mock.calls[1]?.[2]).toEqual({ resume: state });
    expect(processGenerationJob.mock.calls[2]?.[2]).toEqual({ resume: second });
  });
});
