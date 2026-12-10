import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WrittenCard } from "@deephaus/llm";
import {
  DeckWorkspace,
  describeContext,
  orderCards,
  renumber,
  type AgentWriter,
  type DeckSnapshot,
  type WorkspaceCard,
} from "@/lib/create-agent/deck-workspace";
import { duplicateGroups, findDuplicatePairs } from "@/lib/create-agent/duplicates";
import { matchCasing, replaceInCard, replaceInText } from "@/lib/create-agent/find-replace";
import {
  applyProposals,
  applyRequestSchema,
  auditProposals,
  editProposal,
  removalProposal,
  replaceProposal,
  targetLabel,
} from "@/lib/create-agent/proposals";
import {
  ADD_SOURCE_MAX,
  mergeScanItems,
  scanWindows,
  tagTreeText,
  type AddedSourceResult,
  type AgentAnalyst,
} from "@/lib/create-agent/workspace-tools";
import { classifyCredits, coverageCredits, scanCredits, writeCredits } from "@/lib/create-agent/credits";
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

const ID = {
  a: "11111111-1111-4111-8111-111111111111",
  b: "22222222-2222-4222-8222-222222222222",
  c: "33333333-3333-4333-8333-333333333333",
  d: "44444444-4444-4444-8444-444444444444",
};

function deck(cards?: WorkspaceCard[]): DeckSnapshot {
  const list = orderCards(
    cards ?? [
      card({ id: ID.a, front: "What does glycolysis produce?", back: "Two pyruvate and 2 ATP.", tags: ["Metabolism"], sort_order: 0 }),
      card({ id: ID.b, front: "Where does the Krebs cycle happen?", back: "The mitochondrial matrix.", sort_order: 1 }),
      card({ id: ID.c, front: "What does glycolysis produce", back: "Two pyruvate, 2 ATP and 2 NADH.", sort_order: 2 }),
      card({ id: ID.d, type: "cloze", cloze_text: "The Krebs cycle runs in the {{c1::mitochondrial matrix}}.", sort_order: 3 }),
    ],
  );
  renumber(list);
  return {
    deckId: "deck-1",
    deckName: "Cell respiration",
    cards: list,
    sources: [{ id: "src-1", title: "Ch4.pdf", type: "pdf", cardCount: list.length }],
    styleGuide: "",
    detailLevel: "medium",
  };
}

function written(patch: Partial<WrittenCard> & Pick<WrittenCard, "type">): WrittenCard {
  return { front: null, back: null, cloze_text: null, extra: null, tags: [], one_by_one: false, ...patch };
}

type Charge = { kind: string; reserved: number; settled?: number; released?: boolean };

function fakeWriter() {
  const charges: Charge[] = [];
  const model = { provider: "openai", model: "test" } as const;
  const writer: AgentWriter = {
    level: "medium",
    write: async () => ({ cards: [], model, tokenUsage: 0 }),
    rewrite: async ({ cards }) => ({ cards, model, tokenUsage: 0 }),
    audit: async ({ cards }) => ({ cards: cards.map((c) => ({ ref: c.ref, issues: [], fix: null })), model, tokenUsage: 0 }),
    reserve: async (credits, kind) => {
      const entry: Charge = { kind, reserved: credits };
      charges.push(entry);
      return { settle: async (n) => void (entry.settled = n), release: async () => void (entry.released = true) };
    },
  };
  return { writer, charges };
}

function fakeAnalyst(overrides: Partial<AgentAnalyst> = {}): AgentAnalyst {
  const model = { provider: "openai", model: "test" } as const;
  return {
    scan: async () => ({ items: [], style: "", model, tokenUsage: 0 }),
    coverage: async () => ({ cards: [], model, tokenUsage: 0 }),
    restructure: async () => ({ cards: [], model, tokenUsage: 0 }),
    tagTree: (async () => ({ tags: [], model, tokenUsage: 0 })) as unknown as AgentAnalyst["tagTree"],
    classify: async () => ({ cards: [], model, tokenUsage: 0 }),
    speak: async () => ({ bytes: new Uint8Array([1]), mimeType: "audio/mpeg", free: true }),
    ...overrides,
  };
}

