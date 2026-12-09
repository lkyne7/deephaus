import { describe, expect, it } from "vitest";
import {
  claimUnfinishedRun,
  loadUnfinishedRun,
  restoreUnfinishedRun,
  unfinishedSections,
} from "@/lib/jobs/continue-run";

type JobRow = { id: string; status: string; source_id: string; unfinished_chunks: unknown };

/** One job row behind just enough of the database client to read, take and give back its sections. */
function fakeJobs(row: JobRow | null) {
  const supabase = {
    from: () => ({
      select: () => {
        const query = { eq: () => query, maybeSingle: async () => ({ data: row, error: null }) };
        return query;
      },
      update: (fields: { unfinished_chunks: number[] | null }) => {
        let wantsNull: boolean | null = null;
        const run = () => {
          const isNull = row?.unfinished_chunks == null;
          if (!row || (wantsNull !== null && wantsNull !== isNull)) return [];
          row.unfinished_chunks = fields.unfinished_chunks;
          return [{ id: row.id }];
        };
        const query = {
          eq: () => query,
          not: () => {
            wantsNull = false;
            return query;
          },
          is: () => {
            wantsNull = true;
            return Promise.resolve({ data: run(), error: null });
          },
          select: async () => ({ data: run(), error: null }),
        };
        return query;
      },
    }),
  };
  return supabase as never;
}

const job = (overrides: Partial<JobRow> = {}): JobRow => ({
  id: "job-1",
  status: "ready",
  source_id: "source-1",
  unfinished_chunks: [12, 10, 11, 10],
  ...overrides,
});

describe("unfinishedSections", () => {
  it("keeps whole section numbers, once each, in source order", () => {
    expect(unfinishedSections([12, 10, 11, 10])).toEqual([10, 11, 12]);
    expect(unfinishedSections([3, -1, 2.5, "4", null])).toEqual([3]);
    expect(unfinishedSections(null)).toEqual([]);
    expect(unfinishedSections("1,2")).toEqual([]);
  });
});

describe("loadUnfinishedRun", () => {
  it("returns the sections an ended run left", async () => {
    await expect(loadUnfinishedRun(fakeJobs(job()), "user-1", "job-1")).resolves.toEqual({
      jobId: "job-1",
      sourceId: "source-1",
      chunkIndices: [10, 11, 12],
    });
    await expect(
      loadUnfinishedRun(fakeJobs(job({ status: "failed" })), "user-1", "job-1"),
    ).resolves.toMatchObject({ chunkIndices: [10, 11, 12] });
  });

  it("has nothing to continue for a run that is still going, wrote everything, or is not theirs", async () => {
    await expect(loadUnfinishedRun(fakeJobs(job({ status: "generating" })), "user-1", "job-1")).resolves.toBe("running");
    await expect(loadUnfinishedRun(fakeJobs(job({ unfinished_chunks: null })), "user-1", "job-1")).resolves.toBeNull();
    await expect(loadUnfinishedRun(fakeJobs(job({ unfinished_chunks: [] })), "user-1", "job-1")).resolves.toBeNull();
    await expect(loadUnfinishedRun(fakeJobs(null), "user-1", "job-1")).resolves.toBeNull();
  });
});

describe("claimUnfinishedRun", () => {
  it("lets only the first request continue a run", async () => {
    const row = job();
    const supabase = fakeJobs(row);
    await expect(claimUnfinishedRun(supabase, "job-1")).resolves.toBe(true);
    expect(row.unfinished_chunks).toBeNull();
    await expect(claimUnfinishedRun(supabase, "job-1")).resolves.toBe(false);
  });

  it("gives the sections back when the continuing run could not start", async () => {
    const row = job();
    const supabase = fakeJobs(row);
    await claimUnfinishedRun(supabase, "job-1");
    await restoreUnfinishedRun(supabase, { jobId: "job-1", sourceId: "source-1", chunkIndices: [10, 11, 12] });
    expect(row.unfinished_chunks).toEqual([10, 11, 12]);
    await expect(claimUnfinishedRun(supabase, "job-1")).resolves.toBe(true);
  });
});
