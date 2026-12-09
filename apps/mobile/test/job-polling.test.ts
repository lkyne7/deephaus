import { ApiError } from "@deephaus/api-client";
import { describe, expect, it } from "vitest";
import {
  PENDING_TIMEOUT_MS,
  STALLED_TIMEOUT_MS,
  createStallTracker,
} from "@/lib/background-job-stall";
import {
  GENERATION_TIMEOUT_MESSAGE,
  GENERATION_TIMEOUT_MS,
  GONE_POLLS_TO_FAIL,
  JOB_GONE_MESSAGE,
  MAX_RETRY_DELAY_MS,
  SLOW_WATCH_INTERVAL_MS,
  EXTRACTION_PENDING_TIMEOUT_MS,
  SLOW_WATCH_LIMIT_MS,
  checkExtractionStall,
  createJobPollState,
  decideJobPoll,
  isJobGone,
  jobSignature,
  refusedGenerationMessage,
  retryDelayMs,
  shouldPollNow,
} from "@/lib/job-polling";

const networkError = new TypeError("Network request failed");
const running = (progress: number, stalled: string | null = null) => ({
  kind: "running" as const,
  signature: jobSignature({ status: "generating", progress }),
  stalled,
});

describe("isJobGone", () => {
  it("is true only for the API's 403 and 404", () => {
    expect(isJobGone(new ApiError(404, '{"error":"Job not found"}'))).toBe(true);
    expect(isJobGone(new ApiError(403, ""))).toBe(true);
    expect(isJobGone(new ApiError(401, ""))).toBe(false);
    expect(isJobGone(new ApiError(500, ""))).toBe(false);
    expect(isJobGone(networkError)).toBe(false);
    expect(isJobGone(new Error("The account changed."))).toBe(false);
  });
});

