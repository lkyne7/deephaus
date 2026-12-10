import { describe, expect, it } from "vitest";
import {
  buildQuizletExport,
  clozeToQuizlet,
  quizletExportFilename,
  quizletFieldText,
  quizletLeftOutSummary,
  quizletReadyLabel,
} from "../../packages/shared/src/quizlet-export";
import { parseQuizletImport } from "../../apps/web/src/lib/import/quizlet";

describe("Quizlet export", () => {
  it("turns card markup into one line of plain text", () => {
    expect(quizletFieldText("**Bold** and <u>under</u> &amp; <i>it</i>")).toBe("Bold and under & it");
    expect(quizletFieldText("Causes:\n- stasis\n- injury")).toBe("Causes: / stasis / injury");
    expect(quizletFieldText("<p>One</p><p>Two</p>")).toBe("One / Two");
    expect(quizletFieldText("Steps:\n1. Wash\n2. Dry")).toBe("Steps: / 1. Wash / 2. Dry");
    expect(quizletFieldText("Has\ta tab")).toBe("Has a tab");
    expect(quizletFieldText("Look ![x](https://e.com/a.png) here <img src=\"b.png\">")).toBe("Look here");
    expect(quizletFieldText("See [the guide](https://e.com)")).toBe("See the guide");
    expect(quizletFieldText("Range [0, 1]")).toBe("Range [0, 1]");
    expect(quizletFieldText("caf&#233; &#x2192; $x_1$")).toBe("café → $x_1$");
    expect(quizletFieldText("AKA &lt;/em&gt;&lt;/span&gt;&lt;br&gt;arteritis")).toBe("AKA arteritis");
    expect(quizletFieldText("1 &lt; 2 and &lt;https://e.com/x&gt;")).toBe("1 < 2 and <https://e.com/x>");
  });

  it("reads escaped characters as text", () => {
    expect(quizletFieldText("2\\*3\\*4 costs \\$5")).toBe("2*3*4 costs $5");
    expect(quizletFieldText("\\[a\\](b)")).toBe("[a](b)");
    expect(quizletFieldText("1914\\. War\n\\# of cells")).toBe("1914. War / # of cells");
  });

  it("keeps a comparison that only looks like a tag", () => {
    expect(quizletFieldText("If a&lt;b and c&gt;d then")).toBe("If a<b and c>d then");
    expect(quizletFieldText("&lt;span style=\"color: red\"&gt;red&lt;/span&gt;")).toBe("red");
  });

  it("ends an answer at its own braces, not at a formula's", () => {
    expect(clozeToQuizlet("Slope is {{c1::$\\frac{dy}{dx^{2}}$::ratio}}.", 1)).toEqual({
      term: "Slope is [ratio].",
      definition: "$\\frac{dy}{dx^{2}}$",
    });
  });

  it("leaves out an image occlusion card that has a heading and notes", () => {
    const result = buildQuizletExport([
      { type: "image-occlusion", front: "Heart\n\n![x](https://e.com/p.png)", back: "{}", extra: "Notes" },
    ]);
    expect(result).toMatchObject({ rows: 0, skippedImageCards: 1 });
  });

  it("makes one card per cloze number, hiding only that number's blanks", () => {
    const text = "Virchow: {{c1::stasis}}, {{c1::injury::cause}} and {{c2::hypercoagulability}}.";
    expect(clozeToQuizlet(text, 1)).toEqual({
      term: "Virchow: [...], [cause] and hypercoagulability.",
      definition: "stasis; injury",
    });
    expect(clozeToQuizlet(text, 2)).toEqual({
      term: "Virchow: stasis, injury and [...].",
      definition: "hypercoagulability",
    });
  });

  it("writes the deck in order, adds Back Extra, and counts what it leaves out", () => {
    const result = buildQuizletExport([
      { type: "basic", front: "Q1", back: "A1", extra: "Note" },
      { type: "cloze", cloze_text: "{{c2::B}} then {{c1::A}}", extra: null },
      { type: "image-occlusion", front: null, back: null },
      { type: "basic", front: "![pic](https://e.com/p.png)", back: "Only a picture on the front" },
      { type: "basic", front: "Heart ![pic](https://e.com/p.png)", back: "Organ" },
      { type: "cloze", cloze_text: "No blanks here" },
    ]);
    expect(result.text.split("\n")).toEqual([
      "Q1\tA1 / Note",
      "B then [...]\tA",
      "[...] then A\tB",
      "Heart\tOrgan",
    ]);
    expect(result).toMatchObject({ rows: 4, cards: 3, skippedImageCards: 1, skippedEmpty: 2, rowsWithoutImages: 1 });
    expect(quizletReadyLabel(result)).toBe("4 Quizlet cards from 3 cards, one per cloze number.");
    expect(quizletReadyLabel({ rows: 1, cards: 1 })).toBe("1 card ready to paste into Quizlet.");
    expect(quizletLeftOutSummary(result)).toBe(
      "1 image occlusion card and 2 blank or picture-only cards are left out. 1 card goes without its picture.",
    );
  });

  it("reads back through Dekki's own Quizlet import unchanged", () => {
    const result = buildQuizletExport([
      { type: "basic", front: '"Quoted" term', back: "Line one\nLine two, with a comma" },
      { type: "basic", front: "Second", back: "Answer" },
    ]);
    expect(parseQuizletImport(result.text)).toEqual({
      cards: [
        { term: '"Quoted" term', definition: "Line one / Line two, with a comma" },
        { term: "Second", definition: "Answer" },
      ],
      skipped: [],
    });
  });

  it("names the file after the deck", () => {
    expect(quizletExportFilename("Renal: physiology/1")).toBe("Renal physiology 1 (Quizlet).txt");
    expect(quizletExportFilename("  ")).toBe("Deck (Quizlet).txt");
  });
});
