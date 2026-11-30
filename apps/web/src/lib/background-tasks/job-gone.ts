/** Answers that mean the job row is gone (deck deleted) or isn't this account's. */
const GONE_STATUSES = new Set([403, 404]);

/** Consecutive "gone" answers before a poll gives up; a single one could be a blip. */
export const GONE_POLLS_TO_FAIL = 3;

export const JOB_GONE_MESSAGE =
  "This job is no longer available. Its deck may have been deleted.";

/** A poll answered 403/404: unlike a network error, retrying won't help. */
export class JobGoneError extends Error {
  constructor(readonly status: number) {
    super(JOB_GONE_MESSAGE);
    this.name = "JobGoneError";
  }
}

type Request = (input: RequestInfo | URL, init?: RequestInit, timeoutMs?: number) => Promise<Response>;

/** Wraps a poll's fetch so a 403/404 throws `JobGoneError` instead of a plain error. */
export function goneAware(request: Request): Request {
  return async (input, init, timeoutMs) => {
    const res = await request(input, init, timeoutMs);
    if (GONE_STATUSES.has(res.status)) throw new JobGoneError(res.status);
    return res;
  };
}

/**
 * Counts one poller's consecutive "gone" answers. `ok()` after a good answer;
 * `failed(error)` is true once polling should stop for good.
 */
export function jobGoneTracker() {
  let count = 0;
  return {
    ok() {
      count = 0;
    },
    failed(error: unknown): boolean {
      // A network error says nothing either way.
      if (!(error instanceof JobGoneError)) return false;
      count += 1;
      return count >= GONE_POLLS_TO_FAIL;
    },
  };
}
