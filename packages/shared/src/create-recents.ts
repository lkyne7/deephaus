/**
 * The sidebar's Recents list
 * ---------------------------------------------------------------------
 * Decks worked on in Create, each with a dot for how its work is going. The
 * server reports the work itself (assistant replies and card runs, whichever
 * page or device started them); the app adds what only it knows: uploads, a
 * reply it sent a moment ago, and what has already been looked at.
 *
 * Shared by the web, desktop and phone apps.
 */

/** How a deck's latest Create work stands. `at` is when it ended, or was last heard from. */
export type CreateWork = { status: "running" | "done" | "failed"; at: string };

/** A deck worked on in Create, or pinned. The optional fields are absent from servers that don't report them. */
export type CreateRecentDeck = {
  id: string;
  name: string;
  /** When its conversation was last saved, which opening it does too. */
  updatedAt: string;
  /** When something was last asked for or edited in it: its place in the list. */
  activeAt?: string | null;
  pinnedAt?: string | null;
  work?: CreateWork | null;
};

/** Working now, finished and not looked at yet, or failed and not looked at yet. */
export type RecentState = "running" | "ready" | "failed" | null;

export type RecentRow = { id: string; name: string; state: RecentState; cards: number; pinned: boolean };

/** The parts of an app's background task that Recents reads. */
export type RecentTask = {
  kind: string;
  status: "running" | "ready" | "failed";
  title: string;
  deckName?: string;
  projectId?: string;
  jobId?: string;
  cardsAdded?: number;
  createdAt: number;
};

/** How often Recents is read again while something in it is working. */
export const RECENTS_POLL_MS = 3_000;

/** When each deck's finished work was looked at on this device: deck id → that work's `at`. */
export type SeenWork = Record<string, string>;

const SEEN_LIMIT = 60;

/** `seen` with this deck's finished work marked as looked at; the same object when nothing changes. */
export function markWorkSeen(seen: SeenWork, deck: Pick<CreateRecentDeck, "id" | "work"> | undefined): SeenWork {
  if (!deck?.work || deck.work.status === "running" || seen[deck.id] === deck.work.at) return seen;
  const others = Object.entries(seen).filter(([id]) => id !== deck.id);
  return Object.fromEntries([...others.slice(1 - SEEN_LIMIT), [deck.id, deck.work.at]]);
}

/** Read a stored `SeenWork`, ignoring anything else. */
export function parseSeenWork(raw: string | null): SeenWork {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return {};
  }
}

function unseenOutcome(deck: CreateRecentDeck, seen: SeenWork): RecentState {
  const work = deck.work;
  if (!work || work.status === "running") return null;
  const at = Date.parse(work.at);
  // A page that had the deck open saves its conversation once the work ends,
  // so a later save means it was seen there, on whichever device that was.
  if (Date.parse(deck.updatedAt) >= at) return null;
  const seenAt = seen[deck.id];
  if (seenAt && Date.parse(seenAt) >= at) return null;
  return work.status === "failed" ? "failed" : "ready";
}

/**
 * The list's rows: pinned decks first, newest pin on top, then the rest by
 * when they were last worked on. Opening a deck moves nothing.
 */
export function recentRows(input: {
  decks: CreateRecentDeck[];
  /** This device's Create tasks (card runs, and sources being added). */
  tasks: RecentTask[];
  /** Decks this app is following an assistant reply for. */
  replying?: ReadonlySet<string>;
  /** The deck open in Create, whose results are already on screen. */
  openDeckId?: string | null;
  seen: SeenWork;
  /** Deck names known here, newer than the server's after a rename. */
  names?: ReadonlyMap<string, string>;
}): RecentRow[] {
  const { decks, tasks, replying, openDeckId, seen, names } = input;
  const listed = new Map(decks.map((deck) => [deck.id, deck]));
  const running = new Map<string, RecentTask>();
  const ended = new Map<string, RecentTask>();
  for (const task of tasks) {
    if (!task.projectId) continue;
    if (task.status === "running") {
      const other = running.get(task.projectId);
      if (!other || (task.cardsAdded ?? 0) > (other.cardsAdded ?? 0)) running.set(task.projectId, task);
      continue;
    }
    // A card run's outcome comes from the server, which also knows about later work.
    if (task.kind === "generation" && task.jobId && listed.get(task.projectId)?.work !== undefined) continue;
    const other = ended.get(task.projectId);
    if (!other || task.createdAt > other.createdAt) ended.set(task.projectId, task);
  }

  const row = (id: string, name: string): RecentRow => {
    const deck = listed.get(id);
    const pinned = Boolean(deck?.pinnedAt);
    const live = running.get(id);
    if (live || replying?.has(id) || deck?.work?.status === "running") {
      return { id, name, state: "running", cards: live?.cardsAdded ?? 0, pinned };
    }
    if (id === openDeckId) return { id, name, state: null, cards: 0, pinned };
    const task = ended.get(id);
    if (task && !(deck?.work && Date.parse(deck.work.at) > task.createdAt)) {
      return { id, name, state: task.status === "failed" ? "failed" : "ready", cards: task.cardsAdded ?? 0, pinned };
    }
    return { id, name, state: deck ? unseenOutcome(deck, seen) : null, cards: 0, pinned };
  };

  // A deck whose first message was just sent may not be in the server's list
  // yet: it still belongs at the top while there is something to say about it.
  const extra = [...new Set([...(replying ?? []), ...running.keys(), ...ended.keys()])].flatMap((id) => {
    if (listed.has(id)) return [];
    const task = running.get(id) ?? ended.get(id);
    const name = names?.get(id) ?? task?.deckName ?? task?.title;
    const made = name ? row(id, name) : null;
    return made?.state ? [made] : [];
  });
  const known = (deck: CreateRecentDeck) => row(deck.id, names?.get(deck.id) ?? deck.name);
  const time = (at: string | null | undefined) => (at ? Date.parse(at) : 0);
  const pins = decks.filter((deck) => deck.pinnedAt).sort((a, b) => time(b.pinnedAt) - time(a.pinnedAt));
  const rest = decks.filter((deck) => !deck.pinnedAt).sort((a, b) => time(b.activeAt) - time(a.activeAt));
  return [...pins.map(known), ...extra, ...rest.map(known)];
}

/** One state for the whole list, for its heading while it is folded: the most pressing. */
export function foldedRecentState(rows: RecentRow[]): RecentState {
  return (["running", "failed", "ready"] as const).find((state) => rows.some((item) => item.state === state)) ?? null;
}