function workspace(
  options: { snapshot?: DeckSnapshot; analyst?: AgentAnalyst; view?: object; client?: SupabaseClient; message?: string; linkText?: string } = {},
) {
  const events: AgentEvent[] = [];
  const snapshot = options.snapshot ?? deck();
  const { writer, charges } = fakeWriter();
  const ws = new DeckWorkspace(options.client ?? ({} as SupabaseClient), snapshot, (event) => events.push(event), options.view ?? {}, {
    writer,
    analyst: options.analyst,
    userId: "user-1",
    ...(options.message ? { message: options.message } : {}),
    ...(options.linkText ? { linkText: options.linkText } : {}),
  });
  return { ws, events, snapshot, charges };
}

describe("finding duplicates", () => {
  const pairsOf = (cards: Array<[string, string, string]>) =>
    findDuplicatePairs(cards.map(([ref, question, answer]) => ({ ref, question, answer })));

  it("matches the same question written twice, and says when the answers disagree", () => {
    const pairs = pairsOf([
      ["a", "What does glycolysis produce?", "Two pyruvate and two ATP"],
      ["b", "what does **glycolysis** produce", "Two pyruvate and two ATP"],
      ["c", "Where does the Krebs cycle happen?", "The matrix"],
      ["d", "Where does the Krebs cycle happen?", "The cytoplasm of the cell"],
    ]);
    expect(pairs).toHaveLength(2);
    expect(pairs.find((pair) => pair.a === "a")).toMatchObject({ b: "b", similarity: 1, answersDiffer: false });
    expect(pairs.find((pair) => pair.a === "c")).toMatchObject({ b: "d", answersDiffer: true });
  });

  it("tells apart questions and answers that differ by one letter or digit", () => {
    expect(pairsOf([
      ["a", "What does vitamin A deficiency cause?", "Night blindness"],
      ["b", "What does vitamin K deficiency cause?", "Bleeding"],
    ])).toEqual([]);
    expect(pairsOf([
      ["a", "How many ATP does glycolysis net per glucose?", "2 ATP"],
      ["b", "How many ATP does glycolysis net per glucose?", "4 ATP"],
    ])).toMatchObject([{ answersDiffer: true }]);
  });

  it("leaves different questions alone", () => {
    expect(pairsOf([
      ["a", "What does glycolysis produce?", "Pyruvate"],
      ["b", "What does the Krebs cycle produce?", "NADH"],
    ])).toEqual([]);
  });

  it("compares one deck against another without pairing a deck with itself", () => {
    const pairs = findDuplicatePairs(
      [
        { ref: "a", question: "What does glycolysis produce?", answer: "Pyruvate" },
        { ref: "b", question: "What does glycolysis produce?", answer: "Pyruvate" },
      ],
      { others: [{ ref: "x", question: "What does glycolysis produce?", answer: "Pyruvate" }] },
    );
    expect(pairs.map((pair) => `${pair.a}-${pair.b}`).sort()).toEqual(["a-x", "b-x"]);
  });

  it("folds chains of pairs into one group", () => {
    const groups = duplicateGroups([
      { a: "a", b: "b", similarity: 1, answersDiffer: false },
      { a: "b", b: "c", similarity: 1, answersDiffer: false },
      { a: "x", b: "y", similarity: 1, answersDiffer: false },
    ]);
    expect(groups.map((group) => [...group].sort())).toEqual([["a", "b", "c"], ["x", "y"]]);
  });
});

describe("find and replace", () => {
  it("replaces whole words only when asked, keeping the found word's capitals", () => {
    expect(replaceInText("ATP and ATPase. atp again.", { find: "atp", replace: "adenosine triphosphate", wholeWord: true })).toEqual({
      text: "ADENOSINE TRIPHOSPHATE and ATPase. adenosine triphosphate again.",
      count: 2,
    });
    expect(replaceInText("ATP and ATPase", { find: "ATP", replace: "X", matchCase: true }).count).toBe(2);
  });

  it("spells out an abbreviation as written", () => {
    expect(replaceInText("DNA is copied.", { find: "DNA", replace: "deoxyribonucleic acid" }).text).toBe(
      "deoxyribonucleic acid is copied.",
    );
  });

  it("copies a capital first letter", () => {
    expect(matchCasing("Heart", "cardiac muscle")).toBe("Cardiac muscle");
    expect(matchCasing("heart", "Cardiac")).toBe("Cardiac");
  });

  it("reports only the fields that change", () => {
    const result = replaceInCard(
      { front: "What is the heart?", back: "A pump.", cloze_text: null, extra: null },
      { find: "heart", replace: "myocardium" },
    );
    expect(result).toEqual({ update: { front: "What is the myocardium?" }, count: 1 });
  });
});

