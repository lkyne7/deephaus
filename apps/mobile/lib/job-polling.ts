/**
 * What a background task does with each answer (or lack of one) from its server job.
 *
 * A dropped connection, a server hiccup or a token that could not be renewed says
 * nothing about the job, so polling carries on. Only the server saying the job is gone
 * ends the task, as on the web (apps/web/src/lib/background-tasks/job-gone.ts). When a
 * job stops moving for too long the phone stops waiting, but it still looks in now and
 * then, so a job that finishes after all is shown as finished rather than sent a second
 * time. How long a job has been running is no reason to give up: a whole textbook takes
 * well over half an hour and is making cards all the while.
 */
import { checkJobStall, type StallTracker } from "@/lib/background-job-stall";

/** Answers that mean the job row is gone (deck deleted) or isn't this account's. */
const GONE_STATUSES = new Set([403, 404]);

/** Consecutive "gone" answers before a poll gives up; a single one could be a blip. */
export const GONE_POLLS_TO_FAIL = 3;

export const JOB_GONE_MESSAGE =
  "This job is no longer available. Its deck may have been deleted.";

/**
 * How long a generation may go without moving (no new progress, no new cards) before
 * the phone stops waiting on it. The server ends a run that has been silent for 15
 * minutes, so this only covers a server that never says so.
 */
export const GENERATION_TIMEOUT_MS = 30 * 60_000;

export const GENERATION_TIMEOUT_MESSAGE =
  "Generation stopped making progress. Check the deck for new cards before sending it again.";

/** Failed polls in a row that keep the usual pace before the wait between them grows. */
const QUICK_RETRIES = 3;
/** The longest wait between polls while the server can't be reached. */
export const MAX_RETRY_DELAY_MS = 15_000;

/** How often a job the phone stopped waiting on is looked at again. */
export const SLOW_WATCH_INTERVAL_MS = 30_000;
/** How long that goes on before the job is left alone for good. */
export const SLOW_WATCH_LIMIT_MS = 6 * 60 * 60_000;

export type JobPollState = {
  /** When waiting began. */
  startedAt: number;
  /** When the job last looked different from the poll before; the timeout is measured from here. */
  lastMovedAt: number;
  /** What the job looked like at the last poll. */
  lastSignature: string | null;
  goneAnswers: number;
  failedPolls: number;
  /** No poll is sent before this time. */
  nextPollAt: number;
  /** Set once the phone stopped waiting; the job is then only looked at now and then. */
  gaveUpAt: number | null;
  /** What the job looked like when the phone stopped waiting, to tell if it moves again. */
  gaveUpSignature: string | null;
};

export function createJobPollState(
  now = Date.now(),
  options: { gaveUp?: boolean } = {},
): JobPollState {
  return {
    startedAt: now,
    lastMovedAt: now,
    lastSignature: null,
    goneAnswers: 0,
    failedPolls: 0,
    nextPollAt: 0,
    gaveUpAt: options.gaveUp ? now : null,
    gaveUpSignature: null,
  };
}

/** True for the API's "not found" and "not yours" answers; false for everything else. */
export function isJobGone(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== "ApiError") return false;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && GONE_STATUSES.has(status);
}

/** The wait before the next poll after this many failed ones in a row. */
export function retryDelayMs(failedPolls: number): number {
  if (failedPolls <= QUICK_RETRIES) return 0;
  return Math.min(MAX_RETRY_DELAY_MS, 1_000 * 2 ** (failedPolls - QUICK_RETRIES));
}

/** Whether the next tick should ask the server, or sit this one out. */
export function shouldPollNow(state: JobPollState, now = Date.now()): boolean {
  return now >= state.nextPollAt;
}

export function jobSignature(job: {
  status: string;
  phase?: string | null;
  progress?: number | null;
  detail?: string | number | null;
}): string {
  return `${job.status}|${job.phase ?? ""}|${job.progress ?? 0}|${job.detail ?? ""}`;
}

export type JobPollOutcome =
  /** The request failed, or the server refused it. */
  | { kind: "error"; error: unknown }
  /** The server answered and the job has not ended. `stalled` is why to stop waiting, if at all. */
  | { kind: "running"; signature: string; stalled?: string | null };

export type JobPollDecision =
  /** Nothing to show; ask again later. */
  | { action: "keep-polling" }
  /** The job is going: show its progress. */
  | { action: "show" }
  /** The phone had stopped waiting, but the job has moved since: show it running again. */
  | { action: "revive" }
  /** Mark the task failed. `jobOpen` means the job may still finish, so keep looking in. */
  | { action: "fail"; error: string; jobOpen: boolean }
  /** The job never moved again; stop looking. */
  | { action: "stop" };

