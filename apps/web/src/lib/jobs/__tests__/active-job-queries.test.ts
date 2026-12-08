import { beforeEach, describe, expect, it, vi } from "vitest";

const { releaseAiCredits } = vi.hoisted(() => ({ releaseAiCredits: vi.fn(async () => undefined) }));
vi.mock("@/lib/credits/service", () => ({ releaseAiCredits }));
vi.mock("@/lib/jobs/run-generation", () => ({ runGenerationJob: vi.fn() }));

import { MAX_ACTIVE_JOBS_PER_USER } from "@/lib/jobs/limits";
import { reconcileStuckJobs } from "@/lib/jobs/reconcile";
import { GenerationCapacityError, assertCanStartGeneration } from "@/lib/jobs/source-with-generation";

type Job = { id: string; status: string; error?: string | null; updated_at: string; credit_transaction_id?: string | null };

/**
 * A `generation_jobs` table that, like the API, answers a read with at most
 * `cap` rows, and applies the status filter the query asks for.
 */
function jobsTable(jobs: Job[], cap = 1000) {
  const filters: Array<[string, string, string]> = [];
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const client = {
    from: vi.fn(() => {
      let excluded: string[] = [];
      const read = {
        select: () => read,
        eq: () => read,
        not: (column: string, operator: string, value: string) => {
          filters.push([column, operator, value]);
          if (column === "status" && operator === "in") excluded = value.replace(/[()]/g, "").split(",");
          return read;
        },
        then: (resolve: (value: { data: Job[]; error: null }) => unknown) =>
          resolve({ data: jobs.filter((job) => !excluded.includes(job.status)).slice(0, cap), error: null }),
      };
      return {
        ...read,
        update: (patch: Record<string, unknown>) => ({
          eq: async (_column: string, id: string) => {
            updates.push({ id, patch });
            return { error: null };
          },
        }),
      };
    }),
  };
  return { client: client as never, filters, updates };
}

const longAgo = "2026-01-01T00:00:00.000Z";
const now = () => new Date().toISOString();
const finished = (count: number): Job[] =>
  Array.from({ length: count }, (_, index) => ({ id: `done-${index}`, status: "ready", updated_at: longAgo }));

describe("running-job queries past the API's 1,000-row cap", () => {
  beforeEach(() => releaseAiCredits.mockClear());

  it("still counts running jobs that sit behind 1,000 finished ones", async () => {
    const running: Job[] = Array.from({ length: MAX_ACTIVE_JOBS_PER_USER }, (_, index) => ({
      id: `run-${index}`,
      status: "generating",
      updated_at: now(),
    }));
    const { client, filters } = jobsTable([...finished(1000), ...running]);
    await expect(assertCanStartGeneration(client, "user-1")).rejects.toBeInstanceOf(GenerationCapacityError);
    expect(filters).toContainEqual(["status", "in", "(ready,failed)"]);
  });

  it("lets a run start when nothing is running", async () => {
    const { client } = jobsTable(finished(1200));
    await expect(assertCanStartGeneration(client, "user-1")).resolves.toBeUndefined();
  });

  it("still fails a stuck job that sits behind 1,000 finished ones, and frees its credits", async () => {
    const stuck: Job = { id: "stuck", status: "generating", updated_at: longAgo, credit_transaction_id: "tx-1" };
    const { client, updates } = jobsTable([...finished(1000), stuck]);
    await expect(reconcileStuckJobs(client, "user-1")).resolves.toBe(1);
    expect(updates).toMatchObject([{ id: "stuck", patch: { status: "failed" } }]);
    expect(releaseAiCredits).toHaveBeenCalledWith({ userId: "user-1", idempotencyKey: "generation:stuck" });
  });

  it("also frees what a cut-off run held for picture cards, and copes when it held nothing", async () => {
    const stuck: Job = { id: "stuck", status: "generating", updated_at: longAgo, credit_transaction_id: null };
    const { client } = jobsTable([stuck]);
    vi.mocked(releaseAiCredits).mockClear();
    vi.mocked(releaseAiCredits).mockRejectedValueOnce(new Error("AI usage record not found."));
    await expect(reconcileStuckJobs(client, "user-1")).resolves.toBe(1);
    expect(releaseAiCredits).toHaveBeenCalledTimes(1);
    expect(releaseAiCredits).toHaveBeenCalledWith({ userId: "user-1", idempotencyKey: "generation-occlusion:stuck" });
  });
});
