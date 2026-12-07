import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TextChunk } from "@deephaus/shared";
import {
  DeckWorkspace,
  cleanSuggestions,
  describeContext,
  orderCards,
  questionKey,
  renumber,
  writeBatches,
  type AgentWriter,
  type DeckSnapshot,
  type WorkspaceCard,
} from "@/lib/create-agent/deck-workspace";
import { auditCredits, writeCredits } from "@/lib/create-agent/credits";
import { chunkHeading, outlineSections, OUTLINE_MAX_SECTIONS } from "@/lib/create-agent/outline";
import { formatSegmentLabel, webSourceUrl } from "@/lib/sources/chunks";
import type { AgentEvent } from "@/lib/create-agent/events";
import { buildWriteCardsUser, type WrittenCard } from "@deephaus/llm";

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

function deck(patch: Partial<DeckSnapshot> = {}): DeckSnapshot {
  const cards = orderCards([
    card({ id: "aaaaaaaa-1", front: "What does glycolysis produce?", back: "Two pyruvate and 2 ATP.", sort_order: 0 }),
    card({ id: "bbbbbbbb-2", front: "Where does the Krebs cycle happen?", back: "The mitochondrial matrix.", sort_order: 1 }),
  ]);
  renumber(cards);
  return {
    deckId: "deck-1",
    deckName: "Cell respiration",
    cards,
    sources: [{ id: "src-1", title: "Ch4.pdf", type: "pdf", cardCount: 2 }],
    styleGuide: "",
    detailLevel: "medium",
    ...patch,
  };
}

/** A written card with the fields the writer always fills. */
function written(patch: Partial<WrittenCard> & Pick<WrittenCard, "type">): WrittenCard {
  return { front: null, back: null, cloze_text: null, extra: null, tags: [], one_by_one: false, ...patch };
}

type Charge = { kind: string; reserved: number; settled?: number; released?: boolean };

