import { createRequire } from "node:module";
import type JSZipType from "jszip";
import { describe, expect, it } from "vitest";
import { buildApkg, draftCardsToGenerated } from "../../packages/apkg/src/builder";
import { parseApkg } from "../../packages/apkg/src/importer";
import { getSql } from "../../packages/apkg/src/sql";

// jszip is a dependency of the apkg package, not of the workspace root.
const JSZip = createRequire(new URL("../../packages/apkg/package.json", import.meta.url))("jszip") as typeof JSZipType;

const DAY = 86_400_000;

/** Each exported note's fields, and how many cards Anki has for it. */
async function exportedNotes(bytes: Uint8Array): Promise<Array<{ fields: string[]; cards: number }>> {
  const zip = await JSZip.loadAsync(bytes);
  const SQL = await getSql();
  const db = new SQL.Database(await zip.file("collection.anki2")!.async("uint8array"));
  try {
    const notes = db.exec("select id, flds from notes order by id")[0]?.values ?? [];
    return notes.map(([id, flds]) => ({
      fields: String(flds).split("\u001f"),
      cards: Number(db.exec(`select count(*) from cards where nid = ${Number(id)}`)[0]!.values[0]![0]),
    }));
  } finally {
    db.close();
  }
}

describe("Anki export fields", () => {
  it("exports a cloze card with more than three deletions, one Anki card for each", async () => {
    const clozeText = "{{c1::a}} {{c2::b}} {{c3::c}} {{c4::d}} {{c7::g}}";
    const result = await buildApkg({
      deckName: "Clozes",
      cards: draftCardsToGenerated([
        { type: "cloze", front: null, back: null, cloze_text: clozeText, extra: null, tags: [] },
        { type: "cloze", front: null, back: null, cloze_text: "no deletion here", extra: null, tags: [] },
      ]),
      progress: [
        {
          reviews: [
            {
              clozeOrd: 7,
              due: new Date(Date.now() + 5 * DAY).toISOString(),
              stability: 10,
              difficulty: 5,
              scheduledDays: 5,
              reps: 3,
              lapses: 0,
              state: 2,
              suspended: false,
            },
          ],
          logs: [],
        },
        undefined,
      ],
    });
    expect(result).toMatchObject({ cardCount: 1, skipped: 1, scheduledExported: 1 });
    expect(await exportedNotes(result.bytes)).toEqual([{ fields: [clozeText, ""], cards: 5 }]);

    const card = (await parseApkg(result.bytes)).decks[0]!.cards[0]!;
    expect(card.clozeText).toBe(clozeText);
    expect(card.reviews.map((r) => r.clozeOrd)).toEqual([7]);
  });

  it("writes each text field as HTML, with formulas as MathJax", async () => {
    const result = await buildApkg({
      deckName: "Markdown",
      cards: draftCardsToGenerated([
        {
          type: "basic",
          front: "Q **bold**\n\n- one\n- two",
          back: "line1\nline2 $x^2 < y$",
          cloze_text: null,
          extra: null,
          tags: [],
        },
        {
          type: "cloze",
          front: null,
          back: null,
          cloze_text: "The {{c1::**mito**chondria}} makes $E = {{c2::mc^2}}$",
          extra: "*note*",
          tags: [],
        },
      ]),
    });
    expect((await exportedNotes(result.bytes)).map((note) => note.fields)).toEqual([
      ["<p>Q <strong>bold</strong></p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>", "line1<br>line2 \\(x^2 &lt; y\\)"],
      ["The {{c1::<strong>mito</strong>chondria}} makes \\(E = {{c2::mc^2}}\\)", "<em>note</em>"],
    ]);

    // Read back in, the formulas and the list are what they were.
    const cards = (await parseApkg(result.bytes)).decks[0]!.cards;
    expect(cards[0]).toMatchObject({ front: "Q bold\n\n- one\n- two", back: "line1\nline2 $x^2 < y$" });
    expect(cards[1]!.clozeText).toBe("The {{c1::mitochondria}} makes $E = {{c2::mc^2}}$");
  });
});
