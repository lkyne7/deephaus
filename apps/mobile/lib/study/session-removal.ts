import type { SessionRemovalReason } from "@deephaus/local-db";

/**
 * Cards that leave an open study session for a reason other than being
 * answered here: deleted, or dealt with on another device. The pure half;
 * the screen is components/study/study-session.tsx.
 */

export const CARD_GONE_NOTICE = "This card was deleted, so it was skipped.";

/** Said when the card on screen leaves because of a change made on another device. */
export const CHANGED_ELSEWHERE_NOTICE: Record<SessionRemovalReason, string> = {
  deleted: CARD_GONE_NOTICE,
  suspended: "This card was suspended on another device, so it was skipped.",
  answered: "You answered this card on another device, so it was skipped.",
  edited: "This card was changed on another device, so it was skipped.",
};

/**
 * The queue without every gap of `cardId` from `fromIndex` on, and the cards
 * that took out. Cards before `fromIndex` were already answered and keep
 * their places, so the undo stack's indexes hold.
 */
export function dropCardFrom<C extends { id: string }>(
  queue: readonly C[],
  fromIndex: number,
  cardId: string,
): { queue: C[]; removed: C[] } {
  const removed: C[] = [];
  const kept = queue.filter((card, at) => {
    if (at < fromIndex || card.id !== cardId) return true;
    removed.push(card);
    return false;
  });
  return { queue: kept, removed };
}

/** An answer taken back here: the gap, and the review count the answer had left it with. */
export type UndoneAnswer = { id: string; ord: number; reps: number };

/**
 * Queue keys the replica check must leave alone because of an undo made here.
 * An answer saved on the server and then taken back there reaches the replica
 * a sync later; until then the replica still counts it, which would read as
 * the card having been answered on another device. `undone` is updated in
 * place: an entry goes once the replica has caught up with the undo. A count
 * above the undone answer's is a real answer from elsewhere and is not kept.
 */
export function undoneKeysToSkip(
  undone: Map<string, UndoneAnswer>,
  repsNow: (answer: UndoneAnswer) => number,
): Set<string> {
  const skip = new Set<string>();
  for (const [key, answer] of undone) {
    const seen = repsNow(answer);
    if (seen < answer.reps) undone.delete(key);
    else if (seen === answer.reps) skip.add(key);
  }
  return skip;
}

/** How many of the removed positions sat on the page that starts at `pageStart`. */
export function removedOnPage(indexes: readonly number[], pageStart: number): number {
  return indexes.filter((index) => index >= pageStart).length;
}
