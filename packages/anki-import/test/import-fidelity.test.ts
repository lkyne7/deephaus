import { createRequire } from "node:module";
import type { SupabaseClient } from "@supabase/supabase-js";
import type JSZipType from "jszip";
import { describe, expect, it } from "vitest";

import { buildApkg, draftCardsToGenerated } from "../../apkg/src/builder.js";
import { parseApkg } from "../../apkg/src/importer.js";
import { getSql } from "../../apkg/src/sql.js";
import { importAnkiPackage } from "../src/index.js";

// jszip is a dependency of the apkg package.
const JSZip = createRequire(new URL("../../apkg/package.json", import.meta.url))("jszip") as typeof JSZipType;

const DAY = 86_400_000;
const FIELD_SEPARATOR = "\u001f";

const review = (clozeOrd: number, days: number) => ({
  clozeOrd,
  due: new Date(Date.now() + days * DAY).toISOString(),
  stability: days * 2,
  difficulty: 5,
  scheduledDays: days,
  reps: 2,
  lapses: 0,
  state: 2,
  suspended: false,
});

/** Just enough of the Supabase client for importAnkiPackage, recording every insert. */
function fakeSupabase() {
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  let nextId = 0;
  const from = (table: string) => ({
    insert(input: Record<string, unknown> | Array<Record<string, unknown>>) {
      const rows = (Array.isArray(input) ? input : [input]).map((row) => ({ id: `${table}-${++nextId}`, ...row }));
      (tables[table] ??= []).push(...rows);
      const ids = { data: rows.map((row) => ({ id: row.id })), error: null };
      return {
        select: () => ({
          single: async () => ({ data: { id: rows[0]!.id }, error: null }),
          then: (resolve: (v: typeof ids) => unknown, reject?: (e: unknown) => unknown) =>
            Promise.resolve(ids).then(resolve, reject),
        }),
        then: (resolve: (v: { error: null }) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve({ error: null }).then(resolve, reject),
      };
    },
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
  });
  return { client: { from } as unknown as SupabaseClient, tables };
}

/** A package with a four-field basic note and a cloze note that runs past c9. */
async function ankiPackage(): Promise<Uint8Array> {
  const built = await buildApkg({
    deckName: "Fidelity",
    cards: draftCardsToGenerated([
      { type: "basic", front: "Front", back: "Back", cloze_text: null, extra: null, tags: [] },
      {
        type: "cloze",
        front: null,
        back: null,
        cloze_text: "{{c1::a}} {{c2::b}} {{c10::j}} {{c11::k}}",
        extra: null,
        tags: [],
      },
    ]),
    progress: [undefined, { reviews: [review(1, 3), review(10, 9)], logs: [] }],
  });
  // The exporter only writes two-field notes; give the basic one the extra
  // fields a custom Anki note type would have (one of them empty).
  const zip = await JSZip.loadAsync(built.bytes);
  const SQL = await getSql();
  const db = new SQL.Database(await zip.file("collection.anki2")!.async("uint8array"));
  try {
    db.run("update notes set flds = ? where flds like 'Front%'", [
      ["Front", "Back", "", "Extra one", "Extra <b>two</b>"].join(FIELD_SEPARATOR),
    ]);
    zip.file("collection.anki2", db.export());
  } finally {
    db.close();
  }
  return zip.generateAsync({ type: "uint8array" });
}

describe("importing an Anki package", () => {
  it("joins every field after the first into a basic card's back", async () => {
    const parsed = await parseApkg(await ankiPackage());
    const basic = parsed.decks[0]!.cards.find((card) => card.type === "basic")!;
    expect(basic).toMatchObject({ front: "Front", back: "Back\n\nExtra one\n\nExtra two", extra: null });

    const { client, tables } = fakeSupabase();
    await importAnkiPackage(client, "user-1", parsed);
    expect(tables.cards!.find((row) => row.type === "basic")).toMatchObject({
      front: "Front",
      back: "Back\n\nExtra one\n\nExtra two",
      extra: null,
    });
  });

  it("names a subdeck from a newer collection the way Anki shows it", async () => {
    // Newer collections put a control character between a deck and its subdeck.
    const zip = await JSZip.loadAsync(await ankiPackage());
    const SQL = await getSql();
    const db = new SQL.Database(await zip.file("collection.anki2")!.async("uint8array"));
    try {
      const deckId = db.exec("select did from cards limit 1")[0]!.values[0]![0] as number;
      db.run("update decks set name = ? where id = ?", ["AnKing\u001fStep 1\u001fInstructions", deckId]);
      zip.file("collection.anki2", db.export());
    } finally {
      db.close();
    }
    const parsed = await parseApkg(await zip.generateAsync({ type: "uint8array" }));
    expect(parsed.decks.map((deck) => deck.name)).toEqual(["AnKing::Step 1::Instructions"]);

    const { client, tables } = fakeSupabase();
    const result = await importAnkiPackage(client, "user-1", parsed);
    expect(result.decks.map((deck) => deck.name)).toEqual(["AnKing::Step 1::Instructions"]);
    expect(tables.projects!.map((row) => row.name)).toEqual(["AnKing::Step 1::Instructions"]);
  });

  it("reads AnKing's One by one field as a switch, not as extra text", async () => {
    const zip = await JSZip.loadAsync(await ankiPackage());
    const SQL = await getSql();
    const db = new SQL.Database(await zip.file("collection.anki2")!.async("uint8array"));
    try {
      // Give the cloze note type AnKing's field, filled in with the cloze numbers.
      const mid = db.exec("select mid from notes where flds like '{{c1::%'")[0]!.values[0]![0] as number;
      const count = db.exec("select count(*) from fields where ntid = ?", [mid])[0]!.values[0]![0] as number;
      db.run(
        "insert into fields (ntid, ord, name, config) select ntid, ?, 'One by one', config from fields where ntid = ? and ord = 0",
        [count, mid],
      );
      // Text, then Back Extra, then the new field.
      const fields = ["{{c1::a}} {{c1::b}} {{c2::c}}", "Note", ...Array(count - 2).fill(""), "1"];
      db.run("update notes set flds = ? where mid = ?", [fields.join(FIELD_SEPARATOR), mid]);
      zip.file("collection.anki2", db.export());
    } finally {
      db.close();
    }
    const parsed = await parseApkg(await zip.generateAsync({ type: "uint8array" }));
    const cloze = parsed.decks[0]!.cards.find((card) => card.type === "cloze")!;
    expect(cloze.oneByOne).toBe(true);
    expect(cloze.extra).toBe("Note");

    const { client, tables } = fakeSupabase();
    await importAnkiPackage(client, "user-1", parsed);
    expect(tables.cards!.find((row) => row.type === "cloze")).toMatchObject({ one_by_one: true, extra: "Note" });
    expect(tables.cards!.find((row) => row.type === "basic")).toMatchObject({ one_by_one: false });
  });

  it("brings cloze numbers past c9 across with their schedules", async () => {
    const parsed = await parseApkg(await ankiPackage());
    const cloze = parsed.decks[0]!.cards.find((card) => card.type === "cloze")!;
    expect(cloze.clozeText).toBe("{{c1::a}} {{c2::b}} {{c10::j}} {{c11::k}}");
    expect(cloze.reviews.map((r) => r.clozeOrd).sort((a, b) => a - b)).toEqual([1, 10]);
    expect(parsed.stats.clozeOrdinalsSkipped).toBe(0);

    const { client, tables } = fakeSupabase();
    const result = await importAnkiPackage(client, "user-1", parsed);
    expect(result.clozeOrdinalsSkipped).toBe(0);
    expect(tables.card_reviews!.map((row) => row.cloze_ord).sort((a, b) => Number(a) - Number(b))).toEqual([1, 10]);
  });
});

describe("new card order", () => {
  it("keeps Anki's positions rather than the order the cards were made in", async () => {
    const built = await buildApkg({
      deckName: "Order",
      cards: draftCardsToGenerated(
        ["A", "B", "C", "D", "E"].map((front) => ({
          type: "basic" as const, front, back: "x", cloze_text: null, extra: null, tags: [],
        })),
      ),
    });
    const zip = await JSZip.loadAsync(built.bytes);
    const SQL = await getSql();
    const db = new SQL.Database(await zip.file("collection.anki2")!.async("uint8array"));
    try {
      const set = (front: string, sql: string) =>
        db.run(`update cards set ${sql} where nid in (select id from notes where sfld = ? or flds like ?)`, [front, `${front}${FIELD_SEPARATOR}%`]);
      set("A", "type = 0, queue = 0, due = 30");
      // Same position: the one made first leads.
      set("B", "type = 0, queue = 0, due = 10");
      set("C", "type = 0, queue = 0, due = 10");
      // Studied cards: one with the position newer versions keep, and one without, which stays put.
      set("D", `type = 2, queue = 2, due = 900, ivl = 5, reps = 3, data = '{"pos":20}'`);
      set("E", "type = 2, queue = 2, due = 901, ivl = 5, reps = 3, data = ''");
      zip.file("collection.anki2", db.export());
    } finally {
      db.close();
    }
    const parsed = await parseApkg(await zip.generateAsync({ type: "uint8array" }));
    const cards = parsed.decks.flatMap((deck) => deck.cards);
    expect(cards.map((card) => card.front)).toEqual(["B", "C", "D", "A", "E"]);
    expect(cards.map((card) => card.sortOrder)).toEqual([0, 1, 2, 3, 4]);
  });
});
