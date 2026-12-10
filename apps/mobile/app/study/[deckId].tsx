import { FIRST_SESSION_CARDS, parseStudyQueueOptions, studyQueueQuery } from "@deephaus/shared";
import { useLocalSearchParams } from "expo-router";
import { SessionGuard } from "@/components/session-guard";
import { StudySession } from "@/components/study/study-session";

/**
 * Studies one deck. The finish page passes options for more than the ordinary
 * day; `first=1` is the first session after setup, five cards with a coach;
 * `goal` stops after that many cards.
 */
export default function StudySessionRoute() {
  const params = useLocalSearchParams<{ deckId: string } & Record<string, string>>();
  const options = parseStudyQueueOptions((key) => params[key]);
  const first = params.first === "1";
  const cards = params.goal ? Number.parseInt(params.goal, 10) : Number.NaN;
  const goal = first ? FIRST_SESSION_CARDS : Number.isFinite(cards) ? cards : undefined;
  return (
    <SessionGuard>
      {/* A different deck, or more of the same one, is a new session. */}
      <StudySession
        key={`${params.deckId}:${studyQueueQuery(options)}`}
        kind="deck"
        id={params.deckId}
        goal={goal}
        first={first}
        options={options}
      />
    </SessionGuard>
  );
}
