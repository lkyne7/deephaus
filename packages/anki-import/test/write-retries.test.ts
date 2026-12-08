import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { ImportedCard, ParsedApkg } from "../../apkg/src/importer.js";
import { importAnkiPackage } from "../src/index.js";

type Row = Record<string, unknown>;
type Outcome = { error: { message: string; code?: string } | null; applied?: boolean };
type Call = { table: string; kind: "insert" | "upsert"; rows: Row[] };

const TIMEOUT = { message: "canceling statement due to statement timeout", code: "57014" };

/**
 * A small in-memory database behind the calls the importer makes. `decide`
 * can fail a write; `applied: true` stores the rows anyway, as when the
 * database finished but the reply never arrived.
 */
function fakeDatabase(decide: (call: Call, index: number) => Outcome | undefined = () => undefined) {
  const tables: Record<string, Map<string, Row>> = {};
  const calls: Call[] = [];
  const deletes: Array<{ table: string; ids: string[] }> = [];
  const keyOf = (table: string, row: Row) =>
    table === "card_reviews"
      ? `${row.card_id}/${row.user_id}/${row.cloze_ord}`
      : String(table === "card_anki_notes" ? row.card_id : row.id);
  const store = (table: string, rows: Row[], ignoreDuplicates: boolean): Outcome => {
    const target = (tables[table] ??= new Map());
    if (!ignoreDuplicates && rows.some((row) => target.has(keyOf(table, row)))) {
      return { error: { message: "duplicate key value violates unique constraint", code: "23505" } };
    }
    for (const row of rows) if (!target.has(keyOf(table, row))) target.set(keyOf(table, row), row);
    return { error: null };
  };
  const write = (table: string, kind: Call["kind"], input: Row | Row[]) => {
    const rows = Array.isArray(input) ? input : [input];
    const call = { table, kind, rows };
    calls.push(call);
    const decided = decide(call, calls.length - 1);
    if (decided?.error) {
      if (decided.applied) store(table, rows, true);
      return Promise.resolve({ error: decided.error });
    }
    return Promise.resolve(store(table, rows, kind === "upsert"));
  };
  const from = (table: string) => ({
    insert: (input: Row | Row[]) => write(table, "insert", input),
    upsert: (input: Row | Row[], options: { ignoreDuplicates?: boolean }) => {
      expect(options.ignoreDuplicates).toBe(true);
      return write(table, "upsert", input);
    },
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    delete: () => ({
      in: async (_column: string, ids: string[]) => {
        deletes.push({ table, ids });
        for (const id of ids) tables[table]?.delete(id);
        return { error: null };
      },
      eq: () => ({
        in: async (_column: string, ids: string[]) => {
          deletes.push({ table, ids });
          for (const id of ids) tables[table]?.delete(id);
          return { error: null };
        },
      }),
    }),
  });
  const storage = { from: () => ({ remove: async () => ({ data: [], error: null }) }) };
  const rows = (table: string) => [...(tables[table]?.values() ?? [])];
  return { client: { from, storage } as unknown as SupabaseClient, calls, deletes, rows };
}

function card(index: number): ImportedCard {
  return {
    type: "basic",
    front: `Question ${index}`,
    back: "Answer",
    clozeText: null,
    extra: null,
    tags: [],
    sortOrder: index,
    reviews: [{ clozeOrd: 0, fields: {
      due: "2026-12-10T00:00:00.000Z", stability: 5, difficulty: 5, elapsed_days: 1, scheduled_days: 5,
      reps: 2, lapses: 0, state: 2, last_review: "2026-12-01T00:00:00.000Z", learning_steps: 0, suspended: false,
    } }],
    history: [{ clozeOrd: 0, logs: [{
      rating: 3, state: 0, due: "2026-11-30T00:00:00.000Z", stability: 1, difficulty: 5, elapsed_days: 0,
      last_elapsed_days: 0, scheduled_days: 1, review: "2026-11-30T00:00:00.000Z",
    }] }],
  } as unknown as ImportedCard;
}

function parsedPackage(count: number): ParsedApkg {
  return {
    decks: [{ ankiDeckId: "1", name: "Deck", cards: Array.from({ length: count }, (_, i) => card(i)) }],
    media: new Map(),
    stats: { mediaCount: 0 } as ParsedApkg["stats"],
  } as ParsedApkg;
}

const fast = { writeRetryMs: 1 };

