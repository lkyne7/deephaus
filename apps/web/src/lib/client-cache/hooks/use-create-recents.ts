"use client";

import {
  markWorkSeen,
  parseSeenWork,
  recentRows,
  RECENTS_POLL_MS,
  type CreateRecentDeck,
  type RecentRow,
  type SeenWork,
} from "@deephaus/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { useBackgroundTasks } from "@/lib/background-tasks/context";
import { useDeckList } from "@/lib/client-cache/hooks/use-deck-list";
import { cacheKeys } from "@/lib/client-cache/keys";
import { useSWRWithLastAnswer } from "@/lib/client-cache/last-answer";
import { useReplyingDecks } from "@/lib/create-agent/replying-decks";

const SEEN_KEY = "deephaus.sidebar.recents.seen";
/** With nothing working, the list is still read this often, for work started on another device. */
const IDLE_POLL_MS = 5 * 60_000;

function readSeen(): SeenWork {
  try {
    return parseSeenWork(window.localStorage.getItem(SEEN_KEY));
  } catch {
    return {};
  }
}

/**
 * The sidebar's Recents: pinned decks, then every deck worked on in Create with
 * the latest first, each with how its work is going. Null until the list is known.
 */
export function useCreateRecents(): RecentRow[] | null {
  const { tasks, inlineProjectId } = useBackgroundTasks();
  const { data: deckList } = useDeckList();
  const replying = useReplyingDecks();
  const createTasks = useMemo(
    () => tasks.filter((task) => task.kind === "generation" || task.kind === "source"),
    [tasks],
  );
  const workingHere = replying.size > 0 || createTasks.some((task) => task.status === "running");

  const [workingThere, setWorkingThere] = useState(false);
  const { data, mutate } = useSWRWithLastAnswer<{ decks: CreateRecentDeck[] }>(cacheKeys.createRecents, {
    config: {
      refreshInterval: workingHere || workingThere ? RECENTS_POLL_MS : IDLE_POLL_MS,
      // The app's default would drop most of those reads as repeats.
      dedupingInterval: RECENTS_POLL_MS / 2,
      revalidateOnFocus: true,
    },
  });
  const decks = data?.decks;
  const serverWorking = decks?.some((deck) => deck.work?.status === "running") ?? false;
  useEffect(() => setWorkingThere(serverWorking), [serverWorking]);
  // Work followed here just started or ended: the server's list has news.
  const wasWorkingHere = useRef(workingHere);
  useEffect(() => {
    if (wasWorkingHere.current === workingHere) return;
    wasWorkingHere.current = workingHere;
    void mutate();
  }, [workingHere, mutate]);

  // The deck open in Create shows its own results, so they count as seen.
  const [seen, setSeen] = useState<SeenWork>({});
  useEffect(() => setSeen(readSeen()), []);
  const openDeck = inlineProjectId ? decks?.find((deck) => deck.id === inlineProjectId) : undefined;
  useEffect(() => {
    if (!openDeck) return;
    // Read again: another tab may have marked decks since.
    const stored = readSeen();
    const next = markWorkSeen(stored, openDeck);
    if (next === stored) return;
    setSeen(next);
    try {
      window.localStorage.setItem(SEEN_KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: seen for as long as this page is open.
    }
  }, [openDeck]);

  return useMemo(
    () =>
      decks
        ? recentRows({
            decks,
            tasks: createTasks,
            replying,
            openDeckId: inlineProjectId,
            seen,
            names: new Map((deckList?.decks ?? []).map((deck) => [deck.id, deck.name])),
          })
        : null,
    [createTasks, deckList, decks, inlineProjectId, replying, seen],
  );
}
