import { beforeEach, describe, expect, it, vi } from "vitest";

const { processGenerationJob, createServiceClient } = vi.hoisted(() => ({
  processGenerationJob: vi.fn(),
  createServiceClient: vi.fn(),
}));
vi.mock("@/lib/jobs/processor", () => ({ processGenerationJob }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));

import {
  generationRunStateSchema,
  settleWithin,
  stepClock,
  stepOutcome,
  stepWorkMs,
  type GenerationRunState,
} from "@/lib/jobs/run-state";
import {
  CONTINUE_PATH,
  handOffGenerationStep,
  internalRequestAuthorized,
  runGenerationSteps,
  selfOrigin,
} from "@/lib/jobs/run-steps";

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

describe("selfOrigin", () => {
  it("uses the configured address", () => {
    expect(selfOrigin(null, { APP_BASE_URL: "https://app.example.com/" })).toBe("https://app.example.com");
    expect(selfOrigin(null, { VERCEL_URL: "deploy-abc.vercel.app" })).toBe("https://deploy-abc.vercel.app");
    expect(selfOrigin(null, {})).toBeNull();
  });

  it("uses the request's host only when it is one of the configured ones", () => {
    const configured = { NEXT_PUBLIC_APP_URL: "https://app.example.com", VERCEL_URL: "deploy-abc.vercel.app" };
    expect(selfOrigin("deploy-abc.vercel.app", configured)).toBe("https://deploy-abc.vercel.app");
    expect(selfOrigin("evil.example.net", configured)).toBe("https://app.example.com");
  });

  it("asks the address the request came in on when that is the same site with or without www", () => {
    const configured = { NEXT_PUBLIC_APP_URL: "https://example.com" };
    expect(selfOrigin("www.example.com", configured)).toBe("https://www.example.com");
    expect(selfOrigin("example.com", { NEXT_PUBLIC_APP_URL: "https://www.example.com" })).toBe("https://example.com");
    expect(selfOrigin("www.example.com.evil.net", configured)).toBe("https://example.com");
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

describe("handOffGenerationStep", () => {
  const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => undefined);

  it("posts the state to the app's own continue route", async () => {
    const fetcher = vi.fn(async () => new Response("{}", { status: 202 }));
    await expect(
      handOffGenerationStep("https://app.example.com", "job-1", { chunkIndices: [1, 2] }, state, { fetcher, env }),
    ).resolves.toBe("handed");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://app.example.com${CONTINUE_PATH}`);
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer secret");
    expect(JSON.parse(init.body as string)).toEqual({ job_id: "job-1", chunk_indices: [1, 2], state });
  });

  it("has nobody to ask when there is no address or no secret", async () => {
    const fetcher = vi.fn();
    await expect(handOffGenerationStep(null, "job-1", {}, state, { fetcher, env })).resolves.toBe("unavailable");
    await expect(
      handOffGenerationStep("https://app.example.com", "job-1", {}, state, { fetcher, env: {} }),
    ).resolves.toBe("unavailable");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("takes a refusal as final", async () => {
    quiet();
    const fetcher = vi.fn(async () => new Response("{}", { status: 401 }));
    await expect(
      handOffGenerationStep("https://app.example.com", "job-1", {}, state, { fetcher, env, pauseMs: 0 }),
    ).resolves.toBe("failed");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("tries again after a server error", async () => {
    quiet();
    const fetcher = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}", { status: 202 }));
    await expect(
      handOffGenerationStep("https://app.example.com", "job-1", {}, state, { fetcher, env, pauseMs: 0 }),
    ).resolves.toBe("handed");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps trying through dropped connections for its whole window, saying why each try failed", async () => {
    const warn = quiet();
    let clock = 0;
    const fetcher = vi.fn(async () => {
      clock += 100;
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
    });
    const result = handOffGenerationStep("https://app.example.com", "job-1", {}, state, {
      fetcher,
      env,
      pauseMs: 1,
      windowMs: 1_000,
      now: () => clock,
    });
    // Each pause doubles from 1 ms and the fake clock moves 100 ms a try, so
    // the window allows several tries, not just three quick ones.
    await expect(result).resolves.toBe("failed");
    expect(fetcher.mock.calls.length).toBeGreaterThan(3);
    expect(String(warn.mock.calls.at(-1)?.[0])).toContain("ECONNRESET");
    expect(String(warn.mock.calls.at(-1)?.[0])).toContain("could not be reached");
  });

  it("gets through when the app comes back within the window", async () => {
    quiet();
    const fetcher = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}", { status: 202 }));
    await expect(
      handOffGenerationStep("https://app.example.com", "job-1", {}, state, { fetcher, env, pauseMs: 0 }),
    ).resolves.toBe("handed");
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it("follows a redirect to the same site itself, keeping the secret", async () => {
    const fetcher = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(
        new Response(null, { status: 307, headers: { location: `https://www.example.com${CONTINUE_PATH}` } }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 202 }));
    await expect(
      handOffGenerationStep("https://example.com", "job-1", {}, state, { fetcher: fetcher as never, env, pauseMs: 0 }),
    ).resolves.toBe("handed");
    const [url, init] = fetcher.mock.calls[1]!;
    expect(url).toBe(`https://www.example.com${CONTINUE_PATH}`);
    expect(init.redirect).toBe("manual");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer secret");
  });

  it("does not take the secret to another site", async () => {
    quiet();
    const fetcher = vi.fn(
      async () => new Response(null, { status: 307, headers: { location: "https://elsewhere.example.net/x" } }),
    );
    await expect(
      handOffGenerationStep("https://example.com", "job-1", {}, state, { fetcher, env, pauseMs: 0 }),
    ).resolves.toBe("failed");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("treats no answer in time as asked, so the step is not written twice", async () => {
    const fetcher = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    await expect(
      handOffGenerationStep("https://app.example.com", "job-1", {}, state, { fetcher, env, pauseMs: 0 }),
    ).resolves.toBe("handed");
  });
});

describe("runGenerationSteps", () => {
  beforeEach(() => {
    processGenerationJob.mockReset();
    delete process.env.EXTRACTION_WORKER_SECRET;
  });

  it("does one step when the run finishes in it", async () => {
    processGenerationJob.mockResolvedValueOnce(null);
    await expect(runGenerationSteps("job-1", {} as never, { chunkIndices: [1] }, null)).resolves.toBe(true);
    expect(processGenerationJob).toHaveBeenCalledTimes(1);
    expect(processGenerationJob).toHaveBeenCalledWith("job-1", {}, { chunkIndices: [1], resume: undefined });
  });

  it("does every step itself when there is nobody to hand them to", async () => {
    const second = { ...state, step: 2, pending: [6] };
    processGenerationJob.mockResolvedValueOnce(state).mockResolvedValueOnce(second).mockResolvedValueOnce(null);
    await runGenerationSteps("job-1", {} as never, {}, null);
    expect(processGenerationJob).toHaveBeenCalledTimes(3);
    expect(processGenerationJob.mock.calls[1]?.[2]).toEqual({ resume: state, finish: false });
    expect(processGenerationJob.mock.calls[2]?.[2]).toEqual({ resume: second, finish: false });
  });

  it("closes the run with what it has when the next step cannot be reached", async () => {
    process.env.EXTRACTION_WORKER_SECRET = "secret";
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetcher = vi.fn(async () => new Response("{}", { status: 403 }));
    vi.stubGlobal("fetch", fetcher);
    try {
      processGenerationJob.mockResolvedValueOnce(state).mockResolvedValueOnce(null);
      await expect(
        runGenerationSteps("job-1", {} as never, { chunkIndices: [4, 5, 6] }, "https://app.example.com"),
      ).resolves.toBe(true);
      expect(processGenerationJob).toHaveBeenCalledTimes(2);
      expect(processGenerationJob.mock.calls[1]?.[2]).toEqual({
        chunkIndices: [4, 5, 6],
        resume: state,
        finish: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says the job did not end here when another call took its next step", async () => {
    process.env.EXTRACTION_WORKER_SECRET = "secret";
    const fetcher = vi.fn(async () => new Response("{}", { status: 202 }));
    vi.stubGlobal("fetch", fetcher);
    try {
      processGenerationJob.mockResolvedValueOnce(state);
      await expect(runGenerationSteps("job-1", {} as never, {}, "https://app.example.com")).resolves.toBe(false);
      expect(processGenerationJob).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