/**
 * Records one poll and says what to do about it. Answers that end the job (ready,
 * failed) are the caller's; this covers every poll that leaves it open.
 */
export function decideJobPoll(
  state: JobPollState,
  outcome: JobPollOutcome,
  options: { now?: number; timeoutMs?: number; timeoutMessage?: string } = {},
): JobPollDecision {
  const now = options.now ?? Date.now();
  const slowWatch = state.gaveUpAt != null ? SLOW_WATCH_INTERVAL_MS : 0;

  if (outcome.kind === "error") {
    if (isJobGone(outcome.error)) {
      state.goneAnswers += 1;
      if (state.goneAnswers >= GONE_POLLS_TO_FAIL) {
        return { action: "fail", error: JOB_GONE_MESSAGE, jobOpen: false };
      }
      state.nextPollAt = now + slowWatch;
      return { action: "keep-polling" };
    }
    // Not an answer about the job. Keep asking, more slowly if it keeps failing.
    state.failedPolls += 1;
    state.nextPollAt = now + Math.max(retryDelayMs(state.failedPolls), slowWatch);
    return { action: "keep-polling" };
  }

  state.goneAnswers = 0;
  state.failedPolls = 0;
  state.nextPollAt = 0;
  // The first answer counts as movement: time the app spent suspended, or a run
  // picked up after a restart, says nothing about whether the job is still going.
  if (outcome.signature !== state.lastSignature) {
    state.lastSignature = outcome.signature;
    state.lastMovedAt = now;
  }

  if (state.gaveUpAt != null) {
    // Picked up after a restart: the first look is what there is to compare with.
    if (state.gaveUpSignature == null) state.gaveUpSignature = outcome.signature;
    if (outcome.signature === state.gaveUpSignature) {
      if (now - state.gaveUpAt >= SLOW_WATCH_LIMIT_MS) return { action: "stop" };
      state.nextPollAt = now + SLOW_WATCH_INTERVAL_MS;
      return { action: "keep-polling" };
    }
    state.gaveUpAt = null;
    state.gaveUpSignature = null;
    state.startedAt = now;
    return { action: "revive" };
  }

  // Only checked here, after an answer that the job is still going, and measured
  // from when it last moved: a long run that keeps making cards is never given up on.
  const timedOut =
    options.timeoutMs != null && now - state.lastMovedAt >= options.timeoutMs
      ? (options.timeoutMessage ?? GENERATION_TIMEOUT_MESSAGE)
      : null;
  const reason = outcome.stalled ?? timedOut;
  if (reason) {
    state.gaveUpAt = now;
    state.gaveUpSignature = outcome.signature;
    state.nextPollAt = now + SLOW_WATCH_INTERVAL_MS;
    return { action: "fail", error: reason, jobOpen: true };
  }
  return { action: "show" };
}

/**
 * The extraction worker reads one PDF at a time, so a file can wait its turn behind a
 * long book for much longer than an import waits to be picked up.
 */
export const EXTRACTION_PENDING_TIMEOUT_MS = 15 * 60_000;

/**
 * The stall check for a PDF being read, in its own words: checkJobStall only speaks of
 * imports and exports. Pages read count as progress, and so does the worker's
 * heartbeat (it touches `updated_at` every 30 s), so a long book isn't called stuck
 * while its percentage sits still.
 */
export function checkExtractionStall(
  tracker: StallTracker,
  job: {
    status: string;
    phase?: string | null;
    progress?: number | null;
    pages_completed?: number | null;
    updated_at?: string | null;
  },
  now = Date.now(),
): string | null {
  const stalled = checkJobStall(
    tracker,
    "import",
    {
      status: job.status,
      phase: `${job.phase ?? ""}:${job.pages_completed ?? 0}:${job.updated_at ?? ""}`,
      progress: job.progress,
    },
    now,
  );
  if (!stalled) return null;
  if (job.status === "pending") {
    if (now - tracker.startedAt < EXTRACTION_PENDING_TIMEOUT_MS) return null;
    return "Reading the PDF didn't start. The service may be unavailable; try again in a few minutes.";
  }
  return "Reading the PDF stopped making progress. Try again in a few minutes.";
}

/**
 * Why a PDF that was read made no cards although cards were asked for: the usage limit
 * was reached, or too many runs were going. Null when cards are being made, or were
 * never asked for.
 */
export function refusedGenerationMessage(job: {
  generation_job_id?: string | null;
  generation_status?: string | null;
  generation_error?: string | null;
}): string | null {
  if (job.generation_job_id) return null;
  const error = job.generation_error?.trim();
  if (error) return error;
  // Older servers don't send a status; treat that as nothing asked for, as before.
  if (!job.generation_status || job.generation_status === "not_requested") return null;
  return "The file was added, but cards couldn't be made.";
}
