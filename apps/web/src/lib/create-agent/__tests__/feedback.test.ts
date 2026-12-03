import { describe, expect, it } from "vitest";
import { feedbackHistoryNote } from "@/lib/create-agent/feedback";
import { buildStyleProfileUser, STYLE_PROFILE_SYSTEM } from "@deephaus/llm";

describe("feedbackHistoryNote", () => {
  it("tells the assistant how its reply was rated, with the reasons in words", () => {
    expect(feedbackHistoryNote(undefined)).toBe("");
    expect(feedbackHistoryNote({ rating: "up" })).toBe("The person rated this reply thumbs up.");
    expect(feedbackHistoryNote({ rating: "down", reasons: ["too_long", "repetitive"], comment: "one fact per card" })).toBe(
      "The person rated this reply thumbs down (Too long or too hard; Repeats or overlaps; “one fact per card”). Do better from here.",
    );
  });
});

describe("ratings in the learning prompt", () => {
  it("shows rated replies with what was asked, the reasons and the cards, split by deck", () => {
    const text = buildStyleProfileUser({
      deck: { id: "d1", name: "Neuro" },
      deckNames: { d2: "Pharm" },
      signals: [],
      feedback: [
        {
          projectId: "d1",
          rating: "down",
          reasons: ["Too long or too hard"],
          comment: "answers are essays",
          request: "make 20 cards on the limbic system",
          cards: [{ type: "basic", front: "What does the amygdala do?", back: "A very long answer.", cloze_text: null, extra: null }],
          at: "2026-12-03T10:00:00Z",
        },
        { projectId: "d2", rating: "up", reasons: [], cards: [], at: "2026-12-03T09:00:00Z" },
      ],
    });
    expect(text).toContain("Replies the person rated in this deck:");
    expect(text).toContain("1. RATED BAD");
    expect(text).toContain("asked for: make 20 cards on the limbic system");
    expect(text).toContain("reasons picked: Too long or too hard");
    expect(text).toContain("they said: answers are essays");
    expect(text).toContain("front: What does the amygdala do?");
    expect(text).toContain("Replies the person rated in other decks:");
    expect(text).toContain("RATED GOOD (deck: Pharm)");
    expect(STYLE_PROFILE_SYSTEM).toContain("RATED GOOD / RATED BAD");
  });
});
