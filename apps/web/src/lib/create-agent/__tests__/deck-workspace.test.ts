import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DeckWorkspace,
  describeContext,
  filterCards,
  findPassages,
  loadDeckSnapshot,
  isDictated,
  type AgentWriter,
  cardById,
  retag,
  shortId,
  orderCards,
  renumber,
  resolveCards,
  type DeckSnapshot,
  type WorkspaceCard,
} from "@/lib/create-agent/deck-workspace";
import { agentTurnCredits, rewriteCredits, writeCredits } from "@/lib/create-agent/credits";
import type { AgentEvent } from "@/lib/create-agent/events";

function card(patch: Partial<WorkspaceCard> & { id: string }): WorkspaceCard {
  return {
    number: 0,
    type: "basic",
    front: null,
    back: null,
    cloze_text: null,
    extra: null,
    tags: [],
    source_id: "src-1",
    source_ref: null,
    source_quote: null,
    created_at: "2026-11-27T10:00:00Z",
    sort_order: 0,
    ...patch,
  };
}

function deck(): DeckSnapshot {
  const cards = orderCards([
    card({ id: "a", front: "What does glycolysis produce?", back: "Two pyruvate and 2 ATP.", tags: ["Glycolysis"], sort_order: 0, created_at: "2026-11-26T10:00:00Z" }),
    card({ id: "b", front: "Where does the **Krebs cycle** happen?", back: "The mitochondrial matrix.", tags: ["Krebs"], sort_order: 1, created_at: "2026-11-26T10:00:00Z" }),
    card({ id: "c", type: "cloze", cloze_text: "ATP synthase is driven by the {{c1::proton gradient}}.", sort_order: 0, created_at: "2026-11-27T09:00:00Z", source_id: "src-2" }),
  ]);
  renumber(cards);
  return {
    deckId: "deck-1",
    deckName: "Cell respiration",
    cards,
    sources: [
      { id: "src-1", title: "Ch4.pdf", type: "pdf", cardCount: 2 },
      { id: "src-2", title: "Lecture 5", type: "pptx", cardCount: 1 },
    ],
    styleGuide: "",
    detailLevel: "medium",
  };
}

/** A Supabase stand-in for card updates: echoes the update back as the saved row. */
function updatingClient() {
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const from = vi.fn(() => {
    let patch: Record<string, unknown> = {};
    let id = "";
    const builder = {
      update: (value: Record<string, unknown>) => {
        patch = value;
        return builder;
      },
      eq: (_col: string, value: string) => {
        id = value;
        return builder;
      },
      select: () => builder,
      single: async () => {
        updates.push({ id, patch });
        return { data: { id, ...patch }, error: null };
      },
    };
    return builder;
  });
  return { client: { from } as unknown as SupabaseClient, updates };
}

function workspace(
  client: SupabaseClient = {} as SupabaseClient,
  view = {},
  options: { message?: string; writer?: AgentWriter } = {},
) {
  const events: AgentEvent[] = [];
  const snapshot = deck();
  const ws = new DeckWorkspace(client, snapshot, (event) => events.push(event), view, options);
  return { ws, events, snapshot };
}

/** A card writer stand-in that records credit holds. */
function fakeWriter(overrides: Partial<AgentWriter> = {}) {
  const charges: Array<{ reserved: number; settled?: number; released?: boolean }> = [];
  const writer: AgentWriter = {
    level: "medium",
    write: async () => ({ cards: [], model: { provider: "openai", model: "test" }, tokenUsage: 0 }),
    rewrite: async ({ cards }) => ({
      cards: cards.map((card) => ({ ...card, back: card.back ? `${card.back} (revised)` : card.back })),
      model: { provider: "openai", model: "test" },
      tokenUsage: 0,
    }),
    audit: async ({ cards }) => ({
      cards: cards.map((card) => ({ ref: card.ref, issues: [], fix: null })),
      model: { provider: "openai", model: "test" },
      tokenUsage: 0,
    }),
    reserve: async (credits) => {
      const entry: { reserved: number; settled?: number; released?: boolean } = { reserved: credits };
      charges.push(entry);
      return {
        settle: async (n) => void (entry.settled = n),
        release: async () => void (entry.released = true),
      };
    },
    ...overrides,
  };
  return { writer, charges };
}

describe("card order and numbers", () => {
  it("numbers cards newest first, then in deck order", () => {
    const { snapshot } = workspace();
    expect(snapshot.cards.map((c) => [c.number, c.id])).toEqual([
      [1, "c"],
      [2, "a"],
      [3, "b"],
    ]);
  });
});

