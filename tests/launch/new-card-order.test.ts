import { describe, expect, it } from "vitest";
import { newCardMoveNotice, type NewCardMoveResult } from "../../packages/shared/src/new-card-order";

const result = (patch: Partial<NewCardMoveResult> = {}): NewCardMoveResult => ({
  moved: 12,
  suspended: 0,
  studied: 0,
  previous: [],
  today: { deck_id: "deck", title: "Biology", new_today: 2, new_limit: 20, needed: 12 },
  ...patch,
});

describe("what Study first and Study last say", () => {
  it("offers to study when today's limit has room for every card", () => {
    expect(newCardMoveNotice("study_first", result())).toEqual({
      message: "12 cards will be your next new cards.",
      study: { label: "Study now", deckId: "deck" },
    });
  });

  it("offers a session past the limit when it does not", () => {
    const today = { deck_id: "deck", title: "Biology", new_today: 2, new_limit: 10, needed: 12 };
    expect(newCardMoveNotice("study_first", result({ today }))).toEqual({
      message: "12 cards will be your next new cards. Today's limit has room for 8.",
      study: { label: "Study them all today", deckId: "deck", newLimit: 14 },
    });
    expect(newCardMoveNotice("study_first", result({ moved: 1, today: { ...today, new_today: 10, needed: 1 } }))).toEqual({
      message: "1 card will be your next new card. You've reached today's new card limit.",
      study: { label: "Study it today", deckId: "deck", newLimit: 11 },
    });
  });

  it("offers no session for cards in several decks, or sent to the back", () => {
    expect(newCardMoveNotice("study_first", result({ today: null })).study).toBeNull();
    expect(newCardMoveNotice("study_last", result({ studied: 3 }))).toEqual({
      message: "12 cards will come after your other new cards. 3 already studied, so not moved.",
      study: null,
    });
  });

  it("says when suspended cards won't come up", () => {
    expect(newCardMoveNotice("study_first", result({ suspended: 2, today: null })).message).toBe(
      "10 cards will be your next new cards. 2 won't come up while suspended.",
    );
    expect(newCardMoveNotice("study_first", result({ moved: 1, suspended: 1, today: null })).message).toBe(
      "1 card moved to the front, but won't come up while suspended.",
    );
  });

  it("explains a selection that was all studied", () => {
    expect(newCardMoveNotice("study_first", result({ moved: 0, studied: 1, today: null })).message).toContain("already studied");
  });
});
