import { studyQueueQuery, type StudyQueueOptions } from "@deephaus/shared";

export function deckStudyHref(deckId: string, options: StudyQueueOptions = {}): string {
  const query = studyQueueQuery(options);
  return `/decks/${deckId}/study${query ? `?${query}` : ""}`;
}