describe("loadDeckSnapshot", () => {
  it("shows cards under an unlisted source (hand-written, topic, import) as having none", async () => {
    const results: Record<string, unknown[]> = {
      cards: [
        { id: "a", type: "basic", front: "Q1", back: "A1", tags: [], created_at: "2026-11-27T10:00:00Z", sort_order: 0, generation_jobs: { source_id: "pdf" } },
        { id: "b", type: "basic", front: "Q2", back: "A2", tags: [], created_at: "2026-11-28T10:00:00Z", sort_order: 0, generation_jobs: { source_id: "hand" } },
      ],
      sources: [{ id: "pdf", type: "pdf", title: "Ch4.pdf" }],
    };
    const client = {
      from: (table: string) => {
        const builder: Record<string, unknown> = {};
        for (const method of ["select", "eq", "not", "or", "order", "range"]) builder[method] = () => builder;
        builder.then = (resolve: (value: unknown) => void) => resolve({ data: results[table], error: null });
        return builder;
      },
    } as unknown as SupabaseClient;
    const snapshot = await loadDeckSnapshot(client, { id: "deck-1", name: "Deck" });
    expect(snapshot.cards.map((c) => [c.id, c.source_id])).toEqual([
      ["b", null],
      ["a", "pdf"],
    ]);
    expect(snapshot.sources).toEqual([{ id: "pdf", type: "pdf", title: "Ch4.pdf", cardCount: 1 }]);
  });

  it("leaves out cards the page has already removed, so numbers match the list", async () => {
    const results: Record<string, unknown[]> = {
      cards: [
        { id: "a", type: "basic", front: "Q1", back: "A1", tags: [], created_at: "2026-11-27T10:00:00Z", sort_order: 0, generation_jobs: { source_id: "pdf" } },
        { id: "b", type: "basic", front: "Q2", back: "A2", tags: [], created_at: "2026-11-28T10:00:00Z", sort_order: 0, generation_jobs: { source_id: "pdf" } },
      ],
      sources: [{ id: "pdf", type: "pdf", title: "Ch4.pdf" }],
    };
    const client = {
      from: (table: string) => {
        const builder: Record<string, unknown> = {};
        for (const method of ["select", "eq", "not", "or", "order", "range"]) builder[method] = () => builder;
        builder.then = (resolve: (value: unknown) => void) => resolve({ data: results[table], error: null });
        return builder;
      },
    } as unknown as SupabaseClient;
    const snapshot = await loadDeckSnapshot(client, { id: "deck-1", name: "Deck" }, ["b"]);
    expect(snapshot.cards.map((c) => [c.number, c.id])).toEqual([[1, "a"]]);
    expect(snapshot.sources[0].cardCount).toBe(1);
  });
});

describe("filterCards", () => {
  it("ranks cards with every search word first and ignores formatting", () => {
    const { snapshot } = workspace();
    expect(filterCards(snapshot.cards, { query: "krebs cycle" }).map((c) => c.id)).toEqual(["b"]);
    expect(filterCards(snapshot.cards, { query: "proton gradient" }).map((c) => c.id)).toEqual(["c"]);
  });

  it("combines source, tag and number filters", () => {
    const { snapshot } = workspace();
    expect(filterCards(snapshot.cards, { source_id: "src-1" }).map((c) => c.id)).toEqual(["a", "b"]);
    expect(filterCards(snapshot.cards, { tag: "glycolysis" }).map((c) => c.id)).toEqual(["a"]);
    expect(filterCards(snapshot.cards, { numbers: [1, 3] }).map((c) => c.id)).toEqual(["c", "b"]);
    expect(filterCards(snapshot.cards, { untagged: true }).map((c) => c.id)).toEqual(["c"]);
  });
});

describe("resolveCards", () => {
  it("finds cards by id or number and reports the rest", () => {
    const { snapshot } = workspace();
    const { found, missing } = resolveCards(snapshot.cards, { ids: ["a", "nope"], numbers: [1, 9] });
    expect(found.map((c) => c.id)).toEqual(["a", "c"]);
    expect(missing).toEqual(["nope", "#9"]);
  });
});

