const MAX_ACTIVE_JOBS_PER_USER = 3;

export { MAX_ACTIVE_JOBS_PER_USER };

export function isJobTerminal(status: string): boolean {
  return status === "ready" || status === "failed";
}

/**
 * The terminal statuses as a PostgREST list, for `.not("status", "in", …)`.
 * A person's finished jobs pile up without limit and a response stops at
 * 1,000 rows, so queries for running jobs leave the finished ones out on the
 * server rather than after the fact.
 */
export const TERMINAL_JOB_STATUSES = "(ready,failed)";

/** Jobs not heard from for longer than this, and not finished, are marked failed. */
export const STALE_JOB_MS = 15 * 60 * 1000;