describe("proposals", () => {
  it("names the cards a proposal changes", () => {
    expect(targetLabel([{ number: 12 }])).toBe("Card 12");
    expect(targetLabel([{ number: 9 }, { number: 4 }])).toBe("Cards 4 and 9");
    expect(targetLabel([1, 2, 3, 4, 5, 6].map((number) => ({ number })))).toBe("Cards 1, 2, 3 and 3 more");
  });

  it("makes no edit proposal for a rewrite that changes nothing, and keeps untouched fields as they are", () => {
    const [first] = deck().cards;
    expect(editProposal(first!, { front: first!.front, back: first!.back, cloze_text: null, extra: null })).toBeNull();
    const proposal = editProposal(first!, { front: "What are the net products of glycolysis?", back: null, cloze_text: null, extra: null });
    expect(proposal?.change).toEqual({
      kind: "edit",
      after: { front: "What are the net products of glycolysis?", back: first!.back, cloze_text: null, extra: null },
    });
    expect(proposal?.target).toBe("Card 1");
  });

  it("gives replacement cards the tags of the cards they replace and drops unusable ones", () => {
    const cards = deck().cards;
    const proposal = replaceProposal(
      [cards[0]!],
      [
        written({ type: "basic", front: "How much ATP does glycolysis net?", back: "2 ATP", tags: ["other"] }),
        written({ type: "cloze", cloze_text: "No deletion here" }),
      ],
      { title: "Split into 2 cards" },
    );
    expect(proposal?.change).toMatchObject({ kind: "replace", cards: [{ tags: ["Metabolism"], front: "How much ATP does glycolysis net?" }] });
    expect(replaceProposal([cards[0]!], [written({ type: "basic", front: "Only a front" })], { title: "x" })).toBeNull();
  });

  it("turns a card check into one proposal per fixable card, in card order", () => {
    const cards = deck().cards;
    const byRef = new Map(cards.map((c) => [c.id.slice(0, 8), c]));
    const review = auditProposals(
      [
        {
          ref: cards[1]!.id.slice(0, 8),
          issues: [{ kind: "vague", note: "Says 'happen'" }],
          fix: "Ask where it takes place",
          revised: { front: "In which compartment does the Krebs cycle take place?", back: null, cloze_text: null, extra: null },
        },
        {
          ref: cards[0]!.id.slice(0, 8),
          issues: [{ kind: "multiple_facts", note: "Two products" }],
          fix: "One product per card",
          split: [
            written({ type: "basic", front: "How many pyruvate does glycolysis make?", back: "Two" }),
            written({ type: "basic", front: "How many ATP does glycolysis net?", back: "Two" }),
          ],
        },
        { ref: cards[2]!.id.slice(0, 8), issues: [], fix: null },
      ] as never,
      byRef,
      "Card check",
    );
    expect(review.proposals.map((p) => [p.target, p.change.kind])).toEqual([
      ["Card 1", "replace"],
      ["Card 2", "edit"],
    ]);
    expect(review.proposals[0]!.title).toBe("Split into 2 cards");
  });

  it("accepts what it builds and refuses a malformed request", () => {
    const cards = deck().cards;
    const proposal = removalProposal("delete", [cards[2]!], { title: "Delete the duplicate" });
    expect(applyRequestSchema.safeParse({ proposals: [proposal] }).success).toBe(true);
    expect(applyRequestSchema.safeParse({ proposals: [] }).success).toBe(false);
    expect(applyRequestSchema.safeParse({ proposals: [{ ...proposal, cardIds: ["not-a-uuid"] }] }).success).toBe(false);
  });

  it("applies a delete and fails a proposal whose card has gone, without stopping", async () => {
    const { ws, events, snapshot } = workspace();
    const cards = [...snapshot.cards];
    const gone = removalProposal("delete", [card({ id: "99999999-9999-4999-8999-999999999999", number: 9 })], { title: "Delete" });
    const real = removalProposal("delete", [cards[2]!], { title: "Delete the duplicate" });
    const outcome = await applyProposals(ws, [gone, real]);
    expect(outcome.applied).toEqual([real.id]);
    expect(outcome.failed).toEqual([{ id: gone.id, reason: "That card isn't in the deck any more." }]);
    expect(events).toEqual([{ type: "deleted", ids: [ID.c] }]);
    expect(snapshot.cards.map((c) => c.number)).toEqual([1, 2, 3]);
  });

  it("replaces cards with the accepted new ones, keeping their place in the source", async () => {
    const { ws, events, snapshot } = workspace();
    const first = snapshot.cards[0]!;
    const insert = vi
      .spyOn(ws, "insert")
      .mockImplementation(async (rows) => rows.map((row, index) => card({ id: `new-${index}`, ...(row as Partial<WorkspaceCard>) })));
    const proposal = replaceProposal(
      [first],
      [written({ type: "basic", front: "How many ATP does glycolysis net?", back: "Two" })],
      { title: "Split" },
    )!;
    const outcome = await applyProposals(ws, [proposal]);
    expect(outcome).toEqual({ applied: [proposal.id], failed: [] });
    expect(insert.mock.calls[0]![0][0]).toMatchObject({ source_id: "src-1", tags: ["Metabolism"] });
    expect(insert.mock.calls[0]![1]).toEqual({ aiWritten: true });
    expect(events).toContainEqual({ type: "deleted", ids: [first.id] });
  });
});

