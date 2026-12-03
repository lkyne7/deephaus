import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const { distillStylePreferences } = vi.hoisted(() => ({ distillStylePreferences: vi.fn() }));
vi.mock("@deephaus/llm", () => ({ distillStylePreferences }));

import {
  isAdaptiveGenerationEnabled,
  loadGenerationStyle,
  loadLearnedStyleSummary,
  recordReplyFeedback,
  recordRunInstruction,
  resetLearnedStyle,
} from "@/lib/generation-style/service";

type Row = Record<string, unknown>;
type Call = { table: string; op: string; args: unknown[] };

/**
 * A table-keyed stand-in for Supabase. Reads resolve to the rows given for
 * the table (a function can pick by the filters applied so far); writes are
 * recorded with their filters.
 */
function fakeSupabase(tables: Record<string, Row[] | ((filters: Call[]) => Row[]) | { error: string }>) {
  const writes: Array<{ table: string; op: string; payload?: unknown; filters: Call[] }> = [];
  const client = {
    from(table: string) {
      const filters: Call[] = [];
      let write: { op: string; payload?: unknown } | null = null;
      const result = () => {
        if (write) {
          writes.push({ table, ...write, filters });
          return { data: null, error: null };
        }
        const source = tables[table];
        if (source && !Array.isArray(source) && typeof source !== "function") {
          return { data: null, error: { message: source.error }, count: null };
        }
        const rows = typeof source === "function" ? source(filters) : (source ?? []);
        return { data: rows, error: null, count: rows.length };
      };
      const query: Record<string, unknown> = {};
      for (const op of ["select", "eq", "neq", "in", "or", "lt", "order", "limit", "range"]) {
        query[op] = (...args: unknown[]) => {
          filters.push({ table, op, args });
          return query;
        };
      }
      for (const op of ["insert", "update", "upsert", "delete"]) {
        query[op] = (payload?: unknown) => {
          write = { op, payload };
          return query;
        };
      }
      query.maybeSingle = async () => {
        const { data, error } = result();
        return { data: Array.isArray(data) ? (data[0] ?? null) : data, error };
      };
      query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve);
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, writes };
}

const USER = "user-1";
const DECK = "deck-1";
const at = (minute: number) => `2026-11-30T10:${String(minute).padStart(2, "0")}:00+00:00`;

const edit = (n: number, projectId = DECK): Row => ({
  kind: "edited",
  project_id: projectId,
  before: { type: "cloze", cloze_text: `Fact ${n}: the {{c1::term}} does {{c2::thing}}.` },
  after: { type: "cloze", cloze_text: `Fact ${n}: the {{c1::term}} does thing.` },
  note: null,
  updated_at: at(n),
});

const editedCards: Row[] = Array.from({ length: 5 }, (_, n) => ({
  type: "cloze",
  front: null,
  back: null,
  cloze_text: `Fact ${n}: the {{c1::term}} does thing.`,
  extra: null,
  generation_jobs: { source_id: "source-pdf" },
}));

const input = { userId: USER, projectId: DECK, deckName: "Psych 101" };

