/**
 * Lets callers that ask for the same list at the same moment share one
 * request. Home and its composer both want the dashboard stats and the deck
 * list as the app opens; without this each sends its own.
 *
 * Only a read that started a moment ago is shared. A later caller may be
 * reloading because something just changed (a grade, a new deck), and an
 * answer asked for before that change would show the old numbers.
 */
const SHARE_WINDOW_MS = 300;

type Running = { promise: Promise<unknown>; startedAt: number };
const running = new Map<string, Running>();

export function sharedRead<T>(key: string, read: () => Promise<T>, now = Date.now()): Promise<T> {
  const current = running.get(key);
  if (current && now - current.startedAt < SHARE_WINDOW_MS) return current.promise as Promise<T>;
  const entry: Running = { promise: read(), startedAt: now };
  running.set(key, entry);
  const forget = () => {
    if (running.get(key) === entry) running.delete(key);
  };
  entry.promise.then(forget, forget);
  return entry.promise as Promise<T>;
}

/** On sign-out: the next account must never be handed the last one's answer. */
export function forgetSharedReads(): void {
  running.clear();
}
