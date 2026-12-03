/** One line for a request that got no answer, instead of "Network request failed". */
export const UNREACHABLE_MESSAGE = "You're offline or Dekki can't be reached.";

/** The server answered, with any status: its message is the one to show. */
export function isApiFailure(error: unknown): error is Error & { status: number } {
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { status?: unknown }).status === "number"
  );
}

/** The request never got an answer: no connection, a dropped one, or the deadline. */
export function isTransportFailure(error: unknown): boolean {
  if (isApiFailure(error)) return false;
  const name = error instanceof Error ? error.name : "";
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return (
    name === "AbortError" ||
    /network request failed|failed to fetch|load failed|network error|timed out|appears to be offline|could not connect to the server|connection was lost/i.test(
      message,
    )
  );
}

/**
 * For a call that only talks to the server (rename a deck, save settings):
 * the server's own message, and one line for everything else.
 */
export function serverError(error: unknown): string {
  if (isApiFailure(error)) return error.message || "Something went wrong. Try again.";
  return UNREACHABLE_MESSAGE;
}

/**
 * For a call that may also have run on this device: its own message stands
 * ("Deck not found") unless the request got no answer.
 */
export function friendlyError(error: unknown, fallback = "Something went wrong. Try again."): string {
  if (isTransportFailure(error)) return UNREACHABLE_MESSAGE;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