function fakeWriter(overrides: Partial<AgentWriter> = {}) {
  const charges: Charge[] = [];
  const writer: AgentWriter = {
    level: "medium",
    write: async () => ({ cards: [], model: { provider: "openai", model: "test" }, tokenUsage: 0 }),
    rewrite: async ({ cards }) => ({ cards, model: { provider: "openai", model: "test" }, tokenUsage: 0 }),
    audit: async ({ cards }) => ({
      cards: cards.map((c) => ({ ref: c.ref, issues: [], fix: null })),
      model: { provider: "openai", model: "test" },
      tokenUsage: 0,
    }),
    reserve: async (credits, kind) => {
      const entry: Charge = { kind, reserved: credits };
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

function workspace(options: { client?: SupabaseClient; view?: object; writer?: AgentWriter; snapshot?: DeckSnapshot } = {}) {
  const events: AgentEvent[] = [];
  const snapshot = options.snapshot ?? deck();
  const ws = new DeckWorkspace(options.client ?? ({} as SupabaseClient), snapshot, (event) => events.push(event), options.view ?? {}, {
    writer: options.writer,
  });
  return { ws, events, snapshot };
}

/** Stands in for saving cards: echoes what it was given as saved rows. */
function stubInsert(ws: DeckWorkspace) {
  const saved: Array<Record<string, unknown>> = [];
  vi.spyOn(ws as unknown as { insert: (rows: unknown[]) => Promise<unknown> }, "insert").mockImplementation(async (rows) => {
    const out = (rows as Array<Record<string, unknown>>).map((row, index) =>
      card({ id: `new-${saved.length + index}`, ...(row as Partial<WorkspaceCard>), number: index + 1 }),
    );
    saved.push(...(rows as Array<Record<string, unknown>>));
    return out;
  });
  return saved;
}

describe("writeBatches", () => {
  it("keeps a small write in one batch", () => {
    expect(writeBatches(15)).toEqual([{ count: 15, subtopic: null }]);
  });

  it("spreads a large write evenly over its subtopics", () => {
    expect(writeBatches(100, ["a", "b", "c", "d"]).map((b) => b.count)).toEqual([25, 25, 25, 25]);
    expect(writeBatches(31, ["a", "b"]).map((b) => b.count)).toEqual([16, 15]);
  });

  it("drops subtopics past the card count", () => {
    expect(writeBatches(2, ["a", "b", "c"])).toEqual([
      { count: 1, subtopic: "a" },
      { count: 1, subtopic: "b" },
    ]);
  });
});

describe("questionKey", () => {
  it("matches the same question despite formatting and case", () => {
    expect(questionKey({ type: "basic", front: "Where does the **Krebs cycle** happen?" })).toBe(
      questionKey({ type: "basic", front: "where does the krebs cycle happen" }),
    );
  });
});

describe("cleanSuggestions", () => {
  it("trims, drops repeats ignoring case, clips long ones and keeps three", () => {
    const out = cleanSuggestions(["  Make 20 more ", "make 20 more", "Check these cards", "x".repeat(80), "A fourth"]);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe("Make 20 more");
    expect(out[2]!.length).toBeLessThanOrEqual(48);
  });
});

describe("describeContext", () => {
  it("tells the agent about a brand-new deck, the style guide and a quoted passage", () => {
    const text = describeContext(deck({ styleGuide: "British spelling" }), {
      newDeck: true,
      selection: { sourceId: "src-1", text: "ATP synthase is driven by the proton gradient." },
    });
    expect(text).toContain("just made for this message");
    expect(text).toContain("British spelling");
    expect(text).toContain("selected this passage in Ch4.pdf");
    expect(text).toContain("proton gradient");
  });

  it("says when there's no style guide yet", () => {
    expect(describeContext(deck(), {})).toContain("Style guide: none yet");
  });

  it("names the card types chosen in the deck's settings", () => {
    expect(describeContext(deck({ cardTypes: ["cloze"] }), {})).toContain("cloze (fill in the blank) only");
    expect(describeContext(deck({ cardTypes: ["basic", "cloze"] }), {})).toContain("a mix");
    expect(describeContext(deck(), {})).not.toContain("Card types chosen");
  });
});

describe("buildWriteCardsUser", () => {
  const base = { deckName: "Vietnam War", instructions: "Cards on the causes", count: 5 };

  it("tells the writer the deck's card types", () => {
    expect(buildWriteCardsUser({ ...base, cardTypes: ["cloze"] })).toContain("cloze only. Write every card as a cloze card.");
    expect(buildWriteCardsUser({ ...base, cardTypes: ["basic"] })).toContain("basic only");
    expect(buildWriteCardsUser({ ...base, cardTypes: ["basic", "cloze"] })).toContain("a mix of basic and cloze");
  });

  it("leaves the type to the request when the deck sets none", () => {
    expect(buildWriteCardsUser(base)).not.toContain("Card types for this deck");
  });
});

describe("write_cards", () => {
  it("asks for subtopics past one batch", async () => {
    const { writer } = fakeWriter();
    const { ws } = workspace({ writer });
    const result = await ws.execute("write_cards", { instructions: "Krebs cycle", count: 100 });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("subtopics");
  });

  it("writes 100 cards as parallel subtopic batches, drops repeats and charges for what was saved", async () => {
    const calls: Array<{ count: number; instructions: string }> = [];
    let n = 0;
    const { writer, charges } = fakeWriter({
      write: async ({ count, instructions }) => {
        calls.push({ count, instructions });
        const cards = Array.from({ length: count }, () => written({ type: "basic", front: `Question ${n++}?`, back: "Answer." }));
        // Every batch also repeats a card the deck already has.
        cards.push(written({ type: "basic", front: "What does glycolysis produce?", back: "Pyruvate." }));
        return { cards, model: { provider: "openai", model: "test" }, tokenUsage: 0 };
      },
    });
    const { ws } = workspace({ writer });
    const saved = stubInsert(ws);
    const result = await ws.execute("write_cards", {
      instructions: "The Krebs cycle",
      count: 100,
      subtopics: ["Steps", "Enzymes", "Regulation", "Yield"],
    });
    expect(result.isError).toBeFalsy();
    expect(calls.map((c) => c.count)).toEqual([25, 25, 25, 25]);
    expect(calls[0]!.instructions).toContain("This batch covers only: Steps");
    expect(calls[0]!.instructions).toContain("Enzymes");
    expect(saved).toHaveLength(100);
    expect(result.content).toContain("Wrote 100 cards");
    expect(result.content).toContain("A sample of them");
    expect(charges[0]).toMatchObject({ kind: "write", reserved: writeCredits(100, "medium"), settled: writeCredits(100, "medium") });
  });

  it("refuses web pages its own searches didn't return", async () => {
    const { writer } = fakeWriter();
    const { ws } = workspace({ writer });
    const result = await ws.execute(
      "write_cards",
      { instructions: "Latest guideline", count: 3, web_sources: [{ url: "https://made-up.example/page", title: "Made up" }] },
      { webResults: [{ url: "https://www.nice.org.uk/guidance/ng1", title: "NICE" }] },
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain("Search first");
  });

  it("links researched cards to the page their facts came from", async () => {
    let given: unknown;
    const { writer } = fakeWriter({
      write: async (input) => {
        given = input.webSources;
        return {
          cards: [
            written({ type: "basic", front: "First-line drug?", back: "Drug A.", source_url: "https://www.nice.org.uk/guidance/ng1" }),
            written({ type: "basic", front: "Second-line drug?", back: "Drug B." }),
          ],
          model: { provider: "openai", model: "test" },
          tokenUsage: 0,
        };
      },
    });
    const { ws } = workspace({ writer });
    const saved = stubInsert(ws);
    const result = await ws.execute(
      "write_cards",
      { instructions: "Hypertension guideline", count: 2, web_sources: [{ url: "https://www.nice.org.uk/guidance/ng1", title: "" }] },
      { webResults: [{ url: "https://www.nice.org.uk/guidance/ng1", title: "NICE NG1" }] },
    );
    expect(result.isError).toBeFalsy();
    expect(given).toEqual([{ url: "https://www.nice.org.uk/guidance/ng1", title: "NICE NG1" }]);
    expect(saved[0]!.source_ref).toBe("Web::https://www.nice.org.uk/guidance/ng1");
    expect(saved[1]!.source_ref).toBeNull();
    expect(result.content).toContain("1 of them link to the web page");
  });

  it("writes from the quoted passage and keeps it as the cards' evidence", async () => {
    let source: unknown;
    const { writer } = fakeWriter({
      write: async (input) => {
        source = input.source;
        return { cards: [written({ type: "basic", front: "What drives ATP synthase?", back: "The proton gradient." })], model: { provider: "openai", model: "test" }, tokenUsage: 0 };
      },
    });
    const passage = "ATP synthase is driven by the proton gradient across the inner membrane.";
    const { ws } = workspace({ writer, view: { selection: { sourceId: "src-1", text: passage } } });
    const saved = stubInsert(ws);
    const result = await ws.execute("write_cards", { instructions: "Cards from this", count: 1, from_selection: true });
    expect(result.isError).toBeFalsy();
    expect(source).toEqual({ title: "Ch4.pdf", text: passage });
    expect(saved[0]).toMatchObject({ source_id: "src-1", source_quote: passage });
  });

  it("says so when there's no passage to write from", async () => {
    const { writer } = fakeWriter();
    const { ws } = workspace({ writer });
    const result = await ws.execute("write_cards", { instructions: "Cards from this", count: 1, from_selection: true });
    expect(result.isError).toBe(true);
  });
});

describe("audit_cards", () => {
  it("reports problems by card with the fix, and charges the audit rate for cards checked", async () => {
    let focus: string | undefined;
    const { writer, charges } = fakeWriter({
      audit: async (input) => {
        focus = input.focus;
        return {
          cards: input.cards.map((c, i) =>
            i === 0 ? { ref: c.ref, issues: [{ kind: "list" as const, note: "Asks for a list" }], fix: "Split into two cards" } : { ref: c.ref, issues: [], fix: null },
          ),
          model: { provider: "openai", model: "test" },
          tokenUsage: 0,
        };
      },
    });
    const { ws } = workspace({ writer });
    const result = await ws.execute("audit_cards", { all: true, focus: "lists" });
    expect(result.isError).toBeFalsy();
    expect(focus).toBe("lists");
    expect(result.content).toContain("Checked 2 cards: 1 passed, 1 has problems");
    expect(result.content).toContain("list: Asks for a list");
    expect(result.content).toContain("Fix: Split into two cards");
    expect(charges[0]).toMatchObject({ kind: "audit", settled: auditCredits(2, "medium") });
  });

  it("needs cards or all", async () => {
    const { writer } = fakeWriter();
    const { ws } = workspace({ writer });
    expect((await ws.execute("audit_cards", {})).isError).toBe(true);
  });
});

describe("find_struggling_cards", () => {
  function reviewsClient(rows: unknown[]) {
    const builder = {
      select: () => builder,
      in: () => builder,
      gt: async () => ({ data: rows, error: null }),
    };
    return { from: () => builder } as unknown as SupabaseClient;
  }

  it("lists forgotten and hard cards, hardest first", async () => {
    const client = reviewsClient([
      { card_id: "aaaaaaaa-1", reps: 8, lapses: 1, difficulty: 6, state: 2, last_review: null },
      { card_id: "bbbbbbbb-2", reps: 9, lapses: 4, difficulty: 8.5, state: 3, last_review: null },
    ]);
    const { ws } = workspace({ client });
    const result = await ws.execute("find_struggling_cards", {});
    expect(result.content).toContain("2 cards they struggle with most (of 2 reviewed)");
    expect(result.content.indexOf("Krebs")).toBeLessThan(result.content.indexOf("glycolysis"));
    expect(result.content).toContain("Forgotten 4 times in 9 reviews");
    expect(result.content).toContain("relearning now");
  });

  it("says when there's no review history", async () => {
    const { ws } = workspace({ client: reviewsClient([]) });
    expect((await ws.execute("find_struggling_cards", {})).content).toContain("hasn't reviewed");
  });
});

describe("deck name, style guide and replies", () => {
  it("renames the deck and tells the page", async () => {
    const updates: unknown[] = [];
    const builder = {
      update: (value: unknown) => {
        updates.push(value);
        return builder;
      },
      eq: async () => ({ error: null }),
    };
    const { ws, events, snapshot } = workspace({ client: { from: () => builder } as unknown as SupabaseClient });
    const result = await ws.execute("rename_deck", { name: "  Krebs   cycle " });
    expect(result.isError).toBeFalsy();
    expect(snapshot.deckName).toBe("Krebs cycle");
    expect(updates[0]).toMatchObject({ name: "Krebs cycle", deck_name: "Krebs cycle" });
    expect(events).toContainEqual({ type: "renamed", name: "Krebs cycle" });
  });

  it("saves the style guide into the deck's settings without losing the rest", async () => {
    let saved: Record<string, unknown> | null = null;
    const client = {
      from: () => {
        const builder = {
          select: () => builder,
          eq: () => builder,
          single: async () => ({ data: { settings: { detailLevel: "high" } }, error: null }),
          update: (value: { settings: Record<string, unknown> }) => {
            saved = value.settings;
            return { eq: async () => ({ error: null }) };
          },
        };
        return builder;
      },
    } as unknown as SupabaseClient;
    const { ws, events, snapshot } = workspace({ client });
    const result = await ws.execute("set_style_guide", { style_guide: "Answers under 10 words\n" });
    expect(result.isError).toBeFalsy();
    expect(saved).toEqual({ detailLevel: "high", styleGuide: "Answers under 10 words" });
    expect(snapshot.styleGuide).toBe("Answers under 10 words");
    expect(events).toContainEqual({ type: "style_guide", styleGuide: "Answers under 10 words" });
  });

  it("shows tappable replies", async () => {
    const { ws, events } = workspace();
    await ws.execute("suggest_replies", { replies: ["Make 20 more", "Check them"] });
    expect(events).toContainEqual({ type: "suggestions", replies: ["Make 20 more", "Check them"] });
    expect(ws.stepLabel("suggest_replies", {})).toBe("");
  });
});

describe("outline", () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

  it("finds chapter and markdown headings", () => {
    expect(chunkHeading("Chapter 3 Glycolysis\nThe pathway…")).toBe("Chapter 3 Glycolysis");
    expect(chunkHeading("## The Krebs cycle\nText")).toBe("The Krebs cycle");
    expect(chunkHeading("Just some prose without a heading.")).toBeNull();
  });

  it("splits at headings, folds slivers in and estimates cards per section", () => {
    const chunks: TextChunk[] = [
      { index: 0, sourceRef: "PDF::Page1", text: `Chapter 1 Basics\n${filler(1200)}` },
      { index: 1, sourceRef: "PDF::Page2", text: filler(800) },
      { index: 2, sourceRef: "PDF::Page3", text: `Chapter 2 Glycolysis\n${filler(1000)}` },
      { index: 3, sourceRef: "PDF::Page4", text: `Chapter 3 Tiny\n${filler(50)}` },
    ];
    const sections = outlineSections(chunks, "medium");
    expect(sections.map((s) => s.title)).toEqual(["Chapter 1 Basics", "Chapter 2 Glycolysis"]);
    expect(sections[0]!.chunkIndices).toEqual([0, 1]);
    expect(sections[1]!.chunkIndices).toEqual([2, 3]);
    expect(sections[0]!.where).toBe("Pages 1–2");
    expect(sections[0]!.cards).toBe(10);
  });

  it("titles headingless text by its opening words, not its section numbers", () => {
    const chunks: TextChunk[] = [
      { index: 0, sourceRef: "Text::Section1", text: `Overview of the citric acid cycle\n${filler(600)}` },
      { index: 1, sourceRef: "Text::Section2", text: filler(600) },
      { index: 2, sourceRef: "Text::Section3", text: `Each turn of the cycle releases two carbon dioxide molecules\n${filler(600)}` },
      { index: 3, sourceRef: "Text::Section4", text: filler(600) },
    ];
    const sections = outlineSections(chunks, "medium");
    expect(sections.map((s) => s.title)).toEqual(["Overview of the citric acid cycle", "Each turn of the cycle releases two…"]);
    expect(sections[0]!.where).not.toBeNull();
  });

  it("falls back to runs of pages and never shows too many sections", () => {
    const chunks: TextChunk[] = Array.from({ length: 60 }, (_, i) => ({ index: i, sourceRef: `PDF::Page${i + 1}`, text: filler(500) }));
    const sections = outlineSections(chunks, "low");
    expect(sections.length).toBeLessThanOrEqual(OUTLINE_MAX_SECTIONS);
    expect(sections.flatMap((s) => s.chunkIndices)).toEqual(chunks.map((c) => c.index));
    expect(sections[0]!.title).toMatch(/^Pages 1–/);
  });
});

describe("web source refs", () => {
  it("reads the page back from a researched card and labels it by site", () => {
    expect(webSourceUrl("Web::https://www.nice.org.uk/guidance/ng1")).toBe("https://www.nice.org.uk/guidance/ng1");
    expect(webSourceUrl("Web::javascript:alert(1)")).toBeNull();
    expect(webSourceUrl("PDF::Page3")).toBeNull();
    expect(formatSegmentLabel("Web::https://www.nice.org.uk/guidance/ng1")).toContain("nice.org.uk");
  });
});