describe("loadGenerationStyle", () => {
  beforeEach(() => {
    distillStylePreferences.mockReset();
    vi.stubEnv("OPENAI_API_KEY", "k");
  });

  it("returns nothing when the person turned adaptive generation off", async () => {
    const { client } = fakeSupabase({
      user_study_settings: [{ adaptive_generation: false }],
      card_style_signals: [edit(1), edit(2), edit(3)],
      cards: editedCards,
    });
    expect(await loadGenerationStyle(client, input)).toBeUndefined();
    expect(distillStylePreferences).not.toHaveBeenCalled();
  });

  it("is on by default and returns nothing for a deck with no evidence", async () => {
    const { client } = fakeSupabase({});
    expect(await isAdaptiveGenerationEnabled(client, USER)).toBe(true);
    expect(await loadGenerationStyle(client, input)).toBeUndefined();
    expect(distillStylePreferences).not.toHaveBeenCalled();
  });

  it("learns from new edits, saves both profiles and describes the deck", async () => {
    distillStylePreferences.mockResolvedValue({
      learner: ["Use one cloze deletion per card."],
      deck: ["Skip researcher names."],
      tokenUsage: 900,
      distilled: true,
    });
    const { client, writes } = fakeSupabase({
      sources: [{ id: "source-pdf", type: "pdf", raw_text: "A chapter" }, { id: "source-hand", type: "text", raw_text: "" }],
      cards: [...editedCards, { type: "basic", front: "My own question?", back: "My answer", cloze_text: null, extra: null, generation_jobs: { source_id: "source-hand" } }],
      card_style_signals: [
        edit(3),
        edit(2),
        edit(1),
        { kind: "instruction", project_id: DECK, before: null, after: null, note: "Focus on brain regions", updated_at: at(4) },
        edit(0, "deck-2"),
      ],
      generation_style_profiles: [],
      projects: [{ id: "deck-2", name: "Spanish" }],
    });

    const style = await loadGenerationStyle(client, input);

    expect(distillStylePreferences).toHaveBeenCalledTimes(1);
    const evidence = distillStylePreferences.mock.calls[0]![0];
    expect(evidence.deck).toEqual({ id: DECK, name: "Psych 101" });
    expect(evidence.signals).toHaveLength(4);
    expect(evidence.deckInstructions).toEqual(["Focus on brain regions"]);
    expect(evidence.deckNames).toEqual({ "deck-2": "Spanish" });
    expect(evidence.handWritten).toHaveLength(1);
    expect(evidence.previous).toEqual({ learner: [], deck: [] });

    expect(style?.learner).toEqual(["Use one cloze deletion per card."]);
    expect(style?.deck?.name).toBe("Psych 101");
    expect(style?.deck?.learned).toEqual(["Skip researcher names."]);
    expect(style?.deck?.notes).toContain("Cloze cards have 1 deletion each.");
    expect(style?.deck?.examples?.length).toBeGreaterThan(0);

    const saved = writes.filter((write) => write.table === "generation_style_profiles" && write.op === "insert");
    expect(saved.map((write) => write.payload)).toEqual([
      expect.objectContaining({ user_id: USER, project_id: null, guidance: ["Use one cloze deletion per card."], signals_through: at(4) }),
      expect.objectContaining({ user_id: USER, project_id: DECK, guidance: ["Skip researcher names."], signals_through: at(4) }),
    ]);
  });

  it("reuses the saved preferences until enough has changed", async () => {
    const profiles = [
      { id: "p-learner", project_id: null, guidance: ["Keep answers short."], signals_through: at(3) },
      { id: "p-deck", project_id: DECK, guidance: ["Skip dates."], signals_through: at(3) },
    ];
    const tables = {
      cards: [] as Row[],
      card_style_signals: [edit(5), edit(4), edit(3), edit(2), edit(1)],
      generation_style_profiles: profiles,
    };
    // Two edits since the profiles were written: not enough to learn again.
    const settled = fakeSupabase(tables);
    expect(await loadGenerationStyle(settled.client, input)).toEqual({
      learner: ["Keep answers short."],
      deck: { name: "Psych 101", learned: ["Skip dates."] },
    });
    expect(distillStylePreferences).not.toHaveBeenCalled();

    // A third new edit in this deck: learn again, updating the rows in place.
    distillStylePreferences.mockResolvedValue({ learner: ["Keep answers short."], deck: ["Skip dates.", "One deletion per card."], tokenUsage: 1, distilled: true });
    const stale = fakeSupabase({ ...tables, card_style_signals: [edit(6), ...tables.card_style_signals] });
    const style = await loadGenerationStyle(stale.client, input);
    expect(distillStylePreferences.mock.calls[0]![0].previous).toEqual({ learner: ["Keep answers short."], deck: ["Skip dates."] });
    expect(style?.deck?.learned).toEqual(["Skip dates.", "One deletion per card."]);
    const updates = stale.writes.filter((write) => write.table === "generation_style_profiles");
    expect(updates.map((write) => [write.op, write.filters[0]?.args])).toEqual([
      ["update", ["id", "p-learner"]],
      ["update", ["id", "p-deck"]],
    ]);

    // Asked not to learn (a later step of a local run): the saved preferences are used as they are.
    distillStylePreferences.mockClear();
    const later = fakeSupabase({ ...tables, card_style_signals: [edit(6), ...tables.card_style_signals] });
    await loadGenerationStyle(later.client, { ...input, skipLearning: true });
    expect(distillStylePreferences).not.toHaveBeenCalled();
  });

  it("uses a counting fallback for this run without saving it", async () => {
    distillStylePreferences.mockResolvedValue({ learner: ["Use fewer cloze deletions."], deck: [], tokenUsage: 0, distilled: false });
    const { client, writes } = fakeSupabase({ card_style_signals: [edit(3), edit(2), edit(1)] });
    expect((await loadGenerationStyle(client, input))?.learner).toEqual(["Use fewer cloze deletions."]);
    expect(writes).toEqual([]);
  });

  it("still describes the deck on a database from before the migration", async () => {
    const { client } = fakeSupabase({
      user_study_settings: { error: "column adaptive_generation does not exist" },
      card_style_signals: { error: "relation does not exist" },
      generation_style_profiles: { error: "relation does not exist" },
      cards: editedCards,
    });
    const style = await loadGenerationStyle(client, input);
    expect(style?.learner).toBeUndefined();
    expect(style?.deck?.notes).toContain("Cloze cards have 1 deletion each.");
    expect(distillStylePreferences).not.toHaveBeenCalled();
  });
});