describe("decideJobPoll", () => {
  it("keeps polling through a long run of connection and token errors", () => {
    const state = createJobPollState(0);
    let now = 0;
    for (let poll = 0; poll < 500; poll += 1) {
      now += 1_000;
      const error = poll % 2 ? networkError : new Error("The account changed.");
      expect(decideJobPoll(state, { kind: "error", error }, { now })).toEqual({
        action: "keep-polling",
      });
    }
    // The job finished long ago; the next answer is still read as an answer.
    expect(decideJobPoll(state, running(40), { now })).toEqual({ action: "show" });
  });

  it("keeps polling through server errors and an expired token", () => {
    const state = createJobPollState(0);
    for (const status of [401, 429, 500, 502, 503]) {
      expect(
        decideJobPoll(state, { kind: "error", error: new ApiError(status, "") }, { now: 1 }),
      ).toEqual({ action: "keep-polling" });
    }
  });

  it("fails only after the server says the job is gone several times running", () => {
    const state = createJobPollState(0);
    const gone = { kind: "error" as const, error: new ApiError(404, "") };
    for (let poll = 1; poll < GONE_POLLS_TO_FAIL; poll += 1) {
      expect(decideJobPoll(state, gone, { now: poll })).toEqual({ action: "keep-polling" });
    }
    expect(decideJobPoll(state, gone, { now: 10 })).toEqual({
      action: "fail",
      error: JOB_GONE_MESSAGE,
      jobOpen: false,
    });
  });

  it("starts the gone count again after a good answer", () => {
    const state = createJobPollState(0);
    const gone = { kind: "error" as const, error: new ApiError(404, "") };
    decideJobPoll(state, gone, { now: 1 });
    decideJobPoll(state, gone, { now: 2 });
    expect(decideJobPoll(state, running(10), { now: 3 })).toEqual({ action: "show" });
    expect(decideJobPoll(state, gone, { now: 4 })).toEqual({ action: "keep-polling" });
  });

  it("slows down while the server can't be reached, then returns to pace", () => {
    const state = createJobPollState(0);
    const failed = { kind: "error" as const, error: networkError };
    // The first few failures keep the usual pace.
    for (let poll = 0; poll < 3; poll += 1) {
      decideJobPoll(state, failed, { now: 1_000 });
      expect(shouldPollNow(state, 1_000)).toBe(true);
    }
    decideJobPoll(state, failed, { now: 1_000 });
    expect(shouldPollNow(state, 1_000)).toBe(false);
    expect(shouldPollNow(state, 3_000)).toBe(true);
    expect(retryDelayMs(40)).toBe(MAX_RETRY_DELAY_MS);
    decideJobPoll(state, running(10), { now: 5_000 });
    expect(shouldPollNow(state, 5_000)).toBe(true);
  });

  it("times out only when the job has stopped moving", () => {
    const options = { timeoutMs: GENERATION_TIMEOUT_MS };
    const state = createJobPollState(0);
    expect(decideJobPoll(state, running(60), { ...options, now: 1_000 })).toEqual({ action: "show" });
    const late = 1_000 + GENERATION_TIMEOUT_MS;
    // A failed request is no reason to give up.
    expect(
      decideJobPoll(state, { kind: "error", error: networkError }, { ...options, now: late }),
    ).toEqual({ action: "keep-polling" });
    expect(decideJobPoll(state, running(60), { ...options, now: late })).toEqual({
      action: "fail",
      error: GENERATION_TIMEOUT_MESSAGE,
      jobOpen: true,
    });
  });

  it("never times out a long run that keeps moving", () => {
    const options = { timeoutMs: GENERATION_TIMEOUT_MS };
    const state = createJobPollState(0);
    // A whole textbook: three hours, a little further along every ten minutes.
    for (let minute = 10; minute <= 180; minute += 10) {
      expect(
        decideJobPoll(state, running(minute / 2), { ...options, now: minute * 60_000 }),
      ).toEqual({ action: "show" });
    }
  });

  it("does not give up on the first look after a long time away", () => {
    const state = createJobPollState(0);
    // Back from 31 minutes suspended: the first answer is where waiting starts.
    expect(
      decideJobPoll(state, running(60), {
        timeoutMs: GENERATION_TIMEOUT_MS,
        now: GENERATION_TIMEOUT_MS + 60_000,
      }),
    ).toEqual({ action: "show" });
  });

  it("stops waiting on a stalled job but keeps looking in slowly", () => {
    const state = createJobPollState(0);
    expect(decideJobPoll(state, running(40, "It stopped."), { now: 1_000 })).toEqual({
      action: "fail",
      error: "It stopped.",
      jobOpen: true,
    });
    expect(shouldPollNow(state, 1_000 + SLOW_WATCH_INTERVAL_MS - 1)).toBe(false);
    expect(shouldPollNow(state, 1_000 + SLOW_WATCH_INTERVAL_MS)).toBe(true);
    // Unchanged: stay failed, and say nothing new.
    expect(decideJobPoll(state, running(40, "It stopped."), { now: 40_000 })).toEqual({
      action: "keep-polling",
    });
    expect(shouldPollNow(state, 40_000 + SLOW_WATCH_INTERVAL_MS - 1)).toBe(false);
  });

  it("shows a job running again when it moves after the phone gave up", () => {
    const options = { timeoutMs: GENERATION_TIMEOUT_MS };
    const state = createJobPollState(0);
    expect(decideJobPoll(state, running(40), { ...options, now: 0 }).action).toBe("show");
    const gaveUpAt = GENERATION_TIMEOUT_MS;
    expect(decideJobPoll(state, running(40), { ...options, now: gaveUpAt }).action).toBe("fail");
    const later = gaveUpAt + SLOW_WATCH_INTERVAL_MS;
    expect(decideJobPoll(state, running(55), { ...options, now: later })).toEqual({
      action: "revive",
    });
    // It has a fresh allowance from here.
    expect(decideJobPoll(state, running(60), { ...options, now: later + 1_000 })).toEqual({
      action: "show",
    });
  });

  it("takes the first look after a restart as the point to compare with", () => {
    const state = createJobPollState(0, { gaveUp: true });
    expect(decideJobPoll(state, running(40), { now: 1_000 })).toEqual({
      action: "keep-polling",
    });
    expect(decideJobPoll(state, running(41), { now: 40_000 })).toEqual({ action: "revive" });
  });

  it("leaves a job that never moves again alone in the end", () => {
    const state = createJobPollState(0, { gaveUp: true });
    decideJobPoll(state, running(40), { now: 1_000 });
    expect(decideJobPoll(state, running(40), { now: SLOW_WATCH_LIMIT_MS })).toEqual({
      action: "stop",
    });
  });

  it("stays slow through errors once it has given up", () => {
    const state = createJobPollState(0, { gaveUp: true });
    decideJobPoll(state, { kind: "error", error: networkError }, { now: 1_000 });
    expect(shouldPollNow(state, 1_000 + SLOW_WATCH_INTERVAL_MS - 1)).toBe(false);
    expect(shouldPollNow(state, 1_000 + SLOW_WATCH_INTERVAL_MS)).toBe(true);
  });
});

