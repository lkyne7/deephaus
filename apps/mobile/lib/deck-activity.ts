import { api } from "@/lib/api";

/** Edits keep coming while someone types: the same deck is reported again only after this long. */
const REPEAT_MS = 60_000;
let reported: { deckId: string; at: number } | null = null;

type Listener = (deckId: string, saved: boolean) => void;
const listeners = new Set<Listener>();

/** Told when a deck is worked on: at once, then again when the server has it. */
export function onDeckWorkedOn(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function tell(deckId: string, saved: boolean) {
  for (const listener of listeners) listener(deckId, saved);
}

/**
 * The person just asked for something in this deck, or edited it, in Create:
 * it goes to the top of the sidebar's Recents. Never call this for opening a
 * deck, or for work that carries on by itself.
 */
export function deckWorkedOn(deckId: string | null | undefined) {
  if (!deckId) return;
  const now = Date.now();
  // Still the last deck worked on, so it is already on top.
  if (reported?.deckId === deckId && now - reported.at < REPEAT_MS) return;
  const report = { deckId, at: now };
  reported = report;
  tell(deckId, false);
  api
    .updateDeckRecent(deckId, { edited: true })
    .then(() => tell(deckId, true))
    .catch(() => {
      // A place in a list: the next edit tries again.
      if (reported === report) reported = null;
    });
}
