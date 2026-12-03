import { describe, expect, it } from "vitest";
import {
  MAX_BATCH_CARDS,
  hasBatch,
  taskJobIds,
  withBatchFinished,
  withBatchJobs,
  withNewCards,
  withSeenCards,
  type NewCardReview,
} from "../new-card-review";

const empty: NewCardReview = { jobs: [], cards: [], seen: [], done: [] };

describe("new card review", () => {
  it("adds finished runs to the batch once", () => {
    const once = withBatchJobs(empty, ["job-1", "job-2"]);
    expect(once.jobs).toEqual(["job-1", "job-2"]);
    expect(withBatchJobs(once, ["job-2"])).toBe(once);
  });

  it("never brings back a run that was already seen", () => {
    const seen = withBatchFinished(withBatchJobs(empty, ["job-1"]));
    expect(seen).toEqual({ jobs: [], cards: [], seen: [], done: ["job-1"] });
    expect(withBatchJobs(seen, ["job-1", "job-3"]).jobs).toEqual(["job-3"]);
  });

  it("remembers seen cards until the batch closes", () => {
    const batch = withBatchJobs(empty, ["job-1"]);
    const seen = withSeenCards(withSeenCards(batch, ["a", "b"]), ["b", "c"]);
    expect(seen.seen).toEqual(["a", "b", "c"]);
    expect(withBatchFinished(seen).seen).toEqual([]);
  });

  it("caps the reviewed list", () => {
    const many = { jobs: [], cards: [], seen: [], done: Array.from({ length: 199 }, (_, i) => `old-${i}`) };
    const closed = withBatchFinished(withBatchJobs(many, ["new-1", "new-2"]));
    expect(closed.done).toHaveLength(200);
    expect(closed.done.at(-1)).toBe("new-2");
  });

  it("keeps cards the assistant wrote by id, until the batch closes", () => {
    const batch = withNewCards(empty, ["a", "b"]);
    expect(batch.cards).toEqual(["a", "b"]);
    expect(hasBatch(batch)).toBe(true);
    expect(withNewCards(batch, ["b"])).toBe(batch);
    const closed = withBatchFinished(withNewCards(batch, ["c"]));
    expect(closed.cards).toEqual([]);
    expect(hasBatch(closed)).toBe(false);
  });

  it("keeps only the newest cards when a batch grows very large", () => {
    const ids = Array.from({ length: MAX_BATCH_CARDS + 5 }, (_, i) => `card-${i}`);
    const batch = withNewCards(empty, ids);
    expect(batch.cards).toHaveLength(MAX_BATCH_CARDS);
    expect(batch.cards[0]).toBe("card-5");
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
