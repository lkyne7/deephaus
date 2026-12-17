import { describe, expect, it } from "vitest";
import {
  finishCopy,
  finishNextEstimate,
  finishPlan,
  summarizeAnswers,
  type FinishSession,
  type StudyFinishDeck,
} from "@deephaus/shared";

const EXAM: FinishSession = { kind: "exam", id: "exam-1", options: {} };

function deck(overrides: Partial<StudyFinishDeck> = {}): StudyFinishDeck {
  return {
    id: "deck-1",
    title: "Vietnam War",
    paused: false,
    due: 4,
    new: 12,
    waiting: 16,
    total: 20,
    unseen: 12,
    new_held_back: 0,
    new_today: 0,
    new_limit: 20,
    reviews_held_back: 0,
    review_limit: null,
    returning: 0,
    returning_at: null,
    ahead: 0,
    tomorrow: 0,
    ...overrides,
  };
}

const NONE = summarizeAnswers([]);
const formatTime = (iso: string) => `at ${iso}`;

describe("after an exam session", () => {
  it("does not lead on to regular study of the decks it covers", () => {
    const plan = finishPlan({ session: EXAM, reviewed: 28, newLearned: 10, decks: [deck()], exams: [] });
    expect(plan.state).toBe("exam");
    expect(plan.next).toBeNull();
    // The deck is still listed for anyone who wants it.
    expect(plan.left).toEqual([{ kind: "deck", id: "deck-1", title: "Vietnam War", cards: 16 }]);
  });

  it("leads on to another exam with a session ready, with that exam's own time", () => {
    const plan = finishPlan({
      session: EXAM,
      reviewed: 28,
      newLearned: 0,
      decks: [deck()],
      exams: [
        { id: "exam-1", name: "This one", ready: 5, minutes: 1 },
        { id: "exam-2", name: "Anatomy final", ready: 28, minutes: 3 },
      ],
    });
    expect(plan.next).toEqual({ kind: "exam", id: "exam-2", title: "Anatomy final", cards: 28, minutes: 3 });
    // The exam's page says 3 min; nine seconds a card would have said 4.
    expect(finishNextEstimate(plan.next!)).toBe("3 min");
    expect(finishNextEstimate({ cards: 28 })).toBe("4 min");
  });
});

describe("an exam with nothing to study", () => {
  const plan = finishPlan({ session: EXAM, reviewed: 0, newLearned: 0, decks: [], exams: [] });
  const copy = (exam: Parameters<typeof finishCopy>[0]["exam"]) =>
    finishCopy({ plan, session: EXAM, summary: NONE, name: "Anatomy final", formatTime, exam });

  it("says when the next session opens, in the exam's own words", () => {
    expect(copy({ daysLeft: 3, nextAt: "T", formatSession: () => "tomorrow" })).toEqual({
      title: "Nothing to study right now",
      subtitle: "Your next session opens tomorrow.",
    });
    expect(copy({ daysLeft: 3, nextAt: null }).subtitle).toBe(
      "Your cards are where the plan wants them for now.",
    );
  });

  it("does not say \"yet\" about an exam that is over or archived", () => {
    expect(copy({ daysLeft: -1, nextAt: null, over: "completed" })).toEqual({
      title: "No session to study",
      subtitle: "This exam's date has passed, so it has no more sessions.",
    });
    expect(copy({ daysLeft: 3, nextAt: null, over: "archived" }).subtitle).toBe(
      "This exam is archived, so it has no sessions.",
    );
  });

  it("says so when the exam covers no cards", () => {
    expect(copy({ daysLeft: 3, nextAt: null, noCards: true })).toEqual({
      title: "No cards in this exam yet",
      subtitle: "Cards added to the decks, sources or tags it covers join the exam.",
    });
  });
});
