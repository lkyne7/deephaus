import { beforeEach, describe, expect, it, vi } from "vitest";

const { runGenerationStepsInBackground, selfOrigin, createServiceClient } = vi.hoisted(() => ({
  runGenerationStepsInBackground: vi.fn(),
  selfOrigin: vi.fn((host: string | null) => (host ? `https://${host}` : null)),
  createServiceClient: vi.fn(),
}));
vi.mock("@/lib/jobs/run-steps", () => ({ runGenerationStepsInBackground, selfOrigin }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("@/lib/jobs/run-generation", () => ({ insertGenerationJob: vi.fn(), runGenerationJob: vi.fn() }));
vi.mock("@/lib/jobs/source-with-generation", () => ({ assertCanStartGeneration: vi.fn() }));

import { runJobThenContinueChain, stepOriginFor } from "@/lib/jobs/generation-chain";

/** A service client whose one job read answers with `job`. */
function serviceWith(job: Record<string, unknown> | null) {
  const maybeSingle = vi.fn(async () => ({ data: job }));
  const from = vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }));
  return { client: { from }, maybeSingle };
}

describe("a run over several sources whose jobs are written in steps", () => {
  beforeEach(() => {
    runGenerationStepsInBackground.mockReset();
    createServiceClient.mockReset();
  });

  it("leaves the next source to the call that ends the job", async () => {
    runGenerationStepsInBackground.mockResolvedValueOnce(false);
    await runJobThenContinueChain("job-1", {}, "https://app.example.com", "https://app.example.com");
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("looks for the next source once the job has ended here", async () => {
    const { client, maybeSingle } = serviceWith({ id: "job-1", status: "ready", queued_source_ids: [] });
    createServiceClient.mockReturnValue(client);
    runGenerationStepsInBackground.mockResolvedValueOnce(true);
    const state = { step: 2 } as never;
    await runJobThenContinueChain("job-1", { chunkIndices: [3] }, null, undefined, state);
    expect(runGenerationStepsInBackground).toHaveBeenCalledWith("job-1", { chunkIndices: [3] }, null, state);
    expect(maybeSingle).toHaveBeenCalledTimes(1);
  });

  it("asks for a job's next step only at an address the server is configured with", () => {
    expect(stepOriginFor("https://app.example.com/anything")).toBe("https://app.example.com");
    expect(selfOrigin).toHaveBeenLastCalledWith("app.example.com");
    expect(stepOriginFor(undefined)).toBeNull();
    expect(stepOriginFor("not a url")).toBeNull();
  });
});