describe("adaptive generation settings", () => {
  it("records a typed instruction only while the feature is on", async () => {
    const on = fakeSupabase({});
    await recordRunInstruction(on.client, { userId: USER, projectId: DECK, instruction: "  Focus on\n drug mechanisms " });
    expect(on.writes).toEqual([
      expect.objectContaining({
        table: "card_style_signals",
        op: "insert",
        payload: { user_id: USER, project_id: DECK, kind: "instruction", note: "Focus on drug mechanisms" },
      }),
    ]);

    const off = fakeSupabase({ user_study_settings: [{ adaptive_generation: false }] });
    await recordRunInstruction(off.client, { userId: USER, projectId: DECK, instruction: "Focus on drug mechanisms" });
    await recordRunInstruction(on.client, { userId: USER, projectId: DECK, instruction: "   " });
    expect(off.writes).toEqual([]);
    expect(on.writes).toHaveLength(1);
  });

  it("summarises what was learned and clears it on reset", async () => {
    const { client, writes } = fakeSupabase({
      generation_style_profiles: [
        { project_id: null, guidance: ["Keep answers short."], projects: null },
        { project_id: DECK, guidance: ["Skip dates."], projects: { name: "Psych 101" } },
        { project_id: "deck-3", guidance: [], projects: { name: "Empty" } },
      ],
      card_style_signals: [{ id: "a" }, { id: "b" }],
    });
    expect(await loadLearnedStyleSummary(client, USER)).toEqual({
      enabled: true,
      learner: ["Keep answers short."],
      decks: [{ projectId: DECK, name: "Psych 101", guidance: ["Skip dates."] }],
      signalCount: 2,
    });

    await resetLearnedStyle(client, USER);
    expect(writes.map((write) => [write.table, write.op, write.filters[0]?.args])).toEqual([
      ["card_style_signals", "delete", ["user_id", USER]],
      ["generation_style_profiles", "delete", ["user_id", USER]],
    ]);
  });
});