describe("describeContext", () => {
  it("names the open card, the selection and the source being read", () => {
    const { snapshot } = workspace();
    const text = describeContext(snapshot, { openCardId: "b", selectedIds: ["a", "c"], readingSourceId: "src-2" });
    expect(text).toContain("Deck: Cell respiration (3 cards)");
    expect(text).toContain('Open in the side panel ("this card"): card 3 [b]');
    expect(text).toContain("Selected in the list: 2 cards: 2 [a], 1 [c]");
    expect(text).toContain("Reading in the left pane: Lecture 5 [src-2]");
  });

  it("says when a search narrows the list, where the person sees no card numbers", () => {
    const { snapshot } = workspace();
    const narrowed = describeContext(snapshot, { search: " krebs " });
    expect(narrowed).toContain("The list shows only cards matching their search for “krebs”");
    expect(narrowed).toContain("the person sees no card numbers");
    expect(describeContext(snapshot, { showingNew: true })).toContain("the person sees no card numbers");
    expect(describeContext(snapshot, {})).not.toContain("no card numbers");
  });

  it("gives the whole count of a Select all, and the tag and state filters", () => {
    const { snapshot } = workspace();
    const text = describeContext(snapshot, {
      selectedIds: ["a"],
      selectedCount: 1200,
      selectedAll: true,
      tag: "Krebs",
      state: "suspended",
    });
    expect(text).toContain("Selected in the list: every card it shows (1200 cards), e.g. 2 [a], …");
    expect(text).toContain("The list shows only cards tagged “Krebs” (or a subtag of it)");
    expect(text).toContain("The list shows only suspended cards");
    expect(text).toContain("the person sees no card numbers");
  });
});

describe("findPassages", () => {
  it("returns merged windows around the query words", () => {
    const text = `${"x".repeat(2000)} the proton gradient drives ATP synthase ${"y".repeat(2000)}`;
    const passages = findPassages(text, "proton gradient", 50);
    expect(passages).toHaveLength(1);
    expect(passages[0]).toContain("proton gradient drives");
  });
});

