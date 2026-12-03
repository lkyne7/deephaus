"use client";

import { useSearchParams } from "next/navigation";
import { parseStudyQueueOptions, studyQueueQuery } from "@deephaus/shared";
import { StudyMode } from "@/components/study-mode";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A study session for the address in the browser: `?decks=a,b` picks the
 * decks of a combined review, `?ahead=1` and `?learning=1` bring cards
 * forward once nothing is due.
 *
 * The query is read here rather than on the server because offline the page
 * comes from the service worker's copy of the same path, which was rendered
 * for whatever query it was first opened with. Read on the server, "Study
 * more" offline reopened the finished session, and a review of two chosen
 * decks became a review of every deck.
 */
export function StudyModeForUrl({ deckId, deckTitle }: { deckId?: string; deckTitle?: string }) {
  const search = useSearchParams();
  const options = parseStudyQueueOptions((key) => search.get(key));
  const query = studyQueueQuery(options);
  if (deckId) {
    // A different deck, or more of the same one, is a new session.
    return <StudyMode key={`${deckId}:${query}`} deckId={deckId} deckTitle={deckTitle} options={options} />;
  }
  const deckIds = (search.get("decks") ?? "").split(",").filter((id) => UUID.test(id));
  return (
    <StudyMode
      key={`${deckIds.join(",")}:${query}`}
      deckIds={deckIds.length > 0 ? deckIds : undefined}
      options={options}
    />
  );
}
