"use client";
import { getOfflineUserId } from "@/lib/offline/identity";

/**
 * Which decks are Community decks (followed or published). Only the server
 * knows: the replica holds no Community tables, so the deck numbers it answers
 * with (offline, or right after a study session) leave the flags out, and a
 * followed deck then read as "Created by you" with a Publish action. The flags
 * from the server's last answer are kept here and put on the replica's answers.
 */
const KEY = "deephaus:deck-flags";

type Stored = { user: string | null; decks: Record<string, [community: boolean, published: boolean]> };
type FlagRow = { is_community?: boolean; is_published?: boolean };

let memory: Stored | null = null;

function read(): Stored | null {
  const user = getOfflineUserId();
  if (memory && memory.user === user) return memory;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "null") as Stored | null;
    memory = parsed && parsed.user === user && parsed.decks ? parsed : null;
  } catch {
    memory = null;
  }
  return memory;
}

/** Keep the flags from a server answer that lists every deck. */
export function rememberDeckFlags<T extends FlagRow>(rows: readonly T[], idOf: (row: T) => string) {
  // An older server, or a replica's answer, says nothing: keep what is known.
  if (!rows.some((row) => row.is_community !== undefined || row.is_published !== undefined)) return;
  const decks: Stored["decks"] = {};
  for (const row of rows) {
    if (row.is_community || row.is_published) {
      decks[idOf(row)] = [Boolean(row.is_community), Boolean(row.is_published)];
    }
  }
  memory = { user: getOfflineUserId(), decks };
  try {
    localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    // Kept in memory for this visit.
  }
}

/** `rows` with the last known flags on the ones that carry none. */
export function withDeckFlags<T extends object>(
  rows: readonly T[],
  idOf: (row: T) => string,
): Array<T & FlagRow> {
  const known = read()?.decks;
  if (!known) return [...rows];
  return rows.map((row: T & FlagRow) => {
    const flags = known[idOf(row)];
    if (!flags || (row.is_community !== undefined && row.is_published !== undefined)) return row;
    return {
      ...row,
      is_community: row.is_community ?? flags[0],
      is_published: row.is_published ?? flags[1],
    };
  });
}

/** Note the flags in a server answer to one of the two deck-listing routes. */
export function noteDeckFlagsFrom(path: string, response: Response) {
  const route = path.split("?")[0];
  if (route !== "/api/stats/dashboard" && route !== "/api/study/decks") return;
  void response
    .clone()
    .json()
    .then((body: { per_deck?: Array<FlagRow & { deck_id: string }>; decks?: Array<FlagRow & { id: string }> }) => {
      if (Array.isArray(body?.per_deck)) rememberDeckFlags(body.per_deck, (deck) => deck.deck_id);
      else if (Array.isArray(body?.decks)) rememberDeckFlags(body.decks, (deck) => deck.id);
    })
    .catch(() => undefined);
}
