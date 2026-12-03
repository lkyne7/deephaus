/**
 * The deck last open in Create, so coming back to Create picks up where you
 * left off, like reopening Claude on the chat you were in. Starting a new deck
 * doesn't count until it has something in it (it becomes a deck then). Kept in
 * this browser; with nothing stored, the newest Create conversation (from any
 * device) is used instead.
 */
const KEY = "dh-create-last-deck";

export function readLastCreateDeck(): string | null {
  try {
    return window.localStorage.getItem(KEY) || null;
  } catch {
    return null;
  }
}

export function rememberCreateDeck(deckId: string): void {
  try {
    window.localStorage.setItem(KEY, deckId);
  } catch {
    // Private mode or full storage: Create falls back to the newest conversation.
  }
}

/** A deleted deck can't be reopened. */
export function forgetCreateDeck(deckId: string): void {
  if (readLastCreateDeck() !== deckId) return;
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing stored to remove.
  }
}

/**
 * Which deck a bare /create should open: the remembered one if it still
 * exists, else the newest deck with a Create conversation.
 */
export function pickResumeDeck(
  last: string | null,
  deckIds: ReadonlySet<string>,
  recentIds: readonly string[],
): string | null {
  if (last && deckIds.has(last)) return last;
  return recentIds.find((id) => deckIds.has(id)) ?? null;
}