const rating = (minute: number, rating: "up" | "down", extra: { reasons?: string[]; note?: string | null } = {}): Row => ({
  kind: "feedback",
  project_id: DECK,
  before: null,
  after: {
    rating,
    reasons: extra.reasons ?? [],
    request: "make 20 cards on the limbic system",
    reply: "Added 20 cards.",
    cards: [{ type: "basic", front: "What does the amygdala do?", back: "It processes fear, memory and emotional responses in the brain." }],
  },
  note: extra.note ?? null,
  updated_at: at(minute),
});

describe("reply ratings", () => {
  const profiles = [
    { id: "p-learner", project_id: null, guidance: ["Keep answers short."], signals_through: at(3) },
    { id: "p-deck", project_id: DECK, guidance: [], signals_through: at(3) },
  ];

  beforeEach(() => {
    distillStylePreferences.mockReset();
    vi.stubEnv("OPENAI_API_KEY", "k");
  });

  it("learns again right away from a thumbs down that says what was wrong", async () => {
    distillStylePreferences.mockResolvedValue({ learner: ["Keep answers short."], deck: ["Keep answers under 8 words."], tokenUsage: 1, distilled: true });
    const { client } = fakeSupabase({
      card_style_signals: [rating(5, "down", { reasons: ["too_long"], note: "answers are way too wordy" }), edit(2), edit(1)],
      generation_style_profiles: profiles,
    });
    const style = await loadGenerationStyle(client, input);
    expect(distillStylePreferences).toHaveBeenCalledTimes(1);
    const evidence = distillStylePreferences.mock.calls[0]![0];
    expect(evidence.feedback).toEqual([
      expect.objectContaining({
        rating: "down",
        reasons: ["Too long or too hard"],
        comment: "answers are way too wordy",
        request: "make 20 cards on the limbic system",
        projectId: DECK,
      }),
    ]);
    expect(evidence.feedback[0].cards).toHaveLength(1);
    expect(style?.deck?.learned).toEqual(["Keep answers under 8 words."]);
  });

  it("waits for more before learning from a bare thumbs up or down", async () => {
    const { client } = fakeSupabase({
      card_style_signals: [rating(6, "up"), rating(5, "down"), edit(1)],
      generation_style_profiles: profiles,
    });
    await loadGenerationStyle(client, input);
    expect(distillStylePreferences).not.toHaveBeenCalled();
  });

  it("saves a rating with the cards it was about, and takes it back", async () => {
    const { client, writes } = fakeSupabase({
      cards: [{ id: "c1", type: "cloze", front: null, back: null, cloze_text: "The {{c1::amygdala}} processes fear.", extra: null }],
    });
    const base = { userId: USER, projectId: DECK, feedbackId: "f-1", cardIds: ["c1"], request: "make cards", reply: "Added 1 card." };
    expect(await recordReplyFeedback(client, { ...base, rating: "down", reasons: ["too_easy"], comment: "  too   obvious " })).toBe(true);
    expect(writes[0]).toMatchObject({
      table: "card_style_signals",
      op: "upsert",
      payload: {
        id: "f-1",
        user_id: USER,
        project_id: DECK,
        kind: "feedback",
        note: "too obvious",
        after: {
          rating: "down",
          reasons: ["too_easy"],
          request: "make cards",
          reply: "Added 1 card.",
          cards: [{ type: "cloze", front: null, back: null, cloze_text: "The {{c1::amygdala}} processes fear.", extra: null }],
        },
      },
    });

    await recordReplyFeedback(client, { ...base, rating: null });
    expect(writes[1]).toMatchObject({ table: "card_style_signals", op: "delete" });
    expect(writes[1]!.filters.map((filter) => filter.args)).toEqual([["id", "f-1"], ["user_id", USER]]);
  });

  it("keeps nothing while adaptive generation is off", async () => {
    const { client, writes } = fakeSupabase({ user_study_settings: [{ adaptive_generation: false }] });
    expect(await recordReplyFeedback(client, { userId: USER, projectId: DECK, feedbackId: "f-2", rating: "up" })).toBe(false);
    expect(writes).toEqual([]);
  });
});
