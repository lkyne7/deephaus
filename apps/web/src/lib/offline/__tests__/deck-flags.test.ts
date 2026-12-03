import { beforeEach, describe, expect, it, vi } from "vitest";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

async function load() {
  vi.resetModules();
  return import("../deck-flags");
}

describe("Community flags on deck numbers answered from this device", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", storage());
    localStorage.setItem("deephaus:offline-owner", "user-1");
  });

  it("puts the server's last flags on rows that carry none", async () => {
    const { rememberDeckFlags, withDeckFlags } = await load();
    rememberDeckFlags(
      [
        { id: "followed", is_community: true, is_published: false },
        { id: "shared", is_community: false, is_published: true },
        { id: "mine", is_community: false, is_published: false },
      ],
      (deck) => deck.id,
    );
    const rows = withDeckFlags([{ id: "followed" }, { id: "shared" }, { id: "mine" }, { id: "new" }], (d) => d.id);
    expect(rows).toEqual([
      { id: "followed", is_community: true, is_published: false },
      { id: "shared", is_community: false, is_published: true },
      { id: "mine" },
      { id: "new" },
    ]);
  });

  it("survives a reload, and is not shown to another account", async () => {
    const first = await load();
    first.rememberDeckFlags([{ id: "followed", is_community: true }], (deck) => deck.id);
    const second = await load();
    expect(second.withDeckFlags([{ id: "followed" }], (d) => d.id)[0].is_community).toBe(true);
    localStorage.setItem("deephaus:offline-owner", "user-2");
    const third = await load();
    expect(third.withDeckFlags([{ id: "followed" }], (d) => d.id)).toEqual([{ id: "followed" }]);
  });

  it("an answer without flags does not wipe what is known", async () => {
    const { rememberDeckFlags, withDeckFlags } = await load();
    rememberDeckFlags([{ id: "followed", is_community: true }], (deck) => deck.id);
    rememberDeckFlags([{ id: "followed" }], (deck: { id: string; is_community?: boolean }) => deck.id);
    expect(withDeckFlags([{ id: "followed" }], (d) => d.id)[0].is_community).toBe(true);
  });

  it("a deck that stopped being a Community deck loses the flag", async () => {
    const { rememberDeckFlags, withDeckFlags } = await load();
    rememberDeckFlags([{ id: "a", is_community: true }], (deck) => deck.id);
    rememberDeckFlags([{ id: "a", is_community: false, is_published: false }], (deck) => deck.id);
    expect(withDeckFlags([{ id: "a" }], (d) => d.id)).toEqual([{ id: "a" }]);
  });

  it("reads the flags out of the two deck-listing answers only", async () => {
    const { noteDeckFlagsFrom, withDeckFlags } = await load();
    noteDeckFlagsFrom("/api/cards/x", Response.json({ decks: [{ id: "a", is_community: true }] }));
    noteDeckFlagsFrom(
      "/api/stats/dashboard?x=1",
      Response.json({ per_deck: [{ deck_id: "b", is_community: true, is_published: false }] }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(withDeckFlags([{ id: "a" }, { id: "b" }], (d) => d.id)).toEqual([
      { id: "a" },
      { id: "b", is_community: true, is_published: false },
    ]);
  });
});