describe("writing an import through database trouble", () => {
  it("sends cards a few hundred at a time", async () => {
    const db = fakeDatabase();
    const result = await importAnkiPackage(db.client, "user-1", parsedPackage(450), fast);
    expect(result).toMatchObject({ cardsImported: 450, scheduledImported: 450, reviewLogsImported: 450 });
    expect(db.calls.filter((call) => call.table === "cards").map((call) => call.rows.length)).toEqual([200, 200, 50]);
    expect(db.rows("cards")).toHaveLength(450);
    expect(db.rows("card_reviews")).toHaveLength(450);
    expect(db.rows("review_logs")).toHaveLength(450);
    // Imported answers are marked as such.
    expect(db.rows("review_logs").every((row) => row.surface === "import")).toBe(true);
    // These cards carry no Anki note id, so none is recorded.
    expect(db.rows("card_anki_notes")).toHaveLength(0);
  });

  it("records the Anki note each card came from", async () => {
    const db = fakeDatabase();
    const parsed = parsedPackage(3);
    parsed.decks[0]!.cards[0]!.ankiGuid = "Jq8;k]1!Ab";
    parsed.decks[0]!.cards[0]!.ankiNoteType = "AnKingOverhaul";
    parsed.decks[0]!.cards[2]!.ankiGuid = "b0R#x1";
    await importAnkiPackage(db.client, "user-1", parsed, fast);
    const cards = db.rows("cards").sort((a, b) => (a.sort_order as number) - (b.sort_order as number));
    expect(db.rows("card_anki_notes")).toEqual([
      { card_id: cards[0]!.id, user_id: "user-1", guid: "Jq8;k]1!Ab", note_type: "AnKingOverhaul" },
      { card_id: cards[2]!.id, user_id: "user-1", guid: "b0R#x1", note_type: null },
    ]);
  });

  it("splits a write that timed out and still imports every card once", async () => {
    let timedOut = false;
    const db = fakeDatabase((call) => {
      // The second batch of cards runs past the statement time limit once.
      if (call.table === "cards" && call.rows.length === 200 && call.rows[0]!.sort_order === 200 && !timedOut) {
        timedOut = true;
        return { error: TIMEOUT };
      }
      return undefined;
    });
    const result = await importAnkiPackage(db.client, "user-1", parsedPackage(450), fast);

    expect(result.cardsImported).toBe(450);
    expect(db.calls.filter((call) => call.table === "cards").map((call) => `${call.kind}:${call.rows.length}`)).toEqual([
      "insert:200", "insert:200", "upsert:100", "upsert:100", "insert:50",
    ]);
    const orders = db.rows("cards").map((row) => row.sort_order as number).sort((a, b) => a - b);
    expect(orders).toEqual(Array.from({ length: 450 }, (_, i) => i));
    // Schedules point at the cards that were written.
    const cardIds = new Set(db.rows("cards").map((row) => row.id));
    expect(db.rows("card_reviews").every((row) => cardIds.has(row.card_id))).toBe(true);
    expect(db.deletes).toEqual([]);
  });

  it("does not duplicate rows when a write landed but its reply was lost", async () => {
    const lost = new Set<string>();
    const db = fakeDatabase((call) => {
      // The first try at each table's first write is stored, but the caller sees a network error.
      if (call.kind === "insert" && !lost.has(call.table)) {
        lost.add(call.table);
        return { error: { message: "TypeError: fetch failed" }, applied: true };
      }
      return undefined;
    });
    const result = await importAnkiPackage(db.client, "user-1", parsedPackage(30), fast);

    expect(result).toMatchObject({ cardsImported: 30, scheduledImported: 30, reviewLogsImported: 30 });
    expect(db.rows("projects")).toHaveLength(1);
    expect(db.rows("sources")).toHaveLength(1);
    expect(db.rows("generation_jobs")).toHaveLength(1);
    expect(db.rows("cards")).toHaveLength(30);
    expect(db.rows("card_reviews")).toHaveLength(30);
    expect(db.rows("review_logs")).toHaveLength(30);
    expect(result.decks[0]!.id).toBe(db.rows("projects")[0]!.id);
  });

  it("keeps splitting while a write keeps timing out, down to small pieces", async () => {
    const db = fakeDatabase((call) =>
      call.table === "cards" && call.rows.length > 25 ? { error: TIMEOUT } : undefined,
    );
    const result = await importAnkiPackage(db.client, "user-1", parsedPackage(200), fast);
    expect(result.cardsImported).toBe(200);
    expect(db.rows("cards")).toHaveLength(200);
    expect(Math.max(...db.calls.filter((c) => c.table === "cards" && c.kind === "upsert").map((c) => c.rows.length))).toBe(100);
  });

  it("gives up on an error that another try cannot fix, without trying again", async () => {
    const db = fakeDatabase((call) =>
      call.table === "cards" ? { error: { message: "new row violates row-level security policy", code: "42501" } } : undefined,
    );
    await expect(importAnkiPackage(db.client, "user-1", parsedPackage(10), fast)).rejects.toThrow("row-level security");
    expect(db.calls.filter((call) => call.table === "cards")).toHaveLength(1);
  });
});

describe("cleaning up a failed import of a large deck", () => {
  it("deletes the cards in pieces before the deck, including a batch whose fate is unknown", async () => {
    const db = fakeDatabase((call) => {
      // Cards 0-399 go in. The third batch is stored, but every reply about it is lost.
      if (call.table === "cards" && call.rows.some((row) => (row.sort_order as number) >= 400)) {
        return { error: { message: "TypeError: fetch failed" }, applied: call.kind === "insert" };
      }
      return undefined;
    });
    await expect(importAnkiPackage(db.client, "user-1", parsedPackage(450), fast)).rejects.toThrow("fetch failed");

    const cardDeletes = db.deletes.filter((d) => d.table === "cards");
    expect(cardDeletes.every((d) => d.ids.length <= 100)).toBe(true);
    expect(cardDeletes.flatMap((d) => d.ids)).toHaveLength(450);
    expect(db.rows("cards")).toHaveLength(0);
    // The deck goes last.
    expect(db.deletes.at(-1)).toMatchObject({ table: "projects" });
    expect(db.rows("projects")).toHaveLength(0);
  });
});
