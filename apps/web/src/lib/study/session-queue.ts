/**
 * Small pure steps of a study session's queue, kept apart from the screen so
 * they can be tested: what an edit may change, and how the queue and the undo
 * stack stay in step with the answers given.
 */

/** What an edit, a fix or a rewrite changes: the card's content, never its place in the queue. */
const CONTENT_FIELDS = [
  "type",
  "front",
  "back",
  "cloze_text",
  "extra",
  "occlusion_data",
  "one_by_one",
  "tags",
] as const;

/**
 * `card` with the content of `updated`. Everything else on `updated` is left
 * out: it is often a whole queue entry (one gap of the card), and copying its
 * gap, schedule or key onto the card's other gaps would turn them into it.
 */
export function withCardContent<C extends object>(card: C, updated: object): C {
  const from = updated as Record<string, unknown>;
  const next = { ...card } as Record<string, unknown>;
  for (const field of CONTENT_FIELDS) {
    if (from[field] !== undefined) next[field] = from[field];
  }
  return next as C;
}

/** Adds an answer to the undo stack in the order answers were given, not the order their saves finished. */
export function insertBySeq<E extends { seq: number }>(stack: readonly E[], entry: E): E[] {
  const at = stack.findIndex((other) => other.seq > entry.seq);
  return at < 0 ? [...stack, entry] : [...stack.slice(0, at), entry, ...stack.slice(at)];
}

/**
 * The queue without the copies of `queueKey` after `index`. A card answered at
 * `index` can be queued again further on (it came due once more); taking the
 * answer back takes that later copy back too.
 */
export function dropLaterCopies<C extends { queue_key: string }>(
  queue: readonly C[],
  index: number,
  queueKey: string,
): C[] {
  return queue.filter((card, at) => at <= index || card.queue_key !== queueKey);
}

/** The queue without every gap of `cardId` after `index`. */
export function dropCardAfter<C extends { id: string }>(
  queue: readonly C[],
  index: number,
  cardId: string,
): C[] {
  return queue.filter((card, at) => at <= index || card.id !== cardId);
}

/** Keys of the cards still to come after `index`, which a fetched page must not repeat. */
export function keysAfter<C extends { queue_key: string }>(queue: readonly C[], index: number): string[] {
  return queue.slice(index + 1).map((card) => card.queue_key);
}
