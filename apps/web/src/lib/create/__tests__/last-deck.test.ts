import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetCreateDeck, pickResumeDeck, readLastCreateDeck, rememberCreateDeck } from "../last-deck";

describe("last Create deck", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });
  });

  it("remembers the deck and forgets it once deleted", () => {
    expect(readLastCreateDeck()).toBeNull();
    rememberCreateDeck("a");
    expect(readLastCreateDeck()).toBe("a");
    forgetCreateDeck("b");
    expect(readLastCreateDeck()).toBe("a");
    forgetCreateDeck("a");
    expect(readLastCreateDeck()).toBeNull();
  });

  it("picks which deck a bare /create reopens", () => {
    const decks = new Set(["a", "b", "c"]);
    expect(pickResumeDeck("b", decks, ["a"])).toBe("b");
    // Nothing stored in this browser: the newest Create conversation.
    expect(pickResumeDeck(null, decks, ["x", "c", "a"])).toBe("c");
    // The stored deck was deleted elsewhere.
    expect(pickResumeDeck("gone", decks, ["a"])).toBe("a");
    expect(pickResumeDeck(null, decks, [])).toBeNull();
  });
});