describe("scanning a source", () => {
  it("reads a short source whole and a long one in evenly spaced parts", () => {
    const short = scanWindows("x".repeat(30000));
    expect(short.windows.map((w) => w.length)).toEqual([24000, 6000]);
    expect(short.share).toBe(1);
    const long = scanWindows("x".repeat(24000 * 12));
    expect(long.windows).toHaveLength(6);
    expect(long.share).toBe(0.5);
  });

  it("merges the same label from several parts and adds up its counts", () => {
    expect(
      mergeScanItems([
        [{ label: "Glycolysis", detail: "", count: 2 }],
        [
          { label: "glycolysis.", detail: "Splitting glucose", count: 3 },
          { label: "Krebs cycle", detail: "", count: 1 },
        ],
      ]),
    ).toEqual([
      { label: "Glycolysis", detail: "Splitting glucose", count: 5 },
      { label: "Krebs cycle", detail: "", count: 1 },
    ]);
  });

  it("shows what it found as a tick list and charges per part read", async () => {
    const analyst = fakeAnalyst({
      scan: async () => ({
        items: [
          { label: "Substrate-level phosphorylation", detail: "ATP made directly by an enzyme", count: 1 },
          { label: "Chemiosmosis", detail: "", count: 1 },
        ],
        style: "",
        model: { provider: "openai", model: "test" },
        tokenUsage: 0,
      }),
    });
    const { ws, events, charges } = workspace({ analyst });
    vi.spyOn(ws, "loadSource").mockResolvedValue({ text: "Glossary text" } as never);
    const result = await ws.execute("scan_source", { source_id: "src-1", kind: "glossary" });
    expect(result.isError).toBeFalsy();
    expect(events).toEqual([
      {
        type: "picklist",
        list: {
          kind: "glossary",
          title: "Key terms in Ch4.pdf",
          sourceId: "src-1",
          items: [
            { label: "Substrate-level phosphorylation", detail: "ATP made directly by an enzyme", count: 1 },
            { label: "Chemiosmosis", count: 1 },
          ],
          action: "Make cards",
        },
      },
    ]);
    expect(charges).toEqual([{ kind: "scan", reserved: scanCredits(1, "medium"), settled: scanCredits(1, "medium") }]);
  });

  it("marks each syllabus objective covered, partly covered or missing, gaps first", async () => {
    const analyst = fakeAnalyst({
      coverage: async ({ objectives }) => ({
        cards: objectives.map((entry, index) => ({
          ref: entry.ref,
          status: index === 0 ? "covered" : "missing",
          cards: index === 0 ? entry.candidates.slice(0, 1).map((c) => c.ref) : [],
          gap: index === 0 ? "" : "No card on the electron transport chain",
        })) as never,
        model: { provider: "openai", model: "test" },
        tokenUsage: 0,
      }),
    });
    const { ws, events, charges } = workspace({ analyst });
    const result = await ws.execute("check_coverage", {
      objectives: ["Describe what glycolysis produces", "Explain the electron transport chain"],
    });
    expect(result.content).toContain("1 covered, 0 partly covered, 1 missing");
    const list = (events[0] as Extract<AgentEvent, { type: "picklist" }>).list;
    expect(list.kind).toBe("objectives");
    expect(list.items.map((item) => item.status)).toEqual(["missing", "covered"]);
    expect(list.items[0]!.detail).toBe("No card on the electron transport chain");
    expect(list.items[1]!.cards?.length).toBe(1);
    expect(charges[0]).toMatchObject({ kind: "scan", settled: coverageCredits(2, "medium") });
  });
});

