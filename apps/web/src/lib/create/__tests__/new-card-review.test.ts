import { describe, expect, it } from "vitest";
import { taskJobIds, withBatchFinished, withBatchJobs, withSeenCards, type NewCardReview } from "../new-card-review";

const empty: NewCardReview = { jobs: [], seen: [], done: [] };

describe("new card review", () => {
  it("adds finished runs to the batch once", () => {
    const once = withBatchJobs(empty, ["job-1", "job-2"]);
    expect(once.jobs).toEqual(["job-1", "job-2"]);
    expect(withBatchJobs(once, ["job-2"])).toBe(once);
  });

  it("never brings back a run that was already seen", () => {
    const seen = withBatchFinished(withBatchJobs(empty, ["job-1"]));
    expect(seen).toEqual({ jobs: [], seen: [], done: ["job-1"] });
    expect(withBatchJobs(seen, ["job-1", "job-3"]).jobs).toEqual(["job-3"]);
  });

  it("remembers seen cards until the batch closes", () => {
    const batch = withBatchJobs(empty, ["job-1"]);
    const seen = withSeenCards(withSeenCards(batch, ["a", "b"]), ["b", "c"]);
    expect(seen.seen).toEqual(["a", "b", "c"]);
    expect(withBatchFinished(seen).seen).toEqual([]);
  });

  it("caps the reviewed list", () => {
    const many = { jobs: [], seen: [], done: Array.from({ length: 199 }, (_, i) => `old-${i}`) };
    const closed = withBatchFinished(withBatchJobs(many, ["new-1", "new-2"]));
    expect(closed.done).toHaveLength(200);
    expect(closed.done.at(-1)).toBe("new-2");
  });

  it("puts every source's run of a multi-source task in the batch, not just the last", () => {
    // `jobId` is overwritten as each source starts; `jobIds` keeps them all.
    const task = { jobId: "job-3", jobIds: ["job-1", "job-2", "job-3"] };
    expect(taskJobIds(task)).toEqual(["job-1", "job-2", "job-3"]);
    expect(withBatchJobs(empty, taskJobIds(task)).jobs).toEqual(["job-1", "job-2", "job-3"]);
    // Single-source tasks only ever had `jobId`.
    expect(taskJobIds({ jobId: "job-9" })).toEqual(["job-9"]);
    expect(taskJobIds({})).toEqual([]);
  });
});