describe("checkExtractionStall", () => {
  it("gives up on a PDF that is never picked up, after a longer wait than an import", () => {
    const tracker = createStallTracker(0);
    const pending = { status: "pending", phase: "queued", progress: 0, pages_completed: 0 };
    // Queued behind another file: past the import allowance, still within its own.
    expect(checkExtractionStall(tracker, pending, PENDING_TIMEOUT_MS)).toBeNull();
    expect(checkExtractionStall(tracker, pending, EXTRACTION_PENDING_TIMEOUT_MS - 1)).toBeNull();
    expect(checkExtractionStall(tracker, pending, EXTRACTION_PENDING_TIMEOUT_MS)).toMatch(
      /Reading the PDF didn't start/,
    );
  });

  it("counts the worker's heartbeat as progress", () => {
    const tracker = createStallTracker(0);
    let now = 0;
    for (let beat = 0; beat < 5; beat += 1) {
      now += STALLED_TIMEOUT_MS - 1;
      expect(
        checkExtractionStall(
          tracker,
          {
            status: "processing",
            phase: "ocr",
            progress: 40,
            pages_completed: 12,
            updated_at: `2026-12-03T00:0${beat}:00Z`,
          },
          now,
        ),
      ).toBeNull();
    }
  });

  it("counts pages read as progress", () => {
    const tracker = createStallTracker(0);
    let now = 0;
    for (let pages = 0; pages < 5; pages += 1) {
      now += STALLED_TIMEOUT_MS - 1;
      expect(
        checkExtractionStall(
          tracker,
          { status: "processing", phase: "ocr", progress: 40, pages_completed: pages },
          now,
        ),
      ).toBeNull();
    }
  });

  it("gives up when nothing changes", () => {
    const tracker = createStallTracker(0);
    const job = { status: "processing", phase: "ocr", progress: 40, pages_completed: 12 };
    expect(checkExtractionStall(tracker, job, 1_000)).toBeNull();
    expect(checkExtractionStall(tracker, job, 1_000 + STALLED_TIMEOUT_MS)).toMatch(
      /Reading the PDF stopped making progress/,
    );
  });
});

describe("refusedGenerationMessage", () => {
  it("is null when a card run started", () => {
    expect(
      refusedGenerationMessage({ generation_job_id: "job-1", generation_status: "started" }),
    ).toBeNull();
  });

  it("is null when no cards were asked for, or the server is older", () => {
    expect(
      refusedGenerationMessage({ generation_job_id: null, generation_status: "not_requested" }),
    ).toBeNull();
    expect(refusedGenerationMessage({ generation_job_id: null })).toBeNull();
  });

  it("gives the server's reason when the run was refused", () => {
    expect(
      refusedGenerationMessage({
        generation_job_id: null,
        generation_status: "quota_exhausted",
        generation_error: "You've reached your usage limit.",
      }),
    ).toBe("You've reached your usage limit.");
  });

  it("has its own words when the server gives no reason", () => {
    expect(
      refusedGenerationMessage({ generation_job_id: null, generation_status: "failed" }),
    ).toBe("The file was added, but cards couldn't be made.");
  });
});
