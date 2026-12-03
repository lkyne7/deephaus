import { createRequire } from "node:module";
import type JSZipType from "jszip";
import { describe, expect, it } from "vitest";
import { buildApkg, draftCardsToGenerated } from "../../packages/apkg/src/builder";
import { parseApkg } from "../../packages/apkg/src/importer";
import { ONE_BY_ONE_CLOZE_MODEL_ID } from "../../packages/apkg/src/one-by-one-cloze";
import { getSql } from "../../packages/apkg/src/sql";

const JSZip = createRequire(new URL("../../packages/apkg/package.json", import.meta.url))("jszip") as typeof JSZipType;

const list = "Virchow triad: {{c1::stasis}}, {{c1::endothelial injury}} and {{c1::hypercoagulability}}.";
const single = "The {{c1::SA node}} paces the heart.";

type ExportedNote = { mid: number; fields: string[]; model: string; front: string; back: string; fieldNames: string[] };

/** Each exported note with its note type's name, fields and templates. */
async function exportedNotes(bytes: Uint8Array): Promise<ExportedNote[]> {
  const zip = await JSZip.loadAsync(bytes);
  const SQL = await getSql();
  const db = new SQL.Database(await zip.file("collection.anki2")!.async("uint8array"));
  try {
    const rows = db.exec("select mid, flds from notes order by id")[0]?.values ?? [];
    const one = (sql: string) => db.exec(sql)[0]?.values ?? [];
    return rows.map(([mid, flds]) => {
      const id = Number(mid);
      const [template] = one(`select config from templates where ntid = ${id}`);
      const config = Buffer.from(template![0] as Uint8Array).toString("utf8");
      return {
        mid: id,
        fields: String(flds).split("\u001f"),
        model: String(one(`select name from notetypes where id = ${id}`)[0]![0]),
        fieldNames: one(`select name from fields where ntid = ${id} order by ord`).map((r) => String(r[0])),
        front: config,
        back: config,
      };
    });
  } finally {
    db.close();
  }
}

describe("Anki export of one-by-one cards", () => {
  it("writes one-by-one cards to a note type with AnKing's One by one field, and other clozes as stock Cloze", async () => {
    const result = await buildApkg({
      deckName: "One by one",
      cards: draftCardsToGenerated([
        { type: "cloze", front: null, back: null, cloze_text: list, extra: "Mnemonic", one_by_one: true, tags: [] },
        { type: "cloze", front: null, back: null, cloze_text: single, extra: null, one_by_one: false, tags: [] },
        { type: "basic", front: "Q", back: "A", cloze_text: null, extra: null, one_by_one: true, tags: [] },
      ]),
    });
    expect(result).toMatchObject({ cardCount: 3, skipped: 0 });

    const [obo, plain, basic] = await exportedNotes(result.bytes);
    expect(obo).toMatchObject({
      mid: ONE_BY_ONE_CLOZE_MODEL_ID,
      model: "Cloze (one by one)",
      fieldNames: ["Text", "Back Extra", "One by one"],
      fields: [list, "Mnemonic", "y"],
    });
    // The front reveals Anki's `data-cloze` answers one at a time, only when the field is filled in.
    expect(obo!.front).toContain("{{#One by one}}");
    expect(obo!.front).toContain(".cloze[data-cloze]");
    expect(obo!.front).toContain("{{cloze:Text}}");

    expect(plain).toMatchObject({ model: "Cloze", fieldNames: ["Text", "Back Extra"], fields: [single, ""] });
    expect(basic!.model).toBe("Basic");
  });

  it("comes back as one-by-one when the export is imported again", async () => {
    const result = await buildApkg({
      deckName: "Round trip",
      cards: draftCardsToGenerated([
        { type: "cloze", front: null, back: null, cloze_text: list, extra: "Mnemonic", one_by_one: true, tags: ["t"] },
        { type: "cloze", front: null, back: null, cloze_text: single, extra: null, tags: [] },
      ]),
    });
    const cards = (await parseApkg(result.bytes)).decks[0]!.cards;
    expect(cards[0]).toMatchObject({ type: "cloze", clozeText: list, extra: "Mnemonic", oneByOne: true, tags: ["t"] });
    expect(cards[1]).toMatchObject({ type: "cloze", clozeText: single, extra: null });
    expect(cards[1]!.oneByOne).toBeUndefined();
  });
});
