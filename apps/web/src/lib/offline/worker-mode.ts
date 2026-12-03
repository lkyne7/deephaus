/**
 * PowerSync normally runs the local database and sync in one shared worker for
 * all tabs. The Claude desktop app's browser pane blocks every network request
 * a shared worker makes, so there the worker can't load its own modules and the
 * replica never opens. In development only, that pane gets one worker per tab
 * instead: the mode Safari always uses.
 */
export function sharedWorkersBlocked(userAgent: string, nodeEnv: string | undefined): boolean {
  return nodeEnv === "development" && /\sClaude\/\d/.test(userAgent);
}
