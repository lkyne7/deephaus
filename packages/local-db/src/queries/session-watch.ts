import type { AbstractPowerSyncDatabase } from "@powersync/common";
import { expandCardToQueueItems, type StudyCardRow } from "@deephaus/scheduling";

/**
 * Keeps an open study session in step with the replica: a card answered,
 * suspended, deleted or edited on another device while the session is open.
 * The session's queue was read once, so without this it goes on offering
 * cards as they were when it started.
 */

/** Tables whose changes can make a session's queue stale. */
export const SESSION_WATCH_TABLES = ["cards", "card_reviews"];

/** What an edit changes on a queued card. */
export interface LocalSessionCardContent {
  type: string;
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data: unknown;
  tags: string[];
}

/** One card as the replica holds it now. */
export interface LocalSessionCardState {
  /** Null when the card is not in the replica. */
  content: LocalSessionCardContent | null;
  /** Any of the card's gaps is suspended; suspending takes all of them out of study. */
  suspended: boolean;
  /** Times answered, by gap (0 for a card without gaps). */
  reps: Record<number, number>;
}

function parseTags(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const CHUNK = 400;

/** The replica's state of each card in `cardIds`. Every id asked for gets an entry. */
export async function getLocalSessionCardStates(
  db: AbstractPowerSyncDatabase,
  cardIds: readonly string[],
): Promise<Map<string, LocalSessionCardState>> {
  const ids = [...new Set(cardIds)];
  const states = new Map<string, LocalSessionCardState>(
    ids.map((id) => [id, { content: null, suspended: false, reps: {} }]),
  );
  for (let at = 0; at < ids.length; at += CHUNK) {
    const chunk = ids.slice(at, at + CHUNK);
    const marks = chunk.map(() => "?").join(",");
    const [cards, reviews] = await Promise.all([
      db.getAll<Record<string, unknown>>(
        `SELECT id, type, front, back, cloze_text, extra, occlusion_data, tags
         FROM cards WHERE id IN (${marks})`,
        chunk,
      ),
      db.getAll<Record<string, unknown>>(
        `SELECT card_id, cloze_ord, reps, suspended
         FROM card_reviews WHERE card_id IN (${marks})`,
        chunk,
      ),
    ]);
    for (const row of cards) {
      const state = states.get(String(row.id));
      if (!state) continue;
      state.content = {
        type: String(row.type),
        front: (row.front as string | null) ?? null,
        back: (row.back as string | null) ?? null,
        cloze_text: (row.cloze_text as string | null) ?? null,
        extra: (row.extra as string | null) ?? null,
        occlusion_data: parseJson(row.occlusion_data),
        tags: parseTags(row.tags),
      };
    }
    for (const row of reviews) {
      const state = states.get(String(row.card_id));
      if (!state) continue;
      if (Number(row.suspended ?? 0) !== 0) state.suspended = true;
      const ord = Number(row.cloze_ord ?? 0);
      state.reps[ord] = Math.max(state.reps[ord] ?? 0, Number(row.reps ?? 0));
    }
  }
  return states;
}

/** A queued card, as far as keeping it in step needs to know it. */
export interface SessionQueueEntry {
  id: string;
  queue_key: string;
  cloze_ord: number | null;
  reps: number;
}

/**
 * What the replica said about a card when the session first asked. The queue
 * may come from the server while the replica is still catching up, so the
 * session acts on what changes in the replica afterwards, never on the
 * replica merely disagreeing with the queue: a replica that is behind would
 * otherwise throw out cards the server was right to send.
 */
export interface SessionCardBaseline {
  exists: boolean;
  suspended: boolean;
  /** The content as JSON, to tell an edit from no change. */
  content: string;
}

export type SessionRemovalReason = "deleted" | "suspended" | "answered" | "edited";

export interface SessionQueueChange<C> {
  /** The queue to carry on with; the same array when nothing changed. */
  queue: readonly C[];
  /** Cards taken out, with where they were. */
  removed: { card: C; index: number; reason: SessionRemovalReason }[];
  /** New content by card id, for the cards an edit reached. */
  content: Map<string, LocalSessionCardContent>;
}

/** `queue` after `change`, for a queue that may have moved on since the change was worked out. */
export function applySessionQueueChange<C extends SessionQueueEntry>(
  queue: readonly C[],
  change: Pick<SessionQueueChange<C>, "removed" | "content">,
): C[] {
  const gone = new Set<C>(change.removed.map((entry) => entry.card));
  return queue
    .filter((card) => !gone.has(card))
    .map((card) => {
      const content = change.content.get(card.id);
      return content ? { ...card, ...content } : card;
    });
}

function queueKeysFor(id: string, content: LocalSessionCardContent): Set<string> {
  const card: StudyCardRow = { id, ...content, sort_order: 0 };
  return new Set(expandCardToQueueItems(card, []).map((item) => item.queue_key));
}

/**
 * Brings `queue` in step with `states`, from `fromIndex` on. Cards before it
 * were already answered here and keep their places, so the undo stack's
 * indexes hold. `baselines` is the session's memory between calls and is
 * updated in place; `skip` names cards whose own answer is still being saved.
 */
export function reconcileSessionQueue<C extends SessionQueueEntry>(
  queue: readonly C[],
  fromIndex: number,
  states: ReadonlyMap<string, LocalSessionCardState>,
  baselines: Map<string, SessionCardBaseline>,
  skip: ReadonlySet<string> = new Set(),
): SessionQueueChange<C> {
  const removed: SessionQueueChange<C>["removed"] = [];
  const removeReason = new Map<string, SessionRemovalReason>();
  const newContent = new Map<string, LocalSessionCardContent>();
  const validKeys = new Map<string, Set<string>>();

  for (const [id, state] of states) {
    const content = state.content ? JSON.stringify(state.content) : "";
    const before = baselines.get(id);
    baselines.set(id, { exists: state.content != null, suspended: state.suspended, content });
    if (!before) continue;
    if (before.exists && !state.content) {
      removeReason.set(id, "deleted");
    } else if (!before.suspended && state.suspended) {
      removeReason.set(id, "suspended");
    } else if (state.content && before.exists && before.content !== content) {
      newContent.set(id, state.content);
      validKeys.set(id, queueKeysFor(id, state.content));
    }
  }

  queue.forEach((card, index) => {
    const state = states.get(card.id);
    // Cards already answered here keep their places; only an edit reaches them.
    if (index < fromIndex || !state || skip.has(card.queue_key)) return;
    const whole = removeReason.get(card.id);
    if (whole) {
      removed.push({ card, index, reason: whole });
      return;
    }
    // Answered elsewhere: the replica has counted more answers than the queue knew of.
    // A replica that is behind has counted fewer, and is left alone.
    if ((state.reps[card.cloze_ord ?? 0] ?? 0) > card.reps) {
      removed.push({ card, index, reason: "answered" });
      return;
    }
    // An edit can take a gap away; that gap has nothing left to ask.
    const keys = validKeys.get(card.id);
    if (keys && !keys.has(card.queue_key)) {
      removed.push({ card, index, reason: "edited" });
    }
  });

  const content = new Map<string, LocalSessionCardContent>();
  for (const card of queue) {
    const edited = newContent.get(card.id);
    if (edited) content.set(card.id, edited);
  }
  if (removed.length === 0 && content.size === 0) return { queue, removed, content };
  return { queue: applySessionQueueChange(queue, { removed, content }), removed, content };
}

/** An answer taken back in this session: the gap, and the review count the answer had left it with. */
export interface UndoneSessionAnswer {
  id: string;
  ord: number;
  reps: number;
}

/**
 * Queue keys to leave alone because of an undo made in this session. An answer
 * saved on the server and then taken back there reaches the replica a sync
 * later; until then the replica still counts it, which would read as the card
 * having been answered on another device. `undone` (by queue key) is updated in
 * place: an entry goes once the replica has caught up with the undo. A count
 * above the undone answer's is a real answer from elsewhere and is not skipped.
 */
export function undoneSessionKeysToSkip(
  undone: Map<string, UndoneSessionAnswer>,
  states: ReadonlyMap<string, LocalSessionCardState>,
): Set<string> {
  const skip = new Set<string>();
  for (const [key, answer] of undone) {
    const seen = states.get(answer.id)?.reps[answer.ord] ?? 0;
    if (seen < answer.reps) undone.delete(key);
    else if (seen === answer.reps) skip.add(key);
  }
  return skip;
}
