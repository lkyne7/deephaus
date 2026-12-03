"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Which freshly made cards in a deck haven't been looked at yet. A batch is the
 * set of generation runs (job ids) that finished since the last one was fully
 * seen, plus cards the card assistant wrote itself (those share the deck's
 * hand-written run with older cards, so they are kept by id). A card in the
 * batch is "new" until it's opened or deleted. Kept in this browser only.
 */
export type NewCardReview = {
  /** Generation runs whose cards haven't all been seen. */
  jobs: string[];
  /** Cards the assistant wrote outside a generation run, not all seen yet. */
  cards: string[];
  /** Cards from those runs already opened (or deleted). */
  seen: string[];
  /** Runs already fully seen, so a reload doesn't bring them back. */
  done: string[];
};

const EMPTY: NewCardReview = { jobs: [], cards: [], seen: [], done: [] };
/** Seen runs remembered per deck; older ones can't come back anyway. */
const MAX_DONE = 200;
/** Most cards kept by id in one batch (the New list fetches at most this many). */
export const MAX_BATCH_CARDS = 200;

function storageKey(deckId: string): string {
  return `dh-create-review:${deckId}`;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function readNewCardReview(deckId: string): NewCardReview {
  try {
    const raw = window.localStorage.getItem(storageKey(deckId));
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<NewCardReview> & { kept?: unknown };
    return {
      jobs: strings(parsed.jobs),
      cards: strings(parsed.cards),
      // Earlier builds called this "kept".
      seen: strings(parsed.seen ?? parsed.kept),
      done: strings(parsed.done),
    };
  } catch {
    return EMPTY;
  }
}

function writeNewCardReview(deckId: string, state: NewCardReview): void {
  try {
    window.localStorage.setItem(storageKey(deckId), JSON.stringify(state));
  } catch {
    // Storage can be blocked; review still works for this visit.
  }
}

/** Add finished runs to the batch, skipping ones already in it or already seen. */
export function withBatchJobs(state: NewCardReview, jobIds: string[]): NewCardReview {
  const known = new Set([...state.jobs, ...state.done]);
  const added = jobIds.filter((id) => id && !known.has(id));
  return added.length === 0 ? state : { ...state, jobs: [...state.jobs, ...added] };
}

/** Add cards the assistant just wrote to the batch, newest last. */
export function withNewCards(state: NewCardReview, cardIds: string[]): NewCardReview {
  const known = new Set(state.cards);
  const added = cardIds.filter((id) => id && !known.has(id));
  return added.length === 0 ? state : { ...state, cards: [...state.cards, ...added].slice(-MAX_BATCH_CARDS) };
}

/** Whether anything is waiting to be looked at. */
export function hasBatch(state: Pick<NewCardReview, "jobs" | "cards">): boolean {
  return state.jobs.length > 0 || state.cards.length > 0;
}

export function withSeenCards(state: NewCardReview, cardIds: string[]): NewCardReview {
  const seen = new Set(state.seen);
  const added = cardIds.filter((id) => !seen.has(id));
  return added.length === 0 ? state : { ...state, seen: [...state.seen, ...added] };
}

/** Close the batch: every card in it has been seen, so nothing is new any more. */
export function withBatchFinished(state: NewCardReview): NewCardReview {
  if (state.jobs.length === 0 && state.cards.length === 0 && state.seen.length === 0) return state;
  return { jobs: [], cards: [], seen: [], done: [...state.done, ...state.jobs].slice(-MAX_DONE) };
}

/**
 * Every generation run behind a task. A run over several sources makes one job
 * per source and `jobId` only names the last, so on its own it would leave the
 * earlier sources' cards out of the batch.
 */
export function taskJobIds(task: { jobId?: string; jobIds?: string[] }): string[] {
  if (task.jobIds?.length) return task.jobIds;
  return task.jobId ? [task.jobId] : [];
}

export function useNewCardReview(deckId: string | null) {
  const [state, setState] = useState<NewCardReview>(EMPTY);

  useEffect(() => {
    setState(deckId ? readNewCardReview(deckId) : EMPTY);
  }, [deckId]);

  const update = useCallback(
    (change: (prev: NewCardReview) => NewCardReview) => {
      if (!deckId) return;
      setState((prev) => {
        const next = change(prev);
        if (next !== prev) writeNewCardReview(deckId, next);
        return next;
      });
    },
    [deckId],
  );

  const addJobs = useCallback((jobIds: string[]) => update((s) => withBatchJobs(s, jobIds)), [update]);
  const addCards = useCallback((cardIds: string[]) => update((s) => withNewCards(s, cardIds)), [update]);
  const markSeen = useCallback((cardIds: string[]) => update((s) => withSeenCards(s, cardIds)), [update]);
  const finish = useCallback(() => update(withBatchFinished), [update]);

  return { jobs: state.jobs, cards: state.cards, seen: state.seen, addJobs, addCards, markSeen, finish };
}
