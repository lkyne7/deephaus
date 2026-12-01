/**
 * One running scan per key, shared by every request that asks for it.
 *
 * A source reader that remounts (switching to Chat and back, opening the
 * original file) sends a new scan request while the last one is still reading
 * pictures on the server. Without this, each request ran its own scan, and
 * overlapping scans held database connections until the pool ran dry.
 *
 * The scan is told to stop (through its signal) once every request waiting on
 * it has disconnected, so an abandoned scan finishes its current picture and
 * ends instead of running out its full time budget.
 */
type Running<T> = { promise: Promise<T>; controller: AbortController; waiters: number };

export function createSharedScans<T>() {
  const running = new Map<string, Running<T>>();

  return function joinScan(key: string, start: (signal: AbortSignal) => Promise<T>, requestSignal?: AbortSignal): Promise<T> {
    let scan = running.get(key);
    if (!scan || scan.controller.signal.aborted) {
      const controller = new AbortController();
      const entry: Running<T> = { promise: Promise.resolve() as Promise<T>, controller, waiters: 0 };
      entry.promise = start(controller.signal).finally(() => {
        if (running.get(key) === entry) running.delete(key);
      });
      running.set(key, entry);
      scan = entry;
    }
    const current = scan;
    current.waiters += 1;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      current.waiters -= 1;
      if (current.waiters <= 0) current.controller.abort();
    };
    if (requestSignal?.aborted) leave();
    else requestSignal?.addEventListener("abort", leave, { once: true });
    return current.promise.finally(() => {
      requestSignal?.removeEventListener("abort", leave);
      if (!left) {
        left = true;
        current.waiters -= 1;
      }
    });
  };
}