describe("DeckWorkspace tools", () => {
  it("lists matching cards with numbers and previews", async () => {
    const { ws } = workspace();
    const result = await ws.execute("find_cards", { query: "glycolysis" });
    expect(result.content).toContain("1 card matches");
    expect(result.content).toContain("#2 [a] basic · tags: Glycolysis · source: Ch4.pdf");
  });

  it("rejects invalid input instead of guessing", async () => {
    const { ws } = workspace();
    const result = await ws.execute("get_cards", {});
    expect(result.isError).toBe(true);
  });

  it("saves edits, reports them by number and emits the before state", async () => {
    const { client, updates } = updatingClient();
    const { ws, events } = workspace(client, {}, { message: "change card 2's answer to: 2 pyruvate, 2 ATP, 2 NADH" });
    const result = await ws.execute("edit_cards", { edits: [{ id: "a", back: "2 pyruvate, 2 ATP, 2 NADH." }] });
    expect(result.content).toContain("Saved 1 card: 2.");
    expect(updates[0]).toMatchObject({ id: "a", patch: { back: "2 pyruvate, 2 ATP, 2 NADH.", user_edited: true } });
    const edited = events.find((e) => e.type === "edited");
    expect(edited).toMatchObject({ before: [{ id: "a", back: "Two pyruvate and 2 ATP." }] });
    expect(ws.changedCount()).toBe(1);
  });

  it("refuses a cloze edit that drops every deletion", async () => {
    const { client, updates } = updatingClient();
    const { ws } = workspace(client);
    const result = await ws.execute("edit_cards", { edits: [{ id: "c", cloze_text: "No deletions here." }] });
    expect(result.isError).toBe(true);
    expect(updates).toHaveLength(0);
  });

  it("reports an edit that changes nothing as unchanged, not rejected", async () => {
    const { client, updates } = updatingClient();
    const { ws } = workspace(client, {}, { message: "set card 2's tags to Glycolysis" });
    const result = await ws.execute("edit_cards", {
      edits: [{ id: "a", back: "Two pyruvate and 2 ATP.", tags: ["Glycolysis"] }],
    });
    expect(result.isError).toBeFalsy();
    expect(result.content).toBe("No change needed on: 2.");
    expect(updates).toHaveLength(0);
  });

  it("deletes by number too", async () => {
    const { ws, events } = workspace();
    await ws.execute("delete_cards", { numbers: [3] });
    expect(events).toContainEqual({ type: "deleted", ids: ["b"] });
  });

  it("finds cards by their short id", () => {
    const cards = orderCards([card({ id: "a1b2c3d4-0000-4000-8000-000000000001" }), card({ id: "ffee0011-0000-4000-8000-000000000003" })]);
    expect(filterCards(cards, { ids: ["ffee0011"] }).map((c) => c.id)).toEqual(["ffee0011-0000-4000-8000-000000000003"]);
  });

  it("hands deletions to the page and renumbers what's left", async () => {
    const { ws, events, snapshot } = workspace();
    const result = await ws.execute("delete_cards", { ids: ["c"] });
    expect(result.content).toContain("Deleted cards 1");
    expect(events).toContainEqual({ type: "deleted", ids: ["c"] });
    expect(snapshot.cards.map((c) => [c.number, c.id])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });

  it("starts one generation run, from the source being read by default", async () => {
    const { ws, events } = workspace({} as SupabaseClient, { readingSourceId: "src-2" });
    const first = await ws.execute("generate_cards", { instructions: "Cover the electron transport chain" });
    expect(first.content).toContain("from Lecture 5");
    expect(events).toContainEqual({ type: "generate", instructions: "Cover the electron transport chain", sourceIds: ["src-2"] });
    const second = await ws.execute("generate_cards", { instructions: "More" });
    expect(second.isError).toBe(true);
  });

  it("labels each step for the chat", () => {
    const { ws } = workspace();
    expect(ws.stepLabel("find_cards", { query: "Krebs cycle" })).toBe("Looking for cards about “Krebs cycle”");
    expect(ws.stepLabel("edit_cards", { edits: [{}, {}] })).toBe("Editing 2 cards");
  });
});

describe("short ids", () => {
  it("shows 8 characters and resolves a unique prefix back to the card", () => {
    const cards = [
      card({ id: "a1b2c3d4-0000-4000-8000-000000000001" }),
      card({ id: "a1b2c3d4-0000-4000-8000-000000000002" }),
      card({ id: "ffee0011-0000-4000-8000-000000000003" }),
    ];
    expect(shortId(cards[2].id)).toBe("ffee0011");
    expect(cardById(cards, "ffee0011")?.id).toBe(cards[2].id);
    expect(cardById(cards, "a1b2c3d4")).toBeUndefined(); // ambiguous
    expect(cardById(cards, "ffe")).toBeUndefined(); // too short
    expect(cardById(cards, cards[0].id)?.id).toBe(cards[0].id);
  });
});

describe("retag", () => {
  it("adds missing tags and removes named ones, ignoring case", () => {
    expect(retag(["Krebs", "Review"], ["krebs", "Exam"], ["REVIEW"])).toEqual(["Krebs", "Exam"]);
  });
});

describe("tag_cards", () => {
  it("changes only the named tags, skips cards already tagged and emits the before state", async () => {
    const { client, updates } = updatingClient();
    const { ws, events } = workspace(client);
    const result = await ws.execute("tag_cards", { numbers: [2, 3], add: ["krebs"] });
    expect(updates).toEqual([{ id: "a", patch: expect.objectContaining({ tags: ["Glycolysis", "krebs"] }) }]);
    expect(result.content).toContain("Retagged 1 card: 2.");
    expect(result.content).toContain("Already tagged that way: 3.");
    expect(events.find((e) => e.type === "edited")).toMatchObject({ before: [{ id: "a", tags: ["Glycolysis"] }] });
  });

  it("needs cards and tags", async () => {
    const { ws } = workspace();
    expect((await ws.execute("tag_cards", { numbers: [1] })).isError).toBe(true);
    expect((await ws.execute("tag_cards", { add: ["x"] })).isError).toBe(true);
  });
});

describe("text the person gave", () => {
  it("matches word for word, ignoring case, punctuation and formatting", () => {
    expect(isDictated("**Correlation** isn't causation.", "change it to 'correlation isn't causation'")).toBe(true);
    expect(isDictated("The {{c1::hippocampus}} forms memories", "add a cloze: the hippocampus forms memories")).toBe(true);
    expect(isDictated("Correlation does not imply causation.", "make card 6 shorter")).toBe(false);
    expect(isDictated("cat", "concatenate")).toBe(false);
  });

  it("stops edit_cards and add_cards from saving text the assistant wrote itself", async () => {
    const { client, updates } = updatingClient();
    const { ws } = workspace(client, {}, { message: "make card 2 shorter" });
    const edit = await ws.execute("edit_cards", { edits: [{ id: "a", back: "2 pyruvate." }] });
    expect(edit.isError).toBe(true);
    expect(edit.content).toContain("use rewrite_cards");
    expect(updates).toHaveLength(0);
    const add = await ws.execute("add_cards", { cards: [{ type: "basic", front: "What is ATP?", back: "Energy currency." }] });
    expect(add.isError).toBe(true);
    expect(add.content).toContain("use write_cards");
  });

  it("still lets edit_cards change tags alone", async () => {
    const { client, updates } = updatingClient();
    const { ws } = workspace(client, {}, { message: "replace card 2's tags" });
    await ws.execute("edit_cards", { edits: [{ id: "a", front: "What does glycolysis produce?", tags: ["Energy"] }] });
    expect(updates[0]).toMatchObject({ id: "a", patch: { tags: ["Energy"] } });
  });
});

describe("rewrite_cards", () => {
  it("has the writer revise cards, saves them and charges per card rewritten", async () => {
    const { client, updates } = updatingClient();
    const { writer, charges } = fakeWriter();
    const { ws, events } = workspace(client, {}, { writer });
    const result = await ws.execute("rewrite_cards", { numbers: [2, 3], instructions: "Add a note" });
    expect(updates.map((u) => u.id)).toEqual(["a", "b"]);
    expect(charges).toEqual([{ reserved: rewriteCredits(2, "medium"), settled: rewriteCredits(2, "medium") }]);
    expect(ws.writerCredits).toBe(rewriteCredits(2, "medium"));
    expect(ws.feeChangedCount()).toBe(0);
    expect(result.content).toContain("Rewrote 2 cards");
    expect(events.some((e) => e.type === "edited")).toBe(true);
  });

  it("reports cards the writer returned as they were as unchanged, and charges only for the rest", async () => {
    const { client, updates } = updatingClient();
    // The stand-in writer only touches a back, so the cloze card (1) comes back as it was.
    const { writer, charges } = fakeWriter();
    const { ws } = workspace(client, {}, { writer });
    const result = await ws.execute("rewrite_cards", { numbers: [1, 2], instructions: "Fix typos only" });
    expect(updates.map((u) => u.id)).toEqual(["a"]);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain("Rewrote 1 card");
    expect(result.content).toContain("Left as they were: 1.");
    expect(result.content).not.toContain("broke the card");
    expect(charges).toEqual([{ reserved: rewriteCredits(2, "medium"), settled: rewriteCredits(1, "medium") }]);
  });

  it("still reports a rewrite that breaks a card", async () => {
    const { writer, charges } = fakeWriter({
      rewrite: async ({ cards }) => ({
        cards: cards.map((card) => ({ ...card, cloze_text: "No deletions left." })),
        model: { provider: "openai", model: "test" },
        tokenUsage: 0,
      }),
    });
    const { ws } = workspace(updatingClient().client, {}, { writer });
    const result = await ws.execute("rewrite_cards", { numbers: [1], instructions: "Simplify" });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("card 1: the rewrite broke the card");
    expect(charges[0]).toMatchObject({ released: true });
  });

  it("releases the hold when the writer fails", async () => {
    const { writer, charges } = fakeWriter({
      rewrite: async () => ({ cards: [], model: { provider: "openai", model: "test" }, tokenUsage: 0, error: "timeout" }),
    });
    const { ws } = workspace(updatingClient().client, {}, { writer });
    const result = await ws.execute("rewrite_cards", { numbers: [2], instructions: "Shorten" });
    expect(result.isError).toBe(true);
    expect(charges[0]).toMatchObject({ released: true });
    expect(ws.writerCredits).toBe(0);
  });

  it("explains when the person reached their usage limit instead of writing", async () => {
    const { writer } = fakeWriter({ reserve: async () => { throw new Error("You've reached your usage limit. It resets on Jan 1."); } });
    const rewrite = vi.fn(writer.rewrite);
    const { ws } = workspace(updatingClient().client, {}, { writer: { ...writer, rewrite } });
    const result = await ws.execute("rewrite_cards", { numbers: [2], instructions: "Shorten" });
    expect(result.content).toContain("Not done at Medium quality: You've reached your usage limit. It resets on Jan 1.");
    expect(result.content).not.toMatch(/credit/i);
    expect(rewrite).not.toHaveBeenCalled();
  });
});

describe("writer pricing", () => {
  it("charges the quality level's per-card rate, and half for rewrites", () => {
    expect(writeCredits(3, "low")).toBe(1);
    expect(writeCredits(3, "medium")).toBe(3);
    expect(writeCredits(3, "high")).toBe(6);
    expect(rewriteCredits(3, "medium")).toBe(2);
    expect(rewriteCredits(3, "high")).toBe(3);
    expect(rewriteCredits(0, "high")).toBe(0);
  });
});

describe("agentTurnCredits", () => {
  it("charges two per message plus one per 10 changed cards, up to the hold", () => {
    expect(agentTurnCredits(0)).toBe(2);
    expect(agentTurnCredits(1)).toBe(3);
    expect(agentTurnCredits(10)).toBe(3);
    expect(agentTurnCredits(11)).toBe(4);
    expect(agentTurnCredits(21)).toBe(5);
    expect(agentTurnCredits(200)).toBe(5);
  });
});
