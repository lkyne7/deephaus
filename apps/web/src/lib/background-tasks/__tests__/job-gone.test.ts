import { describe, expect, it } from "vitest";
import {
  GONE_POLLS_TO_FAIL,
  goneAware,
  JobGoneError,
  jobGoneTracker,
} from "@/lib/background-tasks/job-gone";

const respond = (status: number) => async () => new Response("{}", { status });

describe("goneAware", () => {
  it("throws JobGoneError on 404 and 403", async () => {
    await expect(goneAware(respond(404))("/api/jobs/x")).rejects.toBeInstanceOf(JobGoneError);
    await expect(goneAware(respond(403))("/api/jobs/x")).rejects.toBeInstanceOf(JobGoneError);
  });

  it("passes other answers through for the caller to read", async () => {
    expect((await goneAware(respond(200))("/api/jobs/x")).status).toBe(200);
    expect((await goneAware(respond(500))("/api/jobs/x")).status).toBe(500);
    expect((await goneAware(respond(401))("/api/jobs/x")).status).toBe(401);
  });
});

describe("jobGoneTracker", () => {
  it("gives up after consecutive gone answers", () => {
    const gone = jobGoneTracker();
    for (let i = 1; i < GONE_POLLS_TO_FAIL; i += 1) {
      expect(gone.failed(new JobGoneError(404))).toBe(false);
    }
    expect(gone.failed(new JobGoneError(404))).toBe(true);
  });

  it("never gives up on ordinary errors", () => {
    const gone = jobGoneTracker();
    for (let i = 0; i < GONE_POLLS_TO_FAIL * 3; i += 1) {
      expect(gone.failed(new Error("network"))).toBe(false);
    }
  });

  it("starts counting again after a good answer", () => {
    const gone = jobGoneTracker();
    for (let i = 1; i < GONE_POLLS_TO_FAIL; i += 1) gone.failed(new JobGoneError(404));
    gone.ok();
    expect(gone.failed(new JobGoneError(404))).toBe(false);
  });
});