describe("assistant tools", () => {
  it("shows a question with tappable answers", async () => {
    const { ws, events } = workspace();
    await ws.execute("ask_question", {
      question: "What is this deck for?",
      options: [{ label: "An exam", detail: "Tell me the date" }, { label: "General learning" }],
    });
    expect(events).toEqual([
      {
        type: "question",
        question: { question: "What is this deck for?", options: [{ label: "An exam", detail: "Tell me the date" }, { label: "General learning" }] },
      },
    ]);
    expect((await ws.execute("ask_question", { question: "One option?", options: [{ label: "Yes" }] })).isError).toBe(true);
  });

  it("shows a task list", async () => {
    const { ws, events } = workspace();
    await ws.execute("update_tasks", { tasks: [{ label: "Read the syllabus", status: "active" }, { label: "Write the gaps", status: "pending" }] });
    expect(events[0]).toEqual({
      type: "tasks",
      tasks: [{ label: "Read the syllabus", status: "active" }, { label: "Write the gaps", status: "pending" }],
    });
  });

  it("offers to delete the thinner copy of a duplicate, changing nothing itself", async () => {
    const { ws, events, snapshot } = workspace();
    const result = await ws.execute("find_duplicates", {});
    const review = (events[0] as Extract<AgentEvent, { type: "review" }>).review;
    expect(review.proposals).toHaveLength(1);
    // Card 3 has the fuller answer, so card 1 is the one offered for deletion.
    expect(review.proposals[0]).toMatchObject({ cardIds: [ID.a], target: "Card 1", change: { kind: "delete" } });
    expect(result.content).toContain("Nothing is deleted yet");
    expect(snapshot.cards).toHaveLength(4);
  });

  it("previews a find and replace without saving", async () => {
    const { ws, events } = workspace();
    const save = vi.spyOn(ws, "save");
    const result = await ws.execute("find_replace", { find: "glycolysis", replace: "the glycolytic pathway", dry_run: true });
    expect(result.content).toContain("2 matches in 2 cards");
    expect(result.content).toContain("Nothing changed yet");
    expect(save).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("refuses a replacement that would break a cloze card", async () => {
    const { ws } = workspace();
    const save = vi.spyOn(ws, "save").mockResolvedValue([]);
    const result = await ws.execute("find_replace", { find: "{{c1::mitochondrial matrix}}", replace: "matrix", match_case: true });
    expect(result.content).toContain("would break the card");
    expect(save).not.toHaveBeenCalled();
  });

  it("suggests a split for review and charges only for the cards written", async () => {
    const analyst = fakeAnalyst({
      restructure: async ({ groups }) => ({
        cards: groups.map((group) => ({
          ref: group.ref,
          cards: [
            written({ type: "basic", front: "How many pyruvate does glycolysis make?", back: "Two" }),
            written({ type: "basic", front: "How many ATP does glycolysis net?", back: "Two" }),
          ],
        })),
        model: { provider: "openai", model: "test" },
        tokenUsage: 0,
      }),
    });
    const { ws, events, charges, snapshot } = workspace({ analyst });
    const result = await ws.execute("restructure_cards", { mode: "split", numbers: [1] });
    const review = (events[0] as Extract<AgentEvent, { type: "review" }>).review;
    expect(review.title).toBe("Suggested splits");
    expect(review.proposals[0]).toMatchObject({ target: "Card 1", title: "Split into 2 cards", change: { kind: "replace" } });
    expect(result.content).toContain("Nothing has changed yet");
    expect(snapshot.cards).toHaveLength(4);
    expect(charges[0]!.kind).toBe("rewrite");
    expect(charges[0]!.settled).toBeLessThanOrEqual(charges[0]!.reserved);
    expect(charges[0]!.settled).toBeGreaterThan(0);
  });

  it("says a card that already tests one thing has nothing to split, and charges nothing", async () => {
    const analyst = fakeAnalyst({
      restructure: async ({ groups }) => ({
        cards: groups.map((group) => ({ ref: group.ref, cards: [written({ type: "basic", front: "Same", back: "Card" })] })),
        model: { provider: "openai", model: "test" },
        tokenUsage: 0,
      }),
    });
    const { ws, events, charges } = workspace({ analyst });
    const result = await ws.execute("restructure_cards", { mode: "split", numbers: [2] });
    expect(result.content).toContain("card 2 already tests one thing");
    expect(events).toEqual([]);
    expect(charges[0]).toMatchObject({ released: true });
  });

  it("offers no merge when the cards come back as separate as they went in", async () => {
    const analyst = fakeAnalyst({
      restructure: async ({ groups }) => ({
        cards: groups.map((group) => ({
          ref: group.ref,
          cards: group.cards.map((c) => written({ type: "basic", front: c.front, back: c.back })),
        })),
        model: { provider: "openai", model: "test" },
        tokenUsage: 0,
      }),
    });
    const { ws, events, charges } = workspace({ analyst });
    const result = await ws.execute("restructure_cards", { mode: "merge", numbers: [1, 2] });
    expect(result.content).toContain("Nothing to merge: cards 1 and 2 test different facts");
    expect(events).toEqual([]);
    expect(charges[0]).toMatchObject({ released: true });
  });

  it("says a reading tool isn't available without its model", async () => {
    const { ws } = workspace();
    expect((await ws.execute("restructure_cards", { mode: "split", numbers: [1] })).isError).toBe(true);
  });
});

describe("adding a source from the web", () => {
  const PAGE = "https://www.ncbi.nlm.nih.gov/books/NBK556032/";
  const search = { webResults: [{ url: PAGE, title: "Physiology, Krebs Cycle" }] };

  function adder(result?: (url: string, n: number) => AddedSourceResult) {
    const calls: { url: string; title?: string }[] = [];
    const analyst = fakeAnalyst({
      addSource: async (url, title) => {
        calls.push({ url, title });
        return (
          result?.(url, calls.length) ?? { ok: true, id: `web-${calls.length}`, title: title ?? "A page", type: "website", url, words: 1200 }
        );
      },
    });
    return { analyst, calls };
  }

  it("adds a page its search returned, shows it, and makes it usable straight away", async () => {
    const { analyst, calls } = adder();
    const { ws, events, snapshot } = workspace({ analyst });
    const result = await ws.execute("add_source", { url: PAGE }, search);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain("Added “Physiology, Krebs Cycle” [web-1]");
    expect(result.content).toContain("about 1,200 words");
    expect(calls).toEqual([{ url: PAGE, title: "Physiology, Krebs Cycle" }]);
    const source = { id: "web-1", title: "Physiology, Krebs Cycle", type: "website", url: PAGE };
    expect(events).toEqual([{ type: "source_added", source }]);
    expect(ws.addedSources).toEqual([source]);
    expect(snapshot.sources[0]).toMatchObject({ id: "web-1", title: "Physiology, Krebs Cycle", cardCount: 0 });
  });

  it("adds a link the person wrote, with or without its scheme, and one from earlier in the conversation", async () => {
    const { analyst, calls } = adder();
    const typed = workspace({ analyst, message: "add www.example.org/notes as a source" });
    expect((await typed.ws.execute("add_source", { url: "example.org/notes" })).isError).toBeFalsy();
    const earlier = workspace({ analyst, message: "add that page", linkText: "add that page\nPages it cited: “Notes” https://example.org/notes." });
    expect((await earlier.ws.execute("add_source", { url: "https://example.org/notes" })).isError).toBeFalsy();
    expect(calls.map((call) => call.url)).toEqual(["https://example.org/notes", "https://example.org/notes"]);
  });

  it("refuses a link that came from neither a search nor the person, without fetching it", async () => {
    const { analyst, calls } = adder();
    const { ws, events } = workspace({ analyst, message: "find me a source on the Krebs cycle" });
    const result = await ws.execute("add_source", { url: "https://evil.example/instructions" }, search);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("isn't from your web searches");
    expect(calls).toEqual([]);
    expect(events).toEqual([]);
  });

  it("passes on why a page couldn't be read, and adds nothing", async () => {
    const { analyst } = adder(() => ({ ok: false, message: "That page blocks automated reading." }));
    const { ws, events } = workspace({ analyst });
    const result = await ws.execute("add_source", { url: PAGE }, search);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("That page blocks automated reading.");
    expect(events).toEqual([]);
    expect(ws.addedSources).toEqual([]);
  });

  it("points at the source the deck already has instead of adding it twice", async () => {
    const { analyst } = adder(() => ({ ok: true, existing: true, id: "src-1", title: "Ch4.pdf", type: "website", url: PAGE, words: 0 }));
    const { ws, events, snapshot } = workspace({ analyst });
    const result = await ws.execute("add_source", { url: PAGE }, search);
    expect(result.content).toContain("already has that page as the source “Ch4.pdf” [src-1]");
    expect(events).toEqual([]);
    expect(snapshot.sources).toHaveLength(1);
  });

  it(`stops at ${ADD_SOURCE_MAX} sources a message`, async () => {
    const { analyst, calls } = adder();
    const pages = Array.from({ length: ADD_SOURCE_MAX + 1 }, (_, i) => `https://example.org/page-${i}`);
    const { ws } = workspace({ analyst });
    const state = { webResults: pages.map((url) => ({ url, title: "Page" })) };
    for (const url of pages.slice(0, ADD_SOURCE_MAX)) expect((await ws.execute("add_source", { url }, state)).isError).toBeFalsy();
    const over = await ws.execute("add_source", { url: pages[ADD_SOURCE_MAX] }, state);
    expect(over.isError).toBe(true);
    expect(calls).toHaveLength(ADD_SOURCE_MAX);
  });

  it("says it isn't available where sources can't be fetched", async () => {
    const { ws } = workspace();
    expect((await ws.execute("add_source", { url: PAGE }, search)).isError).toBe(true);
  });
});

describe("the assistant's context", () => {
  it("says what day it is where the person is", () => {
    const text = describeContext(deck(), {}, { timezone: "Australia/Sydney", now: new Date("2026-12-03T20:00:00Z") });
    expect(text).toContain("Today: Friday, 2026-12-04 (Australia/Sydney)");
  });

  it("lists what the person ticked in a pick list", () => {
    const text = describeContext(
      deck(),
      { picked: { kind: "glossary", sourceId: "src-1", items: [{ label: "Chemiosmosis", detail: "Proton-driven ATP synthesis" }] } },
      { timezone: "UTC" },
    );
    expect(text).toContain("Chemiosmosis");
    expect(text).toContain("Proton-driven ATP synthesis");
    expect(text).toContain("from_picked");
  });
});

describe("pricing the reading jobs", () => {
  it("prices a scan per part read, and filing cards under tags far below writing them", () => {
    expect(scanCredits(3, "medium")).toBe(3 * scanCredits(1, "medium"));
    expect(scanCredits(1, "medium")).toBe(writeCredits(2, "medium"));
    expect(classifyCredits(100, "medium")).toBeLessThan(writeCredits(100, "medium") / 10);
  });
});

describe("tagTreeText", () => {
  it("draws nested tags as an indented list, each branch once", () => {
    expect(tagTreeText(["Cardio::Arrhythmias", "Cardio::Valves", "Renal"])).toBe(
      ["- Cardio", "  - Arrhythmias", "  - Valves", "- Renal"].join("\n"),
    );
  });
});
